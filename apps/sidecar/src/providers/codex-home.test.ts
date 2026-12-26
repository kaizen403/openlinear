import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { materializeCodexShadowHome, resolveCodexHomeLayout, tokenizeLaunchArgs } from './codex-home';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

describe('Codex shadow home', () => {
  it('keeps auth.json private while sharing sessions from CODEX_HOME', () => {
    const root = mkdtempSync(join(tmpdir(), 'ol-codex-home-'));
    roots.push(root);
    const shared = join(root, 'shared');
    const shadow = join(root, 'shadow');
    mkdirSync(join(shared, 'sessions'), { recursive: true });
    writeFileSync(join(shared, 'auth.json'), '{"shared":true}');
    writeFileSync(join(shared, 'sessions', 'rollout.jsonl'), '{}\n');
    writeFileSync(join(shared, 'config.toml'), 'model = "gpt"\n');

    const layout = resolveCodexHomeLayout({ homePath: shared, shadowHomePath: shadow }, { HOME: root });
    expect(layout.mode).toBe('authOverlay');
    materializeCodexShadowHome(layout);

    expect(lstatSync(join(shadow, 'sessions')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(shadow, 'sessions'))).toBe(join(shared, 'sessions'));
    expect(lstatSync(join(shadow, 'config.toml')).isSymbolicLink()).toBe(true);
    expect(() => lstatSync(join(shadow, 'auth.json'))).toThrow();
    writeFileSync(join(shadow, 'auth.json'), '{"account":"personal"}');
    expect(readFileSync(join(shared, 'auth.json'), 'utf8')).toBe('{"shared":true}');
    expect(readFileSync(join(shadow, 'auth.json'), 'utf8')).toBe('{"account":"personal"}');
  });

  it('tokenizes quoted launch arguments', () => {
    expect(tokenizeLaunchArgs(`-c 'marketplaces.openai.source="/tmp/m"' --foo`)).toEqual([
      '-c',
      'marketplaces.openai.source="/tmp/m"',
      '--foo',
    ]);
  });
});
