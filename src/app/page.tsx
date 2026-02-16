"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { nanoid } from "nanoid";
import type { AgentConfig, AgentProvider, DebateTurn, ReasoningEffort } from "@/lib/types";

type RunStatus = "idle" | "queued" | "running" | "paused" | "completed" | "aborted" | "error";

type PublicSettings = {
  openai: { baseUrl: string; apiKeySet: boolean };
  anthropic: { baseUrl: string; apiKeySet: boolean };
  gemini: { baseUrl: string; apiKeySet: boolean };
  host_proxy: { baseUrl: string; apiKeySet: boolean };
};

type AdminStatus = { configured: boolean; isAdmin: boolean };

type ApiTestResult =
  | { state: "idle" }
  | { state: "running" }
  | { state: "ok"; latencyMs: number; output: string }
  | { state: "error"; latencyMs: number; error: string };

type RunListItem = {
  runId: string;
  createdAtMs: number;
  topic: string;
  rounds: number;
  status: RunStatus;
  isMine: boolean;
};

type ModelState = {
  openai: { models: string[]; statusText: string };
  anthropic: { models: string[]; statusText: string };
  gemini: { models: string[]; statusText: string };
  host_proxy: { models: string[]; statusText: string };
};

const LS_KEY = "agent_debate_config_v1";

function defaultModel(provider: AgentProvider) {
  if (provider === "anthropic") return "claude-opus-4-6";
  if (provider === "gemini") return "gemini-2.5-flash";
  return "gpt-4o-mini";
}

type SavedConfig = {
  topic?: string;
  rounds?: number;
  maxTranscriptChars?: number;
  agents?: AgentConfig[];
  persistConfig?: boolean;
};

type RunsResponse = { runs?: unknown };

type ModelsResponse =
  | { ok: true; models: string[]; baseUrl: string }
  | { ok: false; error: string; models?: string[]; baseUrl: string };

function loadSavedConfig(): SavedConfig | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SavedConfig;
  } catch {
    return null;
  }
}

function newAgent(provider: AgentProvider, defaults?: { hostProxyBaseUrl?: string }): AgentConfig {
  return {
    id: nanoid(),
    name:
      provider === "anthropic"
        ? "Anthropic Agent"
        : provider === "gemini"
          ? "Gemini Agent"
        : provider === "host_proxy"
          ? "Proxy Agent"
          : "OpenAI Agent",
    provider,
    model: defaultModel(provider),
    baseUrl: provider === "host_proxy" ? defaults?.hostProxyBaseUrl || "" : "",
    systemPrompt: "",
    temperature: 0.7,
    maxTokens: 700,
    reasoningEffort: "auto",
    thinkingBudgetTokens: undefined,
    webSearchEnabled: false,
    webSearchMaxResults: 4,
    webSearchQueryHint: "",
  };
}

function clampInt(n: number, min: number, max: number) {
  if (Number.isNaN(n)) return min;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function clampThinkingBudget(maxTokens: number, desired: number) {
  const cap = Math.max(0, maxTokens - 64);
  return Math.max(0, Math.min(cap, Math.trunc(desired)));
}

function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

function computeThinkingBudget(level: "off" | "low" | "medium" | "high" | "max", maxTokens: number) {
  if (level === "off") return 0;
  const frac = level === "low" ? 0.25 : level === "medium" ? 0.5 : level === "high" ? 0.75 : 0.9;
  const desired = Math.max(128, Math.floor(maxTokens * frac));
  return clampThinkingBudget(maxTokens, desired);
}

function inferThinkingLevel(budgetTokens: number | undefined, maxTokens: number): "off" | "low" | "medium" | "high" | "max" {
  if (typeof budgetTokens !== "number" || budgetTokens < 128) return "off";
  const r = maxTokens > 0 ? budgetTokens / maxTokens : 0;
  if (r < 0.4) return "low";
  if (r < 0.65) return "medium";
  if (r < 0.85) return "high";
  return "max";
}

const REASONING_EFFORTS: Array<{ label: string; value: ReasoningEffort }> = [
  { label: "auto", value: "auto" },
  { label: "none", value: "none" },
  { label: "minimal", value: "minimal" },
  { label: "low", value: "low" },
  { label: "medium", value: "medium" },
  { label: "high", value: "high" },
  { label: "xhigh", value: "xhigh" },
];

function FieldLabel(props: { children: React.ReactNode }) {
  return <div className="text-xs uppercase tracking-wider text-neutral-400">{props.children}</div>;
}

function StatusPill(props: { status: RunStatus; runId?: string; statusText?: string }) {
  const { status, runId, statusText } = props;
  const theme =
    status === "running" || status === "queued"
      ? "border-emerald-900/50 bg-emerald-950/30 text-emerald-200"
      : status === "paused"
        ? "border-amber-900/50 bg-amber-950/30 text-amber-200"
        : status === "error"
          ? "border-red-900/50 bg-red-950/30 text-red-200"
          : "border-neutral-800 bg-neutral-950/40 text-neutral-200";

  return (
    <div className={cx("rounded-full border px-3 py-1 text-xs", theme)} title={statusText || ""}>
      <span className="font-medium">{status}</span>
      {runId ? <span className="ml-2 font-mono text-[11px] text-neutral-400">#{runId}</span> : null}
    </div>
  );
}

function ModelPicker(props: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  disabled?: boolean;
  placeholder?: string;
}) {
  const { value, onChange, options, disabled, placeholder } = props;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(() => {
    const q = value.trim().toLowerCase();
    const list = q ? options.filter((m) => m.toLowerCase().includes(q)) : options;
    return list.slice(0, 200);
  }, [options, value]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const el = wrapRef.current;
      if (!el) return;
      if (e.target instanceof Node && el.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div ref={wrapRef} className="relative">
      <input
        className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
        disabled={disabled}
        placeholder={placeholder}
      />
      {open && filtered.length > 0 ? (
        <div
          className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto overscroll-contain rounded-md border border-neutral-800 bg-neutral-950 shadow-lg"
          onWheel={(e) => {
            // Ensure wheel events scroll this menu instead of feeling "stuck" on some browsers.
            e.stopPropagation();
          }}
        >
          {filtered.map((m) => (
            <button
              key={m}
              type="button"
              className="block w-full cursor-pointer px-3 py-2 text-left text-sm text-neutral-200 hover:bg-neutral-800"
              onClick={() => {
                onChange(m);
                setOpen(false);
              }}
            >
              {m}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Collapsible(props: {
  title: string;
  hint?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const { title, hint, defaultOpen, children } = props;
  const [open, setOpen] = useState(Boolean(defaultOpen));
  return (
    <details
      className="rounded-xl border border-neutral-800 bg-neutral-950/30"
      open={open}
      onToggle={(e) => {
        const el = e.currentTarget as HTMLDetailsElement;
        setOpen(el.open);
      }}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2">
        <div className="flex items-baseline gap-2">
          <div className="text-sm font-medium text-neutral-200">{title}</div>
          {hint ? <div className="text-xs text-neutral-500">{hint}</div> : null}
        </div>
        <div className="text-xs text-neutral-500">{open ? "收起" : "展开"}</div>
      </summary>
      <div className="border-t border-neutral-800 p-3">{children}</div>
    </details>
  );
}

async function ensureSession() {
  // Ensures the server sets the httpOnly cookie used for per-browser persistence.
  await fetch("/api/session", { method: "GET" }).catch(() => {});
}

export default function Home() {
  const [persistConfig, setPersistConfig] = useState(() => loadSavedConfig()?.persistConfig ?? true);
  const [topic, setTopic] = useState(
    () => loadSavedConfig()?.topic ?? "AI 是否应该在关键公共决策中拥有更大的权重？",
  );
  const [mobileTab, setMobileTab] = useState<"debate" | "transcript" | "settings">("transcript");
  const [rounds, setRounds] = useState(() => clampInt(loadSavedConfig()?.rounds ?? 3, 1, 50));
  const [maxTranscriptChars, setMaxTranscriptChars] = useState(() =>
    clampInt(loadSavedConfig()?.maxTranscriptChars ?? 16000, 1000, 200000),
  );

  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [admin, setAdmin] = useState<AdminStatus>({ configured: false, isAdmin: false });
  const [adminPassword, setAdminPassword] = useState("");
  const [adminBootstrapToken, setAdminBootstrapToken] = useState("");
  const [adminNewPassword, setAdminNewPassword] = useState("");
  const [adminStatusText, setAdminStatusText] = useState("");
  const [openaiBaseUrl, setOpenaiBaseUrl] = useState("");
  const [openaiApiKey, setOpenaiApiKey] = useState("");
  const [anthropicBaseUrl, setAnthropicBaseUrl] = useState("");
  const [anthropicApiKey, setAnthropicApiKey] = useState("");
  const [geminiBaseUrl, setGeminiBaseUrl] = useState("");
  const [geminiApiKey, setGeminiApiKey] = useState("");
  const [hostProxyBaseUrl, setHostProxyBaseUrl] = useState("");
  const [hostProxyApiKey, setHostProxyApiKey] = useState("");

  const [testOpenAI, setTestOpenAI] = useState<ApiTestResult>({ state: "idle" });
  const [testAnthropic, setTestAnthropic] = useState<ApiTestResult>({ state: "idle" });
  const [testGemini, setTestGemini] = useState<ApiTestResult>({ state: "idle" });
  const [testHostProxy, setTestHostProxy] = useState<ApiTestResult>({ state: "idle" });

  const [modelState, setModelState] = useState<ModelState>({
    openai: { models: [], statusText: "未拉取" },
    anthropic: { models: [], statusText: "未拉取" },
    gemini: { models: [], statusText: "未拉取" },
    host_proxy: { models: [], statusText: "未拉取" },
  });

  const [runs, setRuns] = useState<RunListItem[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>("");
  const [activeRunIsMine, setActiveRunIsMine] = useState<boolean>(true);

  const [agents, setAgents] = useState<AgentConfig[]>(() => {
    const saved = loadSavedConfig()?.agents;
    if (Array.isArray(saved) && saved.length > 0) return saved;
    return [
      { ...newAgent("openai"), name: "正方：技术乐观派" },
      { ...newAgent("anthropic"), name: "反方：制度审慎派" },
    ];
  });

  const [runId, setRunId] = useState<string>("");
  const [status, setStatus] = useState<RunStatus>("idle");
  const [statusText, setStatusText] = useState<string>("");
  const [turns, setTurns] = useState<DebateTurn[]>([]);
  const [humanInput, setHumanInput] = useState<string>("");
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [shareLink, setShareLink] = useState<string>("");
  const [shareStatus, setShareStatus] = useState<string>("");

  const isRunning = status === "running" || status === "queued";
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const canControl = activeRunIsMine || admin.isAdmin;

  useEffect(() => {
    try {
      if (!persistConfig) {
        localStorage.removeItem(LS_KEY);
        return;
      }
      // Never persist API keys in localStorage.
      const agentsForSave = agents.map((a) => {
        const { apiKey: _apiKey, ...rest } = a;
        void _apiKey;
        return rest;
      });
      localStorage.setItem(
        LS_KEY,
        JSON.stringify({ persistConfig, topic, rounds, maxTranscriptChars, agents: agentsForSave }),
      );
    } catch {
      // ignore
    }
  }, [persistConfig, topic, rounds, maxTranscriptChars, agents]);

  useEffect(() => {
    // Boot: ensure session cookie exists, then load server settings and run list.
    void (async () => {
      await ensureSession();
      await refreshAdminStatus();
      await refreshSettings();
      await refreshRuns(true);
    })();
    return () => {
      streamAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // auto scroll to bottom while running
    if (!transcriptRef.current) return;
    transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
  }, [turns.length, statusText]);

  const canStart = useMemo(() => {
    if (isRunning) return false;
    if (!settings) return false;
    if (!topic.trim()) return false;
    if (agents.length === 0) return false;
    if (!agents.every((a) => a.name.trim() && a.model.trim())) return false;

    // Always require OpenAI key because we run a final GPT judge summary.
    const needOpenAI = true;
    const needAnthropic = agents.some((a) => a.provider === "anthropic");
    const needGemini = agents.some((a) => a.provider === "gemini");
    const needHostProxy = agents.some((a) => a.provider === "host_proxy");

    if (needOpenAI && !(settings.openai.apiKeySet || openaiApiKey.trim())) return false;
    if (needAnthropic && !(settings.anthropic.apiKeySet || anthropicApiKey.trim())) return false;
    if (needGemini && !(settings.gemini.apiKeySet || geminiApiKey.trim())) return false;

    if (needHostProxy) {
      const globalOk = Boolean(hostProxyBaseUrl.trim());
      const perAgentOk = agents
        .filter((a) => a.provider === "host_proxy")
        .every((a) => Boolean((a.baseUrl || "").trim()) || globalOk);
      if (!perAgentOk) return false;
    }

    return true;
  }, [agents, anthropicApiKey, geminiApiKey, hostProxyBaseUrl, isRunning, openaiApiKey, settings, topic]);

  async function pause() {
    if (!runId || !canControl) return;
    try {
      const res = await fetch(`/api/runs/${runId}/pause`, { method: "POST" });
      const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      if (!res.ok || !json?.ok) setStatusText("打断失败：无权限或会话不可控");
    } catch {
      setStatusText("打断失败：网络错误");
    }
  }

  async function resume() {
    if (!runId || !canControl) return;
    try {
      const res = await fetch(`/api/runs/${runId}/resume`, { method: "POST" });
      const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      if (!res.ok || !json?.ok) setStatusText("恢复失败：无权限或会话不可控");
    } catch {
      setStatusText("恢复失败：网络错误");
    }
  }

  async function insertHuman() {
    if (!runId || !canControl) return;
    const content = humanInput.trim();
    if (!content) return;
    try {
      const res = await fetch(`/api/runs/${runId}/human`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content }),
      });
      if (res.ok) setHumanInput("");
    } catch {
      // ignore
    }
  }

  async function manualSummary() {
    const id = runId.trim();
    if (!id) return;
    if (!canControl) return;
    if (status === "running" || status === "queued") {
      setStatusText("请先打断（暂停）再手动总结");
      return;
    }
    setSummaryBusy(true);
    try {
      const res = await fetch(`/api/runs/${id}/summary`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => "");
        setStatusText(`手动总结失败: ${t || res.status}`);
        return;
      }
      const json = (await res.json().catch(() => null)) as { ok?: boolean; turn?: DebateTurn } | null;
      if (!json?.ok || !json.turn) {
        setStatusText("手动总结失败: invalid response");
        return;
      }
      setTurns((prev) => {
        const t = json.turn!;
        const last = prev[prev.length - 1];
        if (last && last.agentId === t.agentId && last.round === t.round && last.content === t.content && last.role === t.role) {
          return prev;
        }
        return [...prev, t];
      });
      setStatusText("已生成总结");
    } catch (e: unknown) {
      setStatusText(e instanceof Error ? e.message : String(e));
    } finally {
      setSummaryBusy(false);
    }
  }

  async function createShare() {
    const id = runId.trim();
    if (!id) return;
    if (!canControl && !admin.isAdmin) return;
    setShareStatus("生成分享页中...");
    try {
      const res = await fetch("/api/share", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: id }),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => "");
        setShareStatus(`生成失败: ${t || res.status}`);
        return;
      }
      const json = (await res.json().catch(() => null)) as { ok?: boolean; path?: string } | null;
      if (!json?.ok || !json.path) {
        setShareStatus("生成失败: invalid response");
        return;
      }
      const full = new URL(json.path, window.location.origin).toString();
      setShareLink(full);
      try {
        await navigator.clipboard.writeText(full);
        setShareStatus("已生成并复制链接");
      } catch {
        setShareStatus("已生成链接（复制失败）");
      }
      window.open(full, "_blank", "noopener,noreferrer");
    } catch (e: unknown) {
      setShareStatus(e instanceof Error ? e.message : String(e));
    }
  }

  async function refreshSettings() {
    const res = await fetch("/api/settings", { method: "GET" });
    if (!res.ok) return;
    const s = (await res.json()) as PublicSettings;
    setSettings(s);
    setOpenaiBaseUrl(s.openai.baseUrl || "https://api.openai.com");
    setAnthropicBaseUrl(s.anthropic.baseUrl || "https://api.anthropic.com");
    setGeminiBaseUrl(s.gemini.baseUrl || "https://generativelanguage.googleapis.com");
    setHostProxyBaseUrl(s.host_proxy.baseUrl || "");
  }

  async function saveSettings() {
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        openai: { baseUrl: openaiBaseUrl, apiKey: openaiApiKey || undefined },
        anthropic: { baseUrl: anthropicBaseUrl, apiKey: anthropicApiKey || undefined },
        gemini: { baseUrl: geminiBaseUrl, apiKey: geminiApiKey || undefined },
        host_proxy: { baseUrl: hostProxyBaseUrl, apiKey: hostProxyApiKey || undefined },
      }),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      setStatusText(`保存设置失败: ${t || res.status}`);
      return false;
    }
    const s = (await res.json()) as PublicSettings;
    setSettings(s);
    // Clear key inputs after saving so user doesn't keep secrets in the DOM.
    setOpenaiApiKey("");
    setAnthropicApiKey("");
    setGeminiApiKey("");
    setHostProxyApiKey("");
    return true;
  }

  function pickModel(provider: AgentProvider) {
    const a = agents.find((x) => x.provider === provider);
    return a?.model?.trim() || defaultModel(provider);
  }

  async function runApiTest(provider: AgentProvider) {
    if (provider === "openai") setTestOpenAI({ state: "running" });
    if (provider === "anthropic") setTestAnthropic({ state: "running" });
    if (provider === "gemini") setTestGemini({ state: "running" });
    if (provider === "host_proxy") setTestHostProxy({ state: "running" });

    const model = pickModel(provider);
    const res = await fetch("/api/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider,
        model,
        // Use the currently typed values as per-test overrides, so user can validate
        // before/without changing saved settings.
        baseUrl:
          provider === "openai"
            ? openaiBaseUrl
            : provider === "anthropic"
              ? anthropicBaseUrl
              : provider === "gemini"
                ? geminiBaseUrl
              : hostProxyBaseUrl,
        apiKey:
          provider === "openai"
            ? openaiApiKey
            : provider === "anthropic"
              ? anthropicApiKey
              : provider === "gemini"
                ? geminiApiKey
                : hostProxyApiKey,
      }),
    });

    const json = (await res.json().catch(() => null)) as
      | { ok: true; latencyMs: number; output: string }
      | { ok: false; latencyMs: number; error: string }
      | null;

    if (!json) {
      const r: ApiTestResult = { state: "error", latencyMs: 0, error: `Invalid response (${res.status})` };
      if (provider === "openai") setTestOpenAI(r);
      if (provider === "anthropic") setTestAnthropic(r);
      if (provider === "gemini") setTestGemini(r);
      if (provider === "host_proxy") setTestHostProxy(r);
      return;
    }

    if (json.ok) {
      const r: ApiTestResult = { state: "ok", latencyMs: json.latencyMs, output: json.output };
      if (provider === "openai") setTestOpenAI(r);
      if (provider === "anthropic") setTestAnthropic(r);
      if (provider === "gemini") setTestGemini(r);
      if (provider === "host_proxy") setTestHostProxy(r);
      return;
    }

    const r: ApiTestResult = { state: "error", latencyMs: json.latencyMs, error: json.error };
    if (provider === "openai") setTestOpenAI(r);
    if (provider === "anthropic") setTestAnthropic(r);
    if (provider === "gemini") setTestGemini(r);
    if (provider === "host_proxy") setTestHostProxy(r);
  }

  async function refreshModels(provider: AgentProvider) {
    setModelState((s) => ({
      ...s,
      [provider]: { ...s[provider], statusText: "拉取中..." },
    }));

    const baseUrl =
      provider === "openai"
        ? openaiBaseUrl
        : provider === "anthropic"
          ? anthropicBaseUrl
          : provider === "gemini"
            ? geminiBaseUrl
            : hostProxyBaseUrl;
    const apiKey =
      provider === "openai"
        ? openaiApiKey
        : provider === "anthropic"
          ? anthropicApiKey
          : provider === "gemini"
            ? geminiApiKey
            : hostProxyApiKey;

    const res = await fetch("/api/models", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider, baseUrl, apiKey }),
    });

    const json = (await res.json().catch(() => null)) as ModelsResponse | null;

    if (!json) {
      setModelState((s) => ({
        ...s,
        [provider]: { models: [], statusText: `失败: invalid response (${res.status})` },
      }));
      return;
    }

    if (json.ok) {
      setModelState((s) => ({
        ...s,
        [provider]: { models: Array.isArray(json.models) ? json.models : [], statusText: `OK: ${json.models.length} 个` },
      }));
      return;
    }

    setModelState((s) => ({
      ...s,
      [provider]: { models: Array.isArray(json.models) ? json.models : [], statusText: `失败: ${json.error}` },
    }));
  }

  async function refreshAdminStatus() {
    const res = await fetch("/api/admin/status", { method: "GET" }).catch(() => null);
    if (!res || !res.ok) return;
    const s = (await res.json().catch(() => null)) as AdminStatus | null;
    if (s && typeof s.configured === "boolean" && typeof s.isAdmin === "boolean") setAdmin(s);
  }

  async function adminLogin() {
    setAdminStatusText("登录中...");
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: adminPassword }),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => "");
        setAdminStatusText(`登录失败: ${t || res.status}`);
        return;
      }
      setAdminPassword("");
      setAdminStatusText("已登录管理员");
      await refreshAdminStatus();
    } catch (e: unknown) {
      setAdminStatusText(e instanceof Error ? e.message : String(e));
    }
  }

  async function adminLogout() {
    setAdminStatusText("退出中...");
    try {
      await fetch("/api/admin/logout", { method: "POST" });
      setAdminStatusText("已退出");
      await refreshAdminStatus();
    } catch (e: unknown) {
      setAdminStatusText(e instanceof Error ? e.message : String(e));
    }
  }

  async function adminBootstrap() {
    setAdminStatusText("初始化中...");
    try {
      const res = await fetch("/api/admin/bootstrap", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bootstrapToken: adminBootstrapToken, newPassword: adminNewPassword }),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => "");
        setAdminStatusText(`初始化失败: ${t || res.status}`);
        return;
      }
      setAdminBootstrapToken("");
      setAdminNewPassword("");
      setAdminStatusText("已设置管理员密码并登录");
      await refreshAdminStatus();
    } catch (e: unknown) {
      setAdminStatusText(e instanceof Error ? e.message : String(e));
    }
  }

  async function refreshRuns(autoAttachLatest: boolean) {
    const res = await fetch("/api/runs", { method: "GET" });
    if (!res.ok) return;
    const data = (await res.json().catch(() => null)) as RunsResponse | null;
    const arr = Array.isArray(data?.runs) ? data!.runs : [];
    const list: RunListItem[] = arr.map((r) => {
      const o = (r && typeof r === "object" ? (r as Record<string, unknown>) : {}) as Record<string, unknown>;
      return {
        runId: String(o.runId || ""),
        createdAtMs: Number(o.createdAtMs || 0),
        topic: String(o.topic || ""),
        rounds: Number(o.rounds || 0),
        status: String(o.status || "idle") as RunStatus,
        isMine: Boolean(o.isMine),
      };
    });
    setRuns(list);

    if (!autoAttachLatest) return;
    if (runId) return;
    const mineActive = list.find(
      (r) => r.isMine && (r.status === "running" || r.status === "queued" || r.status === "paused"),
    );
    if (mineActive?.runId) {
      setSelectedRunId(mineActive.runId);
      await attachToRun(mineActive.runId, true);
    }
  }

  async function deleteSelectedRun() {
    const id = selectedRunId.trim();
    if (!id) return;
    const meta = runs.find((r) => r.runId === id);
    if (meta && !meta.isMine && !admin.isAdmin) {
      setStatusText("只能删除自己创建的历史会话");
      return;
    }
    if (meta && (meta.status === "running" || meta.status === "queued" || meta.status === "paused")) {
      setStatusText("运行中/暂停的会话不能删除（请先结束或完成）");
      return;
    }
    if (!confirm(`确定删除该历史会话？\nrunId=${id}`)) return;

    try {
      const res = await fetch(`/api/runs/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const t = await res.text().catch(() => "");
        setStatusText(`删除失败: ${t || res.status}`);
        return;
      }
      if (runId === id) {
        detachStream();
        setTurns([]);
        setRunId("");
        setActiveRunIsMine(true);
        setStatus("idle");
        setStatusText("");
      }
      setSelectedRunId("");
      await refreshRuns(false);
    } catch (e: unknown) {
      setStatusText(e instanceof Error ? e.message : String(e));
    }
  }

  async function forceDeleteSelectedRun() {
    const id = selectedRunId.trim();
    if (!id) return;
    const meta = runs.find((r) => r.runId === id);
    if (meta && !meta.isMine && !admin.isAdmin) {
      setStatusText("只能强制删除自己创建的历史会话");
      return;
    }
    if (!confirm(`强制删除会话（将中止运行/暂停并删除数据）。\nrunId=${id}`)) return;

    try {
      const res = await fetch(`/api/runs/${id}?force=1`, { method: "DELETE" });
      if (!res.ok) {
        const t = await res.text().catch(() => "");
        setStatusText(`强制删除失败: ${t || res.status}`);
        return;
      }
      if (runId === id) {
        detachStream();
        setTurns([]);
        setRunId("");
        setActiveRunIsMine(true);
        setStatus("idle");
        setStatusText("");
      }
      setSelectedRunId("");
      await refreshRuns(false);
    } catch (e: unknown) {
      setStatusText(e instanceof Error ? e.message : String(e));
    }
  }

  function applyAgentPatch(id: string, patch: Partial<AgentConfig>) {
    setAgents((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  }

  function duplicateAgent(id: string) {
    setAgents((prev) => {
      const idx = prev.findIndex((a) => a.id === id);
      if (idx === -1) return prev;
      const src = prev[idx];
      const copy: AgentConfig = { ...src, id: nanoid(), name: `${src.name} (copy)` };
      return [...prev.slice(0, idx + 1), copy, ...prev.slice(idx + 1)];
    });
  }

  function moveAgent(id: string, dir: -1 | 1) {
    setAgents((prev) => {
      const idx = prev.findIndex((a) => a.id === id);
      if (idx === -1) return prev;
      const j = idx + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = prev.slice();
      const tmp = next[idx];
      next[idx] = next[j];
      next[j] = tmp;
      return next;
    });
  }

  function removeAgent(id: string) {
    setAgents((prev) => prev.filter((a) => a.id !== id));
  }

  function detachStream() {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
  }

  async function attachToRun(nextRunId: string, isMine: boolean) {
    detachStream();

    setTurns([]);
    setRunId(nextRunId);
    setActiveRunIsMine(isMine);
    setStatus("running");
    setStatusText("连接中...");

    const ac = new AbortController();
    streamAbortRef.current = ac;

    const res = await fetch(`/api/runs/${nextRunId}/events`, { method: "GET", signal: ac.signal });
    if (!res.ok || !res.body) {
      const t = await res.text().catch(() => "");
      setStatus("error");
      setStatusText(`连接失败: ${t || res.status}`);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    const handleEvent = (evt: { event: string; data: unknown }) => {
      if (evt.event === "snapshot") {
        const data = evt.data as { turns?: DebateTurn[]; status?: unknown; error?: unknown } | null;
        const st = String(data?.status || "running") as RunStatus;
        setStatus(st);
        setTurns(Array.isArray(data?.turns) ? data.turns : []);
        if (st === "completed") setStatusText("已完成");
        else if (st === "aborted") setStatusText("已打断");
        else if (st === "paused") setStatusText("已暂停（可插入人类输入后恢复）");
        else if (st === "error") setStatusText(`出错: ${String(data?.error || "unknown")}`);
        else setStatusText("运行中...");
        return;
      }
      if (evt.event === "run_status") {
        const data = evt.data as { status?: unknown } | null;
        const st = String(data?.status || "running") as RunStatus;
        setStatus(st);
        if (st === "paused") setStatusText("已暂停（可插入人类输入后恢复）");
        else if (st === "running") setStatusText("运行中...");
        return;
      }
      if (evt.event === "turn_start") {
        const data = evt.data as { agentName?: unknown; round?: unknown } | null;
        const a = String(data?.agentName || "Agent");
        const r = String(data?.round ?? "?");
        setStatus("running");
        setStatusText(`第 ${r} 轮: ${a} 正在发言...`);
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
          if (last && last.agentId === nextTurn.agentId && last.round === nextTurn.round && last.content === nextTurn.content && last.role === nextTurn.role) {
            return prev;
          }
          return [...prev, nextTurn];
        });
        if (role !== "human") {
          setStatus("running");
          setStatusText("运行中...");
        }
        return;
      }
      if (evt.event === "run_end") {
        const data = evt.data as { status?: unknown; error?: unknown } | null;
        const st = String(data?.status || "completed") as RunStatus;
        setStatus(st);
        setStatusText(
          st === "completed"
            ? "已完成"
            : st === "aborted"
              ? "已打断"
              : st === "paused"
                ? "已暂停（可插入人类输入后恢复）"
              : `出错: ${String(data?.error || "unknown")}`,
        );
        void refreshRuns(false);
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
      setStatus("error");
      setStatusText(e instanceof Error ? e.message : String(e));
    }
  }

  async function start() {
    if (!canStart) return;

    setTurns([]);
    setRunId("");
    setStatus("queued");
    setStatusText("保存凭据并创建会话中...");

    // Ensure any typed keys/hosts are persisted before starting.
    const ok = await saveSettings();
    if (!ok) {
      setStatus("error");
      return;
    }

    const res = await fetch("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ topic, rounds, maxTranscriptChars, agents }),
    });

    if (!res.ok) {
      const t = await res.text().catch(() => "");
      setStatus("error");
      setStatusText(`启动失败: ${t || res.status}`);
      return;
    }

    const data = (await res.json()) as { runId?: unknown };
    const newRunId = String(data.runId || "");
    if (!newRunId) {
      setStatus("error");
      setStatusText("启动失败: missing runId");
      return;
    }

    await refreshRuns(false);
    setSelectedRunId(newRunId);
    await attachToRun(newRunId, true);
  }

  return (
    <main className="relative">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(1200px_700px_at_20%_10%,rgba(16,185,129,0.10),transparent_55%),radial-gradient(900px_600px_at_85%_20%,rgba(56,189,248,0.08),transparent_55%),radial-gradient(900px_700px_at_50%_95%,rgba(245,158,11,0.06),transparent_60%)]" />
      <div className="relative mx-auto max-w-[1500px] px-4 py-4 md:px-6 md:py-6">
        <header className="sticky top-0 z-30 -mx-4 mb-4 border-b border-neutral-900/60 bg-neutral-950/70 px-4 py-3 backdrop-blur md:-mx-6 md:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-[240px]">
              <div className="text-xs uppercase tracking-wider text-neutral-400">Multi-agent debate playground</div>
              <div className="flex items-center gap-3">
                <div className="text-xl font-semibold tracking-tight md:text-2xl">Agent Debate</div>
                <StatusPill status={status} runId={runId || undefined} statusText={statusText} />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                className="rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm text-neutral-200 hover:bg-neutral-900 disabled:opacity-50"
                onClick={() => {
                  detachStream();
                  setTurns([]);
                  setStatus("idle");
                  setStatusText("");
                  setRunId("");
                  setActiveRunIsMine(true);
                  setSelectedRunId("");
                  setShareLink("");
                  setShareStatus("");
                }}
              >
                重置
              </button>
              <button
                className="rounded-md bg-red-700 px-3 py-2 text-sm hover:bg-red-600 disabled:opacity-50"
                onClick={pause}
                disabled={status !== "running" || !runId || !canControl}
              >
                打断
              </button>
              <button
                className="rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm text-neutral-200 hover:bg-neutral-900 disabled:opacity-50"
                onClick={resume}
                disabled={status !== "paused" || !runId || !canControl}
              >
                恢复
              </button>
              <button
                className="rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm text-neutral-200 hover:bg-neutral-900 disabled:opacity-50"
                onClick={createShare}
                disabled={!runId}
                title="生成只读分享页，并可下载 PNG"
              >
                分享
              </button>
              <button
                className="rounded-md bg-emerald-600 px-3 py-2 text-sm text-neutral-950 hover:bg-emerald-500 disabled:opacity-50"
                onClick={start}
                disabled={!canStart}
              >
                开始
              </button>
            </div>
          </div>

          <div className="mt-3 flex gap-2 md:hidden">
            <button
              className={cx(
                "flex-1 rounded-md border px-3 py-2 text-sm",
                mobileTab === "debate"
                  ? "border-neutral-700 bg-neutral-900 text-neutral-100"
                  : "border-neutral-900 bg-neutral-950 text-neutral-400",
              )}
              onClick={() => setMobileTab("debate")}
            >
              辩论
            </button>
            <button
              className={cx(
                "flex-1 rounded-md border px-3 py-2 text-sm",
                mobileTab === "transcript"
                  ? "border-neutral-700 bg-neutral-900 text-neutral-100"
                  : "border-neutral-900 bg-neutral-950 text-neutral-400",
              )}
              onClick={() => setMobileTab("transcript")}
            >
              记录
            </button>
            <button
              className={cx(
                "flex-1 rounded-md border px-3 py-2 text-sm",
                mobileTab === "settings"
                  ? "border-neutral-700 bg-neutral-900 text-neutral-100"
                  : "border-neutral-900 bg-neutral-950 text-neutral-400",
              )}
              onClick={() => setMobileTab("settings")}
            >
              设置
            </button>
          </div>
        </header>

      {shareStatus || shareLink ? (
        <div className="mb-4 rounded-xl border border-neutral-800 bg-neutral-900/40 p-3 text-sm text-neutral-300">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-neutral-400">分享:</span>{" "}
              <span className="text-neutral-200">{shareStatus || ""}</span>
            </div>
            {shareLink ? (
              <a
                className="rounded-md border border-neutral-700 bg-neutral-950 px-3 py-2 text-xs hover:bg-neutral-900"
                href={shareLink}
                target="_blank"
                rel="noreferrer"
              >
                打开分享页
              </a>
            ) : null}
          </div>
          {shareLink ? <div className="mt-2 font-mono text-xs text-neutral-400">{shareLink}</div> : null}
        </div>
      ) : null}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-[420px_1fr_380px]">
          {/* Debate (left) */}
          <section
            className={cx(
              "rounded-xl border border-neutral-800 bg-neutral-900/30 p-4",
              mobileTab !== "debate" && "hidden md:block",
            )}
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="text-sm font-medium text-neutral-200">辩论</div>
              <div className="text-xs text-neutral-400">配置与 agents</div>
            </div>

            <div className="grid gap-3">
              <div>
                <FieldLabel>初始议题</FieldLabel>
                <textarea
                  className="mt-1 w-full resize-y rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                  rows={3}
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  disabled={isRunning}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <FieldLabel>辩论轮数</FieldLabel>
                  <input
                    className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                    type="number"
                    min={1}
                    max={50}
                    value={rounds}
                    onChange={(e) => setRounds(clampInt(Number(e.target.value), 1, 50))}
                    disabled={isRunning}
                  />
                </div>
                <div>
                  <FieldLabel>上下文最大字符</FieldLabel>
                  <input
                    className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                    type="number"
                    min={1000}
                    max={200000}
                    value={maxTranscriptChars}
                    onChange={(e) => setMaxTranscriptChars(clampInt(Number(e.target.value), 1000, 200000))}
                    disabled={isRunning}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3">
                <div>
                  <FieldLabel>状态</FieldLabel>
                  <div className="mt-1 rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm text-neutral-300">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-neutral-200">{statusText || "空闲"}</div>
                      <div className="text-xs text-neutral-500">{activeRunIsMine ? "可控" : "只读"}</div>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    id="persist"
                    type="checkbox"
                    checked={persistConfig}
                    onChange={(e) => setPersistConfig(e.target.checked)}
                    disabled={isRunning}
                  />
                  <label htmlFor="persist" className="text-sm text-neutral-300">
                    保存配置到本地（不含 API Key）
                  </label>
                </div>
              </div>

              <Collapsible title="会话管理" hint="历史 runs / 删除" defaultOpen={false}>
                <div className="grid gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                      onClick={() => void refreshRuns(false)}
                    >
                      刷新列表
                    </button>
                    <button
                      className="rounded-md bg-red-800 px-2 py-1 text-xs hover:bg-red-700 disabled:opacity-50"
                      onClick={() => void deleteSelectedRun()}
                      disabled={!selectedRunId || (!admin.isAdmin && !runs.find((r) => r.runId === selectedRunId)?.isMine)}
                    >
                      删除
                    </button>
                    <button
                      className="rounded-md bg-red-700 px-2 py-1 text-xs hover:bg-red-600 disabled:opacity-50"
                      onClick={() => void forceDeleteSelectedRun()}
                      disabled={!selectedRunId || (!admin.isAdmin && !runs.find((r) => r.runId === selectedRunId)?.isMine)}
                      title="允许删除 running/paused 会话"
                    >
                      强制删除
                    </button>
                  </div>
                  <div className="text-xs text-neutral-400">
                    支持多个 debate 并行在后端运行；重新打开页面可继续查看进度。
                  </div>
                  <select
                    className="w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                    value={selectedRunId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSelectedRunId(id);
                      if (id) {
                        const it = runs.find((r) => r.runId === id);
                        void attachToRun(id, Boolean(it?.isMine));
                      }
                    }}
                  >
                    <option value="">(选择一个历史 run)</option>
                    {runs.map((r) => (
                      <option key={r.runId} value={r.runId}>
                        [{r.status}] {r.isMine ? "(me)" : "(all)"} {new Date(r.createdAtMs).toLocaleString()}{" "}
                        {r.topic.slice(0, 40)}
                      </option>
                    ))}
                  </select>
                </div>
              </Collapsible>

              <div className="mt-1 flex items-center justify-between">
                <div className="text-sm font-medium text-neutral-200">Agents</div>
                <div className="flex flex-wrap gap-2">
                  <button
                    className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                    onClick={() => setAgents((p) => [...p, newAgent("openai")])}
                    disabled={isRunning}
                  >
                    + OpenAI
                  </button>
                  <button
                    className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                    onClick={() => setAgents((p) => [...p, newAgent("anthropic")])}
                    disabled={isRunning}
                  >
                    + Anthropic
                  </button>
                  <button
                    className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                    onClick={() => setAgents((p) => [...p, newAgent("gemini")])}
                    disabled={isRunning}
                  >
                    + Gemini
                  </button>
                  <button
                    className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                    onClick={() => setAgents((p) => [...p, newAgent("host_proxy", { hostProxyBaseUrl })])}
                    disabled={isRunning}
                  >
                    + Host Proxy
                  </button>
                </div>
              </div>

              <div className="grid gap-3">
                {agents.map((a, idx) => (
                  <div key={a.id} className="rounded-lg border border-neutral-800 bg-neutral-950/50 p-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-medium text-neutral-200">
                        #{idx + 1} <span className="text-neutral-400">{a.provider}</span> <span className="text-neutral-500">·</span>{" "}
                        <span className="font-mono text-xs text-neutral-400">{a.model}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                          onClick={() => moveAgent(a.id, -1)}
                          disabled={isRunning || idx === 0}
                        >
                          上移
                        </button>
                        <button
                          className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                          onClick={() => moveAgent(a.id, 1)}
                          disabled={isRunning || idx === agents.length - 1}
                        >
                          下移
                        </button>
                        <button
                          className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                          onClick={() => duplicateAgent(a.id)}
                          disabled={isRunning}
                        >
                          复制
                        </button>
                        <button
                          className="rounded-md bg-red-800 px-2 py-1 text-xs hover:bg-red-700 disabled:opacity-50"
                          onClick={() => removeAgent(a.id)}
                          disabled={isRunning || agents.length <= 1}
                        >
                          删除
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div>
                        <FieldLabel>名称/角色</FieldLabel>
                        <input
                          className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                          value={a.name}
                          onChange={(e) => applyAgentPatch(a.id, { name: e.target.value })}
                          disabled={isRunning}
                        />
                      </div>
                      <div>
                        <FieldLabel>API 类型</FieldLabel>
                        <select
                          className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                          value={a.provider}
                          onChange={(e) => {
                            const provider = e.target.value as AgentProvider;
                            applyAgentPatch(a.id, {
                              provider,
                              model: defaultModel(provider),
                              baseUrl: provider === "host_proxy" ? hostProxyBaseUrl || "" : "",
                              reasoningEffort: provider === "anthropic" ? "auto" : (a.reasoningEffort || "auto"),
                              thinkingBudgetTokens: provider === "anthropic" ? a.thinkingBudgetTokens : undefined,
                            });
                          }}
                          disabled={isRunning}
                        >
                          <option value="openai">openai</option>
                          <option value="anthropic">anthropic</option>
                          <option value="gemini">gemini</option>
                          <option value="host_proxy">host_proxy (OpenAI-compatible)</option>
                        </select>
                      </div>
                      <div className="md:col-span-2">
                        <FieldLabel>模型</FieldLabel>
                        <ModelPicker
                          value={a.model}
                          onChange={(v) => applyAgentPatch(a.id, { model: v })}
                          disabled={isRunning}
                          options={
                            a.provider === "openai"
                              ? modelState.openai.models
                              : a.provider === "anthropic"
                                ? modelState.anthropic.models
                                : a.provider === "gemini"
                                  ? modelState.gemini.models
                                  : modelState.host_proxy.models
                          }
                          placeholder={
                            a.provider === "openai"
                              ? "例如 gpt-4o-mini"
                              : a.provider === "anthropic"
                                ? "例如 claude-opus-4-6"
                                : a.provider === "gemini"
                                  ? "例如 gemini-2.5-flash"
                                  : "例如 gpt-4o-mini"
                          }
                        />
                      </div>
                    </div>

                    <div className="mt-3">
                      <Collapsible title="高级设置" hint="Base URL / tokens / prompt" defaultOpen={false}>
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          <div>
                            <FieldLabel>
                              {a.provider === "host_proxy" ? "Host Proxy Base URL" : "Base URL (可选，留空用全局设置)"}
                            </FieldLabel>
                            <input
                              className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                              placeholder={
                                a.provider === "host_proxy"
                                  ? hostProxyBaseUrl || "http://localhost:8000"
                                  : a.provider === "anthropic"
                                    ? anthropicBaseUrl || "https://api.anthropic.com"
                                    : a.provider === "gemini"
                                      ? geminiBaseUrl || "https://generativelanguage.googleapis.com"
                                      : openaiBaseUrl || "https://api.openai.com"
                              }
                              value={a.baseUrl || ""}
                              onChange={(e) => applyAgentPatch(a.id, { baseUrl: e.target.value })}
                              disabled={isRunning}
                            />
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <FieldLabel>Temperature</FieldLabel>
                              <input
                                className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                                type="number"
                                step={0.1}
                                min={0}
                                max={2}
                                value={a.temperature ?? 0.7}
                                onChange={(e) => applyAgentPatch(a.id, { temperature: Number(e.target.value) })}
                                disabled={isRunning}
                              />
                            </div>
                            <div>
                              <FieldLabel>Max tokens</FieldLabel>
                              <input
                                className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                                type="number"
                                min={64}
                                max={8192}
                                value={a.maxTokens ?? 700}
                                onChange={(e) =>
                                  applyAgentPatch(a.id, {
                                    maxTokens: clampInt(Number(e.target.value), 64, 8192),
                                    thinkingBudgetTokens:
                                      a.provider === "anthropic" && typeof a.thinkingBudgetTokens === "number"
                                        ? clampThinkingBudget(clampInt(Number(e.target.value), 64, 8192), a.thinkingBudgetTokens)
                                        : a.thinkingBudgetTokens,
                                  })
                                }
                                disabled={isRunning}
                              />
                            </div>
                          </div>

                          <div className="md:col-span-2">
                            <FieldLabel>Reasoning</FieldLabel>
                            {a.provider === "anthropic" ? (
                              <div className="mt-1 grid grid-cols-2 gap-3">
                                <select
                                  className="w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                                  value={inferThinkingLevel(a.thinkingBudgetTokens, a.maxTokens ?? 700)}
                                  onChange={(e) => {
                                    const maxTokens = a.maxTokens ?? 700;
                                    const level = e.target.value as "off" | "low" | "medium" | "high" | "max";
                                    const next = computeThinkingBudget(level, maxTokens);
                                    applyAgentPatch(a.id, { thinkingBudgetTokens: next >= 128 ? next : undefined });
                                  }}
                                  disabled={isRunning}
                                >
                                  <option value="off">off</option>
                                  <option value="low">low</option>
                                  <option value="medium">medium</option>
                                  <option value="high">high</option>
                                  <option value="max">max</option>
                                </select>
                                <input
                                  className="w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                                  type="number"
                                  min={0}
                                  max={8192}
                                  value={a.thinkingBudgetTokens ?? 0}
                                  onChange={(e) => {
                                    const maxTokens = a.maxTokens ?? 700;
                                    const next = clampThinkingBudget(maxTokens, Number(e.target.value));
                                    applyAgentPatch(a.id, { thinkingBudgetTokens: next >= 128 ? next : undefined });
                                  }}
                                  disabled={isRunning}
                                  placeholder="budget_tokens"
                                  title="Anthropic thinking.budget_tokens（需 <= max_tokens - 64；<128 视为关闭）"
                                />
                              </div>
                            ) : (
                              <select
                                className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                                value={(a.reasoningEffort || "auto") as ReasoningEffort}
                                onChange={(e) => applyAgentPatch(a.id, { reasoningEffort: e.target.value as ReasoningEffort })}
                                disabled={isRunning}
                                title="OpenAI-compatible chat/completions: reasoning_effort（GPT-5.x）"
                              >
                                {REASONING_EFFORTS.map((o) => (
                                  <option key={o.value} value={o.value}>
                                    {o.label}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>

                          <div className="md:col-span-2 rounded-md border border-neutral-800 bg-neutral-950/40 p-3">
                            <div className="mb-2 flex items-center justify-between gap-2">
                              <FieldLabel>原生联网搜索</FieldLabel>
                              <label className="flex items-center gap-2 text-xs text-neutral-300">
                                <input
                                  type="checkbox"
                                  checked={Boolean(a.webSearchEnabled)}
                                  onChange={(e) => applyAgentPatch(a.id, { webSearchEnabled: e.target.checked })}
                                  disabled={isRunning}
                                />
                                启用
                              </label>
                            </div>
                            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                              <div>
                                <FieldLabel>搜索结果条数 (1-8)</FieldLabel>
                                <input
                                  className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                                  type="number"
                                  min={1}
                                  max={8}
                                  value={a.webSearchMaxResults ?? 4}
                                  onChange={(e) =>
                                    applyAgentPatch(a.id, {
                                      webSearchMaxResults: clampInt(Number(e.target.value), 1, 8),
                                    })
                                  }
                                  disabled={isRunning || !a.webSearchEnabled}
                                />
                              </div>
                              <div className="md:col-span-1">
                                <FieldLabel>搜索角度补充 (可选)</FieldLabel>
                                <input
                                  className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                                  value={a.webSearchQueryHint || ""}
                                  onChange={(e) => applyAgentPatch(a.id, { webSearchQueryHint: e.target.value })}
                                  disabled={isRunning || !a.webSearchEnabled}
                                  placeholder="例如 latest product launches policy updates"
                                />
                              </div>
                            </div>
                          </div>

                          <div className="md:col-span-2">
                            <FieldLabel>System prompt</FieldLabel>
                            <textarea
                              className="mt-1 w-full resize-y rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                              rows={3}
                              value={a.systemPrompt || ""}
                              onChange={(e) => applyAgentPatch(a.id, { systemPrompt: e.target.value })}
                              disabled={isRunning}
                              placeholder="可选：写入该 agent 的偏好、立场、写作风格、约束等"
                            />
                          </div>
                        </div>
                      </Collapsible>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Transcript (middle) */}
          <section
            className={cx(
              "rounded-xl border border-neutral-800 bg-neutral-900/30 p-4",
              mobileTab !== "transcript" && "hidden md:block",
            )}
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium text-neutral-200">辩论记录</div>
              <div className="flex items-center gap-2">
                <div className="text-xs text-neutral-400">{turns.length} 条</div>
                <button
                  className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                  onClick={manualSummary}
                  disabled={!runId || isRunning || summaryBusy || !canControl}
                  title="围绕论题总结当前辩论过程（需要已暂停/已结束）"
                >
                  手动总结
                </button>
              </div>
            </div>

            {status === "paused" && runId && activeRunIsMine ? (
              <div className="mb-3 rounded-lg border border-neutral-800 bg-neutral-950/40 p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-medium text-neutral-200">人类插话</div>
                  <div className="flex gap-2">
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                      onClick={insertHuman}
                      disabled={!humanInput.trim()}
                    >
                      插入
                    </button>
                    <button
                      className="rounded-md bg-emerald-700 px-2 py-1 text-xs text-neutral-950 hover:bg-emerald-600 disabled:opacity-50"
                      onClick={async () => {
                        await insertHuman();
                        await resume();
                      }}
                      disabled={!humanInput.trim()}
                    >
                      插入并恢复
                    </button>
                  </div>
                </div>
                <textarea
                  className="w-full resize-y rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                  rows={3}
                  value={humanInput}
                  onChange={(e) => setHumanInput(e.target.value)}
                  placeholder="输入你想补充/更正的要点，后续 AI 会把它当作对话上下文继续辩论。"
                />
              </div>
            ) : null}

            <div ref={transcriptRef} className="h-[70dvh] overflow-auto rounded-lg border border-neutral-800 bg-neutral-950 p-3">
              {turns.length === 0 ? (
                <div className="text-sm text-neutral-500">开始后会在这里实时显示每个 agent 的发言。</div>
              ) : (
                <div className="grid gap-3">
                  {turns.map((t, i) => (
                    <div
                      key={`${t.agentId}:${t.round}:${i}`}
                      className={cx(
                        "rounded-md border p-3",
                        t.role === "human"
                          ? "border-sky-900/40 bg-sky-950/40"
                          : t.role === "judge"
                            ? "border-amber-900/40 bg-amber-950/30"
                            : "border-neutral-900 bg-neutral-900/60",
                      )}
                    >
                      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                        <div className="text-sm font-medium text-neutral-200">{t.agentName}</div>
                        <div className="text-xs text-neutral-500">Round {t.round}</div>
                      </div>
                      <div className="whitespace-pre-wrap text-sm leading-6 text-neutral-100">{t.content}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Settings (right) */}
          <section
            className={cx(
              "rounded-xl border border-neutral-800 bg-neutral-900/30 p-4",
              mobileTab !== "settings" && "hidden md:block",
            )}
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="text-sm font-medium text-neutral-200">设置</div>
              <div className="text-xs text-neutral-400">API Key 会话持久化</div>
            </div>

            <div className="grid gap-3">
              <Collapsible
                title="管理员"
                hint={admin.configured ? (admin.isAdmin ? "已登录" : "未登录") : "未初始化"}
                defaultOpen={false}
              >
                {!admin.configured ? (
                  <div className="grid gap-2">
                    <div className="text-xs text-neutral-400">第一次初始化需要 bootstrap token（已打印到服务器 logs）。</div>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div>
                        <FieldLabel>Bootstrap Token</FieldLabel>
                        <input
                          className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                          value={adminBootstrapToken}
                          onChange={(e) => setAdminBootstrapToken(e.target.value)}
                          placeholder="从服务器 logs 里复制"
                        />
                      </div>
                      <div>
                        <FieldLabel>New Admin Password</FieldLabel>
                        <input
                          className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                          type="password"
                          value={adminNewPassword}
                          onChange={(e) => setAdminNewPassword(e.target.value)}
                          placeholder="至少 8 位"
                        />
                      </div>
                    </div>
                    <button
                      className="w-fit rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm hover:bg-neutral-900 disabled:opacity-50"
                      onClick={() => void adminBootstrap()}
                      disabled={!adminBootstrapToken.trim() || adminNewPassword.length < 8}
                    >
                      初始化并登录
                    </button>
                  </div>
                ) : admin.isAdmin ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-neutral-400">管理员拥有所有会话的控制权限。</div>
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm hover:bg-neutral-900"
                      onClick={() => void adminLogout()}
                    >
                      退出
                    </button>
                  </div>
                ) : (
                  <div className="grid gap-2">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div>
                        <FieldLabel>Admin Password</FieldLabel>
                        <input
                          className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                          type="password"
                          value={adminPassword}
                          onChange={(e) => setAdminPassword(e.target.value)}
                          placeholder="输入管理员密码"
                        />
                      </div>
                      <div className="flex items-end">
                        <button
                          className="rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm hover:bg-neutral-900 disabled:opacity-50"
                          onClick={() => void adminLogin()}
                          disabled={!adminPassword.trim()}
                        >
                          登录
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                {adminStatusText ? <div className="mt-2 text-xs text-neutral-400">{adminStatusText}</div> : null}
              </Collapsible>

              <Collapsible title="凭据" hint="测试 / Base URL / API Key" defaultOpen={false}>
                <div className="grid gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                      onClick={() => void runApiTest("openai")}
                      disabled={isRunning || testOpenAI.state === "running"}
                    >
                      测试 OpenAI
                    </button>
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                      onClick={() => void runApiTest("anthropic")}
                      disabled={isRunning || testAnthropic.state === "running"}
                    >
                      测试 Anthropic
                    </button>
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                      onClick={() => void runApiTest("gemini")}
                      disabled={isRunning || testGemini.state === "running"}
                    >
                      测试 Gemini
                    </button>
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                      onClick={() => void runApiTest("host_proxy")}
                      disabled={isRunning || testHostProxy.state === "running"}
                    >
                      测试 Host Proxy
                    </button>
                    <button
                      className="rounded-md bg-neutral-800 px-2 py-1 text-xs hover:bg-neutral-700 disabled:opacity-50"
                      onClick={saveSettings}
                      disabled={isRunning}
                    >
                      保存到服务端
                    </button>
                  </div>

                  <div className="grid gap-2 text-xs text-neutral-400">
                    <div>
                      OpenAI:{" "}
                      {testOpenAI.state === "idle"
                        ? "未测试"
                        : testOpenAI.state === "running"
                          ? "测试中..."
                          : testOpenAI.state === "ok"
                            ? `OK (${testOpenAI.latencyMs}ms): ${testOpenAI.output}`
                            : `失败 (${testOpenAI.latencyMs}ms): ${testOpenAI.error}`}
                    </div>
                    <div>
                      Anthropic:{" "}
                      {testAnthropic.state === "idle"
                        ? "未测试"
                        : testAnthropic.state === "running"
                          ? "测试中..."
                          : testAnthropic.state === "ok"
                            ? `OK (${testAnthropic.latencyMs}ms): ${testAnthropic.output}`
                            : `失败 (${testAnthropic.latencyMs}ms): ${testAnthropic.error}`}
                    </div>
                    <div>
                      Gemini:{" "}
                      {testGemini.state === "idle"
                        ? "未测试"
                        : testGemini.state === "running"
                          ? "测试中..."
                          : testGemini.state === "ok"
                            ? `OK (${testGemini.latencyMs}ms): ${testGemini.output}`
                            : `失败 (${testGemini.latencyMs}ms): ${testGemini.error}`}
                    </div>
                    <div>
                      Host Proxy:{" "}
                      {testHostProxy.state === "idle"
                        ? "未测试"
                        : testHostProxy.state === "running"
                          ? "测试中..."
                          : testHostProxy.state === "ok"
                            ? `OK (${testHostProxy.latencyMs}ms): ${testHostProxy.output}`
                            : `失败 (${testHostProxy.latencyMs}ms): ${testHostProxy.error}`}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3">
                    <div>
                      <FieldLabel>OpenAI Base URL</FieldLabel>
                      <input
                        className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                        value={openaiBaseUrl}
                        onChange={(e) => setOpenaiBaseUrl(e.target.value)}
                        disabled={isRunning}
                        placeholder="https://api.openai.com"
                      />
                    </div>
                    <div>
                      <FieldLabel>OpenAI API Key {settings?.openai.apiKeySet ? "(已保存)" : ""}</FieldLabel>
                      <input
                        className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                        type="password"
                        value={openaiApiKey}
                        onChange={(e) => setOpenaiApiKey(e.target.value)}
                        disabled={isRunning}
                        placeholder="只需填一次；保存后不会回显"
                      />
                    </div>
                    <div>
                      <FieldLabel>Anthropic Base URL</FieldLabel>
                      <input
                        className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                        value={anthropicBaseUrl}
                        onChange={(e) => setAnthropicBaseUrl(e.target.value)}
                        disabled={isRunning}
                        placeholder="https://api.anthropic.com"
                      />
                    </div>
                    <div>
                      <FieldLabel>Anthropic API Key {settings?.anthropic.apiKeySet ? "(已保存)" : ""}</FieldLabel>
                      <input
                        className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                        type="password"
                        value={anthropicApiKey}
                        onChange={(e) => setAnthropicApiKey(e.target.value)}
                        disabled={isRunning}
                        placeholder="只需填一次；保存后不会回显"
                      />
                    </div>
                    <div>
                      <FieldLabel>Gemini Base URL</FieldLabel>
                      <input
                        className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                        value={geminiBaseUrl}
                        onChange={(e) => setGeminiBaseUrl(e.target.value)}
                        disabled={isRunning}
                        placeholder="https://generativelanguage.googleapis.com"
                      />
                    </div>
                    <div>
                      <FieldLabel>Gemini API Key {settings?.gemini.apiKeySet ? "(已保存)" : ""}</FieldLabel>
                      <input
                        className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                        type="password"
                        value={geminiApiKey}
                        onChange={(e) => setGeminiApiKey(e.target.value)}
                        disabled={isRunning}
                        placeholder="只需填一次；保存后不会回显"
                      />
                    </div>
                    <div>
                      <FieldLabel>Host Proxy Base URL (默认)</FieldLabel>
                      <input
                        className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                        value={hostProxyBaseUrl}
                        onChange={(e) => setHostProxyBaseUrl(e.target.value)}
                        disabled={isRunning}
                        placeholder="http://localhost:8000"
                      />
                    </div>
                    <div>
                      <FieldLabel>Host Proxy API Key {settings?.host_proxy.apiKeySet ? "(已保存)" : "(可选)"}</FieldLabel>
                      <input
                        className="mt-1 w-full rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm outline-none focus:border-neutral-600"
                        type="password"
                        value={hostProxyApiKey}
                        onChange={(e) => setHostProxyApiKey(e.target.value)}
                        disabled={isRunning}
                        placeholder="可选：代理也可用 Bearer token"
                      />
                    </div>
                  </div>
                </div>
              </Collapsible>

              <Collapsible title="模型列表" hint="拉取可用模型名" defaultOpen={false}>
                <div className="grid gap-2 text-xs text-neutral-400">
                  <div className="flex items-center justify-between gap-2 rounded-md border border-neutral-800 bg-neutral-950 px-2 py-2">
                    <div>OpenAI: {modelState.openai.statusText}</div>
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                      onClick={() => void refreshModels("openai")}
                      disabled={isRunning}
                    >
                      拉取
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-md border border-neutral-800 bg-neutral-950 px-2 py-2">
                    <div>Anthropic: {modelState.anthropic.statusText}</div>
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                      onClick={() => void refreshModels("anthropic")}
                      disabled={isRunning}
                    >
                      拉取
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-md border border-neutral-800 bg-neutral-950 px-2 py-2">
                    <div>Gemini: {modelState.gemini.statusText}</div>
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                      onClick={() => void refreshModels("gemini")}
                      disabled={isRunning}
                    >
                      拉取
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-md border border-neutral-800 bg-neutral-950 px-2 py-2">
                    <div>Host Proxy: {modelState.host_proxy.statusText}</div>
                    <button
                      className="rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs hover:bg-neutral-900 disabled:opacity-50"
                      onClick={() => void refreshModels("host_proxy")}
                      disabled={isRunning}
                    >
                      拉取
                    </button>
                  </div>
                </div>
              </Collapsible>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
