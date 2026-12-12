# Team Docs test application

Small standalone Node.js reference app for AccessCheck UI and read-only API checks. It uses only Node.js built-ins and does not import from `src/`.

From the repository root, start it with:

```sh
node test-apps/team-docs/server.mjs
```

Open <http://127.0.0.1:4176>. Set `PORT` to choose another port. UI sign-in uses:

| Username | Password | Role | Workspace |
|---|---|---|---|
| alice | alice-pass | admin | Marketing |
| bob | bob-pass | member | Marketing |
| charlie | charlie-pass | admin | Engineering |

For API requests, send `Authorization: Bearer teamdocs-<username>-token`, for example `teamdocs-bob-token`. Read endpoints are `GET /api/me`, `GET /api/documents`, and `GET /api/documents/:id`. The API returns only documents the caller may read. Bob can read his own Marketing document; Alice can read both Marketing documents; Charlie can read the Engineering document. A cross-workspace or non-owned member document returns 403.

`POST /__test/reset` restores the three seeded documents and clears UI sessions. The server binds to loopback only. Seeded account passwords and tokens are fictional, for local testing only.

## Reset and intentional bug modes

Every server start seeds fresh documents and an empty set of UI sessions. To reset both while the server is running, send:

```sh
curl -X POST http://127.0.0.1:4176/__test/reset
```

Set exactly one `BUG_MODE` value when starting the server to enable a known regression. With `BUG_MODE` unset, the normal permissions apply. Each example below is run from the repository root:

```sh
BUG_MODE=ui_control node test-apps/team-docs/server.mjs
BUG_MODE=api_leak node test-apps/team-docs/server.mjs
BUG_MODE=precondition_fail node test-apps/team-docs/server.mjs
```

`ui_control` shows Bob (member) the admin-only workspace settings link. `api_leak` includes Alice's Marketing document (`doc-mkt-1`) in Bob's read API access. `precondition_fail` shows Bob as pending/unverified on `/profile`, and marks the active project unavailable. Stop and restart the server without `BUG_MODE` to return to the correct behavior; each start also resets data and UI sessions.

On Windows PowerShell, set the variable for a single command with `$env:BUG_MODE='ui_control'; node test-apps/team-docs/server.mjs` (replace the mode as needed). Clear it with `Remove-Item Env:BUG_MODE` before starting the normal app.
