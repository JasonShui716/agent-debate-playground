import type { AgentConfig, DebateTurn } from "@/lib/types";

function clampTranscript(transcript: string, maxChars: number) {
  if (transcript.length <= maxChars) return transcript;
  return transcript.slice(transcript.length - maxChars);
}

export function buildDebateSystem(agent: AgentConfig) {
  const parts: string[] = [];
  parts.push(`You are "${agent.name}".`);
  parts.push(
    "You are participating in a structured debate. Be direct, rigorous, and respond to previous points.",
  );
  parts.push("Avoid meta commentary about being an AI or about policies.");
  parts.push("Keep it readable with short paragraphs and numbered points when helpful.");
  parts.push("Do not include Markdown code fences unless strictly necessary.");
  // Keep this provider-agnostic. Persona / tone / length requirements belong in agent.systemPrompt.
  parts.push("Always engage with the transcript; do not reply with only a self-introduction or a single generic sentence.");
  parts.push("Do not repeat your previous message verbatim; incorporate new points from the latest turns.");
  if (agent.systemPrompt?.trim()) parts.push(agent.systemPrompt.trim());
  return parts.join("\n");
}

export function buildDebateUserPrompt(params: {
  topic: string;
  round: number;
  totalRounds: number;
  agent: AgentConfig;
  transcript: DebateTurn[];
  maxTranscriptChars: number;
}) {
  const { topic, round, totalRounds, agent, transcript, maxTranscriptChars } = params;
  const remainingRounds = Math.max(0, totalRounds - round + 1);
  const transcriptForDebate = transcript.filter((t) => t.role !== "judge");
  const transcriptText =
    transcriptForDebate.length === 0
      ? "(No prior messages yet.)"
      : clampTranscript(
          transcriptForDebate
            .map((t) => {
              const who = t.role === "human" ? "Human" : t.agentName;
              return `${who} (Round ${t.round}): ${t.content}`.trim();
            })
            .join("\n\n"),
          maxTranscriptChars,
        );

  // Single shared prompt for all agents. Any per-agent constraints should be set in agent.systemPrompt.
  // We keep "phase" as light guidance only, not hard formatting rules.
  const phaseHint =
    remainingRounds === 2
      ? "You are near the end. Start converging and summarizing."
      : remainingRounds === 1
        ? "Final round. State your final stance clearly."
        : "Continue the debate with new substance.";

  return [
    `Debate topic: ${topic.trim()}`,
    "",
    `Current round: ${round}`,
    `You are: ${agent.name}`,
    "",
    "Transcript so far:",
    transcriptText,
    "",
    phaseHint,
    "",
    "Your task:",
    "1) Respond to the latest arguments in the transcript.",
    "2) Add at least one new substantive point (evidence, counterexample, or framing).",
    "3) Keep it readable and structured.",
  ].join("\n");
}
