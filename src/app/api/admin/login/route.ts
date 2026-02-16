import { z } from "zod";
import { loginAdmin } from "@/lib/admin";
import { getOrCreateSessionId } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({ password: z.string().min(1).max(200) }).strict();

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

  const r = await loginAdmin({ password: parsed.data.password });
  if (!r.ok) return new Response(r.error, { status: r.status });
  return new Response(JSON.stringify({ ok: true }), {
    headers: {
      "content-type": "application/json",
      "set-cookie": r.cookie,
    },
  });
}

