import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { createElement } from 'react'

vi.mock('@/lib/api/chat', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchChatSessions: vi.fn(),
  fetchChatSession: vi.fn(),
  sendChatMessage: vi.fn(),
}))

vi.mock('@/hooks/use-workspace', () => ({
  useWorkspace: () => ({ activeWorkspace: { id: 'ws1', name: 'Test' } }),
}))

const { fetchChatSessions, fetchChatSession, sendChatMessage } = await import('@/lib/api/chat')
const { ChatSessionsProvider, useChatSessions } = await import('./use-chat-sessions.tsx')
const { ChatRuntimeProvider, useChatRuntime } = await import('./use-chat-runtime.tsx')

function wrapper({ children }) {
  return createElement(
    ChatSessionsProvider,
    null,
    createElement(ChatRuntimeProvider, null, children),
  )
}

function useChatSurface() {
  return { sessions: useChatSessions(), runtime: useChatRuntime() }
}

describe('useChatRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.sessionStorage.clear()
    fetchChatSessions.mockResolvedValue({ data: [{ id: 's1', title: 'Open issues' }] })
    fetchChatSession.mockResolvedValue({
      session: { id: 's1' },
      messages: [],
      nextCursor: null,
      confirmations: [],
      activeTurn: null,
    })
  })

  it('throws outside the provider', () => {
    expect(() => {
      renderHook(() => useChatRuntime())
    }).toThrow('useChatRuntime must be used within ChatRuntimeProvider')
  })

  it('keeps a streaming turn alive when the chat surface unmounts and remounts', async () => {
    let finish
    sendChatMessage.mockImplementation(async ({ onChunk }) => {
      onChunk({ type: 'user_message' })
      await new Promise((resolve) => { finish = resolve })
      onChunk({ type: 'assistant_delta', content: 'AIVI-5' })
      onChunk({ type: 'done' })
    })

    const { result, rerender } = renderHook(
      ({ showChat }) => ({ showChat, ...useChatSurface() }),
      { wrapper, initialProps: { showChat: true } },
    )

    await waitFor(() => expect(result.current.sessions.isLoading).toBe(false))

    await act(async () => {
      result.current.sessions.setActiveSessionId('s1')
    })
    await waitFor(() => expect(fetchChatSession).toHaveBeenCalledWith('s1'))

    act(() => {
      void result.current.runtime.send('s1', 'list open issues')
    })

    expect(result.current.runtime.status).toBe('streaming')
    expect(result.current.runtime.isRunning).toBe(true)
    expect(result.current.runtime.messages[0]?.content).toBe('list open issues')

    rerender({ showChat: false })
    expect(result.current.runtime.status).toBe('streaming')
    expect(result.current.runtime.isRunning).toBe(true)
    expect(result.current.runtime.messages).toHaveLength(1)

    rerender({ showChat: true })
    expect(result.current.runtime.status).toBe('streaming')
    expect(result.current.runtime.streamingContent).toBe('')
    expect(result.current.runtime.messages[0]?.content).toBe('list open issues')

    await act(async () => {
      finish()
    })
    await waitFor(() => expect(result.current.runtime.status).toBe('idle'))
    expect(result.current.runtime.messages.at(-1)?.content).toBe('AIVI-5')
  })

  it('shows a running turn from the server after the session is reopened', async () => {
    fetchChatSession.mockResolvedValue({
      session: { id: 's1' },
      messages: [{
        id: 'm1',
        sessionId: 's1',
        role: 'user',
        content: 'list open issues',
        toolCalls: null,
        toolCallId: null,
        createdAt: '2026-12-26T00:00:00Z',
      }],
      nextCursor: null,
      confirmations: [],
      activeTurn: { turnId: 't1', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    })

    const { result } = renderHook(() => useChatSurface(), { wrapper })
    await waitFor(() => expect(result.current.sessions.isLoading).toBe(false))

    await act(async () => {
      result.current.sessions.setActiveSessionId('s1')
    })

    await waitFor(() => {
      expect(result.current.runtime.isRunning).toBe(true)
      expect(result.current.runtime.messages[0]?.content).toBe('list open issues')
    })
    expect(result.current.runtime.status).toBe('streaming')
  })
})
