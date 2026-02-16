import { getOrCreateSessionId } from "@/lib/session";
import { getRunSnapshotPublic } from "@/lib/runManager";
import { forceDeleteRunManaged } from "@/lib/runManager";
import { forceDeleteRunManagedAny } from "@/lib/runManager";
import { isAdmin } from "@/lib/admin";
import { deleteRunData, loadRunMeta } from "@/lib/runStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ runId: string }> }) {
  // Ensure caller has a session cookie, even for public read.
  await getOrCreateSessionId();
  const { runId } = await ctx.params;
  const snap = await getRunSnapshotPublic(runId);
  if (!snap) return new Response("Not found", { status: 404 });
  const { meta, status, turns, error } = snap;
  const safeMeta = {
    runId: meta.runId,
    createdAtMs: meta.createdAtMs,
    startedAtMs: meta.startedAtMs,
    pausedAtMs: meta.pausedAtMs,
    endedAtMs: meta.endedAtMs,
    topic: meta.topic,
    rounds: meta.rounds,
    maxTranscriptChars: meta.maxTranscriptChars,
    agents: meta.agents,
    cursor: meta.cursor,
    status: meta.status,
    error: meta.error,
  };
  return Response.json({ meta: safeMeta, status, turns, error });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const sid = await getOrCreateSessionId();
  const { runId } = await ctx.params;
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1" || url.searchParams.get("force") === "true";

  const meta = await loadRunMeta(runId);
  const admin = await isAdmin();
  if (!meta || (!admin && meta.sessionId !== sid)) return new Response("Not found", { status: 404 });

  if (meta.status === "queued" || meta.status === "running" || meta.status === "paused") {
    if (!force) return new Response("Run is active; cannot delete", { status: 409 });
    // Stop any in-memory run loop and prevent it from writing meta/transcript again.
    if (admin) await forceDeleteRunManagedAny(runId);
    else await forceDeleteRunManaged(runId, sid);
  }

  await deleteRunData(runId);
  return Response.json({ ok: true });
}
