import { z } from "zod";
import { getOrCreateSessionId } from "@/lib/session";
import { createShare } from "@/lib/shareStore";
import { isAdmin } from "@/lib/admin";
import { createShareAny } from "@/lib/shareStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({ runId: z.string().min(1) }).strict();

export async function POST(req: Request) {
  const sid = await getOrCreateSessionId();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) return new Response(parsed.error.message, { status: 400 });

  const rec = (await isAdmin())
    ? await createShareAny({ runId: parsed.data.runId })
    : await createShare({ runId: parsed.data.runId, sessionId: sid });
  if (!rec) return new Response("Not found", { status: 404 });
  return Response.json({ ok: true, shareId: rec.shareId, path: `/share/${rec.shareId}` });
}
