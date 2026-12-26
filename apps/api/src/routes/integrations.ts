import { Router, type Response } from 'express';
import { requireAuth, type AuthRequest } from '../middleware/auth';
import { validateBody, type ValidatedRequest } from '../middleware/validate';
import { getJiraCliStatus, listJiraCliIssues } from '../services/jira-cli';
import { listLinearIssues } from '../services/linear-api';
import { syncExternalIssues } from '../services/integrations';
import {
  linearSyncBodySchema,
  syncIssuesBodySchema,
  type LinearSyncBody,
  type SyncIssuesBody,
} from '../schemas/integrations';

const router: Router = Router();

router.get('/jira', requireAuth, async (_req: AuthRequest, res: Response) => {
  res.json(await getJiraCliStatus());
});

router.get('/jira/issues', requireAuth, async (_req: AuthRequest, res: Response) => {
  const issues = await listJiraCliIssues();
  res.json({ issues });
});

router.post(
  '/jira/sync',
  requireAuth,
  validateBody(syncIssuesBodySchema),
  async (req: AuthRequest & ValidatedRequest<SyncIssuesBody>, res: Response) => {
    const issues = await listJiraCliIssues();
    const result = await syncExternalIssues({
      userId: req.userId!,
      projectId: req.validBody!.projectId,
      issues,
    });
    res.json(result);
  },
);

router.post(
  '/linear/sync',
  requireAuth,
  validateBody(linearSyncBodySchema),
  async (req: AuthRequest & ValidatedRequest<LinearSyncBody>, res: Response) => {
    const issues = await listLinearIssues(req.validBody!.apiKey);
    const result = await syncExternalIssues({
      userId: req.userId!,
      projectId: req.validBody!.projectId,
      issues,
    });
    res.json(result);
  },
);

export default router;
