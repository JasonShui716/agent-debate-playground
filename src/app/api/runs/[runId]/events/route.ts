import { getOrCreateSessionId } from "@/lib/session";
import { getRunSnapshotPublic, subscribeToRunPublic } from "@/lib/runManager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sseEvent(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function GET(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  // Ensure caller has a session cookie, even for public read.
  await getOrCreateSessionId();
  const { runId } = await ctx.params;

  const snap = await getRunSnapshotPublic(runId);
  if (!snap) return new Response("Not found", { status: 404 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(sseEvent(event, data)));
      };

      // Send snapshot first so a reopened tab can immediately render progress.
      send("snapshot", {
        runId,
        status: snap.status,
        topic: snap.meta.topic,
        rounds: snap.meta.rounds,
        turns: snap.turns,
        error: snap.error,
      });

      const { ok, unsubscribe } = subscribeToRunPublic(runId, (evt) => {
        send(evt.event, evt.data);
      });

      if (!ok) {
        // No live process (e.g. server restarted) or no longer tracked in-memory.
        // The snapshot above is still useful; end the stream gracefully.
        send("run_end", { runId, status: snap.status, error: snap.error });
        controller.close();
        return;
      }

      const onAbort = () => {
        unsubscribe();
        try {
          controller.close();
        } catch {
          // ignore
        }
      };
      req.signal.addEventListener("abort", onAbort);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
