import { z } from "zod";
import { getOrCreateSessionId } from "@/lib/session";
import { loadSettings } from "@/lib/settingsStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QuerySchema = z
  .object({
    provider: z.enum(["openai", "anthropic", "gemini", "host_proxy"]),
    baseUrl: z.string().optional(),
    apiKey: z.string().optional(),
  })
  .strict();

function normalizeBaseUrl(baseUrl: string) {
  return baseUrl.trim().replace(/\/+$/, "");
}

function uniqSorted(ids: string[]) {
  return Array.from(new Set(ids.filter((s) => s && s.trim()).map((s) => s.trim()))).sort();
}

function asObj(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== "object") return null;
  if (Array.isArray(v)) return null;
  return v as Record<string, unknown>;
}

function asStr(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function retryAfterMsFromHeaders(h: Headers) {
  const raw = h.get("retry-after");
  if (!raw) return 60_000;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return Math.min(600_000, Math.max(1_000, Math.floor(n * 1000)));
  return 60_000;
}

async function sleep(ms: number) {
  if (ms <= 0) return;
  await new Promise<void>((r) => setTimeout(r, ms));
}

async function listOpenAICompatibleModels(params: { baseUrl: string; apiKey?: string }) {
  const { baseUrl, apiKey } = params;
  const url = `${baseUrl}/v1/models`;
  const headers: Record<string, string> = { "accept-encoding": "identity" };
  if (apiKey?.trim()) headers.authorization = `Bearer ${apiKey.trim()}`;

  let res: Response | null = null;
  let text = "";
  for (let attempt429 = 0; attempt429 < 2; attempt429++) {
    res = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(90_000) });
    text = await res.text();
    if (res.status !== 429) break;
    await sleep(Math.max(60_000, retryAfterMsFromHeaders(res.headers)));
  }
  if (!res) return { ok: false as const, status: 500, error: "Missing response", models: [] as string[] };
  if (!res.ok) return { ok: false as const, status: res.status, error: text.slice(0, 2000), models: [] as string[] };

  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    return { ok: false as const, status: 200, error: `Invalid JSON: ${text.slice(0, 2000)}`, models: [] as string[] };
  }

  const o = asObj(json);
  const arr = Array.isArray(o?.data) ? (o!.data as unknown[]) : [];
  const ids: string[] = arr
    .map((m) => asStr(asObj(m)?.id) || "")
    .filter(Boolean);
  return { ok: true as const, status: 200, models: uniqSorted(ids) };
}

async function listAnthropicModels(params: { baseUrl: string; apiKey: string }) {
  const { baseUrl, apiKey } = params;
  const url = `${baseUrl}/v1/models`;
  let res: Response | null = null;
  let text = "";
  for (let attempt429 = 0; attempt429 < 2; attempt429++) {
    res = await fetch(url, {
      method: "GET",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "accept-encoding": "identity",
      },
      signal: AbortSignal.timeout(90_000),
    });
    text = await res.text();
    if (res.status !== 429) break;
    await sleep(Math.max(60_000, retryAfterMsFromHeaders(res.headers)));
  }
  if (!res) return { ok: false as const, status: 500, error: "Missing response", models: [] as string[] };
  if (!res.ok) return { ok: false as const, status: res.status, error: text.slice(0, 2000), models: [] as string[] };

  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    return { ok: false as const, status: 200, error: `Invalid JSON: ${text.slice(0, 2000)}`, models: [] as string[] };
  }

  // Best-effort parsing. Anthropic model list schema may vary across gateways.
  const o = asObj(json);
  let arr: unknown[] = [];
  if (Array.isArray(o?.data)) arr = o!.data as unknown[];
  else if (Array.isArray(o?.models)) arr = o!.models as unknown[];
  else if (Array.isArray(json)) arr = json as unknown[];

  const ids: string[] = (Array.isArray(arr) ? arr : [])
    .map((m) => {
      const mo = asObj(m);
      return asStr(mo?.id) || asStr(mo?.name) || "";
    })
    .filter(Boolean);

  return { ok: true as const, status: 200, models: uniqSorted(ids) };
}

function stripGeminiModelPrefix(name: string) {
  const s = name.trim();
  if (s.startsWith("models/")) return s.slice("models/".length);
  return s;
}

function normalizeGeminiBaseUrl(baseUrl: string) {
  const b = normalizeBaseUrl(baseUrl);
  return b.replace(/\/v1beta$/i, "").replace(/\/v1$/i, "");
}

function modelSupportsGenerateContent(modelObj: Record<string, unknown>) {
  const methods = modelObj.supportedGenerationMethods;
  if (!Array.isArray(methods)) return true; // best-effort: keep unknowns
  return methods.some((m) => String(m || "").toLowerCase() === "generatecontent");
}

async function fetchGeminiModelList(params: { url: string; apiKey: string }) {
  const { url, apiKey } = params;
  let res: Response | null = null;
  let text = "";
  for (let attempt429 = 0; attempt429 < 2; attempt429++) {
    res = await fetch(url, {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
        "accept-encoding": "identity",
      },
      signal: AbortSignal.timeout(90_000),
    });
    text = await res.text();
    if (res.status !== 429) break;
    await sleep(Math.max(60_000, retryAfterMsFromHeaders(res.headers)));
  }
  if (!res) return { ok: false as const, status: 500, error: "Missing response", models: [] as string[] };
  if (!res.ok) return { ok: false as const, status: res.status, error: text.slice(0, 2000), models: [] as string[] };

  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    return { ok: false as const, status: 200, error: `Invalid JSON: ${text.slice(0, 2000)}`, models: [] as string[] };
  }

  const o = asObj(json);
  const arr = Array.isArray(o?.models) ? (o!.models as unknown[]) : [];
  const ids: string[] = arr
    .map((m) => {
      const mo = asObj(m);
      if (!mo) return "";
      if (!modelSupportsGenerateContent(mo)) return "";
      return stripGeminiModelPrefix(asStr(mo.name) || asStr(mo.id) || "");
    })
    .filter(Boolean);
  return { ok: true as const, status: 200, models: uniqSorted(ids) };
}

async function getGeminiModel(params: { baseUrl: string; apiKey: string; modelId: string }) {
  const { baseUrl, apiKey, modelId } = params;
  const base = normalizeGeminiBaseUrl(baseUrl);
  const id = modelId.trim().replace(/^models\//, "");
  if (!id) return { ok: false as const, status: 400, error: "Missing modelId" };

  const urls = [`${base}/v1/models/${id}`, `${base}/v1beta/models/${id}`];
  for (const url of urls) {
    let res: Response | null = null;
    let text = "";
    for (let attempt429 = 0; attempt429 < 2; attempt429++) {
      res = await fetch(url, {
        method: "GET",
        headers: {
          "x-goog-api-key": apiKey,
          "accept-encoding": "identity",
        },
        signal: AbortSignal.timeout(20_000),
      });
      text = await res.text();
      if (res.status !== 429) break;
      await sleep(Math.max(60_000, retryAfterMsFromHeaders(res.headers)));
    }
    if (!res) continue;
    if (!res.ok) {
      // Try the other API version on 404; otherwise treat as non-fatal and stop probing.
      if (res.status === 404) continue;
      return { ok: false as const, status: res.status, error: text.slice(0, 2000) };
    }
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      return { ok: false as const, status: 200, error: `Invalid JSON: ${text.slice(0, 2000)}` };
    }
    const o = asObj(json);
    if (!o) return { ok: false as const, status: 200, error: `Invalid JSON: ${text.slice(0, 2000)}` };
    if (!modelSupportsGenerateContent(o)) {
      return { ok: false as const, status: 200, error: "Model does not support generateContent" };
    }
    return { ok: true as const, status: 200 };
  }

  return { ok: false as const, status: 404, error: "Not found" };
}

async function listGeminiModels(params: { baseUrl: string; apiKey: string }) {
  const { baseUrl, apiKey } = params;
  const base = normalizeGeminiBaseUrl(baseUrl);

  // Prefer v1; fall back to v1beta.
  const v1 = await fetchGeminiModelList({ url: `${base}/v1/models`, apiKey });
  if (v1.ok) {
    const extra: string[] = [];
    const want = ["gemini-3-flash-preview", "gemini-3-pro-preview", "gemini-3-pro-image-preview"];
    for (const id of want) {
      if (v1.models.includes(id)) continue;
      const g = await getGeminiModel({ baseUrl: base, apiKey, modelId: id });
      if (g.ok) extra.push(id);
    }
    return { ...v1, models: uniqSorted([...v1.models, ...extra]) };
  }
  const v1b = await fetchGeminiModelList({ url: `${base}/v1beta/models`, apiKey });
  if (v1b.ok) {
    const extra: string[] = [];
    const want = ["gemini-3-flash-preview", "gemini-3-pro-preview", "gemini-3-pro-image-preview"];
    for (const id of want) {
      if (v1b.models.includes(id)) continue;
      const g = await getGeminiModel({ baseUrl: base, apiKey, modelId: id });
      if (g.ok) extra.push(id);
    }
    return { ...v1b, models: uniqSorted([...v1b.models, ...extra]) };
  }

  // Return the more informative error if any.
  return v1.status >= 400 && v1.status !== 404 ? v1 : v1b;
}

export async function POST(req: Request) {
  const sid = await getOrCreateSessionId();
  const settings = await loadSettings(sid);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }
  const parsed = QuerySchema.safeParse(body);
  if (!parsed.success) return new Response(parsed.error.message, { status: 400 });

  const provider = parsed.data.provider;

  if (provider === "openai") {
    const baseUrl = normalizeBaseUrl(parsed.data.baseUrl || settings.openai.baseUrl || "https://api.openai.com");
    const apiKey = parsed.data.apiKey || settings.openai.apiKey || "";
    const r = await listOpenAICompatibleModels({ baseUrl, apiKey });
    return Response.json({ provider, baseUrl, ...r });
  }

  if (provider === "host_proxy") {
    const baseUrl = normalizeBaseUrl(parsed.data.baseUrl || settings.host_proxy.baseUrl || "");
    const apiKey = parsed.data.apiKey || settings.host_proxy.apiKey || settings.openai.apiKey || "";
    if (!baseUrl) return Response.json({ provider, baseUrl, ok: false, status: 400, error: "Missing host_proxy baseUrl", models: [] }, { status: 400 });
    const r = await listOpenAICompatibleModels({ baseUrl, apiKey });
    return Response.json({ provider, baseUrl, ...r });
  }

  if (provider === "gemini") {
    const baseUrl = normalizeBaseUrl(
      parsed.data.baseUrl || settings.gemini.baseUrl || "https://generativelanguage.googleapis.com",
    );
    const apiKey = parsed.data.apiKey || settings.gemini.apiKey || "";
    if (!apiKey.trim()) {
      return Response.json({ provider, baseUrl, ok: false, status: 400, error: "Missing Gemini API key", models: [] }, { status: 400 });
    }
    const r = await listGeminiModels({ baseUrl, apiKey });
    return Response.json({ provider, baseUrl, ...r });
  }

  // anthropic
  const baseUrl = normalizeBaseUrl(parsed.data.baseUrl || settings.anthropic.baseUrl || "https://api.anthropic.com");
  const apiKey = parsed.data.apiKey || settings.anthropic.apiKey || "";
  if (!apiKey.trim()) {
    return Response.json({ provider, baseUrl, ok: false, status: 400, error: "Missing Anthropic API key", models: [] }, { status: 400 });
  }
  const r = await listAnthropicModels({ baseUrl, apiKey });
  return Response.json({ provider, baseUrl, ...r });
}
