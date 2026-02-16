import { nanoid } from "nanoid";

type RunHandle = {
  abortController: AbortController;
  startedAtMs: number;
};

// In-memory registry (dev-friendly). In serverless/multi-instance deployments
// this won't coordinate across instances; good enough for a local playground.
const runs = new Map<string, RunHandle>();

export function createRunHandle(): { runId: string; handle: RunHandle } {
  const runId = nanoid();
  const handle: RunHandle = { abortController: new AbortController(), startedAtMs: Date.now() };
  runs.set(runId, handle);
  return { runId, handle };
}

export function getRunHandle(runId: string): RunHandle | undefined {
  return runs.get(runId);
}

export function cancelRun(runId: string): boolean {
  const handle = runs.get(runId);
  if (!handle) return false;
  handle.abortController.abort();
  return true;
}

export function deleteRun(runId: string) {
  runs.delete(runId);
}

