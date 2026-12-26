import { describe, expect, it } from 'vitest';
import { githubCliPath, resolveGhBinary } from './github-cli';

describe('GitHub CLI lookup', () => {
  it('finds Homebrew gh when the process PATH is the macOS GUI default', () => {
    const env = {
      HOME: process.env.HOME,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    };
    expect(githubCliPath(env).split(':')).toContain('/opt/homebrew/bin');
    const resolved = resolveGhBinary(env);
    expect(resolved === 'gh' || resolved.endsWith('/gh')).toBe(true);
    if (resolved !== 'gh') {
      expect(resolved.includes('/opt/homebrew/bin/gh') || resolved.includes('/usr/local/bin/gh') || resolved.includes('/.local/bin/gh')).toBe(true);
    }
  });
});
