import { z } from "zod";
import { BusinessError, checkCsrf, rateLimit, requireJsonContentType, session } from "@/lib/auth";
import { errorResponse, jsonResponse } from "@/lib/http";
import { execute } from "@/lib/service";

export const dynamic = "force-dynamic";

const body = z.object({
  action: z.string().min(1).max(64),
  input: z.unknown().optional(),
  idem: z.string().min(8).max(100)
});

export async function POST(request: Request) {
  try {
    const { user, csrf } = await session();
    if (!user) throw new BusinessError("请先使用 Linux DO 登录", 401);
    checkCsrf(request, csrf);
    requireJsonContentType(request);
    await rateLimit(`action:${user.id}`, 120, 60);
    const payload = body.parse(await request.json());
    const result = await execute(user, payload.action, payload.input ?? {}, payload.idem);
    return jsonResponse({ ok: true, result });
  } catch (error) {
    return errorResponse(error);
  }
}
