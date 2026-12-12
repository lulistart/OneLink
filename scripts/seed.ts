import { pool } from "../src/lib/db";
import { query, transaction } from "../src/lib/db";
import { encrypt, decrypt, sha256, token, drawWinners } from "../src/lib/security";

type SeedUser = { account: string; username: string; name: string; trust: number; role: "USER" | "OPERATOR" | "OWNER" };
type SeedTask = {
  title: string; kind: "STANDARD" | "LOTTERY"; capacity: number; winners: number; trust: number;
  desc: string; state: "OPEN" | "CLOSED"; days: number;
};

const USERS: SeedUser[] = [
  { account: "demo-owner", username: "owner", name: "站长（演示）", trust: 4, role: "OWNER" },
  { account: "demo-helper", username: "helper", name: "处理员（演示）", trust: 3, role: "OPERATOR" },
  { account: "demo-member", username: "member", name: "普通用户（演示）", trust: 2, role: "USER" },
  { account: "demo-alice", username: "alice", name: "Alice", trust: 2, role: "USER" },
  { account: "demo-bob", username: "bob", name: "Bob", trust: 1, role: "USER" },
  { account: "demo-carol", username: "carol", name: "Carol", trust: 3, role: "USER" }
];

const TASKS: SeedTask[] = [
  {
    title: "示例业务 · 普通征集", kind: "STANDARD", capacity: 10, winners: 0, trust: 0,
    desc: "提交 示例业务链接，管理员按入队顺序处理。每个 Linux DO 账号限一次，撤回不返还名额。",
    state: "OPEN", days: 7
  },
  {
    title: "业务链接 · 抽签第 3 期", kind: "LOTTERY", capacity: 100, winners: 3, trust: 2,
    desc: "征集最多 100 位参与者，征集结束后抽取 3 个免费处理名额；人数不足时全部中签。",
    state: "OPEN", days: 5
  },
  {
    title: "业务链接 · 抽签第 2 期（已开奖）", kind: "LOTTERY", capacity: 100, winners: 3, trust: 1,
    desc: "已结束的历史抽签任务，用于展示可复核的开奖结果。", state: "CLOSED", days: -2
  }
];

const DOMAINS = ["example.com", "*.example.com", "accounts.example.com"];
const LINK = "https://example.com/link-demo?utm_source=linuxdo&sig=demo-signature-and-long-query-parameter";

async function main() {
  await query("UPDATE settings SET domains=$1 WHERE id=1 AND cardinality(domains)=0", [DOMAINS]);

  for (const user of USERS) {
    await query(`INSERT INTO users(linuxdo_id,username,name,avatar,trust_level,role)
      VALUES($1,$2,$3,'',$4,$5)
      ON CONFLICT(linuxdo_id) DO UPDATE SET username=excluded.username,name=excluded.name,
        trust_level=excluded.trust_level,
        role=CASE WHEN excluded.role='OWNER' THEN 'OWNER' ELSE users.role END`,
    [user.account, user.username, user.name, user.trust, user.role]);
  }

  const members = await query<{ id: string }>(
    "SELECT id FROM users WHERE linuxdo_id LIKE 'demo-%' AND role='USER' ORDER BY linuxdo_id");

  for (const task of TASKS) {
    const [existing] = await query<{ id: string; kind: string; state: string }>(
      "SELECT id,kind,state FROM tasks WHERE title=$1", [task.title]);
    if (existing) { await ensureDraw(existing.id); continue; }

    const seed = token();
    const starts = new Date(Date.now() + (task.days < 0 ? -10 : 0) * 86400_000);
    const ends = new Date(Date.now() + task.days * 86400_000);
    const [created] = await query<{ id: string }>(`INSERT INTO tasks(title,description,kind,state,capacity,accepted,
        winners_count,min_trust,domains,starts_at,ends_at,seed_cipher,seed_commit,announcement)
      VALUES($1,$2,$3,$4,$5,0,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [task.title, task.desc, task.kind, task.state, task.capacity, task.winners, task.trust, DOMAINS,
      starts.toISOString(), ends.toISOString(), encrypt(seed), sha256(seed),
      task.state === "CLOSED" ? "本期已结束，结果已公布。" : ""]);

    if (task.state === "CLOSED" && task.kind === "LOTTERY") {
      await fillCandidates(created.id, members.slice(0, 5));
      await ensureDraw(created.id);
    }
  }

  console.log("演示数据已就绪：");
  console.log("  站长     demo-owner / owner");
  console.log("  处理员   demo-helper / helper");
  console.log("  普通用户 demo-member / member");
  console.log("DEMO_MODE=true 时可在 /login 直接切换身份登录。");
}

async function fillCandidates(taskId: string, users: { id: string }[]) {
  await transaction(async db => {
    for (const [index, user] of users.entries()) {
      const code = token(4).toUpperCase();
      await query(`INSERT INTO submissions(user_id,task_id,kind,status,entry_status,entry_code,link_cipher,
          fingerprint,host,note,queued_at)
        VALUES($1,$2,'LOTTERY','UNQUEUED','ACTIVE',$3,$4,$5,'example.com','演示候选记录',NULL)
        ON CONFLICT (task_id,user_id) DO NOTHING`,
      [user.id, taskId, code, encrypt(`${LINK}&candidate=${index}`), sha256(`demo-${taskId}-${index}`)], db);
    }
    await query("UPDATE tasks SET accepted=(SELECT count(*) FROM submissions WHERE task_id=$1) WHERE id=$1", [taskId], db);
    const rows = await query<{ entry_code: string }>(
      "SELECT entry_code FROM submissions WHERE task_id=$1 AND entry_status='ACTIVE' ORDER BY entry_code", [taskId], db);
    const codes = rows.map(row => row.entry_code);
    await query("INSERT INTO task_snapshots(task_id,candidates,snapshot_hash) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [taskId, JSON.stringify(codes), sha256(JSON.stringify(codes))], db);
  });
}

async function ensureDraw(taskId: string) {
  const [task] = await query<{ id: string; kind: string; state: string; seed_cipher: string; seed_commit: string; winners_count: number }>(
    "SELECT id,kind,state,seed_cipher,seed_commit,winners_count FROM tasks WHERE id=$1", [taskId]);
  if (!task || task.kind !== "LOTTERY" || task.state !== "CLOSED") return;
  const [drawn] = await query("SELECT 1 FROM draws WHERE task_id=$1", [task.id]);
  if (drawn) return;
  const [snapshot] = await query<{ candidates: string[]; snapshot_hash: string }>(
    "SELECT candidates,snapshot_hash FROM task_snapshots WHERE task_id=$1", [task.id]);
  if (!snapshot) return;

  const seed = decrypt(task.seed_cipher);
  const codes = snapshot.candidates;
  const winners = drawWinners(seed, task.id, codes, Math.min(codes.length, task.winners_count));

  await transaction(async db => {
    await query(`INSERT INTO draws(task_id,seed,seed_commit,candidates,snapshot_hash,winners,actor_id)
      VALUES($1,$2,$3,$4,$5,$6,NULL) ON CONFLICT DO NOTHING`,
    [task.id, seed, task.seed_commit, JSON.stringify(codes), snapshot.snapshot_hash, JSON.stringify(winners)], db);
    const subs = await query<{ id: string; user_id: string; entry_code: string }>(
      "SELECT id,user_id,entry_code FROM submissions WHERE task_id=$1 AND entry_status='ACTIVE'", [task.id], db);
    for (const sub of subs) {
      const won = winners.includes(sub.entry_code);
      await query(`UPDATE submissions SET entry_status=$2,status=$3,active=$4,
          queued_at=CASE WHEN $4 THEN now() ELSE NULL END,
          completed_at=CASE WHEN $4 THEN NULL ELSE now() END,updated_at=now() WHERE id=$1`,
      [sub.id, won ? "WINNER" : "NOT_SELECTED", won ? "QUEUED" : "NOT_SELECTED", won], db);
      await query(`INSERT INTO notifications(user_id,title,body,reference_id,event_key)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [sub.user_id, won ? "恭喜，你已中签" : "抽签结果已公布",
        won ? "你的链接已进入处理队列" : "本次未中签，欢迎参加下次征集", sub.id, `draw:${task.id}${won ? ":w" : ":l"}`], db);
    }
    await query("UPDATE tasks SET state='COMPLETED' WHERE id=$1", [task.id], db);
  });
}

main()
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => pool.end());
