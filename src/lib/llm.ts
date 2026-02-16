import type { AgentConfig } from "@/lib/types";
import type { ProviderSettings } from "@/lib/settingsStore";
import type { DebugCtx } from "@/lib/debugLog";
import { debugError, debugLog } from "@/lib/debugLog";

type OpenAIChatCompletionResponse = {
  choices?: Array<{ message?: { content?: string | null } }>;
  error?: { message?: string };
};

type OpenAIResponsesResponse = {
  output_text?: string;
  output?: Array<{
    content?: Array<{ type?: string; text?: string }>;
  }>;
  error?: { message?: string };
};

type AnthropicMessageResponse = {
  content?: Array<{ type: string; text?: string }>;
  error?: { message?: string };
};

type GeminiGenerateContentResponse = {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
  }>;
  error?: { message?: string };
};

function tryParseJson(text: string): unknown | null {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function asObj(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== "object") return null;
  if (Array.isArray(v)) return null;
  return v as Record<string, unknown>;
}

function asStr(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function extractErrorMessage(text: string): string {
  const j = tryParseJson(text);
  const o = asObj(j);
  const oErr = asObj(o?.error);
  const oErrErr = asObj(oErr?.error);
  const msg =
    asStr(oErr?.message) ||
    asStr(o?.message) ||
    asStr(oErrErr?.message) ||
    asStr(o?.error) ||
    "";
  if (typeof msg === "string" && msg.trim()) return msg.trim();
  return text.slice(0, 4000);
}

function shouldRetryByMessage(status: number, msg: string) {
  if (status !== 400) return false;
  const m = msg.toLowerCase();
  return (
    m.includes("temperature") ||
    m.includes("max_tokens") ||
    m.includes("max tokens") ||
    m.includes("max_completion_tokens") ||
    m.includes("max completion tokens") ||
    m.includes("reasoning") ||
    m.includes("reasoning_effort") ||
    m.includes("thinking") ||
    m.includes("budget_tokens") ||
    m.includes("unknown parameter") ||
    m.includes("unrecognized") ||
    m.includes("unexpected") ||
    m.includes("invalid request")
  );
}

async function sleepWithSignal(ms: number, signal: AbortSignal) {
  if (ms <= 0) return;
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function retryAfterMsFromHeaders(h: Headers) {
  const raw = h.get("retry-after");
  if (!raw) return 60_000;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return Math.min(600_000, Math.max(1_000, Math.floor(n * 1000)));
  // HTTP-date is possible; ignore and use 60s.
  return 60_000;
}

function normalizeBaseUrl(baseUrl: string) {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return trimmed;
}

function normalizeGeminiBaseUrl(baseUrl: string) {
  // Accept either raw host ("https://generativelanguage.googleapis.com") or a versioned base
  // (".../v1" or ".../v1beta") and normalize to the host.
  const b = normalizeBaseUrl(baseUrl);
  return b.replace(/\/v1beta$/i, "").replace(/\/v1$/i, "");
}

function getOpenAIApiKey(agent: AgentConfig, settings?: ProviderSettings) {
  return (
    agent.apiKey?.trim() ||
    settings?.openai.apiKey?.trim() ||
    settings?.host_proxy.apiKey?.trim() ||
    process.env.OPENAI_API_KEY?.trim() ||
    ""
  );
}

function getAnthropicApiKey(agent: AgentConfig, settings?: ProviderSettings) {
  return agent.apiKey?.trim() || settings?.anthropic.apiKey?.trim() || process.env.ANTHROPIC_API_KEY?.trim() || "";
}

function getGeminiApiKey(agent: AgentConfig, settings?: ProviderSettings) {
  return (
    agent.apiKey?.trim() ||
    settings?.gemini.apiKey?.trim() ||
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    ""
  );
}

export async function generateText(params: {
  agent: AgentConfig;
  system: string;
  prompt: string;
  signal: AbortSignal;
  settings?: ProviderSettings;
  debug?: DebugCtx;
}): Promise<string> {
  const { agent, system, prompt, signal, settings, debug } = params;
  if (agent.provider === "openai" && agent.webSearchEnabled) {
    return generateOpenAINativeWithWebSearch({ agent, system, prompt, signal, settings, debug });
  }
  if (agent.provider === "anthropic") {
    return generateAnthropic({ agent, system, prompt, signal, settings, debug });
  }
  if (agent.provider === "gemini") {
    return generateGemini({ agent, system, prompt, signal, settings, debug });
  }
  // openai + host_proxy: openai-compatible chat/completions
  return generateOpenAICompatible({ agent, system, prompt, signal, settings, debug });
}

function extractResponsesText(parsed: OpenAIResponsesResponse | null) {
  if (!parsed) return "";
  if (typeof parsed.output_text === "string" && parsed.output_text.trim()) return parsed.output_text.trim();
  const chunks: string[] = [];
  for (const o of parsed.output || []) {
    for (const c of o.content || []) {
      if ((c.type === "output_text" || c.type === "text") && typeof c.text === "string") chunks.push(c.text);
    }
  }
  return chunks.join("").trim();
}

async function generateOpenAINativeWithWebSearch(params: {
  agent: AgentConfig;
  system: string;
  prompt: string;
  signal: AbortSignal;
  settings?: ProviderSettings;
  debug?: DebugCtx;
}): Promise<string> {
  const { agent, system, prompt, signal, settings, debug } = params;
  const apiKey = getOpenAIApiKey(agent, settings);
  if (!apiKey) {
    throw new Error(`Missing API key for provider "openai". Set OPENAI_API_KEY or provide agent.apiKey.`);
  }
  const baseUrl = normalizeBaseUrl(agent.baseUrl || settings?.openai.baseUrl || "https://api.openai.com");
  const url = `${baseUrl}/v1/responses`;
  if (debug) debugLog(debug, "openai_native_web:prepared", { model: agent.model, url });

  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${apiKey}`,
    "accept-encoding": "identity",
  };

  const maxOut = typeof agent.maxTokens === "number" ? Math.max(16, Math.trunc(agent.maxTokens)) : undefined;
  const toolTypes = ["web_search", "web_search_preview"];

  let lastErr: Error | null = null;
  for (let i = 0; i < toolTypes.length; i++) {
    const toolType = toolTypes[i];
    const payload: Record<string, unknown> = {
      model: agent.model,
      input: [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ],
      tools: [{ type: toolType }],
    };
    if (typeof agent.temperature === "number") payload.temperature = agent.temperature;
    if (typeof maxOut === "number") payload.max_output_tokens = maxOut;

    if (debug) debugLog(debug, "openai_native_web:attempt", { attempt: i + 1, toolType });
    const body = JSON.stringify(payload);
    let res: Response | null = null;
    let text = "";
    for (let attempt429 = 0; attempt429 < 2; attempt429++) {
      res = await fetch(url, { method: "POST", headers, body, signal });
      if (debug) {
        debugLog(debug, "openai_native_web:response", {
          status: res.status,
          contentType: res.headers.get("content-type") || "",
          requestId: res.headers.get("x-request-id") || "",
        });
      }
      text = await res.text();
      if (res.status !== 429) break;
      const waitMs = Math.max(60_000, retryAfterMsFromHeaders(res.headers));
      if (debug) debugLog(debug, "openai_native_web:rate_limited", { waitMs });
      await sleepWithSignal(waitMs, signal);
    }

    if (!res) throw new Error("OpenAI Responses: missing response");
    if (!res.ok) {
      const msg = extractErrorMessage(text);
      lastErr = new Error(`OpenAI Responses error (${res.status}): ${msg}`);
      // Tool type mismatch: try the next web search tool type.
      if (res.status === 400 && i < toolTypes.length - 1) continue;
      throw lastErr;
    }

    const parsed = tryParseJson(text) as OpenAIResponsesResponse | null;
    const out = extractResponsesText(parsed);
    if (!out) {
      const msg = parsed?.error?.message ? ` (${parsed.error.message})` : "";
      lastErr = new Error(`OpenAI Responses: empty content${msg}`);
      continue;
    }
    if (debug) debugLog(debug, "openai_native_web:ok", { output: out.slice(0, 200) });
    return out;
  }

  throw lastErr || new Error("OpenAI Responses: request failed");
}

function normalizeGeminiModelPath(model: string) {
  const m = model.trim().replace(/\s+/g, "-").replace(/^\/+/, "");
  if (!m) return "models/gemini-2.5-flash";
  if (m.startsWith("models/")) return m;
  return `models/${m}`;
}

function geminiModelPathsToTry(model: string) {
  const raw = model.trim();
  const normalized = raw.replace(/\s+/g, "-");
  const base = normalized.replace(/^\/+/, "").replace(/^models\//, "");
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    const m = id.trim().replace(/^\/+/, "").replace(/^models\//, "");
    if (!m) return;
    if (seen.has(m)) return;
    seen.add(m);
    out.push(`models/${m}`);
  };

  if (!base) return [normalizeGeminiModelPath("")];

  push(base);

  // Gemini 3 models are still preview for many keys; accept the common non-preview shorthand and try the preview id.
  if (base === "gemini-3-flash") push("gemini-3-flash-preview");
  if (base === "gemini-3-pro") push("gemini-3-pro-preview");

  // If user asked for Gemini 3 but the key doesn't have access, fall back to a generally available fast model.
  if (base.startsWith("gemini-3-")) push("gemini-2.5-flash");

  return out.length ? out : [normalizeGeminiModelPath(model)];
}

async function generateGemini(params: {
  agent: AgentConfig;
  system: string;
  prompt: string;
  signal: AbortSignal;
  settings?: ProviderSettings;
  debug?: DebugCtx;
}): Promise<string> {
  const { agent, system, prompt, signal, settings, debug } = params;

  const apiKey = getGeminiApiKey(agent, settings);
  if (!apiKey) {
    throw new Error(`Missing API key for provider "gemini". Provide gemini.apiKey in Settings or agent.apiKey.`);
  }

  const baseUrl = normalizeGeminiBaseUrl(
    agent.baseUrl || settings?.gemini.baseUrl || "https://generativelanguage.googleapis.com",
  );
  const modelPaths = geminiModelPathsToTry(agent.model || "");
  if (debug) debugLog(debug, "gemini:prepared", { model: agent.model, baseUrl, modelPaths });

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-goog-api-key": apiKey,
    "accept-encoding": "identity",
  };

  const contents = [{ role: "user" as const, parts: [{ text: prompt }] }];
  const sys = system.trim();
  const searchTool =
    agent.webSearchEnabled
      ? {
          tools: [{ google_search: {} }],
        }
      : {};
  const base: Record<string, unknown> = sys
    ? { systemInstruction: { parts: [{ text: sys }] }, contents, ...searchTool }
    : { contents, ...searchTool };

  // Gemini accepts generationConfig.temperature + maxOutputTokens; some proxies may reject these fields.
  const temp = agent.temperature;
  const maxT = agent.maxTokens;

  const variants: Array<Record<string, unknown>> = [];
  const genConfig: Record<string, unknown> = {};
  if (typeof temp === "number") genConfig.temperature = temp;
  if (typeof maxT === "number") genConfig.maxOutputTokens = maxT;
  if (Object.keys(genConfig).length > 0) variants.push({ ...base, generationConfig: genConfig });
  if (typeof temp === "number" && typeof maxT === "number") variants.push({ ...base, generationConfig: { maxOutputTokens: maxT } });
  if (typeof temp === "number" && typeof maxT === "number") variants.push({ ...base, generationConfig: { temperature: temp } });
  variants.push({ ...base });
  // Minimal (drop systemInstruction too)
  variants.push({ contents });

  let lastErr: Error | null = null;
  for (const modelPath of modelPaths) {
    const urls = [`${baseUrl}/v1/${modelPath}:generateContent`, `${baseUrl}/v1beta/${modelPath}:generateContent`];
    for (let u = 0; u < urls.length; u++) {
      const url = urls[u];
      for (let i = 0; i < variants.length; i++) {
        const payload = variants[i];
        if (debug) {
          debugLog(debug, "gemini:attempt", {
            modelPath,
            endpointAttempt: u + 1,
            endpoint: url.includes("/v1beta/") ? "v1beta" : "v1",
            attempt: i + 1,
            keys: Object.keys(payload).sort(),
          });
        }

        try {
          const body = JSON.stringify(payload);
          let res: Response | null = null;
          let text = "";

          for (let attempt429 = 0; attempt429 < 2; attempt429++) {
            res = await fetch(url, { method: "POST", headers, body, signal });
            if (debug) {
              debugLog(debug, "gemini:response", {
                status: res.status,
                contentType: res.headers.get("content-type") || "",
                contentEncoding: res.headers.get("content-encoding") || "",
                requestId: res.headers.get("x-request-id") || "",
              });
            }

            try {
              text = await res.text();
            } catch (e: unknown) {
              if (debug) debugError(debug, "gemini:read_body_exception", e, { status: res.status });
              throw e;
            }

            if (res.status !== 429) break;
            const waitMs = Math.max(60_000, retryAfterMsFromHeaders(res.headers));
            if (debug) debugLog(debug, "gemini:rate_limited", { waitMs });
            await sleepWithSignal(waitMs, signal);
          }

          if (!res) throw new Error("Gemini: missing response");
          if (!res.ok) {
            const msg = extractErrorMessage(text);
            const err = new Error(`Gemini error (${res.status}): ${msg}`);
            lastErr = err;
            if (debug) debugLog(debug, "gemini:error", { status: res.status, msg: msg.slice(0, 1000) });
            if (shouldRetryByMessage(res.status, msg)) continue;
            // If the model isn't available for this API version, try the other endpoint.
            if (res.status === 404 && u < urls.length - 1) continue;
            // If the model isn't available at all, try the next modelPath fallback (e.g. preview id).
            if (res.status === 404) continue;
            throw err;
          }

          const parsed = tryParseJson(text) as GeminiGenerateContentResponse | null;
          if (!parsed) throw new Error(`Gemini: invalid JSON response: ${text.slice(0, 4000)}`);

          const out =
            parsed.candidates?.[0]?.content?.parts
              ?.map((p) => p.text || "")
              .join("") || "";

          if (!out.trim()) {
            const msg = parsed.error?.message ? ` (${parsed.error.message})` : "";
            lastErr = new Error(`Gemini: empty content${msg}`);
            if (debug) debugLog(debug, "gemini:empty_content", { msg: msg.slice(0, 1000) });
            continue;
          }
          if (debug) debugLog(debug, "gemini:ok", { output: out.trim().slice(0, 200) });
          return out.trim();
        } catch (e: unknown) {
          if (debug) debugError(debug, "gemini:attempt_exception", e);
          lastErr = e instanceof Error ? e : new Error(String(e));
          continue;
        }
      }
    }
  }
  throw lastErr || new Error("Gemini: request failed");
}

async function generateOpenAICompatible(params: {
  agent: AgentConfig;
  system: string;
  prompt: string;
  signal: AbortSignal;
  settings?: ProviderSettings;
  debug?: DebugCtx;
}): Promise<string> {
  const { agent, system, prompt, signal, settings, debug } = params;
  const apiKey = getOpenAIApiKey(agent, settings);
  if (agent.provider === "openai" && !apiKey) {
    throw new Error(`Missing API key for provider "openai". Set OPENAI_API_KEY or provide agent.apiKey.`);
  }

  const baseUrl =
    agent.provider === "host_proxy"
      ? normalizeBaseUrl(agent.baseUrl || settings?.host_proxy.baseUrl || "")
      : normalizeBaseUrl(agent.baseUrl || settings?.openai.baseUrl || "https://api.openai.com");

  if (!baseUrl) {
    throw new Error(`host_proxy requires baseUrl (e.g. http://localhost:8000).`);
  }

  const url = `${baseUrl}/v1/chat/completions`;
  if (debug) debugLog(debug, "openai_compat:prepared", { provider: agent.provider, model: agent.model, url });

  const headers: Record<string, string> = {
    "content-type": "application/json",
    // Some proxies incorrectly advertise gzip but return plain JSON, causing undici to throw
    // "incorrect header check" while decoding. Force identity encoding.
    "accept-encoding": "identity",
  };
  // host_proxy may not require auth; only attach header when available.
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  const messages = [
    { role: "system" as const, content: system },
    { role: "user" as const, content: prompt },
  ];

  // Some OpenAI-compatible providers reject temperature/max_tokens, or require
  // max_completion_tokens instead. We try a small set of payload variants.
  const base: Record<string, unknown> = { model: agent.model, messages };
  const effort = (agent.reasoningEffort || "").trim().toLowerCase();
  const includeEffort = Boolean(effort) && effort !== "auto";
  const baseWithEffort: Record<string, unknown> = includeEffort ? { ...base, reasoning_effort: effort } : base;
  const temp = agent.temperature;
  const maxT = agent.maxTokens;

  const variants: Array<Record<string, unknown>> = [];
  const withTemp = typeof temp === "number" ? { ...baseWithEffort, temperature: temp } : baseWithEffort;
  const withMaxTokens = typeof maxT === "number" ? { ...withTemp, max_tokens: maxT } : withTemp;
  variants.push(withMaxTokens);
  // Drop temperature
  variants.push(typeof maxT === "number" ? { ...baseWithEffort, max_tokens: maxT } : { ...baseWithEffort });
  // Swap max_tokens -> max_completion_tokens
  if (typeof maxT === "number") {
    variants.push(
      typeof temp === "number"
        ? { ...baseWithEffort, temperature: temp, max_completion_tokens: maxT }
        : { ...baseWithEffort, max_completion_tokens: maxT },
    );
    variants.push({ ...baseWithEffort, max_completion_tokens: maxT });
  }
  // Minimal
  variants.push({ ...baseWithEffort });

  // If reasoning_effort is rejected by an OpenAI-compatible gateway, fall back to variants without it.
  if (includeEffort) {
    const withTemp2 = typeof temp === "number" ? { ...base, temperature: temp } : base;
    const withMaxTokens2 = typeof maxT === "number" ? { ...withTemp2, max_tokens: maxT } : withTemp2;
    variants.push(withMaxTokens2);
    variants.push(typeof maxT === "number" ? { ...base, max_tokens: maxT } : { ...base });
    if (typeof maxT === "number") {
      variants.push(
        typeof temp === "number"
          ? { ...base, temperature: temp, max_completion_tokens: maxT }
          : { ...base, max_completion_tokens: maxT },
      );
      variants.push({ ...base, max_completion_tokens: maxT });
    }
    variants.push({ ...base });
  }

  let lastErr: Error | null = null;
  for (let i = 0; i < variants.length; i++) {
    const payload = variants[i];
    if (debug) {
      const keys = Object.keys(payload).sort();
      debugLog(debug, "openai_compat:attempt", {
        attempt: i + 1,
        keys,
        hasTemperature: Object.prototype.hasOwnProperty.call(payload, "temperature"),
        hasMaxTokens: Object.prototype.hasOwnProperty.call(payload, "max_tokens"),
        hasMaxCompletionTokens: Object.prototype.hasOwnProperty.call(payload, "max_completion_tokens"),
      });
    }

    try {
      const body = JSON.stringify(payload);
      let res: Response | null = null;
      let text = "";

      for (let attempt429 = 0; attempt429 < 2; attempt429++) {
        res = await fetch(url, { method: "POST", headers, body, signal });
        if (debug) {
          debugLog(debug, "openai_compat:response", {
            status: res.status,
            contentType: res.headers.get("content-type") || "",
            contentEncoding: res.headers.get("content-encoding") || "",
            requestId: res.headers.get("x-request-id") || res.headers.get("x-amzn-requestid") || "",
          });
        }

        try {
          text = await res.text();
        } catch (e: unknown) {
          if (debug) debugError(debug, "openai_compat:read_body_exception", e, { status: res.status });
          throw e;
        }

        if (res.status !== 429) break;
        const waitMs = Math.max(60_000, retryAfterMsFromHeaders(res.headers));
        if (debug) debugLog(debug, "openai_compat:rate_limited", { waitMs });
        await sleepWithSignal(waitMs, signal);
      }

      if (!res) throw new Error("OpenAI-compatible: missing response");
      if (!res.ok) {
        const msg = extractErrorMessage(text);
        const err = new Error(`OpenAI-compatible error (${res.status}): ${msg}`);
        lastErr = err;
        if (debug) debugLog(debug, "openai_compat:error", { status: res.status, msg: msg.slice(0, 1000) });
        if (shouldRetryByMessage(res.status, msg)) continue;
        throw err;
      }

      const parsed = tryParseJson(text) as OpenAIChatCompletionResponse | null;
      if (!parsed) throw new Error(`OpenAI-compatible: invalid JSON response: ${text.slice(0, 4000)}`);
      const content = parsed.choices?.[0]?.message?.content ?? "";
      if (!content.trim()) {
        const msg = parsed.error?.message ? ` (${parsed.error.message})` : "";
        lastErr = new Error(`OpenAI-compatible: empty content${msg}`);
        if (debug) debugLog(debug, "openai_compat:empty_content", { msg: msg.slice(0, 1000) });
        continue;
      }
      if (debug) debugLog(debug, "openai_compat:ok", { output: content.trim().slice(0, 200) });
      return content.trim();
    } catch (e: unknown) {
      if (debug) debugError(debug, "openai_compat:attempt_exception", e);
      throw e;
    }
  }
  throw lastErr || new Error("OpenAI-compatible: request failed");

}

async function generateAnthropic(params: {
  agent: AgentConfig;
  system: string;
  prompt: string;
  signal: AbortSignal;
  settings?: ProviderSettings;
  debug?: DebugCtx;
}): Promise<string> {
  const { agent, system, prompt, signal, settings, debug } = params;
  const apiKey = getAnthropicApiKey(agent, settings);
  if (!apiKey) {
    throw new Error(
      `Missing API key for provider "anthropic". Set ANTHROPIC_API_KEY or provide agent.apiKey.`,
    );
  }

  const baseUrl = normalizeBaseUrl(agent.baseUrl || settings?.anthropic.baseUrl || "https://api.anthropic.com");
  const url = `${baseUrl}/v1/messages`;
  if (debug) debugLog(debug, "anthropic:prepared", { model: agent.model, url });
  const headers = {
    "content-type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    // See note in openai-compatible headers.
    "accept-encoding": "identity",
  };

  const basePayload: Record<string, unknown> = {
    model: agent.model,
    system,
    messages: [{ role: "user", content: prompt }],
  };
  const wsEnabled = Boolean(agent.webSearchEnabled);
  const wsMaxUses = Math.max(1, Math.min(8, Math.trunc(agent.webSearchMaxResults ?? 3)));
  const webSearchTools = wsEnabled
    ? { tools: [{ type: "web_search_20250305", name: "web_search", max_uses: wsMaxUses }] }
    : {};
  const temp = agent.temperature;
  const maxT = agent.maxTokens;
  const maxTokens = typeof maxT === "number" ? maxT : 700;
  const budgetRaw = typeof agent.thinkingBudgetTokens === "number" ? Math.floor(agent.thinkingBudgetTokens) : 0;
  const budgetCap = Math.max(0, maxTokens - 64);
  const budget = Math.min(budgetRaw, budgetCap);
  const thinking: Record<string, unknown> = budget >= 128 ? { thinking: { type: "enabled", budget_tokens: budget } } : {};
  const payload1: Record<string, unknown> = {
    ...basePayload,
    ...webSearchTools,
    max_tokens: maxTokens,
    ...(typeof temp === "number" ? { temperature: temp } : {}),
    ...thinking,
  };
  const payload2: Record<string, unknown> = {
    ...basePayload,
    ...webSearchTools,
    max_tokens: maxTokens,
    ...thinking,
  };
  // Some Anthropic-compatible gateways may reject max_tokens/temperature fields; last resort is minimal.
  const payload3: Record<string, unknown> = { ...basePayload, ...webSearchTools };

  const payload4: Record<string, unknown> = {
    ...basePayload,
    ...webSearchTools,
    max_tokens: maxTokens,
    ...(typeof temp === "number" ? { temperature: temp } : {}),
  };
  const payload5: Record<string, unknown> = {
    ...basePayload,
    ...webSearchTools,
    max_tokens: maxTokens,
  };
  const payload6: Record<string, unknown> = { ...basePayload };

  // Try thinking variants first (if enabled), then fall back to normal payloads.
  const variants = budget >= 128 ? [payload1, payload2, payload4, payload5, payload3, payload6] : [payload4, payload5, payload3, payload6];
  let lastErr: Error | null = null;
  for (let i = 0; i < variants.length; i++) {
    const payload = variants[i];
    if (debug) {
      const keys = Object.keys(payload).sort();
      debugLog(debug, "anthropic:attempt", {
        attempt: i + 1,
        keys,
        hasTemperature: Object.prototype.hasOwnProperty.call(payload, "temperature"),
        hasMaxTokens: Object.prototype.hasOwnProperty.call(payload, "max_tokens"),
      });
    }

    try {
      const body = JSON.stringify(payload);
      let res: Response | null = null;
      let text = "";

      for (let attempt429 = 0; attempt429 < 2; attempt429++) {
        res = await fetch(url, { method: "POST", headers, body, signal });
        if (debug) {
          debugLog(debug, "anthropic:response", {
            status: res.status,
            contentType: res.headers.get("content-type") || "",
            contentEncoding: res.headers.get("content-encoding") || "",
            requestId: res.headers.get("x-request-id") || "",
          });
        }

        try {
          text = await res.text();
        } catch (e: unknown) {
          if (debug) debugError(debug, "anthropic:read_body_exception", e, { status: res.status });
          throw e;
        }

        if (res.status !== 429) break;
        const waitMs = Math.max(60_000, retryAfterMsFromHeaders(res.headers));
        if (debug) debugLog(debug, "anthropic:rate_limited", { waitMs });
        await sleepWithSignal(waitMs, signal);
      }

      if (!res) throw new Error("Anthropic: missing response");
      if (!res.ok) {
        const msg = extractErrorMessage(text);
        const err = new Error(`Anthropic error (${res.status}): ${msg}`);
        lastErr = err;
        if (debug) debugLog(debug, "anthropic:error", { status: res.status, msg: msg.slice(0, 1000) });
        if (shouldRetryByMessage(res.status, msg)) continue;
        throw err;
      }

      const parsed = tryParseJson(text) as AnthropicMessageResponse | null;
      if (!parsed) throw new Error(`Anthropic: invalid JSON response: ${text.slice(0, 4000)}`);

      const out =
        parsed.content
          ?.filter((c) => c.type === "text")
          .map((c) => c.text || "")
          .join("") || "";

      if (!out.trim()) {
        const msg = parsed.error?.message ? ` (${parsed.error.message})` : "";
        lastErr = new Error(`Anthropic: empty content${msg}`);
        if (debug) debugLog(debug, "anthropic:empty_content", { msg: msg.slice(0, 1000) });
        continue;
      }
      if (debug) debugLog(debug, "anthropic:ok", { output: out.trim().slice(0, 200) });
      return out.trim();
    } catch (e: unknown) {
      if (debug) debugError(debug, "anthropic:attempt_exception", e);
      throw e;
    }
  }
  throw lastErr || new Error("Anthropic: request failed");

}
