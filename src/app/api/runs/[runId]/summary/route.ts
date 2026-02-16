import { z } from "zod";
import { getOrCreateSessionId } from "@/lib/session";
import { loadSettings } from "@/lib/settingsStore";
import { loadRunMeta, loadTranscript, saveTranscript } from "@/lib/runStore";
import type { AgentConfig, DebateTurn } from "@/lib/types";
import { generateText } from "@/lib/llm";
import { broadcastAppendedTurn } from "@/lib/runManager";
import { isAdmin } from "@/lib/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z
  .object({
    model: z.string().optional(),
  })
  .strict();

export async function POST(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const sid = await getOrCreateSessionId();
  const { runId } = await ctx.params;

  let body: unknown = {};
  try {
    body = await req.json().catch(() => ({}));
  } catch {
    body = {};
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) return new Response(parsed.error.message, { status: 400 });

  const meta = await loadRunMeta(runId);
  const admin = await isAdmin();
  if (!meta || (!admin && meta.sessionId !== sid)) return new Response("Not found", { status: 404 });
  if (meta.status === "queued" || meta.status === "running") {
    return new Response("Run is active; pause it first", { status: 409 });
  }

  const settings = await loadSettings(sid);
  if (!settings.openai.apiKey?.trim()) {
    return new Response("Missing OpenAI API key (required for summary)", { status: 400 });
  }

  const turns = await loadTranscript(runId);

  const judgeAgent: AgentConfig = {
    id: "gpt_summary_manual",
    name: "GPT 总结(手动)",
    provider: "openai",
    model: parsed.data.model?.trim() || "gpt-4o-mini",
    temperature: 0.2,
  };

  const judgeSystem =
    "You are a neutral debate judge. Summarize the debate so far around the topic and give a concrete interim conclusion that answers the topic directly. Output in Chinese. Be concise and structured; avoid generic platitudes.";
  const transcriptText =
    turns.length === 0
      ? "(No messages)"
      : turns
          .slice(-80)
          .map((t) => `${t.role === "human" ? "Human" : t.agentName} (Round ${t.round}): ${t.content}`.trim())
          .join("\n\n");

  const judgePrompt = [
    `Debate topic: ${meta.topic.trim()}`,
    "",
    "Start with: 阶段性结论: ... (directly answer the topic/question based on the debate so far).",
    "",
    "Then provide:",
    "1) 正方主要观点（3-6条）",
    "2) 反方主要观点（3-6条）",
    "3) 主要分歧点（2-5条）",
    "4) 当前可以达成的共识（1-4条）",
    "5) 仍待验证的问题（1-4条）",
    "",
    "Transcript:",
    transcriptText,
  ].join("\n");

  const content = await generateText({
    agent: judgeAgent,
    system: judgeSystem,
    prompt: judgePrompt,
    // Give enough time for a potential 429 -> 60s retry.
    signal: AbortSignal.timeout(180_000),
    settings,
  });

  const turn: DebateTurn = {
    round: Math.max(1, meta.rounds),
    agentId: judgeAgent.id,
    agentName: judgeAgent.name,
    content,
    role: "judge",
    createdAtMs: Date.now(),
  };

  const nextTurns = [...turns, turn];
  await saveTranscript(runId, nextTurns);
  // If the run is currently in memory (paused), update live viewers too.
  // For admin-on-foreign-run, this is best-effort (won't broadcast if not owned/in-memory).
  if (!admin) void broadcastAppendedTurn(runId, sid, turn);

  return Response.json({ ok: true, turn });
}
