import { NextResponse } from "next/server";
import { finishOAuth } from "@/lib/auth";
import { appUrl } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  try {
    const returnTo = await finishOAuth(code, state);
    return NextResponse.redirect(new URL(returnTo.startsWith("/") ? returnTo : "/", appUrl()));
  } catch (error) {
    const message = error instanceof Error ? error.message : "登录失败，请重新尝试";
    const target = new URL("/login", appUrl());
    target.searchParams.set("error", message);
    return NextResponse.redirect(target);
  }
}
