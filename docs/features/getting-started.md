# Getting Started

## Prerequisites

- Node.js 18+
- pnpm
- Docker (for PostgreSQL database)

## Installation

```bash
# Install dependencies
pnpm install

# Start the PostgreSQL database
docker compose up -d

# Set the database URL and push the Prisma schema
export DATABASE_URL=postgresql://openlinear:openlinear@localhost:5432/openlinear
pnpm db:push
```

## Running the App

For local development you need three processes: the cloud API (metadata), the local sidecar (execution), and the desktop app:

```bash
# Terminal 1: Cloud metadata API
pnpm --filter @openlinear/api dev

# Terminal 2: Local execution sidecar
pnpm --filter @openlinear/sidecar dev

# Terminal 3: Desktop app
pnpm --filter @openlinear/desktop dev
```

The API runs on `http://localhost:3001` and handles all metadata (auth, tasks, teams, repos, etc.). The sidecar runs separately and handles task execution, OpenCode, batch runs, and brainstorm. The desktop app opens a Tauri window pointing at the Next.js dev server.

## Connect a Repository

You have two options:

**Without GitHub login (public repos only):**
Click the repository connector in the sidebar and paste a GitHub URL (e.g. `https://github.com/user/repo`). OpenLinear fetches the repo metadata from the GitHub API and stores it locally.

**With GitHub CLI (private repos):**
Run `gh auth login` on the machine that runs the API. Then you can browse and import any repo that account can access. The CLI token is used for cloning, pushing, and creating PRs.

## Authentication

Opening the app starts a local session and lands on the home page.

## Create and Execute a Task

1. Click the **+** button in the Todo column to create a new task.
2. Enter a title and optional description. Set priority and labels as needed.
3. Click the **Execute** button on the task card.
4. The task moves to In Progress. OpenLinear clones your repo, creates a branch, starts an OpenCode agent session, and streams live progress.
5. When the agent finishes, changes are committed, pushed, and a PR is created. The task moves to Done.

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `DATABASE_URL` | PostgreSQL connection string | -- |
| `API_PORT` | API server port | `3001` |
| `OPENCODE_PORT` | OpenCode server port | `4096` |
| `OPENCODE_HOST` | OpenCode server host | `127.0.0.1` |
| `REPOS_DIR` | Local path for cloned repos | `/tmp/openlinear-repos` |
| `JWT_SECRET` | JWT signing secret | dev default |
| `FRONTEND_URL` | Frontend URL | `http://localhost:3000` |
| `GITHUB_TOKEN` | Token for public repo API calls (higher rate limits) | -- |
| `CORS_ORIGIN` | Allowed CORS origin | `http://localhost:3000` |
