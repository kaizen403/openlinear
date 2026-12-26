"use client"

import { Cpu } from "lucide-react"
import { ChatModelPicker, useProviderModelSelection } from "@/components/chat/chat-model-picker"
import { setModel } from "@/lib/api/opencode"

export function ModelSelector() {
  const { providers, selection, choose, reload, loading, error } = useProviderModelSelection()

  return (
    <div className="flex items-center gap-2 px-3 py-1.5 min-w-[340px] shrink-0 snap-start">
      <Cpu className="w-3.5 h-3.5 flex-shrink-0 text-linear-text-secondary" />
      <div className="min-w-0 flex-1">
        <div className="text-[9px] uppercase tracking-[0.14em] text-linear-text-tertiary leading-tight font-medium">
          Model
        </div>
        <ChatModelPicker
          providers={providers}
          selection={selection}
          onChoose={(next) => {
            void choose(next)
            const provider = providers.find((item) => item.id === next.instanceId)
            if (provider?.driver === "opencode") {
              void setModel(next.model).catch((err) => {
                console.error("Failed to set model:", err)
              })
            }
          }}
          onOpen={() => void reload()}
          loading={loading}
          error={error}
          side="bottom"
          align="end"
          triggerClassName="h-auto max-w-none px-0 text-[12px] font-medium text-linear-text hover:bg-transparent hover:text-linear-text"
        />
      </div>
    </div>
  )
}
