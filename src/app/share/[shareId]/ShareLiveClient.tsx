"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { DebateTurn } from "@/lib/types";

type RunStatus = "queued" | "running" | "paused" | "completed" | "aborted" | "error";

type PublicRunMeta = {
  runId: string;
  createdAtMs: number;
  startedAtMs?: number;
  pausedAtMs?: number;
  endedAtMs?: number;
  topic: string;
  rounds: number;
  agents: Array<{ id: string; name: string; provider: string; model: string }>;
  status: RunStatus;
};

type StreamState =
  | { state: "idle" }
  | { state: "connecting" }
  | { state: "live" }
  | { state: "ended" }
  | { state: "error"; error: string };

function fmtStatus(s: RunStatus) {
  if (s === "queued") return "queued";
  if (s === "running") return "running";
  if (s === "paused") return "paused";
  if (s === "completed") return "completed";
  if (s === "aborted") return "aborted";
  return "error";
}

function isLiveStatus(s: RunStatus) {
  return s === "queued" || s === "running" || s === "paused";
}

export default function ShareLiveClient(props: {
  runId: string;
  captureId: string;
  initialMeta: PublicRunMeta;
  initialTurns: DebateTurn[];
}) {
  const { runId, captureId, initialMeta, initialTurns } = props;
  const [meta, setMeta] = useState<PublicRunMeta>(initialMeta);
  const [turns, setTurns] = useState<DebateTurn[]>(initialTurns);
  const [status, setStatus] = useState<RunStatus>(initialMeta.status);
  const [streamState, setStreamState] = useState<StreamState>({ state: "idle" });
  const acRef = useRef<AbortController | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const statusRef = useRef<RunStatus>(initialMeta.status);

  const showLive = useMemo(() => isLiveStatus(status), [status]);

  useEffect(() => {
    function clearReconnect() {
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    }

    async function connect() {
      clearReconnect();
      acRef.current?.abort();
      const ac = new AbortController();
      acRef.current = ac;

      setStreamState((s) => (s.state === "live" ? s : { state: "connecting" }));

      let res: Response;
      try {
        res = await fetch(`/api/runs/${runId}/events`, { method: "GET", signal: ac.signal });
      } catch (e: unknown) {
        if ((e as { name?: string })?.name === "AbortError") return;
        setStreamState({ state: "error", error: e instanceof Error ? e.message : String(e) });
        reconnectTimerRef.current = window.setTimeout(connect, 2000);
        return;
      }

      if (!res.ok || !res.body) {
        const t = await res.text().catch(() => "");
        setStreamState({ state: "error", error: t || String(res.status) });
        reconnectTimerRef.current = window.setTimeout(connect, 2000);
        return;
      }

      setStreamState({ state: "live" });

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      const handleEvent = (evt: { event: string; data: unknown }) => {
        if (evt.event === "snapshot") {
          const data = evt.data as { turns?: DebateTurn[]; status?: unknown; error?: unknown; topic?: unknown; rounds?: unknown } | null;
          const st = String(data?.status || statusRef.current) as RunStatus;
          statusRef.current = st;
          setStatus(st);
          setTurns(Array.isArray(data?.turns) ? data.turns : []);
          // Keep meta mostly stable; update status field to match snapshot.
          setMeta((m) => ({ ...m, status: st }));
          if (!isLiveStatus(st)) setStreamState({ state: "ended" });
          return;
        }
        if (evt.event === "run_status") {
          const data = evt.data as { status?: unknown } | null;
          const st = String(data?.status || statusRef.current) as RunStatus;
          statusRef.current = st;
          setStatus(st);
          setMeta((m) => ({ ...m, status: st }));
          if (!isLiveStatus(st)) setStreamState({ state: "ended" });
          return;
        }
        if (evt.event === "turn_message") {
          const data = evt.data as
            | { round?: unknown; agentId?: unknown; agentName?: unknown; content?: unknown; role?: unknown }
            | null;
          const roleRaw = data?.role;
          const role = roleRaw === "agent" || roleRaw === "human" || roleRaw === "judge" ? roleRaw : "";
          const nextTurn: DebateTurn = {
            round: Number(data?.round ?? 0),
            agentId: String(data?.agentId || ""),
            agentName: String(data?.agentName || "Agent"),
            content: String(data?.content || ""),
            role: role || undefined,
          };
          setTurns((prev) => {
            const last = prev[prev.length - 1];
            if (
              last &&
              last.agentId === nextTurn.agentId &&
              last.round === nextTurn.round &&
              last.content === nextTurn.content &&
              last.role === nextTurn.role
            ) {
              return prev;
            }
            return [...prev, nextTurn];
          });
          return;
        }
        if (evt.event === "run_end") {
          const data = evt.data as { status?: unknown } | null;
          const st = String(data?.status || statusRef.current) as RunStatus;
          statusRef.current = st;
          setStatus(st);
          setMeta((m) => ({ ...m, status: st }));
          setStreamState({ state: "ended" });
          return;
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });

          let sepIdx: number;
          while ((sepIdx = buf.indexOf("\n\n")) >= 0) {
            const raw = buf.slice(0, sepIdx);
            buf = buf.slice(sepIdx + 2);

            let event = "message";
            const dataLines: string[] = [];
            for (const line of raw.split("\n")) {
              if (line.startsWith("event:")) event = line.slice("event:".length).trim();
              else if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trim());
            }
            if (dataLines.length === 0) continue;
            const dataRaw = dataLines.join("\n");
            let data: unknown = dataRaw;
            try {
              data = JSON.parse(dataRaw);
            } catch {
              // keep as string
            }
            handleEvent({ event, data });
          }
        }
      } catch (e: unknown) {
        if ((e as { name?: string })?.name === "AbortError") return;
        setStreamState({ state: "error", error: e instanceof Error ? e.message : String(e) });
      }

      // If the debate is still live, reconnect to keep it "streaming".
      if (!ac.signal.aborted && isLiveStatus(statusRef.current)) {
        reconnectTimerRef.current = window.setTimeout(connect, 1500);
      }
    }

    void connect();
    return () => {
      clearReconnect();
      acRef.current?.abort();
      acRef.current = null;
    };
  }, [runId]);

  return (
    <div id={captureId} className="mx-auto max-w-[920px] px-4 pb-10 pt-6">
      <div className="rounded-xl border border-neutral-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <div className="text-xs uppercase tracking-wider text-neutral-500">Agent Debate Share</div>
            <div className="mt-1 text-xl font-semibold">{meta.topic}</div>
          </div>
          <div className="flex items-center gap-2">
            {showLive ? (
              <span className="rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-800">
                LIVE
              </span>
            ) : (
              <span className="rounded-full bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700">
                {fmtStatus(status)}
              </span>
            )}
            <span className="text-xs text-neutral-500">
              {streamState.state === "connecting"
                ? "connecting"
                : streamState.state === "live"
                  ? "connected"
                  : streamState.state === "ended"
                    ? "ended"
                    : streamState.state === "error"
                      ? `error: ${streamState.error}`
                      : ""}
            </span>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-2 text-xs text-neutral-600">
          <div>
            run: <span className="font-mono">{meta.runId}</span>
          </div>
          <div>
            status: <span className="font-mono">{meta.status}</span>
          </div>
          <div>
            rounds: <span className="font-mono">{meta.rounds}</span>
          </div>
          <div>
            agents: <span className="font-mono">{meta.agents.length}</span>
          </div>
          <div>
            messages: <span className="font-mono">{turns.length}</span>
          </div>
        </div>
      </div>

      <div className="mt-4 grid gap-3">
        {turns.length === 0 ? (
          <div className="rounded-xl border border-neutral-200 bg-white p-5 text-sm text-neutral-600">(No messages)</div>
        ) : (
          turns.map((t, i) => (
            <div
              key={`${t.agentId}:${t.round}:${i}`}
              className={`rounded-xl border p-5 shadow-sm ${
                t.role === "human"
                  ? "border-sky-200 bg-sky-50"
                  : t.role === "judge"
                    ? "border-amber-200 bg-amber-50"
                    : "border-neutral-200 bg-white"
              }`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="text-sm font-semibold">
                  {t.agentName}
                  {t.role ? <span className="ml-2 text-xs font-normal text-neutral-500">({t.role})</span> : null}
                </div>
                <div className="text-xs text-neutral-500">Round {t.round}</div>
              </div>
              <div className="mt-3 whitespace-pre-wrap text-sm leading-6 text-neutral-900">{t.content}</div>
            </div>
          ))
        )}
      </div>

      <div className="mt-6 text-center text-xs text-neutral-500">Generated by Agent Debate</div>
    </div>
  );
}
