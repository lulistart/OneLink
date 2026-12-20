import { query } from "./db";
import type { DB } from "./db";

/** 审计、站内通知与提交时间线：所有业务模块共用的持久化事件入口。 */
export async function audit(db: DB, actor: string | null, action: string, target: string | null, detail = {}) {
  await query("INSERT INTO audit(actor_id,action,target_id,detail) VALUES($1,$2,$3,$4)", [actor, action, target, JSON.stringify(detail)], db);
}

export async function notify(db: DB, user: string, title: string, body: string, reference: string | null, eventKey: string) {
  await query("INSERT INTO notifications(user_id,title,body,reference_id,event_key) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
    [user, title, body, reference, eventKey], db);
}

export async function staffNotify(db: DB, title: string, body: string, reference: string | null, eventKey: string, ownerOnly = false) {
  const roles = ownerOnly ? ["OWNER"] : ["OWNER", "OPERATOR"];
  for (const staff of await query("SELECT id FROM users WHERE NOT banned AND role=ANY($1::text[])", [roles], db))
    await notify(db, staff.id, title, body, reference, eventKey);
}

export async function event(db: DB, submissionId: string, userId: string | null, kind: string, body: string, internal = false, cipher: string | null = null) {
  await query("INSERT INTO submission_events(submission_id,actor_id,kind,body,internal,link_cipher) VALUES($1,$2,$3,$4,$5,$6)",
    [submissionId, userId, kind, body, internal, cipher], db);
}
