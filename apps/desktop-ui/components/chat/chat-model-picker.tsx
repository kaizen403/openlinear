"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { Check, ChevronDown, Search, Star, Zap } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Slider } from "@/components/ui/slider"
import {
  contextOptionsFor,
  fetchProviders,
  resolveModelSelection,
  saveProviderModelSelection,
  selectionForModel,
  visibleModels,
  type ProviderDriver,
  type ProviderModel,
  type ProviderModelSelection,
  type ProviderSnapshot,
} from "@/lib/api/providers"
import { cn } from "@/lib/utils"

const FAVORITES_KEY = "openlinear.favoriteModels"

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  return `${Math.round(tokens / 1000)}K`
}

function favoriteKey(instanceId: string, slug: string): string {
  return `${instanceId}:${slug}`
}

function readFavorites(): string[] {
  if (typeof window === "undefined") return []
  try {
    const parsed = JSON.parse(window.localStorage.getItem(FAVORITES_KEY) ?? "[]") as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []
  } catch {
    return []
  }
}

function writeFavorites(next: string[]) {
  window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(next))
}

function ProviderMark({ driver }: { driver: ProviderDriver }) {
  if (driver === "codex") {
    return (
      <svg viewBox="0 0 32 32" className="h-5 w-5 shrink-0 text-linear-text" aria-hidden="true">
        <path
          fill="currentColor"
          d="M16.68 2.19a7.91 7.91 0 0 0-6.93 3.97 7.9 7.9 0 0 0-5.82 11.49 7.88 7.88 0 0 0 2.88 10.77 7.9 7.9 0 0 0 11.49-.63 7.9 7.9 0 0 0 9.07-8.88 7.9 7.9 0 0 0-10.69-16.72Zm0 2.39a5.53 5.53 0 0 1 5.38 4.27l-5.09 2.94a1.2 1.2 0 0 0-.59 1.03v6.35l-2.4-1.39v-5.7l5.09-2.94-1.2-2.07-6.28 3.63v5.7l-2.4-1.39V9.85a5.53 5.53 0 0 1 7.49-5.27Zm-9.2 3.87 3.72 2.15v5.88l-2.4-1.39V9.53l-2.07 1.2v6.95l4.47 2.58v2.78l-4.47-2.58a5.53 5.53 0 0 1 .75-12.01Zm-1.18 14.29 5.09 2.94a1.2 1.2 0 0 0 1.19 0l5.5-3.18v2.78l-4.95 2.86 1.2 2.07 6.14-3.55v-5.17l2.4-1.39v5.16a5.53 5.53 0 0 1-9.49 3.83 5.52 5.52 0 0 1-7.08-6.35Zm18.18-1.98-3.72 2.15v-5.17a1.2 1.2 0 0 0-.59-1.03l-5.5-3.18 2.4-1.39 4.95 2.86 1.2-2.07-6.14-3.55-4.47 2.58V9.18l4.47-2.58a5.53 5.53 0 0 1 7.4 7.8 5.53 5.53 0 0 1 0 6.36Zm-6.9-1.39-2.4 1.39-2.4-1.39v-2.78l2.4-1.39 2.4 1.39v2.78Z"
        />
      </svg>
    )
  }
  if (driver === "claudeAgent") {
    return (
      <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-linear-text" aria-hidden="true">
        <path
          fill="currentColor"
          d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"
        />
      </svg>
    )
  }
  if (driver === "grok") {
    return (
      <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-linear-text" aria-hidden="true">
        <path
          fill="currentColor"
          fillRule="evenodd"
          d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"
        />
      </svg>
    )
  }
  if (driver === "cursor") {
    return (
      <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-linear-text" aria-hidden="true">
        <path
          fill="currentColor"
          d="M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23"
        />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-linear-text" aria-hidden="true">
      <path fill="currentColor" fillRule="evenodd" d="M22 24H2V0h20zM17 4.8H7v14.4h10z" />
    </svg>
  )
}

export function useProviderModelSelection() {
  const [providers, setProviders] = useState<ProviderSnapshot[]>([])
  const [selection, setSelection] = useState<ProviderModelSelection | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const response = await fetchProviders()
      setProviders(response.providers)
      setSelection(resolveModelSelection(response.providers, response.defaultModelSelection))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load models")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const choose = useCallback(async (next: ProviderModelSelection) => {
    setSelection(next)
    try {
      await saveProviderModelSelection(next)
    } catch {
      void load()
    }
  }, [load])

  return { providers, selection, choose, reload: load, loading, error }
}

type ListedModel = {
  provider: ProviderSnapshot
  model: ProviderModel
}

export function ChatModelPicker({
  providers,
  selection,
  onChoose,
  onOpen,
  disabled,
  loading,
  error,
  side = "top",
  align = "start",
  triggerClassName,
}: {
  providers: ProviderSnapshot[]
  selection: ProviderModelSelection | null
  onChoose: (selection: ProviderModelSelection) => void
  onOpen?: () => void
  disabled?: boolean
  loading?: boolean
  error?: string | null
  side?: "top" | "bottom"
  align?: "start" | "end"
  triggerClassName?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [favorites, setFavorites] = useState<string[]>([])
  const [browsedProviderId, setBrowsedProviderId] = useState<string | null>(null)
  const [contextOpen, setContextOpen] = useState(false)
  const enabledProviders = useMemo(
    () => providers.filter((provider) => provider.enabled),
    [providers],
  )
  const selectedProvider = providers.find((provider) => provider.id === selection?.instanceId) ?? null
  const selectedModel = selectedProvider?.models.find((model) => model.slug === selection?.model) ?? null
  const browsedProvider = enabledProviders.find((provider) => provider.id === browsedProviderId)
    ?? selectedProvider
    ?? enabledProviders[0]
    ?? null
  const label = selectedModel?.name ?? selectedProvider?.displayName ?? (loading ? "Loading models..." : "Choose model")

  useEffect(() => {
    if (open) setFavorites(readFavorites())
  }, [open])

  const listed = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const source = needle
      ? enabledProviders
      : browsedProvider
        ? [browsedProvider]
        : []
    const rows: ListedModel[] = []
    for (const provider of source) {
      for (const model of visibleModels(provider)) {
        const haystack = `${model.name} ${model.slug} ${provider.displayName}`.toLowerCase()
        if (needle && !haystack.includes(needle)) continue
        if (favoritesOnly && !favorites.includes(favoriteKey(provider.id, model.slug))) continue
        rows.push({ provider, model })
      }
    }
    return rows
  }, [enabledProviders, browsedProvider, query, favoritesOnly, favorites])

  const chooseModel = useCallback((provider: ProviderSnapshot, model: ProviderModel) => {
    setBrowsedProviderId(provider.id)
    onChoose(selectionForModel(provider.id, model, selection))
    setContextOpen(false)
  }, [onChoose, selection])

  const updateSelection = useCallback((patch: Partial<ProviderModelSelection>) => {
    if (!selection) return
    onChoose({ ...selection, ...patch })
  }, [onChoose, selection])

  const toggleFavorite = useCallback((instanceId: string, slug: string) => {
    const key = favoriteKey(instanceId, slug)
    setFavorites((current) => {
      const next = current.includes(key) ? current.filter((item) => item !== key) : [...current, key]
      writeFavorites(next)
      return next
    })
  }, [])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return
      const index = Number(event.key) - 1
      if (index < 0 || index > 7) return
      const row = listed[index]
      if (!row) return
      event.preventDefault()
      chooseModel(row.provider, row.model)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, listed, chooseModel])

  const efforts = selectedModel?.efforts ?? []
  const windows = selectedModel ? contextOptionsFor(selectedModel) : []
  const currentEffort = selection?.effort ?? selectedModel?.defaultEffort
  const effortIndex = Math.max(0, efforts.findIndex((effort) => effort.id === currentEffort))
  const currentEffortLabel = efforts[effortIndex]?.label ?? "Default"
  const currentContext = selection?.contextWindow ?? selectedModel?.contextWindow ?? windows[0]
  const showFast = Boolean(selectedModel?.supportsFast)

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setQuery("")
          setContextOpen(false)
          setBrowsedProviderId(selection?.instanceId ?? enabledProviders[0]?.id ?? null)
          onOpen?.()
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className={cn(
            "inline-flex h-7 max-w-[220px] items-center gap-1 rounded-sm px-2 text-[11px] text-linear-text-secondary hover:bg-linear-bg-tertiary hover:text-linear-text disabled:opacity-40",
            triggerClassName,
          )}
          aria-label={`Choose model, ${label}`}
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="h-3 w-3 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        side={side}
        className="w-[min(640px,calc(100vw-24px))] overflow-hidden rounded-xl border-linear-border bg-linear-bg-secondary p-0 text-linear-text shadow-2xl"
      >
        <div className="flex min-h-[320px]">
          <div className="flex w-[168px] shrink-0 flex-col border-r border-linear-border">
            <p className="px-3 py-2.5 text-xs text-linear-text-tertiary">Providers</p>
            <div className="max-h-[320px] flex-1 overflow-y-auto py-1">
              {enabledProviders.length === 0 ? (
                <p className="px-3 py-3 text-sm text-linear-text-tertiary">
                  {loading ? "Loading..." : error ? error : "No providers"}
                </p>
              ) : enabledProviders.map((provider) => {
                const active = browsedProvider?.id === provider.id
                const selected = selection?.instanceId === provider.id
                return (
                  <button
                    key={provider.id}
                    type="button"
                    className={cn(
                      "flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-layer-hover",
                      active && "bg-layer-hover",
                    )}
                    onClick={() => {
                      setBrowsedProviderId(provider.id)
                      setQuery("")
                    }}
                  >
                    <ProviderMark driver={provider.driver} />
                    <span className="min-w-0 flex-1 truncate text-linear-text">{provider.displayName}</span>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-linear-text" />}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-2 border-b border-brand px-3 py-2.5">
              <button
                type="button"
                className={cn("rounded p-0.5 text-linear-text-secondary hover:text-linear-text", favoritesOnly && "text-linear-text")}
                aria-label={favoritesOnly ? "Show all models" : "Show favorite models"}
                onClick={() => setFavoritesOnly((value) => !value)}
              >
                <Star className={cn("h-4 w-4", favoritesOnly && "fill-current")} />
              </button>
              <span className="h-4 w-px bg-brand" />
              <Search className="h-4 w-4 text-linear-text-tertiary" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search models..."
                autoFocus
                className="h-7 w-full bg-transparent text-sm text-linear-text outline-none placeholder:text-linear-text-tertiary"
              />
            </div>
            <div className="max-h-[280px] flex-1 overflow-y-auto py-1">
              {listed.length === 0 ? (
                <p className="px-3 py-4 text-sm text-linear-text-tertiary">
                  {loading ? "Loading models..." : error ? error : favoritesOnly ? "No favorite models." : "No models match."}
                </p>
              ) : listed.map((row, index) => {
                const active = selection?.instanceId === row.provider.id && selection.model === row.model.slug
                const starred = favorites.includes(favoriteKey(row.provider.id, row.model.slug))
                return (
                  <div
                    key={`${row.provider.id}:${row.model.slug}`}
                    className={cn(
                      "group flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-layer-hover",
                      active && "bg-layer-hover",
                    )}
                  >
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      onClick={() => chooseModel(row.provider, row.model)}
                    >
                      {query.trim() && <ProviderMark driver={row.provider.driver} />}
                      <span className="min-w-0 flex-1 truncate text-[13px] text-linear-text">{row.model.name}</span>
                      {active && <Check className="h-3.5 w-3.5 shrink-0 text-linear-text" />}
                    </button>
                    <button
                      type="button"
                      className={cn(
                        "rounded p-0.5 text-transparent group-hover:text-linear-text-tertiary hover:text-linear-text",
                        starred && "text-linear-text-secondary",
                      )}
                      aria-label={starred ? `Unfavorite ${row.model.name}` : `Favorite ${row.model.name}`}
                      onClick={() => toggleFavorite(row.provider.id, row.model.slug)}
                    >
                      <Star className={cn("h-3.5 w-3.5", starred && "fill-current")} />
                    </button>
                    {index < 8 && (
                      <span className="rounded-md bg-linear-bg-tertiary px-1.5 py-0.5 font-mono text-[11px] text-linear-text-secondary">
                        ⌘{index + 1}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
        <div className="border-t border-linear-border px-3 py-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm text-linear-text-secondary">Reasoning</span>
            <span className="text-sm text-linear-text">{efforts.length ? currentEffortLabel : "Default"}</span>
          </div>
          {efforts.length > 1 ? (
            <>
              <Slider
                min={0}
                max={efforts.length - 1}
                step={1}
                value={[effortIndex]}
                aria-label="Reasoning"
                onValueChange={(value) => {
                  const next = efforts[value[0] ?? 0]
                  if (next) updateSelection({ effort: next.id })
                }}
              />
              <div className="mt-1.5 flex justify-between text-[11px] text-linear-text-tertiary">
                <span>{efforts[0]?.label}</span>
                <span>{efforts[efforts.length - 1]?.label}</span>
              </div>
            </>
          ) : (
            <p className="text-sm text-linear-text-tertiary">This model uses its default reasoning.</p>
          )}
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-linear-border px-3 py-2">
          <div className="inline-flex rounded-lg bg-layer-hover p-0.5">
            <button
              type="button"
              className={cn(
                "rounded-md px-3 py-1 text-sm",
                !selection?.fast ? "bg-linear-bg-tertiary text-linear-text" : "text-linear-text-secondary",
              )}
              onClick={() => updateSelection({ fast: false })}
            >
              Standard
            </button>
            <button
              type="button"
              disabled={!showFast}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-3 py-1 text-sm disabled:opacity-35",
                selection?.fast ? "bg-linear-bg-tertiary text-linear-text" : "text-linear-text-secondary",
              )}
              onClick={() => showFast && updateSelection({ fast: true })}
            >
              <Zap className="h-3.5 w-3.5" />
              Fast
            </button>
          </div>
          {windows.length > 0 && (
            <div className="relative">
              <button
                type="button"
                className="rounded-md px-2 py-1 text-sm text-linear-text-secondary hover:bg-layer-hover hover:text-linear-text"
                onClick={() => windows.length > 1 && setContextOpen((value) => !value)}
              >
                Context {currentContext ? formatContextWindow(currentContext) : "Default"}
              </button>
              {contextOpen && (
                <div className="absolute bottom-full right-0 mb-1 min-w-[88px] rounded-md border border-linear-border bg-linear-bg-secondary py-1 shadow-lg">
                  {windows.map((tokens) => (
                    <button
                      key={tokens}
                      type="button"
                      className="flex w-full items-center justify-between px-2 py-1 text-sm text-linear-text hover:bg-layer-hover"
                      onClick={() => {
                        updateSelection({ contextWindow: tokens })
                        setContextOpen(false)
                      }}
                    >
                      <span>{formatContextWindow(tokens)}</span>
                      {currentContext === tokens && <Check className="h-3.5 w-3.5" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
