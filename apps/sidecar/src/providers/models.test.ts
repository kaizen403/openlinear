import { describe, expect, it } from 'vitest';
import { mergeProviderModels, parseCodexModelsCache, parseListedModels, parseOpenCodeModels } from './models';
import { emptyConfig, type ProviderInstance } from './types';

describe('provider model discovery', () => {
  it('reads listed Codex models and skips hidden cache entries', () => {
    expect(parseCodexModelsCache({
      models: [
        {
          slug: 'gpt-6.3-astra',
          display_name: 'GPT-6.3-Astra',
          visibility: 'list',
          supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }, { effort: 'xhigh' }],
          default_reasoning_level: 'low',
          additional_speed_tiers: ['fast'],
          context_window: 272000,
          max_context_window: 872000,
        },
        { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
      ],
    })).toEqual([{
      slug: 'gpt-6.3-astra',
      name: 'GPT-6.3-Astra',
      efforts: [
        { id: 'low', label: 'Low' },
        { id: 'high', label: 'High' },
        { id: 'xhigh', label: 'Extra High' },
      ],
      defaultEffort: 'low',
      contextWindow: 272000,
      maxContextWindow: 872000,
      supportsFast: true,
    }]);
  });

  it('parses OpenCode, Grok, and Cursor model lists', () => {
    expect(parseOpenCodeModels('opencode/big-pickle\nopencode/deepseek-v4.1-flash-free\n')).toEqual([
      { slug: 'opencode/big-pickle', name: 'big-pickle' },
      { slug: 'opencode/deepseek-v4.1-flash-free', name: 'deepseek-v4.1-flash-free' },
    ]);
    expect(parseListedModels('Available models:\n  * grok-4.6 (default)\n  grok-4.7 | Grok 4.7\n')).toEqual([
      { slug: 'grok-4.6', name: 'grok-4.6' },
      { slug: 'grok-4.7', name: 'Grok 4.7' },
    ]);
  });

  it('merges custom models and marks hidden ones', () => {
    const instance: ProviderInstance = {
      id: 'codex',
      driver: 'codex',
      displayName: 'Codex',
      enabled: true,
      config: {
        ...emptyConfig('codex'),
        customModels: [{ slug: 'gpt-custom', name: 'Custom GPT' }],
        hiddenModels: ['gpt-6.3-astra'],
      },
    };
    expect(mergeProviderModels([{ slug: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }], instance)).toEqual([
      { slug: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', isCustom: false, hidden: true },
      { slug: 'gpt-custom', name: 'Custom GPT', isCustom: true, hidden: false },
    ]);
  });
});
