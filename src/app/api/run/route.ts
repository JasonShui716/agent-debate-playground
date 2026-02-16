import { z } from "zod";
import type { AgentConfig, DebateTurn } from "@/lib/types";
import { buildDebateSystem, buildDebateUserPrompt } from "@/lib/debatePrompt";
import { generateText } from "@/lib/llm";
import { createRunHandle, deleteRun } from "@/lib/runRegistry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  provider: z.enum(["openai", "anthropic", "gemini", "host_proxy"]),
  model: z.string().min(1),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
  systemPrompt: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
  webSearchEnabled: z.boolean().optional(),
  webSearchMaxResults: z.number().int().min(1).max(8).optional(),
  webSearchQueryHint: z.string().max(300).optional(),
});

const RunSchema = z.object({
  topic: z.string().min(1),
  rounds: z.number().int().min(1).max(50),
  agents: z.array(AgentSchema).min(1).max(20),
  maxTranscriptChars: z.number().int().min(1000).max(200000).optional(),
});

function sseEvent(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function POST(req: Request) {
  const encoder = new TextEncoder();

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }

  const parsed = RunSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(parsed.error.message, { status: 400 });
  }

  const { runId, handle } = createRunHandle();
  const { topic, rounds, agents, maxTranscriptChars } = parsed.data;
  const maxChars = maxTranscriptChars ?? 16000;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(sseEvent(event, data)));
      };

      // Keepalive so proxies don't buffer indefinitely.
      const pingId = setInterval(() => {
        send("ping", { t: Date.now() });
      }, 15000);

      const close = () => {
        clearInterval(pingId);
        controller.close();
      };

      // Abort if the client disconnects.
      const combinedAbort = new AbortController();
      const onAbort = () => combinedAbort.abort();
      req.signal.addEventListener("abort", onAbort);
      handle.abortController.signal.addEventListener("abort", onAbort);

      const signal = combinedAbort.signal;

      send("run_id", { runId });

      (async () => {
        const transcript: DebateTurn[] = [];
        const totalTurns = rounds * agents.length;
        let turnIndex = 0;

        try {
          for (let round = 1; round <= rounds; round++) {
            for (const agent of agents as AgentConfig[]) {
              turnIndex++;
              if (signal.aborted) throw new DOMException("Aborted", "AbortError");

              send("turn_start", {
                runId,
                round,
                turnIndex,
                totalTurns,
                agentId: agent.id,
                agentName: agent.name,
                provider: agent.provider,
                model: agent.model,
              });

              const system = buildDebateSystem(agent);
              const prompt = buildDebateUserPrompt({
                topic,
                round,
                totalRounds: rounds,
                agent,
                transcript,
                maxTranscriptChars: maxChars,
              });

              const content = await generateText({ agent, system, prompt, signal });

              transcript.push({
                round,
                agentId: agent.id,
                agentName: agent.name,
                content,
                role: "agent",
                createdAtMs: Date.now(),
              });

              send("turn_message", {
                runId,
                round,
                turnIndex,
                agentId: agent.id,
                agentName: agent.name,
                content,
              });
            }
          }

          send("run_end", { runId, status: "completed" });
          close();
        } catch (err: unknown) {
          if ((err as { name?: string })?.name === "AbortError") {
            send("run_end", { runId, status: "aborted" });
            close();
            return;
          }
          const message = err instanceof Error ? err.message : String(err);
          send("run_end", { runId, status: "error", error: message });
          close();
        } finally {
          req.signal.removeEventListener("abort", onAbort);
          handle.abortController.signal.removeEventListener("abort", onAbort);
          deleteRun(runId);
        }
      })();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      // Some reverse proxies buffer unless this header is present.
      "x-accel-buffering": "no",
    },
  });
}
