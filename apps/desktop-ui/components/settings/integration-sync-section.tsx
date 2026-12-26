"use client"

import { useEffect, useState } from "react"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { JiraLogo, LinearLogo } from "@/components/brand/integration-logos"
import { useProject } from "@/hooks/use-project"
import {
  fetchJiraIntegrationStatus,
  syncJiraIssues,
  syncLinearIssues,
  type JiraIntegrationStatus,
} from "@/lib/api/integrations"

const LINEAR_KEY_STORAGE = "openlinear:linearApiKey"

export function JiraSyncSection() {
  const { activeProject, projects } = useProject()
  const [status, setStatus] = useState<JiraIntegrationStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const projectId = activeProject?.id ?? projects[0]?.id ?? null

  useEffect(() => {
    let cancelled = false
    fetchJiraIntegrationStatus()
      .then((next) => { if (!cancelled) setStatus(next) })
      .catch(() => { if (!cancelled) setStatus({ connected: false, account: null, server: null }) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const handleSync = async () => {
    if (!projectId) {
      toast.error("Create a project before syncing Jira issues")
      return
    }
    setSyncing(true)
    try {
      const result = await syncJiraIssues(projectId)
      toast.success(`Imported ${result.imported} Jira ${result.imported === 1 ? "issue" : "issues"}`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not sync Jira issues")
    } finally {
      setSyncing(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3">
        <JiraLogo className="mt-0.5 h-6 w-6" />
        <div>
          <h2 className="text-lg font-semibold text-linear-text">Sync with Jira</h2>
          <p className="mt-1 text-sm text-linear-text-tertiary">
            Import issues from the Jira account signed in on this machine.
          </p>
        </div>
      </div>

      <div className="rounded-sm border border-linear-border bg-linear-bg-secondary p-4 space-y-3">
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-linear-text-secondary">
            <Loader2 className="h-4 w-4 animate-spin" />
            Checking Jira CLI
          </div>
        ) : status?.connected ? (
          <p className="text-sm text-linear-text">
            Connected as {status.account}
            {status.server ? ` on ${status.server}` : ""}
          </p>
        ) : (
          <p className="text-sm text-linear-text-secondary">
            Jira CLI is not signed in. Run <code className="text-linear-text">jira init</code> in a terminal, then come back here.
          </p>
        )}
        <p className="text-xs text-linear-text-tertiary">
          Issues are copied into {activeProject?.name ?? "the current project"}. Already imported issues are skipped.
        </p>
        <Button onClick={() => void handleSync()} disabled={syncing || loading || !status?.connected}>
          {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <JiraLogo className="h-4 w-4" />}
          Sync with Jira
        </Button>
      </div>
    </div>
  )
}

export function LinearSyncSection() {
  const { activeProject, projects } = useProject()
  const [apiKey, setApiKey] = useState("")
  const [syncing, setSyncing] = useState(false)
  const projectId = activeProject?.id ?? projects[0]?.id ?? null

  useEffect(() => {
    setApiKey(localStorage.getItem(LINEAR_KEY_STORAGE) ?? "")
  }, [])

  const handleSync = async () => {
    if (!projectId) {
      toast.error("Create a project before syncing Linear issues")
      return
    }
    const key = apiKey.trim()
    if (!key) {
      toast.error("Enter a Linear API key")
      return
    }
    localStorage.setItem(LINEAR_KEY_STORAGE, key)
    setSyncing(true)
    try {
      const result = await syncLinearIssues(projectId, key)
      toast.success(`Imported ${result.imported} Linear ${result.imported === 1 ? "issue" : "issues"}`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not sync Linear issues")
    } finally {
      setSyncing(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3">
        <LinearLogo className="mt-0.5 h-6 w-6" />
        <div>
          <h2 className="text-lg font-semibold text-linear-text">Sync with Linear</h2>
          <p className="mt-1 text-sm text-linear-text-tertiary">
            Import issues from Linear with a personal API key.
          </p>
        </div>
      </div>

      <div className="rounded-sm border border-linear-border bg-linear-bg-secondary p-4 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="linear-api-key">Linear API key</Label>
          <Input
            id="linear-api-key"
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="lin_api_..."
            className="bg-linear-bg border-linear-border"
          />
        </div>
        <p className="text-xs text-linear-text-tertiary">
          Issues are copied into {activeProject?.name ?? "the current project"}. Already imported issues are skipped.
        </p>
        <Button onClick={() => void handleSync()} disabled={syncing}>
          {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <LinearLogo className="h-4 w-4" />}
          Sync with Linear
        </Button>
      </div>
    </div>
  )
}
