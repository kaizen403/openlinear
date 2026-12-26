"use client";

import { useCallback, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { Check, ChevronDown, FolderKanban, Github, HardDrive, Loader2 } from "lucide-react";
import { useProject } from "@/hooks/use-project";
import { useWorkspace } from "@/hooks/use-workspace";
import {
  adoptDetectedProject,
  fetchDetectedProjects,
  type DetectedGitHubProject,
  type DetectedLocalProject,
  type DetectedProjectsResult,
  type Project,
} from "@/lib/api";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface ScopePickerProps {
  className?: string;
}

function matchesQuery(value: string, query: string): boolean {
  return value.toLowerCase().includes(query);
}

export function ScopePicker({ className }: ScopePickerProps) {
  const { activeProject, projects, setActiveProject, refreshProjects } = useProject();
  const { activeWorkspace } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [localQuery, setLocalQuery] = useState("");
  const [githubQuery, setGithubQuery] = useState("");
  const [detected, setDetected] = useState<DetectedProjectsResult | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [adoptingKey, setAdoptingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeProjectName = activeProject?.name.toLowerCase();
  const workspaceId = activeWorkspace?.id;
  const normalizedQuery = query.trim().toLowerCase();
  const normalizedLocalQuery = localQuery.trim().toLowerCase();
  const normalizedGithubQuery = githubQuery.trim().toLowerCase();

  const loadDetected = useCallback(async () => {
    if (!workspaceId) return;
    setDetecting(true);
    setError(null);
    try {
      setDetected(await fetchDetectedProjects(workspaceId));
    } catch {
      setError("Could not detect projects from GitHub CLI or local folders.");
    } finally {
      setDetecting(false);
    }
  }, [workspaceId]);

  const visibleProjects = useMemo(
    () => projects.filter((project) => !normalizedQuery || matchesQuery(project.name, normalizedQuery)),
    [normalizedQuery, projects],
  );

  const pendingLocal = useMemo(
    () => (detected?.local ?? []).filter((entry) => !entry.projectId),
    [detected?.local],
  );

  const pendingGitHub = useMemo(
    () => (detected?.github ?? []).filter((entry) => !entry.projectId),
    [detected?.github],
  );

  const visibleLocal = useMemo(() => {
    if (!normalizedLocalQuery) return pendingLocal;
    return pendingLocal.filter((entry) =>
      matchesQuery(entry.name, normalizedLocalQuery) || matchesQuery(entry.path, normalizedLocalQuery),
    );
  }, [normalizedLocalQuery, pendingLocal]);

  const visibleGitHub = useMemo(() => {
    if (!normalizedGithubQuery) return pendingGitHub;
    return pendingGitHub.filter((entry) =>
      matchesQuery(entry.fullName, normalizedGithubQuery) || matchesQuery(entry.name, normalizedGithubQuery),
    );
  }, [normalizedGithubQuery, pendingGitHub]);

  const selectProject = (project: Project) => {
    setActiveProject(project);
    setOpen(false);
  };

  const adoptAndSelect = async (key: string, payload: { source: "local" | "github"; path?: string; repoUrl?: string }) => {
    if (!workspaceId) return;
    setAdoptingKey(key);
    setError(null);
    try {
      const project = await adoptDetectedProject({ workspaceId, ...payload });
      await refreshProjects();
      setActiveProject(project);
      setDetected(await fetchDetectedProjects(workspaceId));
      setOpen(false);
    } catch {
      setError("Could not add that project.");
    } finally {
      setAdoptingKey(null);
    }
  };

  const selectLocal = (entry: DetectedLocalProject) => {
    if (entry.projectId) {
      const project = projects.find((item) => item.id === entry.projectId);
      if (project) selectProject(project);
      return;
    }
    void adoptAndSelect(`local:${entry.path}`, {
      source: "local",
      path: entry.path,
      repoUrl: entry.repoUrl ?? undefined,
    });
  };

  const selectGitHub = (entry: DetectedGitHubProject) => {
    if (entry.projectId) {
      const project = projects.find((item) => item.id === entry.projectId);
      if (project) selectProject(project);
      return;
    }
    void adoptAndSelect(`github:${entry.fullName}`, {
      source: "github",
      repoUrl: entry.repoUrl,
      path: entry.localPath ?? undefined,
    });
  };

  const empty = !detecting && visibleProjects.length === 0 && pendingLocal.length === 0 && pendingGitHub.length === 0;

  return (
    <DropdownMenu open={open} onOpenChange={(next) => {
      setOpen(next);
      if (next) void loadDetected();
      if (!next) {
        setQuery("");
        setLocalQuery("");
        setGithubQuery("");
      }
    }}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex h-8 min-w-[180px] max-w-[280px] items-center gap-2 rounded-sm border border-linear-border bg-linear-bg-secondary px-2.5 text-xs text-linear-text shadow-sm outline-none transition-colors hover:border-linear-border-hover hover:bg-linear-bg-tertiary focus:border-linear-border-hover",
            className
          )}
          aria-label="Select project for chat"
        >
          <FolderKanban className="h-3.5 w-3.5 shrink-0 text-linear-text-tertiary" />
          <span className="min-w-0 flex-1 truncate text-left">
            {activeProjectName ?? "select project"}
          </span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-linear-text-tertiary" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={6}
        className="w-[280px] max-h-[420px] overflow-y-auto border-linear-border bg-linear-bg-secondary p-1 shadow-elevation"
      >
        <DropdownMenuLabel className="px-2 py-1.5 text-[10px] font-medium uppercase tracking-wider text-linear-text-tertiary">
          Project
        </DropdownMenuLabel>
        <div className="px-1 pb-1">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.stopPropagation()}
            placeholder="Search projects"
            className="h-7 w-full rounded-sm border border-linear-border bg-linear-bg px-2 text-xs text-linear-text outline-none placeholder:text-linear-text-tertiary focus:border-linear-border-hover"
          />
        </div>
        {detecting && (
          <div className="flex items-center gap-2 px-2 py-2 text-xs text-linear-text-tertiary">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Detecting projects
          </div>
        )}
        {visibleProjects.map((project) => {
          const selected = project.id === activeProject?.id;
          return (
            <DropdownMenuItem
              key={project.id}
              onSelect={() => selectProject(project)}
              className={cn(
                "min-h-8 cursor-default gap-2 rounded-sm px-2 py-1.5 text-xs text-linear-text focus:bg-linear-bg-tertiary focus:text-linear-text",
                selected && "bg-linear-bg-tertiary"
              )}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full border border-linear-border"
                style={{ backgroundColor: project.color || "transparent" }}
              />
              <span className="min-w-0 flex-1 truncate">{project.name.toLowerCase()}</span>
              {selected && <Check className="h-3.5 w-3.5 text-linear-accent" />}
            </DropdownMenuItem>
          );
        })}
        {pendingLocal.length > 0 && (
          <>
            <DropdownMenuLabel className="px-2 py-1.5 text-[10px] font-medium uppercase tracking-wider text-linear-text-tertiary">
              This Mac
            </DropdownMenuLabel>
            <div className="px-1 pb-1">
              <input
                value={localQuery}
                onChange={(event) => setLocalQuery(event.target.value)}
                onKeyDown={(event) => event.stopPropagation()}
                placeholder="Filter this Mac"
                aria-label="Filter this Mac"
                className="h-7 w-full rounded-sm border border-linear-border bg-linear-bg px-2 text-xs text-linear-text outline-none placeholder:text-linear-text-tertiary focus:border-linear-border-hover"
              />
            </div>
            {visibleLocal.length === 0 && (
              <div className="px-2 py-2 text-xs text-linear-text-tertiary">No matching folders.</div>
            )}
            {visibleLocal.map((entry) => (
              <DropdownMenuItem
                key={entry.path}
                disabled={adoptingKey !== null}
                onSelect={(event) => {
                  event.preventDefault();
                  selectLocal(entry);
                }}
                className="min-h-8 cursor-default gap-2 rounded-sm px-2 py-1.5 text-xs text-linear-text focus:bg-linear-bg-tertiary focus:text-linear-text"
              >
                <HardDrive className="h-3.5 w-3.5 shrink-0 text-linear-text-tertiary" />
                <span className="min-w-0 flex-1 truncate">{entry.name.toLowerCase()}</span>
                {adoptingKey === `local:${entry.path}` && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              </DropdownMenuItem>
            ))}
          </>
        )}
        {pendingGitHub.length > 0 && (
          <>
            <DropdownMenuLabel className="px-2 py-1.5 text-[10px] font-medium uppercase tracking-wider text-linear-text-tertiary">
              GitHub{detected?.githubLogin ? ` · ${detected.githubLogin}` : ""}
            </DropdownMenuLabel>
            <div className="px-1 pb-1">
              <input
                value={githubQuery}
                onChange={(event) => setGithubQuery(event.target.value)}
                onKeyDown={(event) => event.stopPropagation()}
                placeholder="Filter GitHub"
                aria-label="Filter GitHub"
                className="h-7 w-full rounded-sm border border-linear-border bg-linear-bg px-2 text-xs text-linear-text outline-none placeholder:text-linear-text-tertiary focus:border-linear-border-hover"
              />
            </div>
            {visibleGitHub.length === 0 && (
              <div className="px-2 py-2 text-xs text-linear-text-tertiary">No matching repositories.</div>
            )}
            {visibleGitHub.map((entry) => (
              <DropdownMenuItem
                key={entry.fullName}
                disabled={adoptingKey !== null}
                onSelect={(event) => {
                  event.preventDefault();
                  selectGitHub(entry);
                }}
                className="min-h-8 cursor-default gap-2 rounded-sm px-2 py-1.5 text-xs text-linear-text focus:bg-linear-bg-tertiary focus:text-linear-text"
              >
                <Github className="h-3.5 w-3.5 shrink-0 text-linear-text-tertiary" />
                <span className="min-w-0 flex-1 truncate">{entry.fullName.toLowerCase()}</span>
                {adoptingKey === `github:${entry.fullName}` && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              </DropdownMenuItem>
            ))}
          </>
        )}
        {empty && (
          <div className="px-2 py-3 text-xs text-linear-text-tertiary">
            {error ?? "No projects found from GitHub CLI or local folders."}
          </div>
        )}
        {error && !empty && (
          <div className="px-2 py-2 text-xs text-linear-text-tertiary">{error}</div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
