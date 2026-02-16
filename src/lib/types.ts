export type AgentProvider = "openai" | "anthropic" | "gemini" | "host_proxy";

export type ReasoningEffort = "auto" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh";

export type AgentConfig = {
  id: string;
  name: string;
  provider: AgentProvider;
  model: string;
  baseUrl?: string; // optional override; provider base host (openai/anthropic/gemini/host_proxy)
  apiKey?: string; // optional override; normally stored server-side per session
  systemPrompt?: string;
  temperature?: number; // 0..2
  maxTokens?: number; // provider-specific cap

  // OpenAI Chat Completions: reasoning_effort knob (GPT-5.x reasoning models).
  reasoningEffort?: ReasoningEffort;
  // Anthropic Messages: extended thinking mode budget.
  thinkingBudgetTokens?: number;

  // Optional server-side web search augmentation.
  webSearchEnabled?: boolean;
  webSearchMaxResults?: number;
  webSearchQueryHint?: string;
};

export type DebateRequest = {
  topic: string;
  rounds: number;
  agents: AgentConfig[];
  maxTranscriptChars?: number;
};

export type DebateTurn = {
  round: number;
  agentId: string;
  agentName: string;
  content: string;
  role?: "agent" | "human" | "judge";
  createdAtMs?: number;
};
