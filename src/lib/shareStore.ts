import path from "node:path";
import { nanoid } from "nanoid";
import { getDataDir, readJsonFile, writeJsonFileAtomic } from "@/lib/data";
import { loadRunMeta } from "@/lib/runStore";

export type ShareRecord = {
  shareId: string;
  runId: string;
  createdAtMs: number;
};

function sharePath(shareId: string) {
  return path.join(getDataDir(), "shares", `${shareId}.json`);
}

export async function createShare(params: { runId: string; sessionId: string }) {
  const { runId, sessionId } = params;
  const meta = await loadRunMeta(runId);
  if (!meta || meta.sessionId !== sessionId) return null;

  const shareId = nanoid();
  const rec: ShareRecord = { shareId, runId, createdAtMs: Date.now() };
  await writeJsonFileAtomic(sharePath(shareId), rec);
  return rec;
}

export async function createShareAny(params: { runId: string }) {
  const { runId } = params;
  const meta = await loadRunMeta(runId);
  if (!meta) return null;
  const shareId = nanoid();
  const rec: ShareRecord = { shareId, runId, createdAtMs: Date.now() };
  await writeJsonFileAtomic(sharePath(shareId), rec);
  return rec;
}

export async function loadShare(shareId: string): Promise<ShareRecord | null> {
  return readJsonFile<ShareRecord | null>(sharePath(shareId), null);
}
