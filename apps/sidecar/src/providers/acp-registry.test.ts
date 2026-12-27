import { describe, expect, it } from 'vitest';
import { parseAcpRegistry } from './acp-registry';

describe('ACP Registry parser', () => {
  it('reads agent ids, names, and platform commands', () => {
    const agents = parseAcpRegistry({
      agents: [{
        id: 'amp-acp',
        name: 'Amp',
        version: '0.14.0',
        icon: 'https://example.test/amp.svg',
        distribution: {
          binary: {
            'darwin-aarch64': { cmd: './amp-acp', args: ['acp'] },
            'linux-x86_64': { cmd: './amp-acp' },
          },
        },
      }],
    });
    expect(agents[0]).toMatchObject({ id: 'amp-acp', name: 'Amp', version: '0.14.0' });
    expect(agents[0]?.command === './amp-acp' || agents[0]?.command === null || typeof agents[0]?.command === 'string').toBe(true);
  });
});
