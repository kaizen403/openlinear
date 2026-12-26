export type SyncedIssueStatus = 'todo' | 'in_progress' | 'done' | 'cancelled';
export type SyncedIssuePriority = 'low' | 'medium' | 'high';

export interface ExternalIssue {
  source: 'jira' | 'linear';
  key: string;
  title: string;
  description: string | null;
  status: SyncedIssueStatus;
  priority: SyncedIssuePriority;
}

export function mapIssueStatus(name: string | null | undefined): SyncedIssueStatus {
  const value = (name ?? '').trim().toLowerCase();
  if (['done', 'closed', 'resolved', 'complete', 'completed'].includes(value)) return 'done';
  if (['cancelled', 'canceled', 'duplicate'].includes(value)) return 'cancelled';
  if (['in progress', 'in review', 'started', 'doing'].includes(value)) return 'in_progress';
  return 'todo';
}

export function mapIssuePriority(name: string | null | undefined): SyncedIssuePriority {
  const value = (name ?? '').trim().toLowerCase();
  if (['highest', 'high', 'urgent', 'blocker'].includes(value)) return 'high';
  if (['lowest', 'low'].includes(value)) return 'low';
  return 'medium';
}

export function syncMarker(source: ExternalIssue['source'], key: string): string {
  return `${source}:${key}`;
}

export function issueDescription(issue: ExternalIssue): string {
  const marker = syncMarker(issue.source, issue.key);
  const body = issue.description?.trim();
  const text = body ? `${marker}\n\n${body}` : marker;
  return text.length > 10000 ? text.slice(0, 10000) : text;
}

export function alreadySynced(description: string | null | undefined, source: ExternalIssue['source'], key: string): boolean {
  if (!description) return false;
  return description.split('\n', 1)[0]?.trim() === syncMarker(source, key);
}
