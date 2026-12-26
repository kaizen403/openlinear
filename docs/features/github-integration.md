# GitHub Integration

OpenLinear integrates with GitHub for repository management and pull request creation. Opening the app starts a local session.

## Authentication

1. The app calls `POST /api/auth/local` and opens the home page
2. GitHub repository actions use the credentials already available on the API machine

### Environment Variables

| Variable | Description |
|----------|-------------|
| `OPENLINEAR_LOCAL_LOGIN` | Set to `0` to disable local sign-in |
| `OPENLINEAR_GH_TOKEN` | Test override for the GitHub CLI token |

### Auth Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/auth/providers` | Report whether local sign-in is enabled |
| `POST` | `/api/auth/local` | Start a local session |
| `GET` | `/api/auth/me` | Get current user (Bearer token) |
| `POST` | `/api/auth/logout` | Logout (client clears token) |

## Repository Management

### With GitHub CLI authentication (private + public repos)

1. `GET /api/repos/github` -- fetch all repos from GitHub (paginated, sorted by updated)
2. `POST /api/repos/import` -- import a repo into OpenLinear
3. `POST /api/repos/:id/activate` -- set as active repository
4. `GET /api/repos/active` -- get current active repository
5. `GET /api/repos` -- list all imported repositories

### Without GitHub CLI authentication (public repos only)

See the rest of this document for public URL import.
