import { getOrCreateSessionId } from "@/lib/session";
import { cancelRunManaged } from "@/lib/runManager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ runId: string }> },
) {
  const sid = await getOrCreateSessionId();
  const { runId } = await ctx.params;
  const ok = await cancelRunManaged(runId, sid);
  return Response.json({ ok });
}
