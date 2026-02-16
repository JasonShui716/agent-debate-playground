import { cookies } from "next/headers";
import { promises as fs } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getDataDir, mkdirp, readJsonFile, writeJsonFileAtomic } from "@/lib/data";

type AdminConfig = {
  algo: "scrypt";
  saltB64: string;
  hashB64: string;
  createdAtMs: number;
};

type BootstrapToken = {
  token: string;
  createdAtMs: number;
};

const ADMIN_COOKIE = "agent_debate_admin";

function adminConfigPath() {
  return path.join(getDataDir(), "admin", "admin.json");
}

function bootstrapPath() {
  return path.join(getDataDir(), "admin", "bootstrap.json");
}

function hmacKeyPath() {
  return path.join(getDataDir(), "admin", "hmac.key");
}

function b64url(buf: Buffer) {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function b64urlToBuf(s: string) {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return Buffer.from(b64, "base64");
}

async function loadAdminConfig(): Promise<AdminConfig | null> {
  return readJsonFile<AdminConfig | null>(adminConfigPath(), null);
}

async function ensureHmacKey(): Promise<Buffer> {
  const p = hmacKeyPath();
  try {
    return await fs.readFile(p);
  } catch {
    await mkdirp(path.dirname(p));
    const key = crypto.randomBytes(32);
    await fs.writeFile(p, key, { mode: 0o600 });
    return key;
  }
}

async function ensureBootstrapToken(): Promise<BootstrapToken> {
  const existing = await readJsonFile<BootstrapToken | null>(bootstrapPath(), null);
  if (existing?.token) {
    // Allow a clean recovery if someone waits too long before bootstrapping.
    const ageMs = Date.now() - (existing.createdAtMs || 0);
    if (ageMs <= 60 * 60 * 1000) return existing;
  }

  const rec: BootstrapToken = { token: b64url(crypto.randomBytes(16)), createdAtMs: Date.now() };
  await writeJsonFileAtomic(bootstrapPath(), rec);
  // IMPORTANT: We do not return this token to the client. It is printed to server logs only.
  console.log(`[agent_debate] Admin bootstrap token (one-time, 1h): ${rec.token}`);
  console.log(`[agent_debate] Use it once at /api/admin/bootstrap to set the admin password, then it will be removed.`);
  return rec;
}

function setCookieHeader(name: string, value: string, attrs: Record<string, string | number | boolean | undefined>) {
  const parts = [`${name}=${value}`];
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (v === true) parts.push(k);
    else parts.push(`${k}=${v}`);
  }
  return parts.join("; ");
}

export async function getAdminStatus() {
  const cfg = await loadAdminConfig();
  const configured = Boolean(cfg?.hashB64 && cfg?.saltB64);
  if (!configured) await ensureBootstrapToken();
  const adminAuthed = await isAdmin();
  return { configured, isAdmin: adminAuthed };
}

export async function bootstrapAdminPassword(params: { bootstrapToken: string; newPassword: string }) {
  const { bootstrapToken, newPassword } = params;
  const cfg = await loadAdminConfig();
  if (cfg) return { ok: false as const, status: 409, error: "Admin password already configured" };

  const boot = await readJsonFile<BootstrapToken | null>(bootstrapPath(), null);
  if (!boot?.token) return { ok: false as const, status: 403, error: "Bootstrap token not found" };
  const ageMs = Date.now() - (boot.createdAtMs || 0);
  if (ageMs > 60 * 60 * 1000) return { ok: false as const, status: 403, error: "Bootstrap token expired (1h)" };
  if (boot.token !== bootstrapToken.trim()) return { ok: false as const, status: 403, error: "Invalid bootstrap token" };

  const salt = crypto.randomBytes(16);
  const hash = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(newPassword, salt, 32, { N: 16384, r: 8, p: 1 }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived as Buffer);
    });
  });
  const rec: AdminConfig = {
    algo: "scrypt",
    saltB64: salt.toString("base64"),
    hashB64: hash.toString("base64"),
    createdAtMs: Date.now(),
  };
  await writeJsonFileAtomic(adminConfigPath(), rec);
  // Remove bootstrap token after successful setup.
  try {
    await fs.unlink(bootstrapPath());
  } catch {
    // ignore
  }

  return { ok: true as const };
}

export async function loginAdmin(params: { password: string }) {
  const { password } = params;
  const cfg = await loadAdminConfig();
  if (!cfg) return { ok: false as const, status: 409, error: "Admin password not configured" };

  const salt = Buffer.from(cfg.saltB64, "base64");
  const expected = Buffer.from(cfg.hashB64, "base64");
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, expected.length, { N: 16384, r: 8, p: 1 }, (err, out) => {
      if (err) reject(err);
      else resolve(out as Buffer);
    });
  });
  const ok = crypto.timingSafeEqual(derived, expected);
  if (!ok) return { ok: false as const, status: 403, error: "Invalid password" };

  const key = await ensureHmacKey();
  const now = Date.now();
  const exp = now + 7 * 24 * 60 * 60 * 1000;
  const payload = JSON.stringify({ iat: now, exp });
  const payloadB64 = b64url(Buffer.from(payload, "utf8"));
  const sig = crypto.createHmac("sha256", key).update(payloadB64).digest();
  const token = `${payloadB64}.${b64url(sig)}`;

  const cookie = setCookieHeader(ADMIN_COOKIE, token, {
    Path: "/",
    "Max-Age": 7 * 24 * 60 * 60,
    HttpOnly: true,
    Secure: true,
    SameSite: "Lax",
  });
  return { ok: true as const, cookie };
}

export async function logoutAdmin() {
  const cookie = setCookieHeader(ADMIN_COOKIE, "", {
    Path: "/",
    "Max-Age": 0,
    HttpOnly: true,
    Secure: true,
    SameSite: "Lax",
  });
  return { ok: true as const, cookie };
}

export async function isAdmin(): Promise<boolean> {
  const c = await cookies();
  const token = c.get(ADMIN_COOKIE)?.value || "";
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  let payloadRaw = "";
  try {
    payloadRaw = b64urlToBuf(payloadB64).toString("utf8");
  } catch {
    return false;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(payloadRaw) as unknown;
  } catch {
    return false;
  }
  const o = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
  const exp = typeof o?.exp === "number" ? o.exp : 0;
  if (!exp || exp < Date.now()) return false;

  const key = await ensureHmacKey();
  const expected = crypto.createHmac("sha256", key).update(payloadB64).digest();
  const got = (() => {
    try {
      return b64urlToBuf(sigB64);
    } catch {
      return null;
    }
  })();
  if (!got || got.length !== expected.length) return false;
  return crypto.timingSafeEqual(got, expected);
}
