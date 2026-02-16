import { z } from "zod";
import { getOrCreateSessionId } from "@/lib/session";
import type { AgentConfig } from "@/lib/types";
import { createAndStartRun, listAllRuns } from "@/lib/runManager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  provider: z.enum(["openai", "anthropic", "gemini", "host_proxy"]),
  model: z.string().min(1),
  baseUrl: z.string().optional(),
  systemPrompt: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
  reasoningEffort: z.enum(["auto", "none", "minimal", "low", "medium", "high", "xhigh"]).optional(),
  thinkingBudgetTokens: z.number().int().positive().optional(),
  webSearchEnabled: z.boolean().optional(),
  webSearchMaxResults: z.number().int().min(1).max(8).optional(),
  webSearchQueryHint: z.string().max(300).optional(),
});

const CreateRunSchema = z.object({
  topic: z.string().min(1),
  rounds: z.number().int().min(1).max(50),
  agents: z.array(AgentSchema).min(1).max(20),
  maxTranscriptChars: z.number().int().min(1000).max(200000).optional(),
});

export async function GET() {
  const sid = await getOrCreateSessionId();
  const all = await listAllRuns();
  // Do not expose other users' sessionId; return a minimal list with isMine flag.
  const runs = all.map((m) => ({
    runId: m.runId,
    createdAtMs: m.createdAtMs,
    topic: m.topic,
    rounds: m.rounds,
    status: m.status,
    isMine: m.sessionId === sid,
  }));
  return Response.json({ runs });
}

export async function POST(req: Request) {
  const sid = await getOrCreateSessionId();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }

  const parsed = CreateRunSchema.safeParse(body);
  if (!parsed.success) return new Response(parsed.error.message, { status: 400 });

  const maxChars = parsed.data.maxTranscriptChars ?? 16000;
  const { runId } = await createAndStartRun({
    sessionId: sid,
    topic: parsed.data.topic,
    rounds: parsed.data.rounds,
    agents: parsed.data.agents as AgentConfig[],
    maxTranscriptChars: maxChars,
  });
  return Response.json({ runId });
}
