import path from "node:path";
import { getDataDir, readJsonFile, writeJsonFileAtomic } from "@/lib/data";

export type ProviderSettings = {
  openai: { apiKey?: string; baseUrl?: string };
  anthropic: { apiKey?: string; baseUrl?: string };
  gemini: { apiKey?: string; baseUrl?: string };
  host_proxy: { apiKey?: string; baseUrl?: string };
};

const DEFAULT_SETTINGS: ProviderSettings = {
  openai: { baseUrl: "https://api.openai.com" },
  anthropic: { baseUrl: "https://api.anthropic.com" },
  gemini: { baseUrl: "https://generativelanguage.googleapis.com" },
  host_proxy: { baseUrl: "" },
};

function settingsPath(sessionId: string) {
  return path.join(getDataDir(), "sessions", sessionId, "settings.json");
}

export async function loadSettings(sessionId: string): Promise<ProviderSettings> {
  const p = settingsPath(sessionId);
  const s = await readJsonFile<ProviderSettings>(p, DEFAULT_SETTINGS);
  // Merge defaults to handle older versions.
  return {
    openai: { ...DEFAULT_SETTINGS.openai, ...(s.openai || {}) },
    anthropic: { ...DEFAULT_SETTINGS.anthropic, ...(s.anthropic || {}) },
    gemini: { ...DEFAULT_SETTINGS.gemini, ...((s as Partial<ProviderSettings>)?.gemini || {}) },
    host_proxy: { ...DEFAULT_SETTINGS.host_proxy, ...(s.host_proxy || {}) },
  };
}

export async function saveSettings(sessionId: string, next: ProviderSettings) {
  await writeJsonFileAtomic(settingsPath(sessionId), next);
}

export function publicSettings(s: ProviderSettings) {
  return {
    openai: { baseUrl: s.openai.baseUrl || "", apiKeySet: Boolean(s.openai.apiKey?.trim()) },
    anthropic: { baseUrl: s.anthropic.baseUrl || "", apiKeySet: Boolean(s.anthropic.apiKey?.trim()) },
    gemini: { baseUrl: s.gemini.baseUrl || "", apiKeySet: Boolean(s.gemini.apiKey?.trim()) },
    host_proxy: { baseUrl: s.host_proxy.baseUrl || "", apiKeySet: Boolean(s.host_proxy.apiKey?.trim()) },
  };
}
