export const PROVIDER_DRIVERS = [
  'codex',
  'claudeAgent',
  'grok',
  'opencode',
  'cursor',
  'githubCopilot',
  'antigravity',
  'kiro',
  'pi',
  'muse',
  'fx',
  'acpRegistry',
] as const;

export type ProviderDriver = (typeof PROVIDER_DRIVERS)[number];

export const DEFAULT_PROVIDER_IDS: readonly ProviderDriver[] = [
  'codex',
  'claudeAgent',
  'cursor',
  'grok',
  'opencode',
  'githubCopilot',
  'antigravity',
  'kiro',
  'pi',
  'muse',
  'fx',
];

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

export interface ProviderInstance {
  id: string;
  driver: ProviderDriver;
  displayName: string;
  enabled: boolean;
  accentColor?: string;
  config: ProviderInstanceConfig;
}

export interface ProviderStoreFile {
  version: 1;
  instances: ProviderInstance[];
  defaultModelSelection: ProviderModelSelection | null;
}

export type ProviderAuthStatus = 'authenticated' | 'unauthenticated' | 'unknown';

export interface ProviderAuth {
  status: ProviderAuthStatus;
  label: string | null;
  detail: string | null;
}

export interface ProviderRuntimePaths {
  homePath: string | null;
  shadowHomePath: string | null;
  effectiveHomePath: string | null;
}

export interface ProviderSnapshot extends ProviderInstance {
  installed: boolean;
  version: string | null;
  binary: string | null;
  status: 'ready' | 'disabled' | 'missing' | 'unauthenticated' | 'error';
  auth: ProviderAuth;
  message: string | null;
  runtimePaths: ProviderRuntimePaths;
  models: ProviderModel[];
  checkedAt: string;
}

export const DRIVER_LABELS: Readonly<Record<ProviderDriver, string>> = {
  codex: 'Codex',
  claudeAgent: 'Claude',
  grok: 'Grok',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  githubCopilot: 'GitHub Copilot',
  antigravity: 'Antigravity',
  kiro: 'Kiro',
  pi: 'Pi',
  muse: 'Muse Code',
  fx: 'fx',
  acpRegistry: 'ACP Registry',
};

export const DEFAULT_BINARY: Readonly<Record<ProviderDriver, string>> = {
  codex: 'codex',
  claudeAgent: 'claude',
  grok: 'grok',
  opencode: 'opencode',
  cursor: 'cursor-agent',
  githubCopilot: 'copilot',
  antigravity: 'agy',
  kiro: 'kiro-cli',
  pi: 'pi',
  muse: 'muse',
  fx: 'fx',
  acpRegistry: '',
};

export function emptyConfig(driver: ProviderDriver): ProviderInstanceConfig {
  return {
    binaryPath: DEFAULT_BINARY[driver],
    homePath: '',
    shadowHomePath: '',
    launchArgs: '',
    environment: {},
    customModels: [],
    hiddenModels: [],
    agentId: '',
  };
}

export function isProviderDriver(value: unknown): value is ProviderDriver {
  return typeof value === 'string' && (PROVIDER_DRIVERS as readonly string[]).includes(value);
}

export function usesAcpChat(driver: ProviderDriver): boolean {
  return driver === 'antigravity' || driver === 'acpRegistry';
}
