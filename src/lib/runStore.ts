import path from "node:path";
import { getDataDir, readJsonFile, writeJsonFileAtomic } from "@/lib/data";
import type { AgentConfig, DebateTurn } from "@/lib/types";
import { promises as fs } from "node:fs";

export type RunStatus = "queued" | "running" | "paused" | "completed" | "aborted" | "error";

export type RunMeta = {
  runId: string;
  sessionId: string;
  createdAtMs: number;
  startedAtMs?: number;
  pausedAtMs?: number;
  endedAtMs?: number;
  topic: string;
  rounds: number;
  maxTranscriptChars: number;
  agents: Array<
    Pick<
      AgentConfig,
      | "id"
      | "name"
      | "provider"
      | "model"
      | "baseUrl"
      | "systemPrompt"
      | "temperature"
      | "maxTokens"
      | "reasoningEffort"
      | "thinkingBudgetTokens"
      | "webSearchEnabled"
      | "webSearchMaxResults"
      | "webSearchQueryHint"
    >
  >;
  cursor: number; // next agent turn index (0..totalTurns)
  status: RunStatus;
  error?: string;
};

function runDir(runId: string) {
  return path.join(getDataDir(), "runs", runId);
}

function metaPath(runId: string) {
  return path.join(runDir(runId), "meta.json");
}

function transcriptPath(runId: string) {
  return path.join(runDir(runId), "transcript.json");
}

export async function saveRunMeta(meta: RunMeta) {
  await writeJsonFileAtomic(metaPath(meta.runId), meta);
}

export async function loadRunMeta(runId: string): Promise<RunMeta | null> {
  const meta = await readJsonFile<unknown>(metaPath(runId), null);
  const o = meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : null;
  if (!o) return null;
  if (typeof o.cursor !== "number") o.cursor = 0;
  return o as unknown as RunMeta;
}

export async function saveTranscript(runId: string, turns: DebateTurn[]) {
  await writeJsonFileAtomic(transcriptPath(runId), turns);
}

export async function loadTranscript(runId: string): Promise<DebateTurn[]> {
  return readJsonFile<DebateTurn[]>(transcriptPath(runId), []);
}

export async function deleteRunData(runId: string) {
  await fs.rm(runDir(runId), { recursive: true, force: true });
}
