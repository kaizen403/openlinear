import { describe, expect, it } from 'vitest';
import { alreadySynced, issueDescription, mapIssuePriority, mapIssueStatus } from './issue-sync';

describe('issue sync mapping', () => {
  it('maps common tracker statuses and priorities', () => {
    expect(mapIssueStatus('To Do')).toBe('todo');
    expect(mapIssueStatus('In Progress')).toBe('in_progress');
    expect(mapIssueStatus('Done')).toBe('done');
    expect(mapIssueStatus('Canceled')).toBe('cancelled');
    expect(mapIssuePriority('Highest')).toBe('high');
    expect(mapIssuePriority('Low')).toBe('low');
    expect(mapIssuePriority('Medium')).toBe('medium');
  });

  it('marks imported issues so a second sync can skip them', () => {
    const description = issueDescription({
      source: 'jira',
      key: 'KAN-1',
      title: 'Create your first tasks',
      description: 'Start here',
      status: 'todo',
      priority: 'medium',
    });
    expect(description.startsWith('jira:KAN-1')).toBe(true);
    expect(alreadySynced(description, 'jira', 'KAN-1')).toBe(true);
    expect(alreadySynced(description, 'jira', 'KAN-2')).toBe(false);
  });
});
