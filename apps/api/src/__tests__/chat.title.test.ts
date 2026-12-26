import { describe, expect, it } from 'vitest';
import {
  cleanChatTitle,
  fallbackChatTitle,
  isOpenCodeFreeModel,
  parseTitleResponse,
} from '../services/chat-title';

describe('OpenCode chat titles', () => {
  it('recognises OpenCode free model slugs and names', () => {
    expect(isOpenCodeFreeModel('opencode/iceman-free')).toBe(true);
    expect(isOpenCodeFreeModel('opencode/big-pickle', 'big-pickle')).toBe(false);
    expect(isOpenCodeFreeModel('deepseek-v4.1-flash-free')).toBe(true);
  });

  it('reads a JSON title and falls back to a trimmed user message', () => {
    expect(parseTitleResponse('{"title":"Docs improvement issues"}')).toBe('Docs improvement issues');
    expect(cleanChatTitle('```json\n{"title":"Board status"}\n```')).toBe('Board status');
    expect(fallbackChatTitle('  Create two quick issues  ')).toBe('Create two quick issues');
  });
});
