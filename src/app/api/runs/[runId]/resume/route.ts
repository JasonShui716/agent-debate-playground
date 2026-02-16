import { getOrCreateSessionId } from "@/lib/session";
import { resumeRunManaged, resumeRunManagedAny } from "@/lib/runManager";
import { isAdmin } from "@/lib/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const sid = await getOrCreateSessionId();
  const { runId } = await ctx.params;
  const ok = (await isAdmin()) ? await resumeRunManagedAny(runId) : await resumeRunManaged(runId, sid);
  return Response.json({ ok });
}
