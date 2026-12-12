import { session } from "@/lib/auth";
import { getBootstrap } from "@/lib/data";
import { errorResponse, jsonResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { user, csrf } = await session();
    return jsonResponse(await getBootstrap(user, csrf));
  } catch (error) {
    return errorResponse(error);
  }
}
