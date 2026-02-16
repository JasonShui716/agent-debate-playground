import { z } from "zod";
import { getOrCreateSessionId } from "@/lib/session";
import { loadSettings } from "@/lib/settingsStore";
import { generateText } from "@/lib/llm";
import type { AgentConfig, AgentProvider } from "@/lib/types";
import { nanoid } from "nanoid";
import { debugError, debugLog } from "@/lib/debugLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TestSchema = z
  .object({
    provider: z.enum(["openai", "anthropic", "gemini", "host_proxy"]),
    model: z.string().min(1),
    // Optional per-test overrides (useful to validate without changing saved settings).
    baseUrl: z.string().optional(),
    apiKey: z.string().optional(),
    reasoningEffort: z.enum(["auto", "none", "minimal", "low", "medium", "high", "xhigh"]).optional(),
    thinkingBudgetTokens: z.number().int().positive().optional(),
  })
  .strict();

function friendlyProvider(p: AgentProvider) {
  if (p === "openai") return "openai";
  if (p === "anthropic") return "anthropic";
  if (p === "gemini") return "gemini";
  return "host_proxy";
}

export async function POST(req: Request) {
  const sid = await getOrCreateSessionId();
  const debugId = nanoid();
  const debug = { debugId, scope: "api_test" as const };

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }

  const parsed = TestSchema.safeParse(body);
  if (!parsed.success) return new Response(parsed.error.message, { status: 400 });

  const settings = await loadSettings(sid);
  const { provider, model, baseUrl, apiKey } = parsed.data;
  debugLog(debug, "start", {
    sid,
    provider,
    model,
    baseUrl: baseUrl?.slice(0, 200) || "",
    overrideKeyProvided: Boolean(apiKey?.trim()),
    savedKeyPresent:
      provider === "openai"
        ? Boolean(settings.openai.apiKey?.trim())
        : provider === "anthropic"
          ? Boolean(settings.anthropic.apiKey?.trim())
          : provider === "gemini"
            ? Boolean(settings.gemini.apiKey?.trim())
          : Boolean(settings.host_proxy.apiKey?.trim()),
  });

  const agent: AgentConfig = {
    id: "test",
    name: "test",
    provider,
    model,
    baseUrl: baseUrl?.trim() || undefined,
    apiKey: apiKey?.trim() || undefined,
    temperature: 0,
    // Keep the test cheap, but allow thinking/reasoning knobs to be exercised.
    maxTokens:
      provider === "anthropic" && typeof parsed.data.thinkingBudgetTokens === "number"
        ? Math.max(256, parsed.data.thinkingBudgetTokens + 64)
        : 64,
    reasoningEffort: parsed.data.reasoningEffort,
    thinkingBudgetTokens: parsed.data.thinkingBudgetTokens,
  };

  const startedAt = Date.now();
  try {
    const out = await generateText({
      agent,
      system:
        "You are a connectivity test endpoint. Reply with exactly: OK",
      prompt: "Return exactly: OK",
      // Allow a single 429 -> 60s retry in llm.ts.
      signal: AbortSignal.timeout(90_000),
      settings,
      debug,
    });
    const latencyMs = Date.now() - startedAt;
    debugLog(debug, "success", { latencyMs, output: out.slice(0, 200) });
    return Response.json({
      ok: true,
      debugId,
      provider: friendlyProvider(provider),
      model,
      latencyMs,
      output: out.slice(0, 200),
    });
  } catch (e: unknown) {
    const latencyMs = Date.now() - startedAt;
    const message = e instanceof Error ? e.message : String(e);
    debugError(debug, "failure", e, { latencyMs });
    return Response.json(
      { ok: false, debugId, provider: friendlyProvider(provider), model, latencyMs, error: message },
      { status: 400 },
    );
  }
}
