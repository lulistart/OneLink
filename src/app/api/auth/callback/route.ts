import { NextResponse } from "next/server";
import { BusinessError, clientIp, finishOAuth, rateLimit } from "@/lib/auth";
import { appUrl } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  try {
    await rateLimit(`oauth-cb:${clientIp(request)}`, 30, 60);
    const returnTo = await finishOAuth(code, state);
    return NextResponse.redirect(new URL(returnTo.startsWith("/") ? returnTo : "/", appUrl()));
  } catch (error) {
    if (!(error instanceof BusinessError)) {
      console.error("OAuth callback error:", error instanceof Error ? error.message : String(error));
    }
    const message = error instanceof BusinessError ? error.message : "登录失败，请重新尝试";
    const target = new URL("/login", appUrl());
    target.searchParams.set("error", message);
    return NextResponse.redirect(target);
  }
}
