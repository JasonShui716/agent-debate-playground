import path from "node:path";
import { promises as fs } from "node:fs";

export function getDataDir() {
  const fromEnv = process.env.AGENT_DEBATE_DATA_DIR?.trim();
  if (fromEnv) return fromEnv;
  // In Docker runner, CWD is /app. In dev, this resolves under the repo root.
  return path.join(process.cwd(), "data");
}

export async function mkdirp(dir: string) {
  await fs.mkdir(dir, { recursive: true });
}

export async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// Atomic-ish: write to a temp file then rename.
export async function writeJsonFileAtomic(filePath: string, data: unknown) {
  const dir = path.dirname(filePath);
  await mkdirp(dir);
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await fs.rename(tmp, filePath);
}

export async function appendNdjson(filePath: string, obj: unknown) {
  const dir = path.dirname(filePath);
  await mkdirp(dir);
  await fs.appendFile(filePath, `${JSON.stringify(obj)}\n`, "utf8");
}

