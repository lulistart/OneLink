/**
 * 端到端验证「管理员处理 → 用户端同步」这条链路：
 * 提交 → 用户看到待处理 → 管理员开始处理 → 用户看到处理中 → 管理员标记成功 → 用户看到成功，
 * 并校验管理员能取到可复制的完整链接。
 * 用法：node scripts/verify-handling.mjs [baseUrl]
 */
const base = (process.argv[2] || process.env.APP_URL || "http://localhost:3108").replace(/\/$/, "");

let failed = 0;
const check = (label, ok, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
  if (!ok) failed++;
};

function makeClient() {
  const jar = new Map();
  async function call(path, init = {}) {
    const headers = new Headers(init.headers || {});
    if (jar.size) headers.set("cookie", [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; "));
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8");
    const response = await fetch(`${base}${path}`, { ...init, headers, redirect: "manual" });
    for (const raw of response.headers.getSetCookie?.() || []) {
      const [pair] = raw.split(";");
      const index = pair.indexOf("=");
      jar.set(pair.slice(0, index), pair.slice(index + 1));
    }
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data };
  }
  return { call, jar };
}

const idem = () => `v-${Math.random().toString(36).slice(2, 10)}-${Date.now()}`;
const member = makeClient();
const owner = makeClient();

const login = async (client, person) => client.call("/api/auth/session", { method: "POST", body: JSON.stringify({ mode: "demo", person }) });

const memberLogin = await login(member, "member");
check("普通用户演示登录", memberLogin.status === 200, `status=${memberLogin.status}`);
const ownerLogin = await login(owner, "owner");
check("站长演示登录", ownerLogin.status === 200, `status=${ownerLogin.status}`);

const memberBoot = (await member.call("/api/bootstrap")).data;
const ownerBoot = (await owner.call("/api/bootstrap")).data;

// 用一个专属任务，避免和已有提交冲突（每账号每任务只能提交一次）。
const startsAt = new Date(Date.now() - 60_000).toISOString();
const endsAt = new Date(Date.now() + 3_600_000).toISOString();
const created = await owner.call("/api/action", {
  method: "POST",
  headers: { "x-csrf-token": ownerBoot.csrf, origin: base },
  body: JSON.stringify({
    action: "taskCreate", idem: idem(),
    input: {
      title: `链路验证任务 ${Date.now()}`, description: "自动创建，用于验证处理链路", kind: "STANDARD",
      capacity: 3, winners: 0, minTrust: 0, domains: ["example.com", "*.example.com"],
      startsAt, endsAt, publish: true
    }
  })
});
check("站长创建专属验证任务", created.status === 200, `status=${created.status} ${JSON.stringify(created.data?.error || "")}`);
const task = { id: created.data?.result?.id };

const link = `https://example.com/link-demo?utm_source=verify&sig=${Date.now()}&x=1`;
const submit = await member.call("/api/action", {
  method: "POST",
  headers: { "x-csrf-token": memberBoot.csrf, origin: base },
  body: JSON.stringify({ action: "submit", input: { taskId: task.id, link, note: "链路验证" }, idem: idem() })
});
check("用户提交链接", submit.status === 200, `status=${submit.status} ${JSON.stringify(submit.data?.error || "")}`);
const submissionId = submit.data?.result?.id;

const afterSubmit = (await member.call("/api/bootstrap")).data;
const mineRow = afterSubmit.submissions.find(row => row.id === submissionId);
check("用户端显示待处理", mineRow?.status === "QUEUED", `status=${mineRow?.status}`);

const claim = await owner.call("/api/action", {
  method: "POST",
  headers: { "x-csrf-token": ownerBoot.csrf, origin: base },
  body: JSON.stringify({ action: "claim", input: { id: submissionId, body: "链路验证：优先处理" }, idem: idem() })
});
check("管理员点击开始处理", claim.status === 200, `status=${claim.status} ${JSON.stringify(claim.data?.error || "")}`);

const afterClaim = (await member.call("/api/bootstrap")).data;
const claimedRow = afterClaim.submissions.find(row => row.id === submissionId);
check("用户端同步显示处理中", claimedRow?.status === "PROCESSING", `status=${claimedRow?.status}`);

const replyBody = "链路验证：管理员回复已发送";
const reply = await owner.call("/api/action", {
  method: "POST",
  headers: { "x-csrf-token": ownerBoot.csrf, origin: base },
  body: JSON.stringify({ action: "reply", input: { id: submissionId, body: replyBody }, idem: idem() })
});
check("管理员发送用户可见回复", reply.status === 200, `status=${reply.status} ${JSON.stringify(reply.data?.error || "")}`);

const afterReply = (await member.call("/api/bootstrap")).data;
check("用户收到管理员回复", afterReply.notifications.some(note => note.title === "管理员回复了你的提交" && note.body === replyBody), "");

const revealed = await owner.call(`/api/submissions/${submissionId}/link`);
check("管理员可取到完整链接", revealed.status === 200 && revealed.data?.link === link, `status=${revealed.status}`);
check("链接参数原样保留（可复制）", String(revealed.data?.link).includes("utm_source=verify&sig="), "");

const done = await owner.call("/api/action", {
  method: "POST",
  headers: { "x-csrf-token": ownerBoot.csrf, origin: base },
  body: JSON.stringify({ action: "result", input: { id: submissionId, status: "SUCCEEDED", body: "处理已完成" }, idem: idem() })
});
check("管理员标记成功", done.status === 200, `status=${done.status} ${JSON.stringify(done.data?.error || "")}`);

const afterDone = (await member.call("/api/bootstrap")).data;
const doneRow = afterDone.submissions.find(row => row.id === submissionId);
check("用户端同步显示成功", doneRow?.status === "SUCCEEDED", `status=${doneRow?.status}`);

const notes = (await member.call("/api/bootstrap")).data.notifications;
check("用户收到结果通知", notes.some(note => String(note.title).includes("成功")), "");

const page = await member.call(`/mine/${submissionId}`);
check("用户详情页可访问", page.status === 200, `status=${page.status}`);

// 收尾：撤销验证任务，不影响站点数据
if (task.id) {
  await owner.call("/api/action", {
    method: "POST",
    headers: { "x-csrf-token": ownerBoot.csrf, origin: base },
    body: JSON.stringify({ action: "taskState", input: { id: task.id, state: "CANCELED", body: "链路验证任务自动收尾" }, idem: idem() })
  });
}

console.log(`\n结果：${failed === 0 ? "全部通过" : `${failed} 项失败`}（submissionId=${submissionId}）`);
process.exit(failed ? 1 : 0);
