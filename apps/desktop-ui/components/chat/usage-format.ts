import type { ChatBudgetDimension, ChatBudgetScope, ChatBudgetStatus, ChatCostBasis, ChatTurnUsage, ModelUsageGroup, ModelUsageTotals } from "@/lib/api/chat";
import type { SessionUsage } from "@/hooks/chat-stream-state";

/**
 * Usage copy for Home Chat. Unknown cost always reads "cost unknown" — it is
 * never rendered as $0 — and estimated costs (operator price snapshot) are
 * marked with "≈".
 */

const UNKNOWN_COST = "cost unknown";

export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  if (abs < 1000) return String(Math.round(value));
  if (abs < 10_000) return `${(value / 1000).toFixed(1)}k`;
  if (abs < 1_000_000) return `${Math.round(value / 1000)}k`;
  return `${(value / 1_000_000).toFixed(abs < 10_000_000 ? 2 : 1)}M`;
}

export function formatExactCount(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** Dollars: two decimals from $1, up to four below it (chat turns cost fractions of a cent). */
export function formatUsd(value: number): string {
  if (value === 0) return "$0.00";
  if (Math.abs(value) < 0.0001) return "< $0.0001";
  if (Math.abs(value) >= 1) return `$${value.toFixed(2)}`;
  return `$${value.toFixed(4).replace(/0{1,2}$/, "")}`;
}

/** Turn cost: "cost unknown", "$0.0123" (provider-reported) or "≈ $0.0123" (estimated). */
export function formatTurnCost(usage: Pick<ChatTurnUsage, "costUsd" | "costBasis">): string {
  if (typeof usage.costUsd !== "number" || !Number.isFinite(usage.costUsd)) return UNKNOWN_COST;
  const estimated = usage.costBasis !== "provider_reported";
  return `${estimated ? "≈ " : ""}${formatUsd(usage.costUsd)}`;
}

function costBasisLabel(basis: ChatCostBasis | undefined): string {
  switch (basis) {
    case "provider_reported":
      return "reported by the provider";
    case "estimated":
      return "estimated from the configured price list";
    case "mixed":
      return "part reported, part estimated";
    default:
      return "no price available";
  }
}

export interface UsageCopy {
  /** Compact one-liner. */
  label: string;
  /** Full sentence(s) for the expanded view and screen readers. */
  lines: string[];
}

export function describeTurnUsage(usage: ChatTurnUsage): UsageCopy {
  const parts = [`${formatTokenCount(usage.totalTokens)} tokens`];
  const cacheRead = typeof usage.cacheReadTokens === "number" ? usage.cacheReadTokens : null;
  if (cacheRead !== null && cacheRead > 0) parts.push(`${formatTokenCount(cacheRead)} cached`);
  parts.push(formatTurnCost(usage));

  const lines = [
    `Input ${formatExactCount(usage.inputTokens)} tokens${cacheRead !== null ? ` (${formatExactCount(cacheRead)} read from cache)` : ""}`,
    `Output ${formatExactCount(usage.outputTokens)} tokens${typeof usage.reasoningTokens === "number" && usage.reasoningTokens > 0 ? ` (${formatExactCount(usage.reasoningTokens)} reasoning)` : ""}`,
  ];
  if (typeof usage.modelCalls === "number") {
    lines.push(`${usage.modelCalls} model call${usage.modelCalls === 1 ? "" : "s"}${usage.coverage === "partial" ? "; some did not report usage, so totals are a lower bound" : ""}`);
  }
  lines.push(
    typeof usage.costUsd === "number"
      ? `Cost ${formatTurnCost(usage)} (${costBasisLabel(usage.costBasis)})`
      : "Cost unknown: no price is configured for this model",
  );
  return { label: parts.join(" · "), lines };
}

export function describeSessionUsage(usage: SessionUsage): UsageCopy {
  const tokens = `${usage.tokensIncomplete || usage.turnsWithoutUsage > 0 ? "≥ " : ""}${formatTokenCount(usage.totalTokens)} tokens`;
  let cost: string;
  if (usage.knownCostUsd === null) cost = UNKNOWN_COST;
  else if (usage.costIncomplete) cost = `≥ ${formatUsd(usage.knownCostUsd)} (some cost unknown)`;
  else cost = `${usage.costEstimated ? "≈ " : ""}${formatUsd(usage.knownCostUsd)}`;

  const lines = [
    `${usage.turns} repl${usage.turns === 1 ? "y" : "ies"} with usage: ${formatExactCount(usage.inputTokens)} input, ${formatExactCount(usage.outputTokens)} output tokens`,
  ];
  if (usage.cacheReadTokens !== null) lines.push(`${formatExactCount(usage.cacheReadTokens)} input tokens read from cache`);
  if (usage.turnsWithoutUsage > 0) {
    lines.push(`${usage.turnsWithoutUsage} repl${usage.turnsWithoutUsage === 1 ? "y" : "ies"} reported no usage (failed, stopped or not metered)`);
  }
  lines.push(`Cost: ${cost}`);
  return { label: `${tokens} · ${cost}`, lines };
}

export function describeReportCost(totals: ModelUsageTotals): string {
  const { knownUsd, coverage, byBasis } = totals.cost;
  if (knownUsd === null || coverage === "none") return UNKNOWN_COST;
  if (coverage === "partial") {
    return `≥ ${formatUsd(knownUsd)} (${byBasis.unknown} call${byBasis.unknown === 1 ? "" : "s"} with unknown cost)`;
  }
  return `${byBasis.estimated > 0 ? "≈ " : ""}${formatUsd(knownUsd)}`;
}

function describeDimension(dimension: ChatBudgetDimension, unit: "usd" | "tokens"): string {
  const format = unit === "usd" ? formatUsd : (value: number) => `${formatTokenCount(value)} tokens`;
  const lowerBound = dimension.coverage === "partial" ? "≥ " : "";
  const held = dimension.held > 0 ? `, ${format(dimension.held)} reserved by replies in progress` : "";
  const unpriced = dimension.coverage === "partial"
    ? ` (${dimension.uncountedCalls} call${dimension.uncountedCalls === 1 ? "" : "s"} ${unit === "usd" ? "without a price" : "without token counts"})`
    : "";
  return `${lowerBound}${format(dimension.spent)} of ${format(dimension.limit)} used${held}${unpriced}`;
}

const STATE_COPY: Record<ChatBudgetScope["state"], string> = {
  unlimited: "no limit",
  ok: "within the limit",
  warning: "almost used up",
  exceeded: "used up",
};

function describeScope(label: string, scope: ChatBudgetScope): string[] {
  if (scope.state === "unlimited") return [];
  if (!scope.amountsVisible) return [`${label}: ${STATE_COPY[scope.state]}`];
  const lines: string[] = [];
  if (scope.usd) lines.push(`${label}: ${describeDimension(scope.usd, "usd")}`);
  if (scope.tokens) lines.push(`${label}: ${describeDimension(scope.tokens, "tokens")}`);
  return lines;
}

/**
 * Monthly chat budget lines for the usage view. Null when no cap applies.
 * Workspace amounts are only present for owners/admins; members see the state.
 */
export function describeBudget(budget: ChatBudgetStatus): UsageCopy | null {
  if (budget.state === "unlimited") return null;
  const resets = new Date(budget.period.end).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const lines = [...describeScope("You", budget.user), ...describeScope("Workspace", budget.workspace)];
  const hasUsdCap = Boolean(budget.user.usd || budget.workspace.usd) || !budget.workspace.amountsVisible;
  if (!budget.costPriceable && hasUsdCap) {
    lines.push(budget.unknownCostPolicy === "block"
      ? "This model has no price, so replies are blocked while a spending cap applies."
      : "This model has no price, so spending caps can't limit replies; token caps still apply.");
  }
  lines.push(`Resets ${resets}.`);
  const label = budget.state === "exceeded"
    ? "Chat budget used up"
    : budget.state === "warning"
      ? "Chat budget almost used up"
      : "Chat budget within limits";
  return { label, lines };
}

export function formatPercent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "n/a";
  return `${Math.round(rate * 100)}%`;
}

const PROVIDER_LABELS: Record<string, string> = {
  fireworks: "Fireworks",
  openai: "OpenAI",
  azure_openai: "Azure OpenAI",
  openrouter: "OpenRouter",
  anthropic: "Anthropic",
  moonshot: "Moonshot",
  deepseek: "DeepSeek",
  together: "Together",
  groq: "Groq",
  openai_compatible: "OpenAI-compatible",
  codex: "Codex",
  claudeAgent: "Claude",
  grok: "Grok",
  opencode: "OpenCode",
  cursor: "Cursor",
  githubCopilot: "GitHub Copilot",
  antigravity: "Antigravity",
  kiro: "Kiro",
  pi: "Pi",
  muse: "Muse Code",
  fx: "fx",
  acpRegistry: "ACP Registry",
  acp: "ACP Registry",
  local: "Local",
};

export function providerDisplayName(
  provider: string,
  detected: ReadonlyArray<{ id: string; displayName: string }> = [],
): string {
  const match = detected.find((item) => item.id === provider);
  if (match?.displayName) return match.displayName;
  if (PROVIDER_LABELS[provider]) return PROVIDER_LABELS[provider];
  const driver = provider.split("-")[0] ?? provider;
  return PROVIDER_LABELS[driver] ?? provider;
}

export interface ProviderUsageRow {
  provider: string;
  label: string;
  calls: number;
  models: string[];
  totals: ModelUsageTotals;
}

function emptyTotals(): ModelUsageTotals {
  return {
    calls: 0,
    callsWithUsage: 0,
    callsWithoutUsage: 0,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
    cacheHitRate: null,
    cost: { knownUsd: null, coverage: "none", byBasis: { provider_reported: 0, estimated: 0, unknown: 0 } },
  };
}

function addNullable(left: number | null, right: number | null): number | null {
  if (left === null && right === null) return null;
  return (left ?? 0) + (right ?? 0);
}

function mergeTotals(left: ModelUsageTotals, right: ModelUsageTotals): ModelUsageTotals {
  const byBasis = {
    provider_reported: left.cost.byBasis.provider_reported + right.cost.byBasis.provider_reported,
    estimated: left.cost.byBasis.estimated + right.cost.byBasis.estimated,
    unknown: left.cost.byBasis.unknown + right.cost.byBasis.unknown,
  };
  const known = byBasis.provider_reported + byBasis.estimated;
  const calls = left.calls + right.calls;
  const knownUsd = known > 0 ? (left.cost.knownUsd ?? 0) + (right.cost.knownUsd ?? 0) : null;
  const inputTokens = addNullable(left.inputTokens, right.inputTokens);
  const cacheReadTokens = addNullable(left.cacheReadTokens, right.cacheReadTokens);
  return {
    calls,
    callsWithUsage: left.callsWithUsage + right.callsWithUsage,
    callsWithoutUsage: left.callsWithoutUsage + right.callsWithoutUsage,
    inputTokens,
    outputTokens: addNullable(left.outputTokens, right.outputTokens),
    cacheReadTokens,
    cacheWriteTokens: addNullable(left.cacheWriteTokens, right.cacheWriteTokens),
    reasoningTokens: addNullable(left.reasoningTokens, right.reasoningTokens),
    cacheHitRate: inputTokens && cacheReadTokens !== null ? cacheReadTokens / inputTokens : null,
    cost: {
      knownUsd: knownUsd === null ? null : Math.round(knownUsd * 1e6) / 1e6,
      coverage: calls === 0 || known === 0 ? "none" : known === calls ? "complete" : "partial",
      byBasis,
    },
  };
}

/** Roll model groups up to one row per provider, keeping detected providers even at zero calls. */
export function groupUsageByProvider(
  groups: readonly ModelUsageGroup[],
  detected: ReadonlyArray<{ id: string; displayName: string }> = [],
): ProviderUsageRow[] {
  const rows = new Map<string, ProviderUsageRow>();
  for (const item of detected) {
    rows.set(item.id, {
      provider: item.id,
      label: item.displayName || providerDisplayName(item.id, detected),
      calls: 0,
      models: [],
      totals: emptyTotals(),
    });
  }
  for (const group of groups) {
    const current = rows.get(group.provider) ?? {
      provider: group.provider,
      label: providerDisplayName(group.provider, detected),
      calls: 0,
      models: [],
      totals: emptyTotals(),
    };
    current.totals = mergeTotals(current.totals, group);
    current.calls = current.totals.calls;
    if (group.model && !current.models.includes(group.model)) current.models.push(group.model);
    rows.set(group.provider, current);
  }
  const detectedIds = new Set(detected.map((item) => item.id));
  return [...rows.values()].sort((left, right) => {
    const leftDetected = detectedIds.has(left.provider) ? 0 : 1;
    const rightDetected = detectedIds.has(right.provider) ? 0 : 1;
    if (leftDetected !== rightDetected) return leftDetected - rightDetected;
    if (right.calls !== left.calls) return right.calls - left.calls;
    return left.label.localeCompare(right.label);
  });
}
