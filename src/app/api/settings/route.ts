import { z } from "zod";
import { getOrCreateSessionId } from "@/lib/session";
import { loadSettings, publicSettings, saveSettings, type ProviderSettings } from "@/lib/settingsStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SettingsSchema = z
  .object({
    openai: z
      .object({
        baseUrl: z.string().optional(),
        apiKey: z.string().optional(),
      })
      .optional(),
    anthropic: z
      .object({
        baseUrl: z.string().optional(),
        apiKey: z.string().optional(),
      })
      .optional(),
    gemini: z
      .object({
        baseUrl: z.string().optional(),
        apiKey: z.string().optional(),
      })
      .optional(),
    host_proxy: z
      .object({
        baseUrl: z.string().optional(),
        apiKey: z.string().optional(),
      })
      .optional(),
  })
  .strict();

export async function GET() {
  const sid = await getOrCreateSessionId();
  const settings = await loadSettings(sid);
  return Response.json(publicSettings(settings));
}

export async function POST(req: Request) {
  const sid = await getOrCreateSessionId();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }

  const parsed = SettingsSchema.safeParse(body);
  if (!parsed.success) return new Response(parsed.error.message, { status: 400 });

  const cur = await loadSettings(sid);
  const next: ProviderSettings = {
    openai: {
      baseUrl: parsed.data.openai?.baseUrl ?? cur.openai.baseUrl,
      apiKey: parsed.data.openai?.apiKey !== undefined ? parsed.data.openai.apiKey : cur.openai.apiKey,
    },
    anthropic: {
      baseUrl: parsed.data.anthropic?.baseUrl ?? cur.anthropic.baseUrl,
      apiKey:
        parsed.data.anthropic?.apiKey !== undefined ? parsed.data.anthropic.apiKey : cur.anthropic.apiKey,
    },
    gemini: {
      baseUrl: parsed.data.gemini?.baseUrl ?? cur.gemini.baseUrl,
      apiKey: parsed.data.gemini?.apiKey !== undefined ? parsed.data.gemini.apiKey : cur.gemini.apiKey,
    },
    host_proxy: {
      baseUrl: parsed.data.host_proxy?.baseUrl ?? cur.host_proxy.baseUrl,
      apiKey:
        parsed.data.host_proxy?.apiKey !== undefined ? parsed.data.host_proxy.apiKey : cur.host_proxy.apiKey,
    },
  };

  await saveSettings(sid, next);
  return Response.json(publicSettings(next));
}
