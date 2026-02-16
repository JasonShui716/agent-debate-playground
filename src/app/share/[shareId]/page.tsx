import { notFound } from "next/navigation";
import ShareClient from "./ShareClient";
import ShareLiveClient from "./ShareLiveClient";
import { loadShare } from "@/lib/shareStore";
import { loadRunMeta, loadTranscript } from "@/lib/runStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function SharePage(props: { params: Promise<{ shareId: string }> }) {
  const { shareId } = await props.params;
  const rec = await loadShare(shareId);
  if (!rec) return notFound();

  const meta = await loadRunMeta(rec.runId);
  if (!meta) return notFound();

  const turns = await loadTranscript(rec.runId);
  const publicMeta = {
    runId: meta.runId,
    createdAtMs: meta.createdAtMs,
    startedAtMs: meta.startedAtMs,
    pausedAtMs: meta.pausedAtMs,
    endedAtMs: meta.endedAtMs,
    topic: meta.topic,
    rounds: meta.rounds,
    agents: meta.agents.map((a) => ({ id: a.id, name: a.name, provider: a.provider, model: a.model })),
    status: meta.status,
  };

  return (
    <div className="min-h-dvh bg-neutral-50 text-neutral-900">
      <ShareClient shareUrl={`/share/${shareId}`} captureId="capture" />
      <ShareLiveClient runId={rec.runId} captureId="capture" initialMeta={publicMeta} initialTurns={turns} />
    </div>
  );
}
