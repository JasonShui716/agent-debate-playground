import { logoutAdmin } from "@/lib/admin";
import { getOrCreateSessionId } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  await getOrCreateSessionId();
  const r = await logoutAdmin();
  return new Response(JSON.stringify({ ok: true }), {
    headers: {
      "content-type": "application/json",
      "set-cookie": r.cookie,
    },
  });
}

