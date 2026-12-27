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
  type ProviderModel,
  type ProviderModelSelection,
  type ProviderSnapshot,
} from "@/lib/api/providers"
import { ProviderMark } from "@/components/providers/provider-mark"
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
      if (provider.status === "missing") continue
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
    if (provider.status === "missing") return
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
                    {provider.status === "missing" && <span className="shrink-0 text-[10px] text-linear-text-tertiary">CLI is not installed</span>}
                    {selected && provider.status !== "missing" && <Check className="h-3.5 w-3.5 shrink-0 text-linear-text" />}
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
                  {loading ? "Loading models..." : error ? error : browsedProvider?.status === "missing" ? "CLI is not installed" : favoritesOnly ? "No favorite models." : "No models match."}
                </p>
              ) : listed.map((row, index) => {
                const active = selection?.instanceId === row.provider.id && selection.model === row.model.slug
                const starred = favorites.includes(favoriteKey(row.provider.id, row.model.slug))
                const unavailable = row.provider.status === "missing"
                return (
                  <div
                    key={`${row.provider.id}:${row.model.slug}`}
                    className={cn(
                      "group flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-layer-hover",
                      active && "bg-layer-hover",
                      unavailable && "opacity-50",
                    )}
                  >
                    <button
                      type="button"
                      disabled={unavailable}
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
