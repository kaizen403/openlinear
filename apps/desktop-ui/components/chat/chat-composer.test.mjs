import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { createElement } from 'react'

vi.mock('@/lib/api/chat', () => ({
  transcribeChatAudio: vi.fn(),
}))

vi.mock('@/lib/utils', () => ({
  cn: (...args) => args.filter(Boolean).join(' '),
}))

vi.mock('@/lib/audio-utils', () => ({
  isWhisperHallucination: () => false,
}))

vi.mock('lucide-react', () => ({
  Check: (props) => createElement('svg', { ...props, 'data-testid': 'check' }),
  ChevronDown: (props) => createElement('svg', { ...props, 'data-testid': 'chevron-down' }),
  ChevronRight: (props) => createElement('svg', { ...props, 'data-testid': 'chevron-right' }),
  Loader2: (props) => createElement('svg', { ...props, 'data-testid': 'loader2' }),
  Lock: (props) => createElement('svg', { ...props, 'data-testid': 'lock' }),
  Mic: (props) => createElement('svg', { ...props, 'data-testid': 'mic' }),
  Paperclip: (props) => createElement('svg', { ...props, 'data-testid': 'paperclip' }),
  Search: (props) => createElement('svg', { ...props, 'data-testid': 'search' }),
  Send: (props) => createElement('svg', { ...props, 'data-testid': 'send' }),
  Square: (props) => createElement('svg', { ...props, 'data-testid': 'square' }),
  Star: (props) => createElement('svg', { ...props, 'data-testid': 'star' }),
  X: (props) => createElement('svg', { ...props, 'data-testid': 'x' }),
  Zap: (props) => createElement('svg', { ...props, 'data-testid': 'zap' }),
}))

vi.mock('@/lib/api/providers', () => ({
  fetchProviders: vi.fn(async () => ({ providers: [], defaultModelSelection: null, checkedAt: new Date().toISOString() })),
  resolveModelSelection: () => null,
  saveProviderModelSelection: vi.fn(),
  visibleModels: () => [],
  contextOptionsFor: () => [],
  selectionForModel: (instanceId, model) => ({ instanceId, model: model.slug }),
}))

const { ChatComposer } = await import('./chat-composer.tsx')

describe('ChatComposer', () => {
  it('renders textarea with placeholder', () => {
    const { container } = render(
      createElement(ChatComposer, { onSend: vi.fn(), placeholder: 'Type here...' })
    )
    const textarea = container.querySelector('textarea')
    expect(textarea).not.toBeNull()
    expect(textarea.getAttribute('placeholder')).toBe('Type here...')
  })

  it('calls onSend with text content on Enter', () => {
    const onSend = vi.fn()
    const selection = { instanceId: 'codex', model: 'gpt-6.2-sol' }
    const { container } = render(
      createElement(ChatComposer, {
        onSend,
        modelPicker: {
          providers: [],
          selection,
          choose: vi.fn(),
          reload: vi.fn(),
          loading: false,
          error: null,
        },
      })
    )
    const textarea = container.querySelector('textarea')

    fireEvent.change(textarea, { target: { value: 'hello' } })
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false })

    // onSend(content, attachmentIds, model) — no attachments were added, so the
    // second argument is undefined.
    expect(onSend).toHaveBeenCalledWith('hello', undefined, selection)
  })

  it('does not call onSend when value is empty', () => {
    const onSend = vi.fn()
    const { container } = render(
      createElement(ChatComposer, { onSend })
    )
    const textarea = container.querySelector('textarea')

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false })

    expect(onSend).not.toHaveBeenCalled()
  })

  it('shows stop button when isStreaming=true', () => {
    const { container } = render(
      createElement(ChatComposer, { onSend: vi.fn(), isStreaming: true })
    )
    const stopBtn = container.querySelector('button[aria-label="Stop generating"]')
    expect(stopBtn).not.toBeNull()
  })

  it('calls onStop when stop button clicked', () => {
    const onStop = vi.fn()
    const { container } = render(
      createElement(ChatComposer, { onSend: vi.fn(), onStop, isStreaming: true })
    )
    const stopBtn = container.querySelector('button[aria-label="Stop generating"]')
    fireEvent.click(stopBtn)
    expect(onStop).toHaveBeenCalled()
  })

  it('textarea is disabled when disabled=true', () => {
    const { container } = render(
      createElement(ChatComposer, { onSend: vi.fn(), disabled: true })
    )
    const textarea = container.querySelector('textarea')
    expect(textarea.disabled).toBe(true)
  })
})
