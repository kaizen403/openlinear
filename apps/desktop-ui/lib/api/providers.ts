import { apiFetch } from './fetch';

export type ProviderDriver =
  | 'codex'
  | 'claudeAgent'
  | 'grok'
  | 'opencode'
  | 'cursor'
  | 'githubCopilot'
  | 'antigravity'
  | 'kiro'
  | 'pi'
  | 'muse'
  | 'fx'
  | 'acpRegistry';

export interface ProviderCustomModel {
  slug: string;
  name: string;
}

export interface ProviderInstanceConfig {
  binaryPath: string;
  homePath: string;
  shadowHomePath: string;
  launchArgs: string;
  environment: Record<string, string>;
  customModels: ProviderCustomModel[];
  hiddenModels: string[];
  agentId: string;
}

export interface ProviderEffortOption {
  id: string;
  label: string;
}

export interface ProviderModel {
  slug: string;
  name: string;
  isCustom: boolean;
  hidden: boolean;
  efforts?: ProviderEffortOption[];
  defaultEffort?: string;
  contextWindow?: number;
  maxContextWindow?: number;
  supportsFast?: boolean;
}

export interface ProviderModelSelection {
  instanceId: string;
  model: string;
  effort?: string;
  contextWindow?: number;
  fast?: boolean;
}

export interface ProviderSnapshot {
  id: string;
  driver: ProviderDriver;
  displayName: string;
  enabled: boolean;
  accentColor: string | null;
  config: ProviderInstanceConfig;
  installed: boolean;
  version: string | null;
  status: 'ready' | 'disabled' | 'missing' | 'unauthenticated' | 'error';
  auth: { status: 'authenticated' | 'unauthenticated' | 'unknown'; label: string | null; detail: string | null };
  message: string | null;
  runtimePaths: { homePath: string | null; shadowHomePath: string | null; effectiveHomePath: string | null };
  models: ProviderModel[];
  checkedAt: string;
}

export interface ProviderListResponse {
  providers: ProviderSnapshot[];
  defaultModelSelection: ProviderModelSelection | null;
  checkedAt: string;
}

export function fetchProviders(): Promise<ProviderListResponse> {
  return apiFetch<ProviderListResponse>('/api/providers', { sidecar: true });
}

export function updateProvider(
  id: string,
  patch: { displayName?: string; enabled?: boolean; config?: Partial<ProviderInstanceConfig> },
): Promise<{ provider: ProviderSnapshot }> {
  return apiFetch<{ provider: ProviderSnapshot }>(`/api/providers/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
    sidecar: true,
  });
}

export function createProvider(input: { driver: ProviderDriver; displayName?: string; agentId?: string; binaryPath?: string }): Promise<{ provider: ProviderSnapshot }> {
  return apiFetch<{ provider: ProviderSnapshot }>('/api/providers', {
    method: 'POST',
    body: JSON.stringify(input),
    sidecar: true,
  });
}

export interface AcpRegistryAgent {
  id: string;
  name: string;
  version: string;
  icon: string | null;
  command: string | null;
  args: string[];
}

export function fetchAcpRegistry(): Promise<{ agents: AcpRegistryAgent[] }> {
  return apiFetch<{ agents: AcpRegistryAgent[] }>('/api/providers/acp-registry', { sidecar: true });
}

export function deleteProvider(id: string): Promise<{ removed: string }> {
  return apiFetch<{ removed: string }>(`/api/providers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    sidecar: true,
  });
}

export function saveProviderModelSelection(selection: ProviderModelSelection): Promise<{ defaultModelSelection: ProviderModelSelection }> {
  return apiFetch<{ defaultModelSelection: ProviderModelSelection }>('/api/providers/selection', {
    method: 'PUT',
    body: JSON.stringify(selection),
    sidecar: true,
  });
}

export function visibleModels(provider: ProviderSnapshot): ProviderModel[] {
  return (provider.models ?? []).filter((model) => !model.hidden);
}

export function contextOptionsFor(model: ProviderModel): number[] {
  const values = [model.contextWindow, model.maxContextWindow].filter((value): value is number => typeof value === 'number' && value > 0);
  return [...new Set(values)];
}

export function selectionForModel(
  instanceId: string,
  model: ProviderModel,
  previous?: ProviderModelSelection | null,
): ProviderModelSelection {
  const efforts = model.efforts ?? [];
  const effort = previous?.effort && efforts.some((item) => item.id === previous.effort)
    ? previous.effort
    : model.defaultEffort ?? efforts[0]?.id;
  const windows = contextOptionsFor(model);
  const contextWindow = previous?.contextWindow && windows.includes(previous.contextWindow)
    ? previous.contextWindow
    : model.contextWindow ?? windows[0];
  const fast = model.supportsFast ? Boolean(previous?.fast) : undefined;
  return {
    instanceId,
    model: model.slug,
    ...(effort ? { effort } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(typeof fast === 'boolean' ? { fast } : {}),
  };
}

export function resolveModelSelection(
  providers: ProviderSnapshot[],
  stored: ProviderModelSelection | null,
): ProviderModelSelection | null {
  if (stored) {
    const provider = providers.find((item) => item.id === stored.instanceId && item.enabled);
    const model = provider?.models.find((item) => item.slug === stored.model && !item.hidden);
    if (provider && model) return selectionForModel(provider.id, model, stored);
  }
  const fallbackOrder = ['codex', 'claudeAgent', 'cursor', 'grok', 'opencode', 'muse', 'githubCopilot', 'pi', 'kiro', 'fx', 'antigravity', 'acpRegistry'] as const;
  const ranked = [...providers].sort((left, right) => {
    const leftRank = fallbackOrder.indexOf(left.driver);
    const rightRank = fallbackOrder.indexOf(right.driver);
    return (leftRank === -1 ? fallbackOrder.length : leftRank) - (rightRank === -1 ? fallbackOrder.length : rightRank);
  });
  for (const provider of ranked) {
    if (!provider.enabled) continue;
    const models = visibleModels(provider);
    const model = provider.driver === 'opencode'
      ? models.find((item) => !/-free$/i.test(item.slug) && !/-free$/i.test(item.name)) ?? models[0]
      : models[0];
    if (model) return selectionForModel(provider.id, model);
  }
  return null;
}
