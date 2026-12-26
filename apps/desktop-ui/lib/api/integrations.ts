import { apiFetch } from './fetch';

export interface JiraIntegrationStatus {
  connected: boolean;
  account: string | null;
  server: string | null;
}

export interface SyncIssuesResult {
  imported: number;
  skipped: number;
  total: number;
}

export function fetchJiraIntegrationStatus(): Promise<JiraIntegrationStatus> {
  return apiFetch<JiraIntegrationStatus>('/api/integrations/jira');
}

export function syncJiraIssues(projectId: string): Promise<SyncIssuesResult> {
  return apiFetch<SyncIssuesResult>('/api/integrations/jira/sync', {
    method: 'POST',
    body: JSON.stringify({ projectId }),
  });
}

export function syncLinearIssues(projectId: string, apiKey: string): Promise<SyncIssuesResult> {
  return apiFetch<SyncIssuesResult>('/api/integrations/linear/sync', {
    method: 'POST',
    body: JSON.stringify({ projectId, apiKey }),
  });
}
