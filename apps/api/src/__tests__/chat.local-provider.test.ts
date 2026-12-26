/**
 * Local-provider Home Chat turns use the same tool loop as hosted chat:
 * create/update/archive go through dispatchTool, confirmations still apply,
 * and malformed tool JSON never writes.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@openlinear/db';
import {
  ChatLLMError,
  setChatLLMClientForTesting,
  type ChatLLMClient,
  type ChatLLMEvent,
  type StreamChatCompletionInput,
} from '../lib/chat-llm';
import { runChatTurn, type ChatChunk } from '../services/chat';
import { extractConfirmationCodes } from '../services/chat-tools/confirmations';
import type { JsonObject } from '../services/chat-tools/types';
import {
  LocalSidecarChatLLM,
  setLocalChatLLMClientForTesting,
  toSidecarMessages,
} from '../services/chat-local-provider';
import {
  setOpenCodeTitleClientForTesting,
  setOpenCodeTitleModelsForTesting,
} from '../services/chat-title';

type Script = (input: StreamChatCompletionInput, call: number) => ChatLLMEvent[] | Promise<ChatLLMEvent[]>;

class FakeLocalClient implements ChatLLMClient {
  readonly model = 'local-test-model';
  readonly provider = localProvider.instanceId;
  calls = 0;
  readonly requests: StreamChatCompletionInput[] = [];

  constructor(private readonly script: Script) {}

  async *streamChatCompletion(input: StreamChatCompletionInput): AsyncIterable<ChatLLMEvent> {
    this.requests.push(input);
    const call = this.calls;
    this.calls += 1;
    const events = await this.script(input, call);
    for (const event of events) yield event;
  }
}

class HostedClientMustNotRun implements ChatLLMClient {
  readonly model = 'hosted-must-not-run';
  async *streamChatCompletion(): AsyncIterable<ChatLLMEvent> {
    throw new Error('hosted ChatLLMClient must not run for a local-provider turn');
  }
}

const suffix = randomUUID().slice(0, 8);
const localProvider = {
  instanceId: `local-${suffix}`,
  model: 'local-test-model',
  authorization: 'Bearer local-test',
};

async function collect(iterable: AsyncIterable<ChatChunk>): Promise<ChatChunk[]> {
  const chunks: ChatChunk[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

async function waitForTitle(sessionId: string, expected?: string, timeoutMs = 5_000): Promise<{ title: string | null }> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const session = await prisma.chatSession.findUniqueOrThrow({ where: { id: sessionId }, select: { title: true } });
    if (expected ? session.title === expected : session.title && session.title !== 'New chat') return session;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return prisma.chatSession.findUniqueOrThrow({ where: { id: sessionId }, select: { title: true } });
}

function toolCall(id: string, name: string, args: JsonObject | string): ChatLLMEvent[] {
  return [
    { type: 'tool_call_delta', index: 0, id, name, argumentsDelta: typeof args === 'string' ? args : JSON.stringify(args) },
    { type: 'done', finishReason: 'tool_calls' },
  ];
}

function say(text: string): ChatLLMEvent[] {
  return [{ type: 'delta', content: text }, { type: 'done', finishReason: 'stop' }];
}

function lastToolMessageCode(input: StreamChatCompletionInput): string | null {
  for (const message of [...input.messages].reverse()) {
    if (message.role === 'tool' && typeof message.content === 'string') {
      const [code] = extractConfirmationCodes(message.content);
      if (code) return code;
    }
  }
  return null;
}

describe('Home Chat local-provider tool loop', () => {
  let userId = '';
  let viewerId = '';
  let workspaceId = '';
  let projectId = '';
  let teamId = '';
  const savedEnv: Record<string, string | undefined> = {};

  async function newSession(ownerId = userId, title = 'Local session'): Promise<string> {
    const session = await prisma.chatSession.create({ data: { userId: ownerId, workspaceId, projectId, title } });
    return session.id;
  }

  async function seedIssue(title: string, status: 'todo' | 'in_progress' = 'todo') {
    const number = Math.floor(Math.random() * 1_000_000_000);
    return prisma.task.create({
      data: { title, identifier: `LOC-${number}`, number, status, projectId, teamId, workspaceId },
    });
  }

  function localTurn(sessionId: string, userMessage: string, ownerId = userId) {
    return runChatTurn({ sessionId, userId: ownerId, userMessage, localProvider });
  }

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: { githubId: `chat-local-${suffix}`, username: `chatlocal${suffix}`, email: `chatlocal-${suffix}@example.com` },
    });
    userId = user.id;
    const viewer = await prisma.user.create({
      data: { githubId: `chat-local-viewer-${suffix}`, username: `chatlocalviewer${suffix}`, email: `chatlocalviewer-${suffix}@example.com` },
    });
    viewerId = viewer.id;
    const workspace = await prisma.workspace.create({ data: { name: `Local ${suffix}`, slug: `local-${suffix}` } });
    workspaceId = workspace.id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role: 'owner', joinedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: viewerId, role: 'viewer', joinedAt: new Date() } });
    const project = await prisma.project.create({ data: { workspaceId, name: `Local project ${suffix}`, key: 'LOC' } });
    projectId = project.id;
    const team = await prisma.team.create({ data: { name: 'Local team', key: `LC${suffix.slice(0, 3)}`, projectId } });
    teamId = team.id;
    await prisma.teamMember.create({ data: { teamId, userId, role: 'owner' } });
    await prisma.projectAccess.create({ data: { projectId, userId, permission: 'full' } });
    await prisma.projectAccess.create({ data: { projectId, userId: viewerId, permission: 'view' } });
  }, 30000);

  afterEach(async () => {
    setLocalChatLLMClientForTesting(null);
    setChatLLMClientForTesting(null);
    setOpenCodeTitleClientForTesting(null);
    setOpenCodeTitleModelsForTesting(null);
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    for (const key of Object.keys(savedEnv)) delete savedEnv[key];
    await prisma.task.deleteMany({ where: { projectId } });
  });

  afterAll(async () => {
    setLocalChatLLMClientForTesting(null);
    setChatLLMClientForTesting(null);
    setOpenCodeTitleClientForTesting(null);
    setOpenCodeTitleModelsForTesting(null);
    await prisma.chatSession.deleteMany({ where: { userId: { in: [userId, viewerId] } } });
    await prisma.task.deleteMany({ where: { projectId } });
    await prisma.teamMember.deleteMany({ where: { teamId } });
    await prisma.team.deleteMany({ where: { id: teamId } });
    await prisma.projectAccess.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, viewerId] } } });
  }, 30000);

  it('creates one issue through dispatchTool and offers the hosted tool catalogue', async () => {
    setChatLLMClientForTesting(new HostedClientMustNotRun());
    const title = `Local create ${suffix}`;
    const client = new FakeLocalClient((_input, call) => {
      if (call === 0) return toolCall('call_create', 'create_issue', { title, projectId });
      return say('Created the issue.');
    });
    setLocalChatLLMClientForTesting(client);

    const sessionId = await newSession();
    const chunks = await collect(localTurn(sessionId, `Create ${title}`));

    expect(chunks.map((chunk) => chunk.type)).toEqual([
      'user_message',
      'tool_call_start',
      'tool_result',
      'assistant_delta',
      'assistant_final',
      'done',
    ]);
    const result = chunks.find((chunk) => chunk.type === 'tool_result');
    expect(result && result.type === 'tool_result' ? result.result.ok : false).toBe(true);
    await expect(prisma.task.count({ where: { projectId, title } })).resolves.toBe(1);

    const first = client.requests[0];
    expect(first?.tools?.some((spec) => spec.function.name === 'create_issue')).toBe(true);
    expect(first?.messages[0]?.role).toBe('system');
    expect(first?.messages.some((message) => message.role === 'user')).toBe(true);
  });

  it('bulk-creates issues on an empty project', async () => {
    const client = new FakeLocalClient((_input, call) => {
      if (call === 0) {
        return toolCall('call_bulk_create', 'bulk_create_issues', {
          projectId,
          dryRun: false,
          items: [{ title: `Bulk A ${suffix}` }, { title: `Bulk B ${suffix}` }],
        });
      }
      return say('Created both issues.');
    });
    setLocalChatLLMClientForTesting(client);

    const sessionId = await newSession();
    await expect(prisma.task.count({ where: { projectId } })).resolves.toBe(0);
    const chunks = await collect(localTurn(sessionId, 'Create two issues'));
    const result = chunks.find((chunk) => chunk.type === 'tool_result');
    expect(result && result.type === 'tool_result' ? result.result.ok : false).toBe(true);
    await expect(prisma.task.count({ where: { projectId, title: { in: [`Bulk A ${suffix}`, `Bulk B ${suffix}`] } } })).resolves.toBe(2);
  });

  it('updates an issue status', async () => {
    const issue = await seedIssue(`Status ${suffix}`);
    const client = new FakeLocalClient((_input, call) => {
      if (call === 0) return toolCall('call_update', 'update_issue', { issueId: issue.id, status: 'in_progress' });
      return say('Moved to in progress.');
    });
    setLocalChatLLMClientForTesting(client);

    const sessionId = await newSession();
    const chunks = await collect(localTurn(sessionId, 'Start that issue'));
    const result = chunks.find((chunk) => chunk.type === 'tool_result');
    expect(result && result.type === 'tool_result' ? result.result.ok : false).toBe(true);
    await expect(prisma.task.findUniqueOrThrow({ where: { id: issue.id }, select: { status: true } })).resolves.toEqual({ status: 'in_progress' });
  });

  it('requires confirmation before archive, then archives after the user sends the code', async () => {
    const issue = await seedIssue(`Archive ${suffix}`);
    const client = new FakeLocalClient((input, call) => {
      if (call === 0) return toolCall('call_archive', 'archive_issues', { issueIds: [issue.id] });
      if (call === 1) return say('Reply with the confirmation code to archive.');
      if (call === 2) {
        return toolCall('call_archive', 'archive_issues', {
          issueIds: [issue.id],
          confirmationToken: lastToolMessageCode(input) ?? 'missing',
        });
      }
      return say('Archived.');
    });
    setLocalChatLLMClientForTesting(client);

    const sessionId = await newSession();
    const first = await collect(localTurn(sessionId, 'Archive that issue'));
    const confirmation = first.find((chunk) => chunk.type === 'confirmation_required');
    expect(confirmation && confirmation.type === 'confirmation_required' ? confirmation.code : '').toMatch(/^CONFIRM-[0-9A-Z]{8}$/);
    await expect(prisma.task.count({ where: { id: issue.id, archived: true } })).resolves.toBe(0);
    const code = confirmation && confirmation.type === 'confirmation_required' ? confirmation.code : '';

    const second = await collect(localTurn(sessionId, `yes, ${code}`));
    const result = second.find((chunk) => chunk.type === 'tool_result');
    expect(result && result.type === 'tool_result' ? result.result.ok : false).toBe(true);
    await expect(prisma.task.count({ where: { id: issue.id, archived: true } })).resolves.toBe(1);

    const replay = client.requests[2];
    expect(replay?.messages.some((message) => message.role === 'tool')).toBe(true);
    expect(replay?.messages.some((message) => message.role === 'assistant' && Boolean(message.tool_calls?.length))).toBe(true);
  });

  it('returns a permission failure and does not create an issue for a viewer', async () => {
    const title = `Viewer blocked ${suffix}`;
    const client = new FakeLocalClient((_input, call) => {
      if (call === 0) return toolCall('call_viewer', 'create_issue', { title, projectId });
      return say('You do not have permission to create issues.');
    });
    setLocalChatLLMClientForTesting(client);

    const sessionId = await newSession(viewerId, 'Viewer session');
    const chunks = await collect(localTurn(sessionId, `Create ${title}`, viewerId));
    const result = chunks.find((chunk) => chunk.type === 'tool_result');
    expect(result && result.type === 'tool_result' ? result.result.ok : true).toBe(false);
    expect(result && result.type === 'tool_result' ? result.result.code : '').toBe('OWNERSHIP_REQUIRED');
    await expect(prisma.task.count({ where: { projectId, title } })).resolves.toBe(0);
  });

  it('executes nothing when tool arguments are malformed JSON', async () => {
    const title = `Malformed ${suffix}`;
    const client = new FakeLocalClient((_input, call) => {
      if (call === 0) return toolCall('call_bad', 'create_issue', `{"title":"${title}"`);
      return say('I could not parse that tool call.');
    });
    setLocalChatLLMClientForTesting(client);

    const sessionId = await newSession();
    const chunks = await collect(localTurn(sessionId, `Create ${title}`));
    const result = chunks.find((chunk) => chunk.type === 'tool_result');
    expect(result && result.type === 'tool_result' ? result.result.code : '').toBe('INVALID_TOOL_ARGUMENTS');
    await expect(prisma.task.count({ where: { projectId, title } })).resolves.toBe(0);
  });

  it('retries once after MALFORMED_TOOL_CALL, then creates the issue', async () => {
    const title = `Retry create ${suffix}`;
    const client = new FakeLocalClient((_input, call) => {
      if (call === 0) throw new ChatLLMError('MALFORMED_TOOL_CALL', 'tool JSON was truncated', 502, { kind: 'stream', retryable: true });
      if (call === 1) return toolCall('call_retry', 'create_issue', { title, projectId });
      return say('Created after retry.');
    });
    setLocalChatLLMClientForTesting(client);

    const sessionId = await newSession();
    const chunks = await collect(localTurn(sessionId, `Create ${title}`));
    expect(chunks.some((chunk) => chunk.type === 'tool_result' && chunk.result.ok)).toBe(true);
    await expect(prisma.task.count({ where: { projectId, title } })).resolves.toBe(1);
    expect(client.requests).toHaveLength(3);
    expect(client.requests[1]?.messages.at(-1)).toMatchObject({
      role: 'user',
      content: expect.stringContaining('could not be parsed'),
    });
  });

  it('ends the turn and writes nothing when MALFORMED_TOOL_CALL happens twice', async () => {
    const title = `Retry fail ${suffix}`;
    const client = new FakeLocalClient(() => {
      throw new ChatLLMError('MALFORMED_TOOL_CALL', 'tool JSON was truncated', 502, { kind: 'stream', retryable: true });
    });
    setLocalChatLLMClientForTesting(client);

    const sessionId = await newSession();
    const chunks = await collect(localTurn(sessionId, `Create ${title}`));
    expect(chunks.at(-1)).toMatchObject({ type: 'error', code: 'MALFORMED_TOOL_CALL' });
    expect(chunks.some((chunk) => chunk.type === 'tool_call_start')).toBe(false);
    await expect(prisma.task.count({ where: { projectId, title } })).resolves.toBe(0);
    expect(client.calls).toBe(2);
  });

  it('runs a local turn when hosted CHAT_LLM is unset', async () => {
    for (const key of ['CHAT_LLM_API_KEY', 'FIREWORKS_API_KEY', 'CHAT_LLM_BASE_URL', 'CHAT_LLM_MODEL']) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    setChatLLMClientForTesting(null);
    const title = `No hosted ${suffix}`;
    setLocalChatLLMClientForTesting(new FakeLocalClient((_input, call) => {
      if (call === 0) return toolCall('call_no_hosted', 'create_issue', { title, projectId });
      return say('Created without Fireworks.');
    }));

    const sessionId = await newSession(userId, 'New chat');
    const chunks = await collect(localTurn(sessionId, `Create ${title}`));
    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false);
    expect(chunks.at(-1)?.type).toBe('done');
    await expect(prisma.task.count({ where: { projectId, title } })).resolves.toBe(1);
    const session = await waitForTitle(sessionId);
    expect(session.title).not.toBe('New chat');
  });

  it('names a new local chat with an OpenCode free model', async () => {
    setChatLLMClientForTesting(new HostedClientMustNotRun());
    setLocalChatLLMClientForTesting(new FakeLocalClient(() => say('Created the docs issues.')));
    setOpenCodeTitleModelsForTesting([{ instanceId: 'opencode', model: 'opencode/iceman-free' }]);
    setOpenCodeTitleClientForTesting(new FakeLocalClient(() => say('{"title":"Docs improvement issues"}')));

    const sessionId = await newSession(userId, 'New chat');
    const chunks = await collect(localTurn(sessionId, 'Create two quick issues to improve the documentation of this project.'));
    expect(chunks.at(-1)?.type).toBe('done');
    await expect(waitForTitle(sessionId, 'Docs improvement issues')).resolves.toMatchObject({ title: 'Docs improvement issues' });
  });

  it('records usage against the detected local provider without inventing a cost', async () => {
    setChatLLMClientForTesting(new HostedClientMustNotRun());
    setLocalChatLLMClientForTesting(new FakeLocalClient(() => say('Recorded locally.')));

    const sessionId = await newSession();
    const chunks = await collect(localTurn(sessionId, 'Say hello'));
    expect(chunks.at(-1)?.type).toBe('done');

    const rows = await prisma.modelUsage.findMany({ where: { sessionId }, orderBy: { createdAt: 'asc' } });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.provider === localProvider.instanceId)).toBe(true);
    expect(rows.every((row) => row.model === localProvider.model)).toBe(true);
    expect(rows.every((row) => row.costUsd === null && row.costBasis === 'unknown')).toBe(true);
    expect(rows.every((row) => row.surface === 'chat.turn')).toBe(true);
  });
});

describe('Local sidecar ChatLLM mapping', () => {
  it('converts tool history into the sidecar contract', () => {
    expect(toSidecarMessages([
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'create it' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'create_issue', arguments: '{"title":"A"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' },
    ])).toEqual([
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'create it' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'create_issue', arguments: '{"title":"A"}' }] },
      { role: 'tool', content: '{"ok":true}', toolCallId: 'call_1', toolName: 'create_issue' },
    ]);
  });

  it('sends tools to the sidecar and emits tool_call_delta from tool_calls', async () => {
    const originalFetch = globalThis.fetch;
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"type":"tool_calls","calls":[{"id":"c1","name":"create_issue","arguments":{"title":"Mapped"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: {"type":"done"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    }) as typeof fetch;

    try {
      const client = new LocalSidecarChatLLM({
        instanceId: 'inst',
        model: 'local-model',
        authorization: 'Bearer test',
      });
      const events: ChatLLMEvent[] = [];
      for await (const event of client.streamChatCompletion({
        messages: [{ role: 'user', content: 'create' }],
        tools: [{ type: 'function', function: { name: 'create_issue', description: 'Create', parameters: { type: 'object' } } }],
      })) {
        events.push(event);
      }
      expect(bodies[0]).toMatchObject({
        instanceId: 'inst',
        model: 'local-model',
        tools: [{ type: 'function', function: { name: 'create_issue' } }],
      });
      expect(events).toEqual([
        { type: 'tool_call_delta', index: 0, id: 'c1', name: 'create_issue', argumentsDelta: '{"title":"Mapped"}' },
        expect.objectContaining({ type: 'done', finishReason: 'tool_calls' }),
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('throws MALFORMED_TOOL_CALL when the sidecar reports a parse failure', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"type":"error","code":"MALFORMED_TOOL_CALL","message":"bad json"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    }) as typeof fetch;

    try {
      const client = new LocalSidecarChatLLM({
        instanceId: 'inst',
        model: 'local-model',
        authorization: 'Bearer test',
      });
      await expect(async () => {
        for await (const _event of client.streamChatCompletion({ messages: [{ role: 'user', content: 'x' }] })) {
          // drain
        }
      }).rejects.toMatchObject({ code: 'MALFORMED_TOOL_CALL' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('keeps a classified usage-limit code and strips CLI colour markup', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('data: {"type":"error","code":"LOCAL_PROVIDER_USAGE_LIMIT","message":"*[91mOpenCode hit a usage limit on opencode/deepseek-v4.1-flash-free. Pick another model and retry."}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    }) as typeof fetch;

    try {
      const client = new LocalSidecarChatLLM({
        instanceId: 'opencode',
        model: 'opencode/deepseek-v4.1-flash-free',
        authorization: 'Bearer test',
      });
      await expect(async () => {
        for await (const _event of client.streamChatCompletion({ messages: [{ role: 'user', content: 'x' }] })) {
          // drain
        }
      }).rejects.toMatchObject({
        code: 'LOCAL_PROVIDER_USAGE_LIMIT',
        message: 'OpenCode hit a usage limit on opencode/deepseek-v4.1-flash-free. Pick another model and retry.',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
