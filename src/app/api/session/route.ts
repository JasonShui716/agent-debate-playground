import { getOrCreateSessionId } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const sid = await getOrCreateSessionId();
  return Response.json({ ok: true, sid });
}
