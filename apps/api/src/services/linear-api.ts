import { HttpError } from '../errors';
import { mapIssuePriority, mapIssueStatus, type ExternalIssue } from './issue-sync';

const LINEAR_GRAPHQL = 'https://api.linear.app/graphql';

interface LinearIssueNode {
  identifier?: string;
  title?: string;
  description?: string | null;
  priority?: number;
  state?: { name?: string; type?: string };
}

function linearPriority(value: number | undefined): ExternalIssue['priority'] {
  if (value === 1 || value === 2) return 'high';
  if (value === 4) return 'low';
  return 'medium';
}

function linearStatus(state: LinearIssueNode['state']): ExternalIssue['status'] {
  const type = (state?.type ?? '').toLowerCase();
  if (type === 'completed') return 'done';
  if (type === 'canceled') return 'cancelled';
  if (type === 'started') return 'in_progress';
  return mapIssueStatus(state?.name);
}

export async function listLinearIssues(apiKey: string): Promise<ExternalIssue[]> {
  const response = await fetch(LINEAR_GRAPHQL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: apiKey,
    },
    body: JSON.stringify({
      query: `query OpenLinearSync {
        issues(first: 100) {
          nodes { identifier title description priority state { name type } }
        }
      }`,
    }),
  });

  if (response.status === 401 || response.status === 403) {
    throw new HttpError(401, 'LINEAR_UNAUTHORIZED', 'Linear rejected that API key');
  }
  if (!response.ok) {
    throw new HttpError(502, 'LINEAR_UNAVAILABLE', 'Linear did not return issues');
  }

  const payload = await response.json() as {
    data?: { issues?: { nodes?: LinearIssueNode[] } };
    errors?: Array<{ message?: string }>;
  };
  if (payload.errors?.length) {
    throw new HttpError(502, 'LINEAR_UNAVAILABLE', payload.errors[0]?.message || 'Linear did not return issues');
  }

  return (payload.data?.issues?.nodes ?? []).flatMap((node) => {
    const key = node.identifier?.trim();
    const title = node.title?.trim();
    if (!key || !title) return [];
    return [{
      source: 'linear' as const,
      key,
      title,
      description: node.description?.trim() || null,
      status: linearStatus(node.state),
      priority: node.priority === undefined ? mapIssuePriority(null) : linearPriority(node.priority),
    }];
  });
}
