import { describe, expect, it } from 'vitest';
import {
  MALFORMED_TOOL_CALL,
  MalformedToolCallError,
  formatToolCatalogue,
  looksLikeToolAttempt,
  parseChatTools,
  parseProviderToolStdout,
} from './tool-protocol';

describe('provider tool protocol', () => {
  it('parses one tool object and assigns a stable id', () => {
    expect(parseProviderToolStdout('{"tool":"create_issue","args":{"title":"Ship it"}}')).toEqual([
      { id: 'call_1', name: 'create_issue', arguments: '{"title":"Ship it"}' },
    ]);
  });

  it('parses a short list and keeps provided ids', () => {
    expect(parseProviderToolStdout(JSON.stringify([
      { id: 'abc', tool: 'list_issues', args: {} },
      { tool: 'get_issue', args: { id: 'ENG-1' } },
    ]))).toEqual([
      { id: 'abc', name: 'list_issues', arguments: '{}' },
      { id: 'call_2', name: 'get_issue', arguments: '{"id":"ENG-1"}' },
    ]);
  });

  it('parses a fenced JSON tool call', () => {
    expect(parseProviderToolStdout('```json\n{"tool":"list_issues","args":{}}\n```')).toEqual([
      { id: 'call_1', name: 'list_issues', arguments: '{}' },
    ]);
  });

  it('rejects malformed tool-looking JSON', () => {
    expect(looksLikeToolAttempt('{not json')).toBe(true);
    expect(() => parseProviderToolStdout('{not json')).toThrow(MalformedToolCallError);
    try {
      parseProviderToolStdout('{"tool":"create_issue"}');
      throw new Error('expected malformed tool call');
    } catch (error) {
      expect(error).toBeInstanceOf(MalformedToolCallError);
      expect((error as MalformedToolCallError).code).toBe(MALFORMED_TOOL_CALL);
    }
    expect(() => parseProviderToolStdout('[{"tool":"a","args":{}},{"oops":true}]')).toThrow(MalformedToolCallError);
    expect(() => parseProviderToolStdout(JSON.stringify(
      Array.from({ length: 9 }, (_, index) => ({ tool: `t${index}`, args: {} })),
    ))).toThrow(MalformedToolCallError);
  });

  it('treats ordinary prose as text', () => {
    expect(parseProviderToolStdout('Created the issue.')).toBeNull();
    expect(looksLikeToolAttempt('Created the issue.')).toBe(false);
  });

  it('accepts OpenAI-style function tools and rejects junk', () => {
    expect(parseChatTools([
      { type: 'function', function: { name: 'create_issue', description: 'Create', parameters: { type: 'object' } } },
    ])).toEqual([
      { type: 'function', function: { name: 'create_issue', description: 'Create', parameters: { type: 'object' } } },
    ]);
    expect(parseChatTools(undefined)).toBeUndefined();
    expect(parseChatTools([])).toBeUndefined();
    expect(() => parseChatTools({ name: 'create_issue' })).toThrow(/array/);
    expect(() => parseChatTools([{ type: 'function', function: { description: 'x' } }])).toThrow(/name/);
    expect(formatToolCatalogue([
      { type: 'function', function: { name: 'create_issue', description: 'Create', parameters: { type: 'object' } } },
    ])).toContain('create_issue');
  });
});
