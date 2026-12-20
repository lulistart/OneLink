import { BusinessError, isActiveStaff, isUuid, rateLimit, session } from "@/lib/auth";
import { query, pool } from "@/lib/db";
import { audit } from "@/lib/events";
import { decrypt } from "@/lib/security";
import { errorResponse, jsonResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

/** 完整链接按需解密：仅本人或有权限的管理员可取，取用留痕，禁止公共缓存。 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { user } = await session();
    if (!user) throw new BusinessError("请先使用 Linux DO 登录", 401);
    await rateLimit(`link:${user.id}`, 60, 60);
    if (!isUuid(id)) throw new BusinessError("记录不存在", 404);
    const [sub] = await query("SELECT id,user_id,link_cipher,status FROM submissions WHERE id=$1", [id]);
    if (!sub) throw new BusinessError("记录不存在", 404);
    if (sub.user_id !== user.id && !isActiveStaff(user)) throw new BusinessError("没有权限访问此链接", 403);
    if (!sub.link_cipher) throw new BusinessError("该链接已按保留策略删除", 410);
    await audit(pool, user.id, "LINK_VIEWED", sub.id, { role: user.role });
    return jsonResponse({ link: decrypt(sub.link_cipher) });
  } catch (error) {
    return errorResponse(error);
  }
}
