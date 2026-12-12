import { z } from "zod";
import { demoSignIn, logout, session } from "@/lib/auth";
import { errorResponse, jsonResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const payload = z.object({
      mode: z.enum(["logout", "demo"]),
      person: z.enum(["owner", "member"]).optional()
    }).parse(await request.json());
    if (payload.mode === "logout") {
      const { user } = await session();
      await logout();
      return jsonResponse({ ok: true, user: null, signedOut: user?.id ?? null });
    }
    await demoSignIn(payload.person || "member");
    return jsonResponse({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
