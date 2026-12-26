import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HttpError } from '../errors';
import { mapIssuePriority, mapIssueStatus, type ExternalIssue } from './issue-sync';

const execFileAsync = promisify(execFile);
const JIRA_TIMEOUT_MS = 20_000;
const JIRA_BIN_CANDIDATES = ['jira', '/opt/homebrew/bin/jira', '/usr/local/bin/jira'];

interface JiraCliIssue {
  key?: string;
  fields?: {
    summary?: string;
    description?: unknown;
    status?: { name?: string };
    priority?: { name?: string };
  };
}

async function runJira(args: string[]): Promise<string> {
  let lastError: unknown;
  for (const bin of JIRA_BIN_CANDIDATES) {
    try {
      const { stdout } = await execFileAsync(bin, args, {
        timeout: JIRA_TIMEOUT_MS,
        env: process.env,
        maxBuffer: 8 * 1024 * 1024,
      });
      return stdout;
    } catch (error) {
      lastError = error;
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      if (code !== 'ENOENT') break;
    }
  }
  const message = lastError instanceof Error ? lastError.message : 'Jira CLI failed';
  throw new HttpError(503, 'JIRA_CLI_UNAVAILABLE', 'Jira CLI is not available or is not signed in', { message });
}

function descriptionText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  return null;
}

export async function getJiraCliStatus(): Promise<{ connected: boolean; account: string | null; server: string | null }> {
  try {
    const account = (await runJira(['me'])).trim() || null;
    let server: string | null = null;
    try {
      const info = await runJira(['serverinfo']);
      const match = info.match(/https?:\/\/\S+/);
      server = match?.[0] ?? null;
    } catch {
      server = null;
    }
    return { connected: Boolean(account), account, server };
  } catch {
    return { connected: false, account: null, server: null };
  }
}

export async function listJiraCliIssues(): Promise<ExternalIssue[]> {
  const raw = await runJira(['issue', 'list', '--raw', '--paginate', '0:100']);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(502, 'JIRA_CLI_BAD_RESPONSE', 'Jira CLI returned an unreadable issue list');
  }
  if (!Array.isArray(parsed)) {
    throw new HttpError(502, 'JIRA_CLI_BAD_RESPONSE', 'Jira CLI returned an unreadable issue list');
  }

  return parsed.flatMap((item) => {
    const issue = item as JiraCliIssue;
    const key = issue.key?.trim();
    const title = issue.fields?.summary?.trim();
    if (!key || !title) return [];
    return [{
      source: 'jira' as const,
      key,
      title,
      description: descriptionText(issue.fields?.description),
      status: mapIssueStatus(issue.fields?.status?.name),
      priority: mapIssuePriority(issue.fields?.priority?.name),
    }];
  });
}
