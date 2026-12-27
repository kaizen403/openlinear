import { describe, expect, it } from 'vitest';
import {
  mergeProviderModels,
  parseClaudeCatalog,
  parseCodexModelsCache,
  parseCopilotModels,
  parseFxModels,
  parseKiroModels,
  parseListedModels,
  parseMuseCatalog,
  parseOpenCodeModels,
  parsePiModels,
} from './models';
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

  it('parses T3-style catalogs for the added providers', () => {
    expect(parseKiroModels({
      default_model: 'auto',
      models: [{ model_id: 'auto', model_name: 'Auto' }, { model_id: 'claude-sonnet-5.5', model_name: 'Sonnet 5.5' }],
    }).map((model) => model.slug)).toEqual(['default', 'claude-sonnet-5.5']);
    expect(parseFxModels({ ids: ['gpt-5'], models: [{ id: 'gpt-5', name: 'GPT-5', efforts: ['low', 'high'] }] }, 'gateway', 'Vercel AI Gateway')).toEqual([
      { slug: 'gateway/gpt-5', name: 'Vercel AI Gateway: GPT-5', efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }], defaultEffort: 'low' },
    ]);
    expect(parseMuseCatalog({
      rows: [{ model_id: 'muse-spark-1.3', display_label: 'Muse Spark 1.3', visibility: 'visible', context_limit: 1000, reasoning_effort_variants: [{ tier: 'high' }] }],
    })[0]).toMatchObject({ slug: 'muse-spark-1.3', name: 'Muse Spark 1.3', defaultEffort: 'high', contextWindow: 1000 });
    expect(parsePiModels({ data: { models: [{ provider: 'anthropic', id: 'pi-fast', name: 'Pi Fast', thinkingLevels: ['low', 'high'] }] } })[0]?.slug).toBe('anthropic/pi-fast');
    expect(parseCopilotModels({ models: [{ id: 'gpt-5.4', name: 'GPT-5.4' }] })).toEqual([{ slug: 'gpt-5.4', name: 'GPT-5.4' }]);
    expect(parseCopilotModels({ models: [{ provider: 'gateway', id: 'team/large', name: 'Team Large' }] })).toEqual([{ slug: 'gateway/team/large', name: 'Team Large' }]);
    expect(parseClaudeCatalog({
      catalog: { config: { models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', runtime: { max_input_tokens: 1000000, default_effort: 'medium', effort_levels: ['low', 'high'] }, fast_mode: { type: 'toggle' } }] } },
    })[0]).toMatchObject({ slug: 'claude-opus-5-5', name: 'Opus 5.5', supportsFast: true, contextWindow: 1000000 });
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
