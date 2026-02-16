import { nanoid } from "nanoid";
import { cookies } from "next/headers";

const SID_COOKIE = "agent_debate_sid";

export async function getOrCreateSessionId() {
  const jar = await cookies();
  const existing = jar.get(SID_COOKIE)?.value?.trim();
  if (existing) return existing;

  // 21 chars, url-safe. Good enough as an anonymous per-browser session id.
  const sid = nanoid();
  jar.set(SID_COOKIE, sid, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  });
  return sid;
}
