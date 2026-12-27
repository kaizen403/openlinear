"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { Loader2, Plus, RefreshCw, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  createProvider,
  deleteProvider,
  fetchAcpRegistry,
  fetchProviders,
  saveProviderModelSelection,
  updateProvider,
  type AcpRegistryAgent,
  type ProviderDriver,
  type ProviderInstanceConfig,
  type ProviderModelSelection,
  type ProviderSnapshot,
} from "@/lib/api/providers"
import { ProviderMark } from "@/components/providers/provider-mark"
import { cn } from "@/lib/utils"

const DRIVER_OPTIONS: Array<{ id: ProviderDriver; label: string }> = [
  { id: "codex", label: "Codex" },
  { id: "claudeAgent", label: "Claude" },
  { id: "cursor", label: "Cursor" },
  { id: "grok", label: "Grok" },
  { id: "opencode", label: "OpenCode" },
  { id: "githubCopilot", label: "GitHub Copilot" },
  { id: "antigravity", label: "Antigravity" },
  { id: "kiro", label: "Kiro" },
  { id: "pi", label: "Pi" },
  { id: "muse", label: "Muse Code" },
  { id: "fx", label: "fx" },
]

function statusLine(provider: ProviderSnapshot): string {
  if (!provider.enabled || provider.status === "disabled") return "Disabled"
  if (provider.status === "missing") return "CLI is not installed"
  if (provider.auth.status === "authenticated") {
    return provider.auth.label ? `Authenticated · ${provider.auth.label}` : "Authenticated"
  }
  if (provider.auth.status === "unauthenticated") return "Not authenticated"
  return provider.message ?? "Status unknown"
}

function environmentText(environment: Record<string, string>): string {
  return Object.entries(environment)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n")
}

function parseEnvironment(text: string): Record<string, string> {
  const environment: Record<string, string> = {}
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const split = trimmed.indexOf("=")
    if (split <= 0) continue
    environment[trimmed.slice(0, split).trim()] = trimmed.slice(split + 1)
  }
  return environment
}

function checkedLabel(checkedAt: string | null): string {
  if (!checkedAt) return "Not checked yet"
  const delta = Date.now() - new Date(checkedAt).getTime()
  if (delta < 15_000) return "Checked just now"
  if (delta < 60_000) return "Checked less than a minute ago"
  return `Checked ${Math.max(1, Math.round(delta / 60_000))} min ago`
}

export function AIProvidersSection() {
  const [providers, setProviders] = useState<ProviderSnapshot[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState<ProviderInstanceConfig | null>(null)
  const [displayName, setDisplayName] = useState("")
  const [environmentDraft, setEnvironmentDraft] = useState("")
  const [customSlug, setCustomSlug] = useState("")
  const [customName, setCustomName] = useState("")
  const [selection, setSelection] = useState<ProviderModelSelection | null>(null)
  const [registryAgents, setRegistryAgents] = useState<AcpRegistryAgent[]>([])
  const [registryQuery, setRegistryQuery] = useState("")

  const selected = useMemo(
    () => providers.find((provider) => provider.id === selectedId) ?? providers[0] ?? null,
    [providers, selectedId],
  )

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await fetchProviders()
      setProviders(response.providers)
      setSelection(response.defaultModelSelection)
      setCheckedAt(response.checkedAt)
      setSelectedId((current) => current && response.providers.some((item) => item.id === current)
        ? current
        : response.providers[0]?.id ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read local providers")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!selected) {
      setDraft(null)
      return
    }
    setDraft(selected.config)
    setDisplayName(selected.displayName)
    setEnvironmentDraft(environmentText(selected.config.environment))
  }, [selected])

  const saveProvider = async (id: string, patch: { displayName?: string; enabled?: boolean; config?: Partial<ProviderInstanceConfig> }) => {
    setSaving(true)
    try {
      const response = await updateProvider(id, patch)
      setProviders((current) => current.map((item) => item.id === response.provider.id ? response.provider : item))
      setCheckedAt(response.provider.checkedAt)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save provider")
    } finally {
      setSaving(false)
    }
  }

  const saveSelected = async (patch: { displayName?: string; enabled?: boolean; config?: Partial<ProviderInstanceConfig> }) => {
    if (!selected) return
    await saveProvider(selected.id, patch)
  }

  const addProvider = async (driver: ProviderDriver, extra?: { displayName?: string; agentId?: string }) => {
    setSaving(true)
    try {
      const response = await createProvider({
        driver,
        displayName: extra?.displayName ?? DRIVER_OPTIONS.find((item) => item.id === driver)?.label,
        ...(extra?.agentId ? { agentId: extra.agentId } : {}),
      })
      setProviders((current) => [...current, response.provider])
      setSelectedId(response.provider.id)
      setAdding(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add provider")
    } finally {
      setSaving(false)
    }
  }

  const openAddMenu = async () => {
    setAdding((value) => !value)
    if (registryAgents.length === 0) {
      try {
        const response = await fetchAcpRegistry()
        setRegistryAgents(response.agents)
      } catch {
        setRegistryAgents([])
      }
    }
  }

  const removeSelected = async () => {
    if (!selected || selected.id === selected.driver) return
    setSaving(true)
    try {
      await deleteProvider(selected.id)
      setProviders((current) => current.filter((item) => item.id !== selected.id))
      setSelectedId(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove provider")
    } finally {
      setSaving(false)
    }
  }

  if (loading && providers.length === 0) {
    return (
      <div className="flex items-center gap-2 text-sm text-linear-text-tertiary">
        <Loader2 className="h-4 w-4 animate-spin" />
        Checking local provider CLIs...
      </div>
    )
  }

  if (error) {
    return (
      <div className="space-y-3">
        <h2 className="text-lg font-semibold text-linear-text">Providers</h2>
        <p className="text-sm text-danger">{error}</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void load()}>
          Retry
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-linear-text">Providers</h2>
          <p className="mt-1 text-sm text-linear-text-tertiary">
            Sessions use the coding CLIs already installed on this machine and the login those CLIs already have.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-linear-text-tertiary">
          <span>{checkedLabel(checkedAt)}</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => void load()} disabled={loading} className="h-8 w-8 p-0">
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
          </Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wide text-linear-text-tertiary">Providers</span>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2" onClick={() => void openAddMenu()}>
              <Plus className="h-3.5 w-3.5" />
            </Button>
          </div>
          {adding && (
            <div className="max-h-80 overflow-y-auto rounded-md border border-linear-border p-2">
              {DRIVER_OPTIONS.map((driver) => (
                <button
                  key={driver.id}
                  type="button"
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-linear-text hover:bg-linear-bg-tertiary"
                  onClick={() => void addProvider(driver.id)}
                >
                  <ProviderMark driver={driver.id} className="h-4 w-4 shrink-0 text-linear-text" />
                  {driver.label}
                </button>
              ))}
              <div className="mt-2 border-t border-linear-border pt-2">
                <p className="px-2 pb-1 text-xs uppercase tracking-wide text-linear-text-tertiary">ACP Registry</p>
                <input
                  value={registryQuery}
                  onChange={(event) => setRegistryQuery(event.target.value)}
                  placeholder="Search agents"
                  className="mb-1 w-full rounded-sm border border-linear-border bg-transparent px-2 py-1 text-xs text-linear-text"
                />
                {registryAgents
                  .filter((agent) => `${agent.name} ${agent.id}`.toLowerCase().includes(registryQuery.trim().toLowerCase()))
                  .slice(0, 20)
                  .map((agent) => (
                    <button
                      key={agent.id}
                      type="button"
                      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-linear-text hover:bg-linear-bg-tertiary"
                      onClick={() => void addProvider("acpRegistry", { displayName: agent.name, agentId: agent.id })}
                    >
                      <ProviderMark driver="acpRegistry" className="h-4 w-4 shrink-0 text-linear-text" />
                      {agent.name}
                    </button>
                  ))}
              </div>
            </div>
          )}
          <div className="divide-y divide-linear-border rounded-md border border-linear-border">
            {providers.map((provider) => (
              <div
                key={provider.id}
                className={cn(
                  "flex items-center gap-3 px-3 py-2.5",
                  selected?.id === provider.id && "bg-linear-bg-tertiary",
                )}
              >
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setSelectedId(provider.id)}>
                  <div className="flex items-center gap-2">
                    <ProviderMark driver={provider.driver} className="h-4 w-4 shrink-0 text-linear-text" />
                    <span className="truncate text-sm text-linear-text">{provider.displayName}</span>
                    {provider.version && <span className="text-xs text-linear-text-tertiary">v{provider.version}</span>}
                  </div>
                  <div className="truncate text-xs text-linear-text-tertiary">{statusLine(provider)}</div>
                </button>
                <Switch
                  checked={provider.enabled}
                  disabled={saving}
                  onCheckedChange={(enabled) => {
                    setSelectedId(provider.id)
                    void saveProvider(provider.id, { enabled })
                  }}
                />
              </div>
            ))}
          </div>
        </div>

        {selected && draft && (
          <div className="space-y-6 rounded-md border border-linear-border p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <ProviderMark driver={selected.driver} />
                <div>
                <h3 className="text-base font-semibold text-linear-text">{selected.displayName}</h3>
                <p className="text-xs text-linear-text-tertiary">{selected.version ? `v${selected.version}` : "Version unknown"}</p>
                </div>
              </div>
              {selected.id !== selected.driver && (
                <Button type="button" size="sm" variant="ghost" onClick={() => void removeSelected()} disabled={saving}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>

            <section className="space-y-1">
              <h4 className="text-sm font-medium text-linear-text">Status</h4>
              <p className="text-sm text-linear-text-secondary">
                {selected.auth.status === "authenticated"
                  ? `Authenticated as ${selected.auth.label ?? "the local CLI login"}`
                  : selected.message ?? statusLine(selected)}
              </p>
            </section>

            <section className="space-y-3">
              <div>
                <h4 className="text-sm font-medium text-linear-text">Models</h4>
                <p className="text-xs text-linear-text-tertiary">
                  Models this provider can use. Hidden models stay out of the chat picker.
                </p>
              </div>
              {selected.models.length === 0 ? (
                <p className="text-sm text-linear-text-tertiary">No models were reported for this provider yet.</p>
              ) : (
                <div className="divide-y divide-linear-border rounded-md border border-linear-border">
                  {selected.models.map((model) => {
                    const active = selection?.instanceId === selected.id && selection.model === model.slug
                    return (
                      <div key={model.slug} className="flex items-center gap-3 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm text-linear-text">{model.name}</div>
                          {model.name !== model.slug && (
                            <div className="truncate font-mono text-xs text-linear-text-tertiary">{model.slug}</div>
                          )}
                        </div>
                        {active && <span className="text-xs text-linear-text-tertiary">Chat default</span>}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={saving || model.hidden || !selected.enabled}
                          onClick={() => {
                            void saveProviderModelSelection({ instanceId: selected.id, model: model.slug })
                              .then((response) => setSelection(response.defaultModelSelection))
                              .catch((err) => toast.error(err instanceof Error ? err.message : "Could not save the default model"))
                          }}
                        >
                          Use in chat
                        </Button>
                        <Switch
                          checked={!model.hidden}
                          disabled={saving}
                          onCheckedChange={(visible) => {
                            const hiddenModels = visible
                              ? selected.config.hiddenModels.filter((slug) => slug !== model.slug)
                              : [...new Set([...selected.config.hiddenModels, model.slug])]
                            void saveSelected({ config: { hiddenModels } })
                          }}
                        />
                      </div>
                    )
                  })}
                </div>
              )}
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                <Input
                  placeholder="Custom model slug"
                  value={customSlug}
                  onChange={(event) => setCustomSlug(event.target.value)}
                />
                <Input
                  placeholder="Display name"
                  value={customName}
                  onChange={(event) => setCustomName(event.target.value)}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={saving || !customSlug.trim()}
                  onClick={() => {
                    const slug = customSlug.trim()
                    const name = customName.trim() || slug
                    const customModels = [
                      ...selected.config.customModels.filter((item) => item.slug !== slug),
                      { slug, name },
                    ]
                    void saveSelected({ config: { customModels } }).then(() => {
                      setCustomSlug("")
                      setCustomName("")
                    })
                  }}
                >
                  Add model
                </Button>
              </div>
            </section>

            <section className="space-y-2">
              <Label htmlFor="provider-display-name">Display name</Label>
              <Input
                id="provider-display-name"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                onBlur={() => {
                  if (displayName.trim() && displayName.trim() !== selected.displayName) {
                    void saveSelected({ displayName: displayName.trim() })
                  }
                }}
              />
            </section>

            <section className="space-y-3">
              <h4 className="text-sm font-medium text-linear-text">Runtime</h4>
              <div className="space-y-2">
                <Label htmlFor="provider-binary">Binary path</Label>
                <p className="text-xs text-linear-text-tertiary">Path to the CLI binary used by this instance.</p>
                <Input
                  id="provider-binary"
                  value={draft.binaryPath}
                  onChange={(event) => setDraft({ ...draft, binaryPath: event.target.value })}
                  onBlur={() => void saveSelected({ config: { binaryPath: draft.binaryPath } })}
                />
              </div>

              {(selected.driver === "codex" || selected.driver === "claudeAgent") && (
                <div className="space-y-2">
                  <Label htmlFor="provider-home">{selected.driver === "codex" ? "CODEX_HOME path" : "CLAUDE_CONFIG_DIR path"}</Label>
                  <p className="text-xs text-linear-text-tertiary">
                    {selected.driver === "codex"
                      ? "Custom Codex home and config directory."
                      : "Custom Claude home and config directory."}
                  </p>
                  <Input
                    id="provider-home"
                    placeholder={selected.runtimePaths.homePath ?? ""}
                    value={draft.homePath}
                    onChange={(event) => setDraft({ ...draft, homePath: event.target.value })}
                    onBlur={() => void saveSelected({ config: { homePath: draft.homePath } })}
                  />
                </div>
              )}

              {selected.driver === "codex" && (
                <div className="space-y-2">
                  <Label htmlFor="provider-shadow">Shadow home path</Label>
                  <p className="text-xs text-linear-text-tertiary">
                    Account-specific Codex home. Keeps auth.json separate while sharing state from CODEX_HOME.
                  </p>
                  <Input
                    id="provider-shadow"
                    placeholder={selected.runtimePaths.shadowHomePath ?? ""}
                    value={draft.shadowHomePath}
                    onChange={(event) => setDraft({ ...draft, shadowHomePath: event.target.value })}
                    onBlur={() => void saveSelected({ config: { shadowHomePath: draft.shadowHomePath } })}
                  />
                </div>
              )}

              <div className="space-y-2">
                <Label htmlFor="provider-args">Launch arguments</Label>
                <p className="text-xs text-linear-text-tertiary">Additional CLI arguments passed on session start.</p>
                <Input
                  id="provider-args"
                  value={draft.launchArgs}
                  onChange={(event) => setDraft({ ...draft, launchArgs: event.target.value })}
                  onBlur={() => void saveSelected({ config: { launchArgs: draft.launchArgs } })}
                />
              </div>
            </section>

            <section className="space-y-2">
              <h4 className="text-sm font-medium text-linear-text">Environment</h4>
              <p className="text-xs text-linear-text-tertiary">One KEY=VALUE pair per line. These are passed to the CLI session.</p>
              <Textarea
                value={environmentDraft}
                onChange={(event) => setEnvironmentDraft(event.target.value)}
                onBlur={() => void saveSelected({ config: { environment: parseEnvironment(environmentDraft) } })}
                className="min-h-24 font-mono text-xs"
              />
            </section>
          </div>
        )}
      </div>
    </div>
  )
}
