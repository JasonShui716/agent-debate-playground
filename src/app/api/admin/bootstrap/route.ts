import { z } from "zod";
import { bootstrapAdminPassword, loginAdmin } from "@/lib/admin";
import { getOrCreateSessionId } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z
  .object({
    bootstrapToken: z.string().min(6),
    newPassword: z.string().min(8).max(200),
  })
  .strict();

export async function POST(req: Request) {
  await getOrCreateSessionId();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("Invalid JSON body", { status: 400 });
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) return new Response(parsed.error.message, { status: 400 });

  const r = await bootstrapAdminPassword(parsed.data);
  if (!r.ok) return new Response(r.error, { status: r.status });

  // Auto login after bootstrap.
  const login = await loginAdmin({ password: parsed.data.newPassword });
  if (!login.ok) return Response.json({ ok: true, configured: true, isAdmin: false });
  return new Response(JSON.stringify({ ok: true, configured: true, isAdmin: true }), {
    headers: {
      "content-type": "application/json",
      "set-cookie": login.cookie,
    },
  });
}

