# OpenLinear — Agent Context

> **Every agent, every session**: Read this file first. Then read `ISSUES.md` to see active work and known problems. Before you close a session, append what you did to `ISSUES.md`.

---

## What Is OpenLinear

AI-powered project management that writes code. Users manage tasks on a kanban board; the AI executes them, clones repos, creates branches, writes code, and opens PRs — all in one click.

**Production URL:** `https://openlinear.tech`

---

## Monorepo Layout

```
/home/kaizen/openlinear          ← repo root
├── apps/
│   ├── api/                     ← Express 5.2.1 REST API, port 3001
│   ├── desktop-ui/              ← Next.js 16 web/desktop UI, port 3000
│   ├── desktop/                 ← Tauri v2 (Rust shell wrapping desktop-ui)
│   ├── sidecar/                 ← Express 5.2.1 AI execution engine, port 3003 (env: `API_PORT`)
│   ├── mcp/                     ← Cloudflare Worker MCP server
│   ├── mcp-docs/                ← Next.js documentation site for MCP tools
│   ├── landing/                 ← Next.js 16 marketing site, port 3002
│   └── intro-video/             ← Intro video generation app
├── packages/
│   ├── db/                      ← Prisma 7.4.0 + Postgres schema
│   ├── execution-core/          ← Shared execution logic (batch, state, types)
│   ├── types/                   ← Shared TypeScript types
│   ├── openlinear/              ← Shared utilities and helpers
│   └── openlinear-cli/          ← CLI package
├── scripts/deploy.sh            ← VPS deploy script (PM2 + git pull)
├── .github/workflows/deploy.yml ← CI: typecheck → build → test → SSH deploy
├── .sisyphus/plans/             ← Detailed implementation plans per feature
└── ISSUES.md                    ← ← ← WORK LOG — agents write here
```

---

## Tech Stack

| Layer | Tech |
|---|---|
| API | Express 5.2.1, TypeScript, Zod validation, Vitest |
| Database | PostgreSQL via Prisma 7.4.0 (Neon in prod) |
| Web UI | Next.js 16, Tailwind CSS, shadcn/ui, Framer Motion |
| Desktop | Tauri v2 (Rust), webview pointing at desktop-ui |
| MCP Server | Cloudflare Worker + Express + `@modelcontextprotocol/node` |
| Package manager | pnpm 9 (workspaces) |
| Build | Turborepo |

---

## Key Commands

```bash
# Dev
pnpm --filter @openlinear/api dev          # API on :3001
pnpm --filter @openlinear/desktop-ui dev   # UI on :3000
pnpm --filter @openlinear/sidecar dev      # Sidecar on :3003
pnpm dev-live                              # Alias for pnpm dev:live — starts API + UI + sidecar
pnpm start                                 # Production preview with static export

# Debug
pnpm debug                                 # Full debug mode: type-checks first, inspector on :9229, verbose logs

# Type check (run before marking any work done)
pnpm --filter @openlinear/api typecheck
pnpm --filter @openlinear/desktop-ui typecheck
pnpm --filter @openlinear/mcp typecheck

# Test
pnpm --filter @openlinear/api test
pnpm --filter @openlinear/mcp test           # MCP worker, 119 tests (no DB/env needed)

# DB
pnpm --filter @openlinear/db db:generate   # regenerate Prisma client
pnpm --filter @openlinear/db db:migrate:deploy  # apply migrations in prod
pnpm --filter @openlinear/db db:push       # sync schema in dev (no migration)

# MCP deploy
cd apps/mcp && wrangler deploy
```

---

## Auth System

Two auth methods co-exist in `apps/api/src/middleware/auth.ts`:

1. **Local session + JWT** (primary, for humans)
   - Login: `POST /api/auth/local` → JWT (signed with `JWT_SECRET`)
   - Header: `Authorization: Bearer <jwt>`
   - JWT payload: `{ userId, username }`
   - GitHub repo/PR/clone access uses the GitHub CLI (`gh auth token`) on the machine running the API. There is no GitHub OAuth app.

2. **Personal Access Token / PAT** (for MCP + API clients)
   - Format: `ol_pat_<32-char-lowercase-hex>` (e.g. `ol_pat_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`)
   - Stored: SHA-256 hash only (`PersonalAccessToken.tokenHash`), never plaintext
   - Middleware detects `ol_pat_` prefix → hash-lookup → validates not revoked/expired
   - Create/manage via Settings → Personal Access Tokens in the UI, or `POST /api/pats`

---

## Core Data Models (`packages/db/prisma/schema.prisma`)

| Model | Table | Notes |
|---|---|---|
| `Task` | `tasks` | The "issue". Has `parentId` for subtasks, `projectId`/`teamId`, `status`, `priority`, `batchId` |
| `Project` | `linear_projects` | Requires exactly 1 `teamId`. Has `workspaceId`, `key` (e.g. "KT"), `status` |
| `Workspace` | `workspaces` | Top-level tenant. Auto-created for new users |
| `Team` | `teams` | Atomic issue numbering per team (`nextIssueNumber`) |
| `Label` | `labels` | m:m with Task via `TaskLabel`. Phase convention: `phase:N — Name` |
| `PersonalAccessToken` | `personal_access_tokens` | `tokenHash`, `tokenPrefix`, `scopes[]`, `lastUsedAt`, `expiresAt`, `revokedAt` |
| `Comment` | `comments` | Threaded comments on tasks |
| `AgentRun` | `agent_runs` | Execution history per task |
| `Notification` | `notifications` | Inbox events |
| `ChatSession` | `chat_sessions` | Home Chat sessions with project scope |
| `ChatMessage` | `chat_messages` | Messages within a chat session (user/assistant/tool) |
| `ChatToolCall` | `chat_tool_calls` | Persisted tool calls from assistant turns |
| `TaskDependency` | `task_dependencies` | W17a "blocked by" (same project, acyclic, done = resolved) |
| `Plan` / `PlanRevision` / `PlanTask` | `plans` / `plan_revisions` / `plan_tasks` | W17b reviewable plans: immutable revisions, approval creates tasks by key |
| `WebhookEndpoint` / `WebhookDelivery` / `WebhookFanoutCursor` | `webhook_endpoints` / `webhook_deliveries` / `webhook_fanout_cursor` | FE-14 outbound webhooks: signed (HMAC) deliveries per endpoint and event (unique), retries with backoff, SSRF-guarded, encrypted secrets; `format` openlinear / slack / discord; `digest.daily` per endpoint (hour + IANA zone, one per local date). Project webhooks in project settings, workspace webhooks in Settings → Webhooks |
| `KnowledgeEntry` / `KnowledgeVersion` | `knowledge_entries` / `knowledge_versions` | W19b project knowledge: people write/approve, agents (PATs) only propose; every change a revision; active unexpired entries sealed into each run's snapshot |
| `IssueSchedule` / `IssueScheduleOccurrence` | `issue_schedules` / `issue_schedule_occurrences` | W20 recurring issues: cadence in an IANA time zone; one occurrence per (schedule, slot) keeps creation idempotent |

**No Phase/Sprint/Milestone model exists.** Phases are represented as Labels with the naming convention `phase:N — Name`.

---

## API Routes (`apps/api/src/routes/`)

All routes under `/api/` prefix. Auth required unless noted.

| Prefix | File | Key endpoints |
|---|---|---|
| `/api/auth` | `auth.ts` | Local session, JWT refresh, logout |
| `/api/tasks` | `tasks.ts` | CRUD + `POST /api/tasks/bulk` (max 100, atomic) |
| `/api/projects` | `projects.ts` | CRUD + access management |
| `/api/teams` | `teams.ts` | CRUD + member management |
| `/api/workspaces` | `workspaces.ts` | CRUD + member management |
| `/api/labels` | `labels.ts` | CRUD |
| `/api/pats` | `pats.ts` | PAT create/list/revoke |
| `/api/chat` | `chat.ts` | Home Chat session CRUD + SSE message streaming |
| `/api/brainstorm` | (sidecar) | AI task generation, streams NDJSON |
| `/api/events` | (app.ts:222) | SSE real-time stream (`?token=<jwt>`) |
| `/api/inbox` | `inbox.ts` | Done/cancelled task feed |
| `/api/projects/:id/plans`, `/api/plans` | `plans.ts` | W17b plans: list/create, get, revisions, approve, archive |
| `/api/projects/:id/webhooks`, `/api/workspaces/:id/webhooks`, `/api/webhooks` | `webhooks.ts` | FE-14 webhooks: endpoints CRUD, rotate secret, test ping, deliveries (keyset), redeliver |
| `/api/projects/:id/insights`, `/api/workspaces/:id/insights` | `insights.ts` | W15b insights (`?range=7d|30d|90d`): runs, rates, durations, cost, delivery |
| `/api/projects/:id/knowledge`, `/api/knowledge` | `knowledge.ts` | W19b project knowledge: list/create, get (+ revisions), edit (baseVersion), approve, retract, restore |
| `/api/projects/:id/schedules`, `/api/schedules` | `schedules.ts` | W20 recurring issues: list/create, get/update/delete, pause/resume/run-now (a job creates due issues every minute) |

---

## MCP Server (`apps/mcp/`)

**Live at:** `https://mcp.openlinear.tech`

Stateless Cloudflare Worker on `@modelcontextprotocol/server` 2.4.0 (one web-standard handler per request). Serves both 2025-era clients (initialize handshake) and the 2026-07-28 protocol revision. Every request — including `initialize` and `tools/list` — needs a PAT the API accepts (verified tokens cached 60 s; a 401 from the API evicts). Missing/invalid/revoked tokens get 401 + `WWW-Authenticate` pointing at the protected-resource metadata. PATs with only family scopes (`tasks:*`, `projects:*`, `labels:write`) are accepted without an owner lookup (they cannot read `/api/users/me`); tools then need explicit user ids instead of `"me"` for writes. Creates send a deterministic `Idempotency-Key` derived from the tool arguments, kept 24 h by the API (issues, plans, projects, teams), so client retries never duplicate.

**31 registered tools** (all carry readOnly/destructive/idempotent/openWorld annotations, strict input schemas and output schemas — full table in `docs/reports/revamp-2026-10-26/mcp.md` §3):
| Tool | Purpose |
|---|---|
| `openlinear_list_workspaces` / `openlinear_list_projects` / `openlinear_list_teams` / `openlinear_list_labels` | Read workspaces, projects, teams, labels/phases |
| `openlinear_get_project` | Project + teams, repository, labels/phases (not tasks) |
| `openlinear_create_project` / `openlinear_create_team` | Create (keyed, retry-safe); `teamIds` moves a movable team into the new project |
| `openlinear_create_label` / `openlinear_create_phase` | Ensure a label / phase label (`phase:N — Name`) exists |
| `openlinear_search` | Search tasks/projects |
| `openlinear_list_issues` / `openlinear_get_issue` | List with server-side filters (status, labels, parent, text, assignee incl. none) and cursor paging (`nextCursor`); get one issue (+ parent, sub-issues, comments, latest verification evidence, exact `ENG-12` lookup) |
| `openlinear_create_issue` / `openlinear_update_issue` | Create (keyed, + `assigneeIds`) / update a task; `agent` picks the runner (`opencode` / `claude-code` / `codex`) |
| `openlinear_assign_issue` / `openlinear_label_issue` | Assign (`"me"`/uuid/null); add/remove labels (one attach/detach call per label, no overwrite) |
| `openlinear_list_plans` / `openlinear_propose_plan` / `openlinear_get_plan` / `openlinear_revise_plan` / `openlinear_approve_plan` | W17b reviewable plans: draft with acceptance checks/estimates/blockers, immutable revisions (diff, `baseRevision` conflicts), approval creates the issues (three-way, idempotent) — only when the user asks |
| `openlinear_list_schedules` / `openlinear_create_schedule` | W20 recurring issues: list a project's schedules (cadence, next run, paused); create one (keyed). Pause/resume/delete are in the app |
| `openlinear_get_insights` | W15b project or workspace insights over 7/30/90 days: runs by outcome, success/verification/PR rates, durations, cost (unknown-price runs counted, never $0), by runner/model; created vs done, cycle time, blocked, plans |
| `openlinear_list_knowledge` / `openlinear_propose_knowledge` | W19b project knowledge: read the conventions/procedures every run is given; propose one (always a proposal — a person approves in the app) |
| `openlinear_find_similar_issues` | FE-11: likely duplicates (pg_trgm title similarity) in a project, before creating |
| `openlinear_set_blockers` | W17a: add/remove "blocked by" issues (same project, loops refused); `get_issue` returns `blockedBy`/`blocking`, `bulk_create_plan` takes per-task `key`/`blockedBy` |
| `openlinear_bulk_update_status` | Status change for 1–100 explicit task ids in one project (`projectId`) or one team's project-less issues (`teamId`); never "whole project" |
| `openlinear_add_comment` | Comment on a task |
| `openlinear_bulk_create_plan` | 🚀 Project + phases + tasks in one call (`teamId` moves a movable team in); reports `complete`/`partial`, re-run finishes a partial plan without duplicates |

**Client config:**
```json
{
  "mcpServers": {
    "openlinear": {
      "url": "https://mcp.openlinear.tech/mcp",
      "headers": { "Authorization": "Bearer ol_pat_xxxxx" }
    }
  }
}
```

Key files:
- `apps/mcp/wrangler.toml` — CF Worker config, `OPENLINEAR_API_URL=https://api.openlinear.tech`
- `apps/mcp/src/worker.ts` — routing, auth, protected-resource metadata
- `apps/mcp/src/mcp/server.ts` — tool list; `apps/mcp/src/mcp/tools/*` — tool implementations (`plan.ts` = `bulk_create_plan`)
- `apps/mcp/src/openlinear/client.ts` — the worker's own HTTP client for apps/api (no longer uses `packages/api-client`)
- `apps/mcp-docs/lib/tool-catalog.json` — generated tool reference; regenerate with `UPDATE_TOOL_CATALOG=1 pnpm --filter @openlinear/mcp test` after changing any tool

---

## Deployment State

| Service | URL | Status |
|---|---|---|
| MCP Worker | `https://mcp.openlinear.tech` | ✅ Live (Cloudflare Worker) |
| API + Web UI | `https://openlinear.tech` | ✅ Done |
| Database | Neon (Postgres, `ap-southeast-1`) | ✅ Live |
| Docs | `https://mintlify.com` (kaizen403/docs) | ✅ Pushed |

**CF Worker account:** `rishivhavle21@gmail.com`, account `37fe66534312238914af0ff34d128ac3`

**Production Neon DB:**
```
ep-muddy-butterfly-a1ano1t9-pooler.ap-southeast-1.aws.neon.tech/neondb
```

**When API is deployed to Azure:**
1. Update `OPENLINEAR_API_URL` in `apps/mcp/wrangler.toml` if the URL differs from `https://openlinear.tech`
2. Run `cd apps/mcp && wrangler deploy`
3. Update GitHub Actions workflow for Azure deployment (current workflow uses SSH + PM2 which is VPS-style)

**API deployment notes:**
- Production API runs on Azure Container Apps (`api.openlinear.tech`)
- MCP Worker redeployed pointing to `api.openlinear.tech`
- Current `.github/workflows/deploy.yml` uses SSH + PM2 (VPS-style) for the droplet

---

## Code Conventions

- **TypeScript strict** throughout — never use `as any`, `@ts-ignore`, `@ts-expect-error`
- **Zod schemas** for all request validation in `apps/api/src/schemas/`
- **Vitest** for tests in `apps/api/src/__tests__/` — run before marking work done
- **Prisma transactions** for multi-row writes — see `POST /api/tasks/bulk` as example
- **SSE events** for real-time — event types in `apps/api/src/app.ts:222-314`
- **Error format:** `{ error: string, code: string, details?: object }` — never raw stack traces

---

## Agent Protocol (MANDATORY)

### At the start of every session:
1. Read `ISSUES.md` — know what's in progress, what's broken, what's planned
2. Check `.sisyphus/plans/` if working on a feature that has a plan file

### While working:
3. Run `pnpm --filter @openlinear/<app> typecheck` after any file edits
4. Run tests if you changed API logic: `pnpm --filter @openlinear/api test`
5. Never commit unless user explicitly asks

### When committing and pushing:
6. Read `ISSUES.md` and reference relevant issue entries in commit messages
7. If your work resolves or progresses an issue logged in `ISSUES.md`, mention it in the commit body (e.g. "Resolves: [2026-05-21] — Refine Codex provider presentation")
8. Use ISSUES.md entries as context to write meaningful commit messages that tie back to tracked work

### Before closing a session:
9. Append a log entry to `ISSUES.md` using this format:

```markdown
## [YYYY-MM-DD] — Brief description of work done

**Status:** Done / In Progress / Blocked
**Agent:** Claude / OpenCode / Codex / etc.

### What was done
- ...

### Files changed
- `path/to/file.ts` — what changed

### Issues encountered
- ...

### Next steps / blockers
- ...
```

---
