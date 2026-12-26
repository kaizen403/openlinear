import { z } from 'zod';

export const syncIssuesBodySchema = z.object({
  projectId: z.string().uuid(),
});

export const linearSyncBodySchema = syncIssuesBodySchema.extend({
  apiKey: z.string().trim().min(1, 'Linear API key is required').max(200),
});

export type SyncIssuesBody = z.infer<typeof syncIssuesBodySchema>;
export type LinearSyncBody = z.infer<typeof linearSyncBodySchema>;
