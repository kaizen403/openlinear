"use client"

import { useState, useEffect, memo } from "react"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Loader2, GitBranch, GitCommit, Code, GitPullRequest, Check, X, ExternalLink, Play, ArrowRight, Archive, Trash2, Clock, CalendarDays, Ban, CheckSquare, ArrowUp, ArrowDown, Minus } from "lucide-react"
import { cn, openExternal } from "@/lib/utils"
import { Task, ExecutionProgress, formatDuration, isActiveProgressStatus } from "@/types/task"
import { STATUS_COLORS } from "@/lib/design-tokens"
import { useExecutionProgress } from "@/lib/execution-state-store"
import { classifyPublicationUrl, describeTaskExecution, isReadyToPublishTask } from "./execution-outcome"

interface TaskCardProps {
  task: Task
  onExecute?: (taskId: string) => void
  /**
   * Whether execution is currently available (e.g. a repo/local path is
   * connected). Kept as an explicit, cheaply-comparable prop — separate from
   * `onExecute` itself, whose identity is not stable across parent renders —
   * so the memo comparator below can react to it flipping without having to
   * compare unstable function props.
   */
  canExecute?: boolean
  /** May resolve false when the stop wasn't accepted, which re-enables Cancel. */
  onCancel?: (taskId: string) => unknown
  onDelete?: (taskId: string) => void
  deletionMode?: "archive" | "delete"
  onMoveToInProgress?: (taskId: string) => void
  onTaskClick?: (taskId: string) => void
  executionProgress?: ExecutionProgress
  selected?: boolean
  onToggleSelect?: (taskId: string, modifiers?: { shift?: boolean; meta?: boolean }) => void
  selectionMode?: boolean
  isBatchTask?: boolean
  isCompletedBatchTask?: boolean
  isDragging?: boolean
  suppressExecutionProgress?: boolean
  /** W17a: an open (not done) task blocks this one. */
  blocked?: boolean
  /** W17a: which ones ("ENG-1, ENG-3"), for the chip's tooltip. */
  blockedBy?: string | null
}

function formatDueDate(dateStr: string): { text: string; isOverdue: boolean } {
  const due = new Date(dateStr)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate())
  const diffMs = dueDay.getTime() - today.getTime()
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24))

  if (diffDays < 0) return { text: "Overdue", isOverdue: true }
  if (diffDays === 0) return { text: "Today", isOverdue: false }
  if (diffDays === 1) return { text: "Tomorrow", isOverdue: false }
  return { text: due.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), isOverdue: false }
}

const progressConfig: Readonly<Record<ExecutionProgress['status'], { icon: typeof Clock; label: string; color: string }>> = {
  // v2 run engine: waiting behind the parallel limit (before this entry, a queued beat crashed the card).
  queued: { icon: Clock, label: 'Queued', color: STATUS_COLORS.todo.text },
  cloning: { icon: GitBranch, label: 'Cloning', color: STATUS_COLORS.cloning.text },
  executing: { icon: Code, label: 'Executing', color: STATUS_COLORS.executing.text },
  committing: { icon: GitBranch, label: 'Committing', color: STATUS_COLORS.committing.text },
  creating_pr: { icon: GitPullRequest, label: 'Creating PR', color: STATUS_COLORS.creating_pr.text },
  done: { icon: Check, label: 'Done', color: STATUS_COLORS.done.text },
  cancelled: { icon: X, label: 'Cancelled', color: STATUS_COLORS.cancelled.text },
  error: { icon: X, label: 'Error', color: STATUS_COLORS.error.text },
}

/** Isolated live timer — only this tiny sub-tree re-renders every second */
const LiveDuration = memo(function LiveDuration({ startedAt }: { startedAt: string }) {
  const [ms, setMs] = useState(() => Date.now() - new Date(startedAt).getTime())
  useEffect(() => {
    const interval = setInterval(() => {
      setMs(Date.now() - new Date(startedAt).getTime())
    }, 1000)
    return () => clearInterval(interval)
  }, [startedAt])
  return <>{formatDuration(ms)}</>
})

function TaskCardComponent({ task, onExecute, canExecute, onCancel, onDelete, deletionMode, onMoveToInProgress, onTaskClick, executionProgress, selected, onToggleSelect, selectionMode, isBatchTask, isCompletedBatchTask, isDragging, suppressExecutionProgress, blocked, blockedBy }: TaskCardProps) {
  const [cancelling, setCancelling] = useState(false)
  const liveProgress = useExecutionProgress(task.id)
  const currentProgress = suppressExecutionProgress ? undefined : (executionProgress ?? liveProgress)
  const progressForTask = currentProgress?.taskId === task.id ? currentProgress : undefined
  const progressIsActive = progressForTask
    ? isActiveProgressStatus(progressForTask.status)
    : false
  const progressIsTerminal = progressForTask
    ? ['done', 'cancelled', 'error'].includes(progressForTask.status)
    : false
  const cardProgress =
    task.status === 'in_progress'
      ? progressForTask
      : (task.status === 'done' || task.status === 'cancelled') && progressIsTerminal
        ? progressForTask
        : undefined

  // Leaving in_progress ends a pending cancel. Adjusted during render rather
  // than in an effect: the effect called setCancelling(false) on every mount,
  // and each of those no-op updates stayed queued on the card's hook until
  // the next batch that re-rendered it, which then rendered the card a second
  // time (75 extra renders per 100-event burst; fepolish ledger).
  if (cancelling && task.status !== 'in_progress') setCancelling(false)

  const handleExecute = () => {
    if (onExecute) {
      onExecute(task.id)
    }
  }

  const handleCancel = () => {
    if (onCancel) {
      setCancelling(true)
      Promise.resolve(onCancel(task.id))
        .then((accepted) => { if (accepted === false) setCancelling(false) })
        .catch(() => setCancelling(false))
    }
  }

  const handleDelete = () => {
    if (onDelete) {
      onDelete(task.id)
    }
  }

  const handleMoveToInProgress = () => {
    if (onMoveToInProgress) {
      onMoveToInProgress(task.id)
    }
  }

  const handleCardClick = (e: React.MouseEvent) => {
    if (onToggleSelect && (e.shiftKey || e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      e.stopPropagation()
      onToggleSelect(task.id, { shift: e.shiftKey, meta: e.metaKey || e.ctrlKey })
      return
    }
    if (selectionMode && !isBatchTask && onToggleSelect) {
      e.preventDefault()
      e.stopPropagation()
      onToggleSelect(task.id, { shift: e.shiftKey, meta: e.metaKey || e.ctrlKey })
      return
    }
    if (onTaskClick) {
      onTaskClick(task.id)
    }
  }

  // W01: a batch member with a persisted local commit waits for the batch PR;
  // its last live progress ("Committing…") is no longer accurate.
  const readyToPublish = isReadyToPublishTask(task) && progressForTask?.status !== 'creating_pr'
  const isActiveProgress = task.status === 'in_progress' && !!cardProgress && progressIsActive && !readyToPublish
  const prLink = !isActiveProgress ? (cardProgress?.prUrl || task.prUrl) : null
  const prLinkKind = classifyPublicationUrl(prLink)
  const outcome = task.status === 'todo' || task.status === 'cancelled'
    ? describeTaskExecution(task, progressForTask)
    : null
  const retainedBranch = outcome && (outcome.kind === 'failed' || outcome.kind === 'publication_failed' || outcome.kind === 'cancelled')
    ? outcome.retained?.branch ?? null
    : null
  const showLiveDuration = isActiveProgress && !!task.executionStartedAt && !task.executionPausedAt
  const showStoredDuration =
    !showLiveDuration &&
    (task.status === 'in_progress' || task.status === 'done' || task.status === 'cancelled') &&
    (task.executionElapsedMs ?? 0) > 0

  return (
    <Card
      role={selectionMode ? 'checkbox' : undefined}
      aria-checked={selectionMode ? selected : undefined}
      aria-label={selectionMode ? `Select task ${task.title}` : undefined}
      className={cn(
        isDragging
          ? "bg-linear-bg-secondary border border-linear-border shadow-2xl"
          : "bg-linear-bg-secondary/50 backdrop-blur-md border border-linear-border shadow-card",
        "cursor-pointer group relative rounded-sm",
        selected && !isDragging && "bg-linear-bg-tertiary border-linear-border-hover ring-1 ring-linear-accent/40",
        isBatchTask && "border-linear-border",
        isCompletedBatchTask && ""
      )}
      onClick={handleCardClick}
    >
      <CardHeader className="p-3 pb-0">
        <div className="flex items-start gap-2">
          {selectionMode && !isBatchTask && (
            <div
              className={cn(
                "flex-shrink-0 mt-0.5",
                "opacity-100"
              )}
              onClick={(e) => { e.stopPropagation(); onToggleSelect?.(task.id, { shift: e.shiftKey, meta: e.metaKey || e.ctrlKey }) }}
            >
              <div className={cn(
                "w-4 h-4 rounded border flex items-center justify-center cursor-pointer",
                selected 
                  ? "bg-primary border-primary" 
                  : "border-linear-border-hover hover:border-linear-accent/50 bg-linear-bg"
              )}>
                {selected && <Check className="w-3 h-3 text-primary-foreground" />}
              </div>
            </div>
          )}
          <h4 className="text-sm font-light leading-tight line-clamp-2 flex-1 group-hover:pr-20 group-focus-within:pr-20">{task.title}</h4>
          {(isBatchTask || isActiveProgress) && (
            task.status === 'done' ? (
              <Check className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-linear-accent" />
            ) : readyToPublish ? (
              <GitCommit className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-info" aria-label="Ready to publish" />
            ) : (
              <Loader2 className={cn(
                "w-3 h-3 animate-spin flex-shrink-0 mt-0.5",
                isActiveProgress ? "text-linear-accent" : "text-linear-text-tertiary"
              )} />
            )
          )}
        </div>
      </CardHeader>
      <CardContent className="p-3 pt-2">
        {blocked && (
          <div className="mb-2 inline-flex items-center gap-1 text-[11px] text-warning" title={blockedBy ? `Blocked by ${blockedBy}` : "Blocked by an unfinished task"}>
            <Ban className="w-3 h-3" aria-hidden="true" />
            Blocked
            {blockedBy && <span className="sr-only"> by {blockedBy}</span>}
          </div>
        )}
        {task.labels.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-3">
            {task.labels.map((label) => (
              <span
                key={label.id}
                className={cn(
                  "text-[11px] px-2 py-0.5 h-5 font-medium rounded-[4px] inline-flex items-center border border-linear-border",
                  !isDragging && "backdrop-blur-sm"
                )}
                style={{
                  backgroundColor: `${label.color}20`,
                  color: label.color
                }}
              >
                {label.name}
              </span>
            ))}
          </div>
        )}

        {readyToPublish && (
          <div className="mb-3 p-2 bg-linear-bg-tertiary rounded-sm flex items-center gap-2" title="The local commit is saved; the batch opens one pull request when every lane finishes">
            <GitCommit className="w-3 h-3 text-info flex-shrink-0" aria-hidden="true" />
            <span className="text-xs text-linear-text-secondary">Ready to publish — waiting for the batch</span>
          </div>
        )}

        {cardProgress && !readyToPublish && (
          <div className="mb-3 p-2 bg-linear-bg-tertiary rounded-sm">
            <div className="flex items-center gap-2">
              {isActiveProgress ? (
                <Loader2 className={cn('w-3 h-3 animate-spin', progressConfig[cardProgress.status].color)} />
              ) : (
                (() => {
                  const Icon = progressConfig[cardProgress.status].icon
                  return <Icon className={cn('w-3 h-3', progressConfig[cardProgress.status].color)} />
                })()
              )}
              <span className="text-xs text-linear-text-secondary">
                {cardProgress.message || progressConfig[cardProgress.status].label}
              </span>
            </div>
            {prLink && (
              <button
                type="button"
                className="flex items-center gap-1 mt-2 text-xs text-linear-accent hover:underline"
                onClick={(e) => { e.stopPropagation(); openExternal(prLink) }}
                title={prLinkKind === 'compare' ? 'Branch comparison — no pull request was confirmed' : undefined}
              >
                {prLinkKind === 'compare' ? <GitBranch className="w-3 h-3" /> : <ExternalLink className="w-3 h-3" />}
                {prLinkKind === 'compare' ? 'Compare branch' : 'View PR'}
              </button>
            )}
          </div>
        )}

        {!cardProgress && task.status === 'done' && task.prUrl && !isCompletedBatchTask && (
          <button
            type="button"
            className="flex items-center gap-1 mb-2 text-xs text-linear-accent hover:underline"
            onClick={(e) => { e.stopPropagation(); openExternal(task.prUrl!) }}
            title={prLinkKind === 'compare' ? 'Branch comparison — no pull request was confirmed' : undefined}
          >
            {prLinkKind === 'compare' ? <GitBranch className="w-3 h-3" /> : <GitPullRequest className="w-3 h-3" />}
            {prLinkKind === 'compare' ? 'Compare branch' : 'View PR'}
          </button>
        )}

        {!cardProgress && retainedBranch && (
          <div
            className="mb-2 flex items-center gap-1 text-[11px] text-linear-text-tertiary min-w-0"
            title={outcome?.retained?.path ? `${outcome.label}: ${retainedBranch} at ${outcome.retained.path}` : outcome?.label}
          >
            <GitBranch className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
            <span className="flex-shrink-0">Work retained on</span>
            <span className="font-mono truncate">{retainedBranch}</span>
          </div>
        )}
        
        <div className="relative flex items-center justify-between mt-1 gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <CheckSquare className="w-3.5 h-3.5 text-linear-text-tertiary flex-shrink-0" aria-hidden="true" />
            <span className="text-[11px] text-linear-text-secondary font-medium truncate">
              {task.identifier || (task.number ? `#${task.number}` : task.id.slice(0, 6))}
            </span>
            {task.dueDate && (() => {
              const { text, isOverdue } = formatDueDate(task.dueDate)
              return (
                <span className={cn(
                  "text-[11px] flex items-center gap-0.5 whitespace-nowrap",
                  isOverdue ? "text-danger" : "text-linear-text-tertiary"
                )}>
                  <CalendarDays className="w-3 h-3 flex-shrink-0" />
                  {text}
                </span>
              )
            })()}
            {(showLiveDuration || showStoredDuration) && (
              <span className="text-[11px] text-linear-text-tertiary flex items-center gap-1 whitespace-nowrap tabular-nums">
                <Clock className="w-3 h-3 flex-shrink-0" />
                {showLiveDuration && task.executionStartedAt ? (
                  <LiveDuration startedAt={task.executionStartedAt} />
                ) : (
                  formatDuration(task.executionElapsedMs)
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            <span
              className={cn(
                "inline-flex items-center justify-center",
                task.priority === "high" && "text-priority-high",
                task.priority === "medium" && "text-priority-medium",
                task.priority === "low" && "text-priority-low"
              )}
              title={`${task.priority} priority`}
            >
              {task.priority === "high" ? (
                <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
              ) : task.priority === "low" ? (
                <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Minus className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="sr-only">{task.priority} priority</span>
            </span>
            {(task.assignee || task.creator) && (
              <Avatar className="h-5 w-5 rounded-full shrink-0" title={(task.assignee || task.creator)!.username}>
                <AvatarImage src={(task.assignee || task.creator)!.avatarUrl || undefined} alt={(task.assignee || task.creator)!.username} />
                <AvatarFallback className="text-[8px] h-5 w-5 bg-linear-bg-tertiary text-linear-text-tertiary border border-linear-border">
                  {(task.assignee || task.creator)!.username.charAt(0).toUpperCase()}
                </AvatarFallback>
              </Avatar>
            )}
            {isActiveProgress && onCancel && !isBatchTask && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-1.5 text-xs text-danger hover:text-danger hover:bg-danger/10"
                disabled={cancelling}
                onClick={(e) => {
                  e.stopPropagation()
                  handleCancel()
                }}
              >
                {cancelling ? (
                  <>
                    <Loader2 className="w-3 h-3 animate-spin mr-1" />
                    Cancelling
                  </>
                ) : (
                  'Cancel'
                )}
              </Button>
            )}
          </div>

        </div>

        {!isActiveProgress && (
          <div className="absolute top-2 right-2 hidden group-hover:flex group-focus-within:flex items-center gap-0.5 bg-linear-bg-secondary pl-1">
            {task.status === 'todo' && onMoveToInProgress && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-1.5 text-xs text-linear-text-secondary hover:text-linear-text hover:bg-linear-bg-tertiary"
                onClick={(e) => {
                  e.stopPropagation()
                  handleMoveToInProgress()
                }}
              >
                <ArrowRight className="w-3 h-3 mr-1" />
                Move
              </Button>
            )}
            {task.status === 'in_progress' && canExecute && onExecute && !isBatchTask && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 w-6 rounded-sm p-0 text-linear-accent bg-linear-accent/10 border border-linear-accent/30 hover:bg-linear-accent/20"
                onClick={(e) => {
                  e.stopPropagation()
                  handleExecute()
                }}
                aria-label="Execute task"
              >
                <Play className="w-3 h-3 fill-current" />
              </Button>
            )}
            {onDelete && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 w-6 p-0 text-linear-text-tertiary hover:text-linear-accent hover:bg-linear-accent/10"
                onClick={(e) => {
                  e.stopPropagation()
                  handleDelete()
                }}
                aria-label={deletionMode === "delete" ? "Delete task" : "Archive task"}
              >
                {deletionMode === "delete" ? (
                  <Trash2 className="w-3 h-3" />
                ) : (
                  <Archive className="w-3 h-3" />
                )}
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

/**
 * Memoized wrapper — ignores function prop *identity* because parent
 * callbacks (onExecute/onCancel/onTaskClick/...) aren't stable references
 * across renders. `canExecute` is compared explicitly, though: it's a plain
 * boolean the parent derives from connection state, and it's the one signal
 * that determines whether the Execute button can render at all (see
 * `canExecute` above) — without comparing it, a false→true flip would never
 * trigger a re-render and the button would never appear.
 */
export const TaskCard = memo(TaskCardComponent, (prev, next) => {
  return (
    prev.task === next.task &&
    prev.canExecute === next.canExecute &&
    prev.executionProgress === next.executionProgress &&
    prev.selected === next.selected &&
    prev.selectionMode === next.selectionMode &&
    prev.isDragging === next.isDragging &&
    prev.isBatchTask === next.isBatchTask &&
    prev.isCompletedBatchTask === next.isCompletedBatchTask &&
    prev.suppressExecutionProgress === next.suppressExecutionProgress &&
    prev.blocked === next.blocked &&
    prev.blockedBy === next.blockedBy &&
    prev.deletionMode === next.deletionMode
  )
})
