import { prisma } from '@openlinear/db';
import { assertProjectAccess } from './ownership';
import { alreadySynced, issueDescription, type ExternalIssue } from './issue-sync';
import { bulkCreateTasks } from './tasks';

export async function syncExternalIssues(input: {
  userId: string;
  projectId: string;
  issues: ExternalIssue[];
}): Promise<{ imported: number; skipped: number; total: number }> {
  await assertProjectAccess(input.projectId, input.userId, 'full');

  const existing = await prisma.task.findMany({
    where: { projectId: input.projectId },
    select: { description: true },
  });

  const pending = input.issues.filter((issue) =>
    !existing.some((task) => alreadySynced(task.description, issue.source, issue.key)),
  );

  if (pending.length === 0) {
    return { imported: 0, skipped: input.issues.length, total: input.issues.length };
  }

  const result = await bulkCreateTasks({
    userId: input.userId,
    projectId: input.projectId,
    dryRun: false,
    tasks: pending.map((issue) => ({
      title: issue.title,
      description: issueDescription(issue),
      status: issue.status,
      priority: issue.priority,
    })),
  });

  const created = result.created ?? [];
  const failed = result.failed ?? [];
  return {
    imported: created.length,
    skipped: input.issues.length - pending.length + failed.length,
    total: input.issues.length,
  };
}
