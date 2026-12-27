import type { RunnerId } from '@openlinear/execution-core';
import { HttpError } from '../lib/errors';

export function resolveAgentId(input: {
  taskAgent?: string | null;
  projectDefaultAgent?: string | null;
}): RunnerId {
  const raw = (input.taskAgent ?? input.projectDefaultAgent ?? 'opencode').trim().toLowerCase();
  if (raw === 'opencode') return 'opencode';
  if (raw === 'codex' || raw === 'openai' || raw === 'openai-codex') return 'codex';
  if (raw === 'claude-code' || raw === 'claude') return 'claude-code';
  if (raw === 'cursor' || raw === 'cursor-agent') return 'cursor';
  if (raw === 'grok') return 'grok';
  if (raw === 'github-copilot' || raw === 'copilot' || raw === 'githubcopilot') return 'github-copilot';
  if (raw === 'antigravity' || raw === 'agy') return 'antigravity';
  if (raw === 'kiro' || raw === 'kiro-cli') return 'kiro';
  if (raw === 'pi') return 'pi';
  if (raw === 'muse' || raw === 'muse-code') return 'muse';
  if (raw === 'fx') return 'fx';
  if (raw === 'acp' || raw === 'acpregistry' || raw === 'acp-registry') return 'acp';
  throw new HttpError(400, 'INVALID_RUNNER', 'The selected agent runner is unknown', { runner: raw });
}

/** The active legacy engine is OpenCode-only until coordinator migration. */
export function requireLegacyRunner(input: Parameters<typeof resolveAgentId>[0]): 'opencode' {
  const runner = resolveAgentId(input);
  if (runner !== 'opencode') {
    throw new HttpError(400, 'RUNNER_NOT_SUPPORTED', `The current execution engine does not support ${runner}`, {
      runner,
      supportedRunners: ['opencode'],
    });
  }
  return runner;
}
