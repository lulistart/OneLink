import { NextResponse } from "next/server";
import { beginOAuth, BusinessError, clientIp, rateLimit } from "@/lib/auth";
import { appUrl } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const returnTo = new URL(request.url).searchParams.get("returnTo") || "/";
  try {
    await rateLimit(`oauth-login:${clientIp(request)}`, 30, 60);
    return NextResponse.redirect(await beginOAuth(returnTo));
  } catch (error) {
    const target = new URL("/login", appUrl());
    target.searchParams.set("error", error instanceof BusinessError ? error.message : "登录暂时不可用，请稍后重试");
    return NextResponse.redirect(target);
  }
}
