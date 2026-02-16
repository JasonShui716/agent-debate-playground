import { z } from "zod";
import { getOrCreateSessionId } from "@/lib/session";
import { appendHumanMessageManaged, appendHumanMessageManagedAny } from "@/lib/runManager";
import { isAdmin } from "@/lib/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({ content: z.string().min(1).max(20000) }).strict();

export async function POST(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const sid = await getOrCreateSessionId();
  const { runId } = await ctx.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) return new Response(parsed.error.message, { status: 400 });

  const ok = (await isAdmin())
    ? await appendHumanMessageManagedAny(runId, parsed.data.content)
    : await appendHumanMessageManaged(runId, sid, parsed.data.content);
  return Response.json({ ok });
}
