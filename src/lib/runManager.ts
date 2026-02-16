import { nanoid } from "nanoid";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AgentConfig, DebateTurn } from "@/lib/types";
import { buildDebateSystem, buildDebateUserPrompt } from "@/lib/debatePrompt";
import { generateText } from "@/lib/llm";
import { loadSettings } from "@/lib/settingsStore";
import type { ProviderSettings } from "@/lib/settingsStore";
import { loadRunMeta, loadTranscript, saveRunMeta, saveTranscript, type RunMeta, type RunStatus } from "@/lib/runStore";
import { getDataDir } from "@/lib/data";

type RunEvent =
  | { event: "run_id"; data: { runId: string } }
  | { event: "turn_start"; data: { runId: string; round: number; turnIndex: number; totalTurns: number; agentId: string; agentName: string; provider: string; model: string } }
  | { event: "turn_message"; data: { runId: string; round: number; turnIndex: number; agentId: string; agentName: string; content: string; role?: DebateTurn["role"] } }
  | { event: "run_status"; data: { runId: string; status: RunStatus; cursor: number } }
  | { event: "run_end"; data: { runId: string; status: RunStatus; error?: string } }
  | { event: "ping"; data: { t: number } }
  | { event: "snapshot"; data: { runId: string; status: RunStatus; topic: string; rounds: number; turns: DebateTurn[]; error?: string } };

type Subscriber = (evt: RunEvent) => void;

type RunState = {
  meta: RunMeta;
  settings: ProviderSettings;
  abortController: AbortController;
  turns: DebateTurn[];
  status: RunStatus;
  error?: string;
  subscribers: Set<Subscriber>;
  pingTimer?: ReturnType<typeof setInterval>;
  started: boolean;
  pauseRequested: boolean;
  resumeWaiter?: { promise: Promise<void>; resolve: () => void };
  deleted: boolean;
};

const runs = new Map<string, RunState>();

async function restoreRunStateIfMissing(runId: string): Promise<RunState | null> {
  const existing = runs.get(runId);
  if (existing) return existing;

  const meta = await loadRunMeta(runId);
  if (!meta) return null;
  if (meta.status === "completed" || meta.status === "aborted" || meta.status === "error") return null;

  // After a server restart, "running/queued" runs are no longer executing. Treat them as paused so the
  // user can explicitly resume.
  if (meta.status === "running" || meta.status === "queued") {
    meta.status = "paused";
    meta.pausedAtMs = Date.now();
    await saveRunMeta(meta);
  }

  const settings = await loadSettings(meta.sessionId);
  const turns = await loadTranscript(runId);
  const state: RunState = {
    meta,
    settings,
    abortController: new AbortController(),
    turns,
    status: meta.status,
    error: meta.error,
    subscribers: new Set(),
    started: false,
    pauseRequested: false,
    deleted: false,
  };
  runs.set(runId, state);
  return state;
}

function broadcast(state: RunState, evt: RunEvent) {
  for (const sub of state.subscribers) sub(evt);
}

function agentPublic(a: AgentConfig) {
  // Never persist per-agent apiKey (front-end keys are stored in session settings).
  const {
    id,
    name,
    provider,
    model,
    baseUrl,
    systemPrompt,
    temperature,
    maxTokens,
    reasoningEffort,
    thinkingBudgetTokens,
    webSearchEnabled,
    webSearchMaxResults,
    webSearchQueryHint,
  } = a;
  return {
    id,
    name,
    provider,
    model,
    baseUrl,
    systemPrompt,
    temperature,
    maxTokens,
    reasoningEffort,
    thinkingBudgetTokens,
    webSearchEnabled,
    webSearchMaxResults,
    webSearchQueryHint,
  };
}

export async function createAndStartRun(params: {
  sessionId: string;
  topic: string;
  rounds: number;
  agents: AgentConfig[];
  maxTranscriptChars: number;
}) {
  const { sessionId, topic, rounds, agents, maxTranscriptChars } = params;
  const runId = nanoid();
  const settings = await loadSettings(sessionId);

  const meta: RunMeta = {
    runId,
    sessionId,
    createdAtMs: Date.now(),
    topic,
    rounds,
    maxTranscriptChars,
    agents: agents.map(agentPublic),
    cursor: 0,
    status: "queued",
  };
  await saveRunMeta(meta);
  await saveTranscript(runId, []);

  const state: RunState = {
    meta,
    settings,
    abortController: new AbortController(),
    turns: [],
    status: "queued",
    subscribers: new Set(),
    started: false,
    pauseRequested: false,
    deleted: false,
  };
  runs.set(runId, state);

  // Start asynchronously, not tied to any request lifecycle.
  queueMicrotask(() => {
    void runDebate(state).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      void finishRun(state, "error", msg);
    });
  });

  return { runId };
}

async function getRunSnapshotInternal(runId: string, sessionId: string, publicRead: boolean) {
  const state = runs.get(runId);
  if (state) {
    if (!publicRead && state.meta.sessionId !== sessionId) return null;
    return {
      meta: state.meta,
      status: state.status,
      turns: state.turns,
      error: state.error,
    };
  }

  const meta = await loadRunMeta(runId);
  if (!meta) return null;
  if (!publicRead && meta.sessionId !== sessionId) return null;
  const turns = await loadTranscript(runId);
  return { meta, status: meta.status, turns, error: meta.error };
}

export async function getRunSnapshot(runId: string, sessionId: string) {
  return getRunSnapshotInternal(runId, sessionId, false);
}

export async function getRunSnapshotPublic(runId: string) {
  return getRunSnapshotInternal(runId, "", true);
}

export async function cancelRunManaged(runId: string, sessionId: string) {
  const state = runs.get(runId);
  if (!state || state.meta.sessionId !== sessionId) return false;
  state.abortController.abort();
  return true;
}

export async function forceDeleteRunManaged(runId: string, sessionId: string) {
  const state = runs.get(runId);
  if (!state || state.meta.sessionId !== sessionId) return false;
  state.deleted = true;
  try {
    state.abortController.abort();
  } catch {
    // ignore
  }
  if (state.pingTimer) clearInterval(state.pingTimer);
  // Tell any live viewers this run is ending because it was deleted.
  try {
    broadcast(state, { event: "run_end", data: { runId, status: "aborted", error: "deleted" } });
  } catch {
    // ignore
  }
  state.subscribers.clear();
  runs.delete(runId);
  return true;
}

export async function forceDeleteRunManagedAny(runId: string) {
  const state = runs.get(runId);
  if (!state) return false;
  state.deleted = true;
  try {
    state.abortController.abort();
  } catch {
    // ignore
  }
  if (state.pingTimer) clearInterval(state.pingTimer);
  try {
    broadcast(state, { event: "run_end", data: { runId, status: "aborted", error: "deleted" } });
  } catch {
    // ignore
  }
  state.subscribers.clear();
  runs.delete(runId);
  return true;
}

export async function pauseRunManaged(runId: string, sessionId: string) {
  const state = (await restoreRunStateIfMissing(runId)) || null;
  if (!state || state.meta.sessionId !== sessionId) return false;
  if (state.deleted) return false;
  if (state.status === "paused") return true;
  state.pauseRequested = true;
  return true;
}

export async function pauseRunManagedAny(runId: string) {
  const state = (await restoreRunStateIfMissing(runId)) || null;
  if (!state) return false;
  if (state.deleted) return false;
  if (state.status === "paused") return true;
  state.pauseRequested = true;
  return true;
}

export async function resumeRunManaged(runId: string, sessionId: string) {
  const state = (await restoreRunStateIfMissing(runId)) || null;
  if (!state || state.meta.sessionId !== sessionId) return false;
  if (state.deleted) return false;
  if (state.status !== "paused") return false;

  state.pauseRequested = false;
  // If the run loop is currently waiting (paused between turns), continue it.
  state.resumeWaiter?.resolve();
  state.resumeWaiter = undefined;

  // Ensure status is consistent so future pause requests work.
  state.status = "running";
  state.meta.status = "running";
  state.meta.pausedAtMs = undefined;
  await saveRunMeta(state.meta);
  broadcast(state, { event: "run_status", data: { runId, status: "running", cursor: state.meta.cursor } });

  // If the server restarted and there's no live loop, restart it from cursor.
  if (!state.started) {
    queueMicrotask(() => {
      void runDebate(state).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        void finishRun(state, "error", msg);
      });
    });
  }
  return true;
}

export async function resumeRunManagedAny(runId: string) {
  const state = (await restoreRunStateIfMissing(runId)) || null;
  if (!state) return false;
  if (state.deleted) return false;
  if (state.status !== "paused") return false;
  state.pauseRequested = false;
  state.resumeWaiter?.resolve();
  state.resumeWaiter = undefined;

  state.status = "running";
  state.meta.status = "running";
  state.meta.pausedAtMs = undefined;
  await saveRunMeta(state.meta);
  broadcast(state, { event: "run_status", data: { runId, status: "running", cursor: state.meta.cursor } });

  if (!state.started) {
    queueMicrotask(() => {
      void runDebate(state).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        void finishRun(state, "error", msg);
      });
    });
  }
  return true;
}

export async function appendHumanMessageManaged(runId: string, sessionId: string, content: string) {
  const state = runs.get(runId);
  if (!state || state.meta.sessionId !== sessionId) return false;
  if (state.deleted) return false;
  if (state.status !== "paused") return false;
  const trimmed = content.trim();
  if (!trimmed) return false;

  const agents = state.meta.agents as unknown as AgentConfig[];
  const round = Math.floor(state.meta.cursor / Math.max(agents.length, 1)) + 1;
  const turn: DebateTurn = {
    round,
    agentId: "human",
    agentName: "Human",
    content: trimmed,
    role: "human",
    createdAtMs: Date.now(),
  };
  state.turns.push(turn);
  await saveTranscript(state.meta.runId, state.turns);
  broadcast(state, {
    event: "turn_message",
    data: { runId: state.meta.runId, round: turn.round, turnIndex: state.meta.cursor, agentId: "human", agentName: "Human", content: turn.content, role: "human" },
  });
  return true;
}

export async function appendHumanMessageManagedAny(runId: string, content: string) {
  const state = runs.get(runId);
  if (!state) return false;
  if (state.deleted) return false;
  if (state.status !== "paused") return false;
  const trimmed = content.trim();
  if (!trimmed) return false;

  const agents = state.meta.agents as unknown as AgentConfig[];
  const round = Math.floor(state.meta.cursor / Math.max(agents.length, 1)) + 1;
  const turn: DebateTurn = {
    round,
    agentId: "human",
    agentName: "Human",
    content: trimmed,
    role: "human",
    createdAtMs: Date.now(),
  };
  state.turns.push(turn);
  await saveTranscript(state.meta.runId, state.turns);
  broadcast(state, {
    event: "turn_message",
    data: { runId: state.meta.runId, round: turn.round, turnIndex: state.meta.cursor, agentId: "human", agentName: "Human", content: turn.content, role: "human" },
  });
  return true;
}

export async function listRunsForSession(sessionId: string) {
  // Cheap implementation: scan meta.json files.
  // If this becomes large, add a per-session index.
  const root = path.join(getDataDir(), "runs");
  let entries: string[] = [];
  try {
    entries = await fs.readdir(root);
  } catch {
    return [];
  }
  const out: RunMeta[] = [];
  for (const runId of entries) {
    const meta = await loadRunMeta(runId);
    if (meta && meta.sessionId === sessionId) out.push(meta);
  }
  out.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  return out;
}

function subscribeToRunInternal(runId: string, sessionId: string, publicRead: boolean, sub: Subscriber) {
  const state = runs.get(runId);
  if (!state) return { ok: false as const, unsubscribe: () => {} };
  if (!publicRead && state.meta.sessionId !== sessionId) return { ok: false as const, unsubscribe: () => {} };

  state.subscribers.add(sub);
  return {
    ok: true as const,
    unsubscribe: () => {
      state.subscribers.delete(sub);
    },
  };
}

export function subscribeToRun(runId: string, sessionId: string, sub: Subscriber) {
  return subscribeToRunInternal(runId, sessionId, false, sub);
}

export function subscribeToRunPublic(runId: string, sub: Subscriber) {
  return subscribeToRunInternal(runId, "", true, sub);
}

export async function broadcastAppendedTurn(runId: string, sessionId: string, turn: DebateTurn) {
  const state = runs.get(runId);
  if (!state) return false;
  if (state.meta.sessionId !== sessionId) return false;
  if (state.deleted) return false;

  // Avoid double-append when multiple callers try to update the same in-memory run.
  const last = state.turns[state.turns.length - 1];
  if (!last || last.createdAtMs !== turn.createdAtMs || last.content !== turn.content) {
    state.turns.push(turn);
  }

  broadcast(state, {
    event: "turn_message",
    data: {
      runId,
      round: turn.round,
      // UI doesn't rely on this for ordering; provide a stable-ish number anyway.
      turnIndex: state.meta.cursor,
      agentId: turn.agentId,
      agentName: turn.agentName,
      content: turn.content,
      role: turn.role,
    },
  });
  return true;
}

export async function listAllRuns() {
  const root = path.join(getDataDir(), "runs");
  let entries: string[] = [];
  try {
    entries = await fs.readdir(root);
  } catch {
    return [];
  }
  const out: RunMeta[] = [];
  for (const runId of entries) {
    const meta = await loadRunMeta(runId);
    if (meta) out.push(meta);
  }
  out.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  return out;
}

async function finishRun(state: RunState, status: RunStatus, error?: string) {
  if (state.deleted) return;
  state.status = status;
  state.error = error;
  state.meta.status = status;
  state.meta.error = error;
  state.meta.endedAtMs = Date.now();
  await saveRunMeta(state.meta);
  broadcast(state, { event: "run_end", data: { runId: state.meta.runId, status, error } });
  if (state.pingTimer) clearInterval(state.pingTimer);
  // Once ended, rely on persisted meta/transcript for future reloads.
  // Keeping ended runs in memory causes stale reads after force-delete and leaks memory over time.
  state.subscribers.clear();
  runs.delete(state.meta.runId);
}

async function setStatus(state: RunState, status: RunStatus) {
  if (state.deleted) return;
  state.status = status;
  state.meta.status = status;
  if (status === "paused") state.meta.pausedAtMs = Date.now();
  await saveRunMeta(state.meta);
  broadcast(state, { event: "run_status", data: { runId: state.meta.runId, status, cursor: state.meta.cursor } });
}

async function runDebate(state: RunState) {
  if (state.started) return;
  state.started = true;

  state.status = "running";
  state.meta.status = "running";
  state.meta.startedAtMs = state.meta.startedAtMs || Date.now();
  state.meta.pausedAtMs = undefined;
  await saveRunMeta(state.meta);
  broadcast(state, { event: "run_status", data: { runId: state.meta.runId, status: "running", cursor: state.meta.cursor } });

  // Keepalive events for SSE clients.
  state.pingTimer = setInterval(() => {
    broadcast(state, { event: "ping", data: { t: Date.now() } });
  }, 15000);

  const { topic, rounds, agents, maxTranscriptChars } = state.meta;
  const totalTurns = rounds * agents.length;
  let turnIndex = state.meta.cursor;

  try {
    while (turnIndex < totalTurns) {
      const round = Math.floor(turnIndex / agents.length) + 1;
      const agent = (agents as unknown as AgentConfig[])[turnIndex % agents.length];

      if (state.abortController.signal.aborted) {
        await finishRun(state, "aborted");
        return;
      }

      if (state.pauseRequested) {
        // Pause at a safe point between turns.
        state.pauseRequested = false;
        state.resumeWaiter = state.resumeWaiter || (() => {
          let resolve!: () => void;
          const promise = new Promise<void>((r) => (resolve = r));
          return { promise, resolve };
        })();
        await setStatus(state, "paused");
        await state.resumeWaiter.promise;
        // loop continues
      }

      const nextTurnIndex = turnIndex + 1;
        if (state.abortController.signal.aborted) {
          await finishRun(state, "aborted");
          return;
        }

        broadcast(state, {
          event: "turn_start",
          data: {
            runId: state.meta.runId,
            round,
            turnIndex: nextTurnIndex,
            totalTurns,
            agentId: agent.id,
            agentName: agent.name,
            provider: agent.provider,
            model: agent.model,
          },
        });

        const system = buildDebateSystem(agent);
        let prompt = buildDebateUserPrompt({
          topic,
          round,
          totalRounds: rounds,
          agent,
          transcript: state.turns,
          maxTranscriptChars,
        });

        if (agent.webSearchEnabled && agent.webSearchQueryHint?.trim()) {
          prompt = `${prompt}\n\nWhen using web search, prioritize this angle: ${agent.webSearchQueryHint.trim()}`;
        }

        const content = await generateText({
          agent,
          system,
          prompt,
          signal: state.abortController.signal,
          settings: state.settings,
        });
        if (state.deleted) return;

        const turn: DebateTurn = { round, agentId: agent.id, agentName: agent.name, content, role: "agent", createdAtMs: Date.now() };
        state.turns.push(turn);
        await saveTranscript(state.meta.runId, state.turns);

        state.meta.cursor = nextTurnIndex;
        await saveRunMeta(state.meta);

        broadcast(state, {
          event: "turn_message",
          data: {
            runId: state.meta.runId,
            round,
            turnIndex: nextTurnIndex,
            agentId: agent.id,
            agentName: agent.name,
            content,
            role: "agent",
          },
        });

      turnIndex = nextTurnIndex;
    }

    // Final cross-summary by an extra GPT instance.
    const judgeAgent: AgentConfig = {
      id: "gpt_judge",
      name: "GPT 总结",
      provider: "openai",
      model: "gpt-4o-mini",
      temperature: 0.2,
    };
    const judgeSystem =
      "You are a neutral debate judge. You must answer the debate topic directly with a clear conclusion, grounded in the transcript. Output in Chinese. Avoid generic platitudes.";
    const judgePrompt = [
      `Debate topic: ${topic.trim()}`,
      "",
      "You must start with: 结论: ... (directly answer the topic/question).",
      "",
      "Then provide:",
      "1) 正方最终观点要点（3-6条）",
      "2) 反方最终观点要点（3-6条）",
      "3) 综合评估：你认为更有说服力的一方及原因（2-6条，必须引用辩论中出现过的关键论据/假设）",
      "4) 可执行结论/建议：如果要在现实中落地，应采取什么决策/行动（2-5条）",
      "5) 仍待验证的问题（1-4条）",
      "",
      "Transcript (latest first if long):",
      state.turns
        .slice(-60)
        .map((t) => `${t.role === "human" ? "Human" : t.agentName}: ${t.content}`.trim())
        .join("\n\n"),
    ].join("\n");

    const judgeContent = await generateText({
      agent: judgeAgent,
      system: judgeSystem,
      prompt: judgePrompt,
      signal: state.abortController.signal,
      settings: state.settings,
    });
    if (state.deleted) return;
    const judgeTurn: DebateTurn = {
      round: rounds,
      agentId: judgeAgent.id,
      agentName: judgeAgent.name,
      content: judgeContent,
      role: "judge",
      createdAtMs: Date.now(),
    };
    state.turns.push(judgeTurn);
    await saveTranscript(state.meta.runId, state.turns);
    broadcast(state, {
      event: "turn_message",
      data: {
        runId: state.meta.runId,
        round: judgeTurn.round,
        turnIndex: totalTurns + 1,
        agentId: judgeTurn.agentId,
        agentName: judgeTurn.agentName,
        content: judgeTurn.content,
        role: "judge",
      },
    });

    await finishRun(state, "completed");
  } catch (err: unknown) {
    if ((err as { name?: string })?.name === "AbortError") {
      await finishRun(state, "aborted");
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    await finishRun(state, "error", message);
  }
}
