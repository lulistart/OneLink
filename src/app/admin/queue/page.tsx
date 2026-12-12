import { redirect } from "next/navigation";

export default async function LegacyQueuePage({ searchParams }: { searchParams: Promise<{ status?: string; kind?: string; q?: string }> }) {
  const params = await searchParams;
  const query = new URLSearchParams({ kind: params.kind ?? "PRIORITY" });
  if (params.status) query.set("status", params.status);
  if (params.q) query.set("q", params.q);
  redirect("/admin?" + query.toString());
}
