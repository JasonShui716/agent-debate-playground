import { getAdminStatus } from "@/lib/admin";
import { getOrCreateSessionId } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  // Ensure session exists even for status checks.
  await getOrCreateSessionId();
  const s = await getAdminStatus();
  return Response.json(s);
}

