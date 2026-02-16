import { loadShare } from "@/lib/shareStore";
import { loadRunMeta, loadTranscript } from "@/lib/runStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ shareId: string }> }) {
  const { shareId } = await ctx.params;
  const rec = await loadShare(shareId);
  if (!rec) return new Response("Not found", { status: 404 });
  const meta = await loadRunMeta(rec.runId);
  if (!meta) return new Response("Not found", { status: 404 });
  const turns = await loadTranscript(rec.runId);
  return Response.json({ shareId, runId: rec.runId, meta, turns });
}

