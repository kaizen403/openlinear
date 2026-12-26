import { apiFetch } from './fetch';
import type { Project, ProjectAccess, ProjectPermission } from './types';

export interface DetectedLocalProject {
  name: string;
  path: string;
  repoUrl: string | null;
  projectId: string | null;
}

export interface DetectedGitHubProject {
  name: string;
  fullName: string;
  repoUrl: string;
  defaultBranch: string;
  private: boolean;
  description: string | null;
  localPath: string | null;
  projectId: string | null;
}

export interface DetectedProjectsResult {
  githubAuthenticated: boolean;
  githubLogin: string | null;
  local: DetectedLocalProject[];
  github: DetectedGitHubProject[];
}

export async function fetchDetectedProjects(workspaceId?: string): Promise<DetectedProjectsResult> {
  const params = new URLSearchParams();
  if (workspaceId) params.set('workspaceId', workspaceId);
  const qs = params.toString();
  return apiFetch<DetectedProjectsResult>(`/api/projects/detect${qs ? `?${qs}` : ''}`);
}

export async function adoptDetectedProject(data: {
  workspaceId?: string;
  source: 'local' | 'github';
  path?: string;
  repoUrl?: string;
}): Promise<Project> {
  return apiFetch<Project>('/api/projects/detect/adopt', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function fetchProjects(filters?: { teamId?: string; workspaceId?: string; fields?: string[] }): Promise<Project[]> {
  const params = new URLSearchParams();
  if (filters?.teamId) params.set('teamId', filters.teamId);
  if (filters?.workspaceId) params.set('workspaceId', filters.workspaceId);
  if (filters?.fields?.length) params.set('fields', filters.fields.join(','));
  const qs = params.toString();
  return apiFetch<Project[]>(`/api/projects${qs ? `?${qs}` : ''}`);
}

export async function createProject(data: {
  name: string;
  workspaceId?: string;
  description?: string;
  status?: string;
  color?: string;
  icon?: string;
  teamIds?: string[];
  startDate?: string;
  targetDate?: string;
  leadId?: string;
  repoUrl?: string;
  repositoryId?: string;
  defaultBranch?: string;
  localPath?: string;
}): Promise<Project> {
  return apiFetch<Project>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateProject(
  id: string,
  data: Partial<{
    name: string;
    description: string | null;
    status: string;
    color: string;
    icon: string | null;
    teamIds: string[];
    startDate: string | null;
    targetDate: string | null;
    leadId: string | null;
    repoUrl: string | null;
    localPath: string | null;
    /** FE-02: one of the runner ids (`lib/api/runners`), or null for OpenCode. */
    defaultAgent: string | null;
  }>,
): Promise<Project> {
  return apiFetch<Project>(`/api/projects/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function deleteProject(id: string): Promise<void> {
  await apiFetch<void>(`/api/projects/${id}`, { method: 'DELETE' });
}

export async function fetchProjectAccess(projectId: string): Promise<ProjectAccess[]> {
  return apiFetch<ProjectAccess[]>(`/api/projects/${projectId}/access`);
}

export async function grantProjectAccess(
  projectId: string,
  userId: string,
  permission: ProjectPermission,
): Promise<ProjectAccess> {
  return apiFetch<ProjectAccess>(`/api/projects/${projectId}/access`, {
    method: 'POST',
    body: JSON.stringify({ userId, permission }),
  });
}

export async function revokeProjectAccess(projectId: string, userId: string): Promise<void> {
  await apiFetch<void>(`/api/projects/${projectId}/access/${userId}`, { method: 'DELETE' });
}
