import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireSidecarAuth } from '../auth/principal';
import { HttpError } from '../lib/errors';
import { isProviderChatError, runProviderChat } from '../providers/chat';
import { snapshotProvider } from '../providers/detect';
import { listProviderModels } from '../providers/models';
import { extraCodexShadowHome, ensureProviderStore, writeProviderStore } from '../providers/store';
import { fetchAcpRegistry } from '../providers/acp-registry';
import {
  isMalformedToolCallError,
  parseChatMessages as parseProtocolMessages,
  parseChatTools,
  type ProviderChatTool,
} from '../providers/tool-protocol';
import {
  DRIVER_LABELS,
  emptyConfig,
  isProviderDriver,
  type ProviderInstance,
  type ProviderModelSelection,
  type ProviderSnapshot,
} from '../providers/types';

function publicSnapshot(snapshot: ProviderSnapshot) {
  return {
    id: snapshot.id,
    driver: snapshot.driver,
    displayName: snapshot.displayName,
    enabled: snapshot.enabled,
    accentColor: snapshot.accentColor ?? null,
    config: snapshot.config,
    installed: snapshot.installed,
    version: snapshot.version,
    status: snapshot.status,
    auth: snapshot.auth,
    message: snapshot.message,
    runtimePaths: snapshot.runtimePaths,
    models: snapshot.models,
    checkedAt: snapshot.checkedAt,
  };
}

async function snapshotWithModels(instance: ProviderInstance, env: NodeJS.ProcessEnv): Promise<ProviderSnapshot> {
  const snapshot = await snapshotProvider(instance, env);
  const models = instance.enabled ? await listProviderModels(instance, env) : [];
  return { ...snapshot, models };
}

async function listSnapshots(env: NodeJS.ProcessEnv): Promise<ProviderSnapshot[]> {
  const store = ensureProviderStore(env);
  return Promise.all(store.instances.map((instance) => snapshotWithModels(instance, env)));
}

function parsePatch(body: unknown): Partial<Pick<ProviderInstance, 'displayName' | 'enabled' | 'accentColor'>> & { config?: Partial<ProviderInstance['config']> } {
  if (!body || typeof body !== 'object') throw new HttpError(400, 'INVALID_PROVIDER', 'Provider update body is required');
  const raw = body as Record<string, unknown>;
  const patch: ReturnType<typeof parsePatch> = {};
  if (typeof raw.displayName === 'string') patch.displayName = raw.displayName.trim();
  if (typeof raw.enabled === 'boolean') patch.enabled = raw.enabled;
  if (typeof raw.accentColor === 'string') patch.accentColor = raw.accentColor;
  if (raw.config && typeof raw.config === 'object') patch.config = raw.config as Partial<ProviderInstance['config']>;
  return patch;
}

function parseSelection(body: unknown): ProviderModelSelection {
  if (!body || typeof body !== 'object') throw new HttpError(400, 'INVALID_MODEL', 'Model selection is required');
  const raw = body as { instanceId?: unknown; model?: unknown; effort?: unknown; contextWindow?: unknown; fast?: unknown };
  const instanceId = typeof raw.instanceId === 'string' ? raw.instanceId.trim() : '';
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!instanceId || !model) throw new HttpError(400, 'INVALID_MODEL', 'Choose a provider and model');
  const effort = typeof raw.effort === 'string' ? raw.effort.trim() : '';
  const contextWindow = typeof raw.contextWindow === 'number' && Number.isFinite(raw.contextWindow) && raw.contextWindow > 0
    ? Math.round(raw.contextWindow)
    : undefined;
  if (effort && !/^[A-Za-z0-9._-]{1,32}$/.test(effort)) {
    throw new HttpError(400, 'INVALID_MODEL', 'Effort is invalid');
  }
  return {
    instanceId,
    model,
    ...(effort ? { effort } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(typeof raw.fast === 'boolean' ? { fast: raw.fast } : {}),
  };
}

export function parseChatMessages(value: unknown) {
  try {
    return parseProtocolMessages(value);
  } catch (error) {
    throw new HttpError(400, 'INVALID_CHAT', error instanceof Error ? error.message : 'Chat messages are required');
  }
}

function parseRequestTools(value: unknown): ProviderChatTool[] | undefined {
  try {
    return parseChatTools(value);
  } catch (error) {
    throw new HttpError(400, 'INVALID_CHAT', error instanceof Error ? error.message : 'Chat tools are invalid');
  }
}

export function createProvidersRouter(deps: { env?: NodeJS.ProcessEnv } = {}): Router {
  const env = deps.env ?? process.env;
  const router = Router();
  router.use(requireSidecarAuth);

  router.get('/acp-registry', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const agents = await fetchAcpRegistry();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ agents });
    } catch (error) {
      next(error);
    }
  });

  router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const store = ensureProviderStore(env);
      const providers = await listSnapshots(env);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        providers: providers.map(publicSnapshot),
        defaultModelSelection: store.defaultModelSelection,
        checkedAt: providers[0]?.checkedAt ?? new Date().toISOString(),
      });
    } catch (error) {
      next(error);
    }
  });

  router.put('/selection', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const selection = parseSelection(req.body);
      const store = ensureProviderStore(env);
      if (!store.instances.some((item) => item.id === selection.instanceId)) {
        throw new HttpError(404, 'PROVIDER_NOT_FOUND', 'Provider instance was not found');
      }
      store.defaultModelSelection = selection;
      writeProviderStore(store, env);
      res.json({ defaultModelSelection: selection });
    } catch (error) {
      next(error);
    }
  });

  router.post('/chat', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const selection = parseSelection(req.body);
      const messages = parseChatMessages(req.body?.messages);
      const context = typeof req.body?.context === 'string' ? req.body.context : undefined;
      const tools = parseRequestTools(req.body?.tools);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();
      const abort = new AbortController();
      req.on('close', () => abort.abort());
      try {
        const result = await runProviderChat({
          instanceId: selection.instanceId,
          model: selection.model,
          effort: selection.effort,
          contextWindow: selection.contextWindow,
          fast: selection.fast,
          messages,
          context,
          tools,
          env,
          signal: abort.signal,
          onDelta: (text) => {
            res.write(`event: assistant_delta\ndata: ${JSON.stringify({ type: 'assistant_delta', content: text })}\n\n`);
          },
        });
        if (result.kind === 'tool_calls') {
          res.write(`event: tool_calls\ndata: ${JSON.stringify({ type: 'tool_calls', calls: result.calls })}\n\n`);
        } else {
          res.write(`event: assistant_final\ndata: ${JSON.stringify({ type: 'assistant_final', content: result.content })}\n\n`);
        }
        res.write('event: done\ndata: {"type":"done"}\n\n');
        res.end();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Provider chat failed';
        const code = isMalformedToolCallError(error)
          ? error.code
          : isProviderChatError(error)
            ? error.code
            : undefined;
        res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', message, ...(code ? { code } : {}) })}\n\n`);
        res.end();
      }
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const driver = req.body?.driver;
      if (!isProviderDriver(driver)) throw new HttpError(400, 'INVALID_PROVIDER', 'Choose a provider driver');
      const store = ensureProviderStore(env);
      const base = typeof req.body?.id === 'string' && req.body.id.trim() ? req.body.id.trim() : `${driver}-${Date.now().toString(36)}`;
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(base)) throw new HttpError(400, 'INVALID_PROVIDER', 'Provider id is invalid');
      if (store.instances.some((item) => item.id === base)) throw new HttpError(409, 'PROVIDER_EXISTS', 'That provider id already exists');
      const displayName = typeof req.body?.displayName === 'string' && req.body.displayName.trim()
        ? req.body.displayName.trim()
        : DRIVER_LABELS[driver];
      const agentId = typeof req.body?.agentId === 'string' ? req.body.agentId.trim() : '';
      const binaryPath = typeof req.body?.binaryPath === 'string' ? req.body.binaryPath.trim() : '';
      const instance: ProviderInstance = {
        id: driver === 'acpRegistry' && agentId ? `acp-${agentId}`.slice(0, 64) : base,
        driver,
        displayName,
        enabled: true,
        config: {
          ...emptyConfig(driver),
          shadowHomePath: driver === 'codex' ? extraCodexShadowHome(base, env) : '',
          ...(agentId ? { agentId } : {}),
          ...(binaryPath ? { binaryPath } : {}),
        },
      };
      if (store.instances.some((item) => item.id === instance.id)) {
        throw new HttpError(409, 'PROVIDER_EXISTS', 'That provider id already exists');
      }
      store.instances.push(instance);
      writeProviderStore(store, env);
      res.status(201).json({ provider: publicSnapshot(await snapshotWithModels(instance, env)) });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const store = ensureProviderStore(env);
      const index = store.instances.findIndex((item) => item.id === req.params.id);
      if (index < 0) throw new HttpError(404, 'PROVIDER_NOT_FOUND', 'Provider instance was not found');
      const current = store.instances[index];
      const patch = parsePatch(req.body);
      const nextInstance: ProviderInstance = {
        ...current,
        displayName: patch.displayName || current.displayName,
        enabled: patch.enabled ?? current.enabled,
        accentColor: patch.accentColor ?? current.accentColor,
        config: patch.config
          ? {
            ...current.config,
            ...patch.config,
            environment: patch.config.environment ?? current.config.environment,
            customModels: patch.config.customModels ?? current.config.customModels,
            hiddenModels: patch.config.hiddenModels ?? current.config.hiddenModels,
            shadowHomePath: current.driver === 'codex'
              ? (patch.config.shadowHomePath ?? current.config.shadowHomePath)
              : '',
          }
          : current.config,
      };
      store.instances[index] = nextInstance;
      writeProviderStore(store, env);
      res.json({ provider: publicSnapshot(await snapshotWithModels(nextInstance, env)) });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const store = ensureProviderStore(env);
      const current = store.instances.find((item) => item.id === req.params.id);
      if (!current) throw new HttpError(404, 'PROVIDER_NOT_FOUND', 'Provider instance was not found');
      if (current.id === current.driver) throw new HttpError(400, 'PROVIDER_DEFAULT', 'The default provider instance cannot be removed');
      store.instances = store.instances.filter((item) => item.id !== current.id);
      if (store.defaultModelSelection?.instanceId === current.id) store.defaultModelSelection = null;
      writeProviderStore(store, env);
      res.json({ removed: current.id });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
