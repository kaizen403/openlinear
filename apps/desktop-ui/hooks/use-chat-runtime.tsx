"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { fetchChatSession } from '@/lib/api/chat';
import { useChatSessions } from './use-chat-sessions';
import {
  useChatStream,
  type ChatTurnControls,
  type ChatTurnModel,
  type SendOptions,
  type SessionUsage,
  type StreamStatus,
  type StreamingMessage,
  type StreamingToolCall,
} from './use-chat-stream';
import type { ConfirmationStates } from './chat-stream-state';

/** How often a reloaded client re-reads a session whose turn is still running. */
export const REMOTE_TURN_POLL_MS = 1_500;

export interface ChatRuntimeValue {
  sessionId: string | null;
  messages: StreamingMessage[];
  status: StreamStatus;
  streamingContent: string;
  activeToolCalls: StreamingToolCall[];
  confirmations: ConfirmationStates;
  sessionUsage: SessionUsage | null;
  controls: ChatTurnControls;
  /** True while this window is streaming, or the server still holds a turn lease. */
  isRunning: boolean;
  setModel: (model: ChatTurnModel | null) => void;
  send: (sessionId: string, content: string, attachmentIds?: string[], options?: SendOptions) => Promise<void>;
  stop: () => void;
  reset: () => void;
}

const ChatRuntimeContext = createContext<ChatRuntimeValue | null>(null);

/**
 * Home Chat streaming lives here, above the page tree, so leaving Home or
 * opening another board does not tear down the in-flight reply. The panel
 * remounts onto the same transcript, thinking state, and tool calls.
 */
export function ChatRuntimeProvider({ children }: { children: ReactNode }) {
  const { activeSessionId } = useChatSessions();
  const [model, setModel] = useState<ChatTurnModel | null>(null);
  const [remoteTurn, setRemoteTurn] = useState(false);
  const stream = useChatStream({ model });
  const openGenRef = useRef(0);
  const statusRef = useRef(stream.status);
  const sessionIdRef = useRef(stream.sessionId);
  statusRef.current = stream.status;
  sessionIdRef.current = stream.sessionId;

  const applyHistory = useCallback(async (sessionId: string, generation: number) => {
    const history = await fetchChatSession(sessionId);
    if (generation !== openGenRef.current) return;
    if (statusRef.current === 'streaming' && sessionIdRef.current === sessionId) return;
    stream.loadHistory(history.messages ?? [], sessionId, { confirmations: history.confirmations ?? [] });
    setRemoteTurn(Boolean(history.activeTurn) && statusRef.current !== 'streaming');
  }, [stream.loadHistory]);

  useEffect(() => {
    if (!activeSessionId) {
      openGenRef.current += 1;
      setRemoteTurn(false);
      if (sessionIdRef.current || statusRef.current !== 'idle') stream.reset();
      return;
    }
    if (sessionIdRef.current === activeSessionId) return;
    const generation = openGenRef.current + 1;
    openGenRef.current = generation;
    if (sessionIdRef.current && sessionIdRef.current !== activeSessionId) stream.reset();
    void applyHistory(activeSessionId, generation).catch(() => {
      if (generation === openGenRef.current) stream.reset();
    });
  }, [activeSessionId, applyHistory, stream.reset, stream.sessionId]);

  useEffect(() => {
    if (!remoteTurn || !activeSessionId) return;
    if (stream.status === 'streaming') {
      setRemoteTurn(false);
      return;
    }
    let cancelled = false;
    const tick = async () => {
      try {
        const history = await fetchChatSession(activeSessionId);
        if (cancelled) return;
        if (history.activeTurn) return;
        stream.loadHistory(history.messages ?? [], activeSessionId, { confirmations: history.confirmations ?? [] });
        setRemoteTurn(false);
      } catch {
        // Keep polling: a transient read should not drop the running indicator.
      }
    };
    const timer = window.setInterval(() => { void tick(); }, REMOTE_TURN_POLL_MS);
    void tick();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeSessionId, remoteTurn, stream.loadHistory, stream.status]);

  const send = useCallback(async (sessionId: string, content: string, attachmentIds?: string[], options?: SendOptions) => {
    openGenRef.current += 1;
    setRemoteTurn(false);
    await stream.send(sessionId, content, attachmentIds, options);
  }, [stream.send]);

  const reset = useCallback(() => {
    openGenRef.current += 1;
    setRemoteTurn(false);
    stream.reset();
  }, [stream.reset]);

  const isRunning = stream.status === 'streaming' || remoteTurn;
  const controls = useMemo<ChatTurnControls>(() => ({
    ...stream.controls,
    status: isRunning ? 'streaming' : stream.controls.status,
  }), [isRunning, stream.controls]);

  const value = useMemo<ChatRuntimeValue>(() => ({
    sessionId: stream.sessionId,
    messages: stream.messages,
    status: isRunning ? 'streaming' : stream.status,
    streamingContent: stream.streamingContent,
    activeToolCalls: stream.activeToolCalls,
    confirmations: stream.confirmations,
    sessionUsage: stream.sessionUsage,
    controls,
    isRunning,
    setModel,
    send,
    stop: stream.stop,
    reset,
  }), [
    controls,
    isRunning,
    reset,
    send,
    stream.activeToolCalls,
    stream.confirmations,
    stream.messages,
    stream.sessionId,
    stream.sessionUsage,
    stream.status,
    stream.stop,
    stream.streamingContent,
  ]);

  return (
    <ChatRuntimeContext.Provider value={value}>
      {children}
    </ChatRuntimeContext.Provider>
  );
}

export function useChatRuntime() {
  const ctx = useContext(ChatRuntimeContext);
  if (!ctx) throw new Error('useChatRuntime must be used within ChatRuntimeProvider');
  return ctx;
}
