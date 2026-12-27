import { z } from 'zod';

/**
 * FE-02: the agent runners the execution engine knows (sidecar
 * `resolveAgentId`). Stored canonical; the aliases the sidecar has always
 * accepted are normalized here so a stored value is always one of the known runners.
 * Anything else is a validation error instead of a run that fails later with
 * INVALID_RUNNER.
 */
export const RUNNER_IDS = ['opencode', 'claude-code', 'codex', 'cursor', 'grok', 'github-copilot', 'antigravity', 'kiro', 'pi', 'muse', 'fx', 'acp'] as const;
export type RunnerIdValue = (typeof RUNNER_IDS)[number];

const ALIASES: Readonly<Record<string, RunnerIdValue>> = {
  opencode: 'opencode',
  'claude-code': 'claude-code',
  claude: 'claude-code',
  codex: 'codex',
  openai: 'codex',
  'openai-codex': 'codex',
  cursor: 'cursor',
  grok: 'grok',
  'github-copilot': 'github-copilot',
  copilot: 'github-copilot',
  githubCopilot: 'github-copilot',
  githubcopilot: 'github-copilot',
  antigravity: 'antigravity',
  kiro: 'kiro',
  pi: 'pi',
  muse: 'muse',
  fx: 'fx',
  acp: 'acp',
  acpRegistry: 'acp',
};

export const runnerIdSchema = z.preprocess(
  (value) => (typeof value === 'string' ? ALIASES[value.trim().toLowerCase()] ?? value : value),
  z.enum(RUNNER_IDS, { errorMap: () => ({ message: `Agent must be one of ${RUNNER_IDS.join(', ')}` }) }),
);
