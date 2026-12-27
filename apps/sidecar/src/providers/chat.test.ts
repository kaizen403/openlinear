import { describe, expect, it } from 'vitest';
import {
  LOCAL_PROVIDER_CHAT_FAILED,
  LOCAL_PROVIDER_USAGE_LIMIT,
  buildProviderChatPrompt,
  chatArgv,
  classifyProviderChatError,
  cleanProviderChatError,
  stripProviderAnsi,
} from './chat';
import { parseChatMessages } from './tool-protocol';
import { emptyConfig, type ProviderInstance } from './types';

function instance(driver: ProviderInstance['driver'], binaryPath: string): ProviderInstance {
  return {
    id: driver,
    driver,
    displayName: driver,
    enabled: true,
    config: { ...emptyConfig(driver), binaryPath },
  };
}

describe('provider chat errors', () => {
  it('strips ANSI colour codes from CLI failures', () => {
    const raw = '\u001b[91m\u001b[1mError: \u001b[0mFree usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.';
    expect(stripProviderAnsi(raw)).toBe('Error: Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.');
    expect(cleanProviderChatError(raw, '', 'fallback')).toBe('Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.');
  });

  it('classifies a free-usage failure without leaking CLI markup', () => {
    const error = classifyProviderChatError(
      '*[91m*[1mError: *[0mFree usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.',
      'OpenCode',
      'opencode/deepseek-v4.1-flash-free',
    );
    expect(error.code).toBe(LOCAL_PROVIDER_USAGE_LIMIT);
    expect(error.message).toBe('OpenCode hit a usage limit on opencode/deepseek-v4.1-flash-free. Pick another model and retry.');
    expect(error.message).not.toMatch(/\[91m|OpenCode Go/);
  });

  it('keeps a cleaned generic failure', () => {
    const error = classifyProviderChatError('model crashed', 'Codex', 'gpt-6.2-sol');
    expect(error.code).toBe(LOCAL_PROVIDER_CHAT_FAILED);
    expect(error.message).toBe('model crashed');
  });
});

describe('provider chat argv', () => {
  it('passes Codex effort, fast tier, and context window', () => {
    const launch = chatArgv(instance('codex', '/bin/echo'), 'gpt-6.3-astra', 'hello', {
      effort: 'xhigh',
      fast: true,
      contextWindow: 872000,
    });
    expect(launch.args).toEqual([
      'exec',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--model',
      'gpt-6.3-astra',
      '--effort',
      'xhigh',
      '--service-tier',
      'fast',
      '-c',
      'model_context_window=872000',
      'hello',
    ]);
  });

  it('passes Claude and Grok effort flags', () => {
    expect(chatArgv(instance('claudeAgent', '/bin/echo'), 'claude-opus-5-5', 'hello', { effort: 'high' }).args)
      .toEqual([
        '-p',
        '--model',
        'claude-opus-5-5',
        '--tools',
        '',
        '--restricted',
        '--strict-mcp-config',
        '--permission-mode',
        'dontAsk',
        '--permission-prompts',
        'none',
        '--effort',
        'high',
        'hello',
      ]);
    expect(chatArgv(instance('grok', '/bin/echo'), 'grok-4.7', 'hello', { effort: 'xhigh' }).args)
      .toEqual([
        '-p',
        'hello',
        '--model',
        'grok-4.7',
        '--sandbox',
        'read-only',
        '--permission-mode',
        'dontAsk',
        '--disable-web-search',
        '--no-subagents',
        '--tools',
        '',
        '--effort',
        'xhigh',
      ]);
  });

  it('sandboxes every chat driver', () => {
    expect(chatArgv(instance('codex', '/bin/echo'), 'gpt-6.3-astra', 'hello').args)
      .toEqual(expect.arrayContaining(['--sandbox', 'read-only']));
    expect(chatArgv(instance('claudeAgent', '/bin/echo'), 'claude-opus-5-5', 'hello').args)
      .toEqual(expect.arrayContaining(['--tools', '', '--restricted', '--permission-mode', 'dontAsk', '--permission-prompts', 'none']));
    expect(chatArgv(instance('grok', '/bin/echo'), 'grok-4.7', 'hello').args)
      .toEqual(expect.arrayContaining(['--sandbox', 'read-only', '--tools', '', '--permission-mode', 'dontAsk']));
    expect(chatArgv(instance('cursor', '/bin/echo'), 'gpt-5', 'hello').args)
      .toEqual(['-p', '--model', 'gpt-5', '--output-format', 'text', '--mode', 'ask', '--sandbox', 'enabled', 'hello']);
    expect(chatArgv(instance('opencode', '/bin/echo'), 'opencode/big-pickle', 'hello').args)
      .toEqual(['run', '--model', 'opencode/big-pickle', 'hello']);
    expect(chatArgv(instance('opencode', '/bin/echo'), 'opencode/big-pickle', 'hello').args)
      .not.toEqual(expect.arrayContaining(['--auto']));
  });

  it('launches the added CLIs with the selected model', () => {
    expect(chatArgv(instance('muse', '/bin/echo'), 'muse-spark-1.3', 'hello', { effort: 'high' }).args)
      .toEqual(['exec', '--model', 'muse-spark-1.3', '--approval-mode', 'never', '--disable-write', '--disable-shell', '--disable-web-tools', '--reasoning-effort', 'high', 'hello']);
    expect(chatArgv(instance('githubCopilot', '/bin/echo'), 'gpt-5.4', 'hello').args)
      .toEqual(['-p', 'hello', '--model', 'gpt-5.4']);
    expect(chatArgv(instance('pi', '/bin/echo'), 'anthropic/pi-fast', 'hello', { effort: 'low' }).args)
      .toEqual(['-p', '--model', 'anthropic/pi-fast', '--thinking', 'low', 'hello']);
    expect(chatArgv(instance('kiro', '/bin/echo'), 'default', 'hello').args)
      .toEqual(['chat', '--model', 'auto', '--no-interactive', 'hello']);
    expect(chatArgv(instance('fx', '/bin/echo'), 'gateway/gpt-5', 'hello', { effort: 'medium' }).args)
      .toEqual(['-p', 'hello', '--model', 'gateway/gpt-5', '--effort', 'medium']);
  });
});

describe('provider chat prompt', () => {
  it('includes tools and the JSON contract when tools are sent', () => {
    const prompt = buildProviderChatPrompt(
      [{ role: 'user', content: 'Create a task' }],
      'Project: Demo',
      [{ type: 'function', function: { name: 'create_issue', description: 'Create an issue', parameters: { type: 'object' } } }],
    );
    expect(prompt).toContain('Tools:');
    expect(prompt).toContain('create_issue');
    expect(prompt).toContain('Create an issue');
    expect(prompt).toContain('Reply with user-facing text OR JSON {"tool":"<name>","args":{...}} OR a JSON array of those objects.');
    expect(prompt).toContain('No markdown fences around tool JSON.');
    expect(prompt).toContain('User: Create a task');
  });

  it('keeps the old prompt when tools are omitted', () => {
    const prompt = buildProviderChatPrompt([{ role: 'user', content: 'Hello' }], 'Project: Demo');
    expect(prompt).not.toContain('Tools:');
    expect(prompt).not.toContain('{"tool":"<name>"');
    expect(prompt).toContain('User: Hello');
  });

  it('renders assistant tool calls and tool results', () => {
    const prompt = buildProviderChatPrompt([
      { role: 'user', content: 'Create a task' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'create_issue', arguments: '{"title":"Ship it"}' }],
      },
      { role: 'tool', content: '{"ok":true}', toolCallId: 'call_1', toolName: 'create_issue' },
    ]);
    expect(prompt).toContain('Assistant tool calls:');
    expect(prompt).toContain('create_issue');
    expect(prompt).toContain('Tool (create_issue call_1): {"ok":true}');
  });
});

describe('parseChatMessages', () => {
  it('keeps the old user/assistant/system messages', () => {
    expect(parseChatMessages([
      { role: 'system', content: ' Be brief ' },
      { role: 'user', content: ' Hello ' },
      { role: 'assistant', content: ' Hi ' },
    ])).toEqual([
      { role: 'system', content: 'Be brief' },
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi' },
    ]);
  });

  it('accepts tool results and assistant tool calls', () => {
    expect(parseChatMessages([
      { role: 'user', content: 'Create a task' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'create_issue', arguments: '{"title":"Ship it"}' }],
      },
      { role: 'tool', content: '{"ok":true}', toolCallId: 'call_1', toolName: 'create_issue' },
    ])).toEqual([
      { role: 'user', content: 'Create a task' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'create_issue', arguments: '{"title":"Ship it"}' }],
      },
      { role: 'tool', content: '{"ok":true}', toolCallId: 'call_1', toolName: 'create_issue' },
    ]);
  });

  it('drops junk roles and malformed tool payloads', () => {
    expect(parseChatMessages([
      { role: 'user', content: 'Hello' },
      { role: 'function', content: 'nope' },
      { role: 'tool', content: 'missing ids' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'create_issue' }] },
      { role: 'user', content: 12 },
    ])).toEqual([
      { role: 'user', content: 'Hello' },
    ]);
  });
});
