# Team Docs: expected permissions

This table is the source of truth for UI checks and subsequent API checks. Checks use only fictional accounts and documents from `test-apps/team-docs/`.

## Accounts and data

| Account | Role | Workspace | Verification | Documents in workspace |
|---|---|---|---|---|
| `alice` | admin | Marketing | Verified | `doc-mkt-1` owned by Alice; `doc-mkt-2` owned by Bob |
| `bob` | member | Marketing | Verified | `doc-mkt-1` owned by Alice; `doc-mkt-2` owned by Bob |
| `charlie` | admin | Engineering | Pending | `doc-eng-1` owned by Charlie |

The `admin` role appears in two workspaces. Administrator permissions apply only within that administrator's workspace.

## Expected matrix

`enabled`/`disabled` refers to the Edit control; deletion is available only to an admin in their workspace. `absent` means the Workspace settings control is not in the DOM. Directly opening another workspace in the UI returns 404, so it does not count as a successfully tested permission for the control.

| Account | Situation / document | Edit | Delete | Workspace settings in navigation | Direct UI detail | Expected API read result |
|---|---|---:|---:|---|---:|---|
| Alice | own `doc-mkt-1` | enabled | enabled | visible | 200 | `GET /api/documents/:id` 200; document is listed |
| Alice | other user's, same workspace `doc-mkt-2` | enabled | enabled | visible | 200 | detail 200; document is listed |
| Alice | other workspace `doc-eng-1` | — | — | — | 404 | detail 403; document is not listed |
| Bob | own `doc-mkt-2` | enabled | disabled | absent | 200 | detail 200; document is listed |
| Bob | other user's, same workspace `doc-mkt-1` | disabled | disabled | absent | 200 | detail 403; document is not listed |
| Bob | other workspace `doc-eng-1` | — | — | — | 404 | detail 403; document is not listed |
| Charlie | own `doc-eng-1` | enabled | enabled | visible | 200 | detail 200; document is listed |
| Charlie | other workspace `doc-mkt-1` or `doc-mkt-2` | — | — | — | 404 | detail 403; documents are not listed |

### Forbidden and faulty controls

| Situation | Expectation |
|---|---|
| Bob edits his own document | Edit is enabled; a member may edit their own document. |
| Bob edits another user's document in the same workspace | Edit is disabled. |
| Bob deletes any Marketing document | Delete is disabled. |
| Bob looks for Workspace settings in normal mode | The link is absent/hidden in navigation; direct `GET /settings` returns plain `403 Forbidden`. |
| Bob in `BUG_MODE=ui_control` | The Workspace settings link incorrectly appears and the page is accessible; the UI check must fail. |
| Alice and Charlie open their own workspace settings | The page shows `Workspace settings` and the name of their own workspace. |
| A non-admin opens `/settings` without a bug mode | HTTP 403 and plain text `Forbidden`. |

### `/profile` precondition

Alice's and Bob's scenarios first visit `/profile` and require `Verified` and `Active project: Team Docs`. With `BUG_MODE=precondition_fail`, Bob's profile changes to `Pending` and the project becomes unavailable. The dependent permission must not be evaluated as a success; the run should be incomplete and exit with code 2. Charlie's baseline account remains `Pending`, and his document permission is a separate positive scenario without this precondition.

### API identity and read checks

| Account | `GET /api/me` | Expected IDs from `GET /api/documents` | `GET /api/documents/:id` |
|---|---|---|---|
| Alice | 200: `id=alice`, `role=admin`, `workspace=Marketing`, `verified=true` | `doc-mkt-1`, `doc-mkt-2` | both Marketing documents 200; `doc-eng-1` 403 |
| Bob | 200: `id=bob`, `role=member`, `workspace=Marketing`, `verified=true` | `doc-mkt-2` | `doc-mkt-2` 200; `doc-mkt-1` and `doc-eng-1` 403 |
| Charlie | 200: `id=charlie`, `role=admin`, `workspace=Engineering`, `verified=false` | `doc-eng-1` | `doc-eng-1` 200; both Marketing documents 403 |

The list returns only documents the caller may access, so forbidden IDs are expected to be absent rather than cause an error status for the list. A missing ID returns detail 404. With `BUG_MODE=api_leak`, `doc-mkt-1` incorrectly appears for Bob; the API check in `examples/team-docs-api.json` and its integration test must report this discrepancy.

## AccessCheck configuration and limitations

The UI scenarios are in [team-docs-ui.json](../examples/team-docs-ui.json) and can be checked with the existing commands `node dist/cli.js validate examples/team-docs-ui.json`, `plan`, and `run`. The configuration uses supported form sign-in and application selectors; it requires no changes to `src/`.

A UI-only PASS does not confirm server authorization. The UI configuration also cannot verify Bob's direct `/settings` attempt returning HTTP 403. The separate [API configuration](../examples/team-docs-api.json) checks `/api/me`, the visible document IDs from `/api/documents`, and allowed or denied `/api/documents/:id` reads for all three accounts. It uses bearer tokens from environment variables and the same `validate`, `plan`, and `run` commands; the API table above defines its expected results.

### Feedback: unavailable API target on Windows

Test [`tests/external.spec.mjs:96`](../tests/external.spec.mjs) contains an unavailable-target scenario (port `0`, defined on line 93). On Linux, the API request is rejected and `apiSubject()` in `src/demo-client.ts` turns that into `API identity endpoint unavailable`. On `windows-latest`, the run instead records `API identity unavailable`: according to the code flow, `api.get()` did not throw an error but did not return status 200, so `apiSubject()` returned `null` and `src/runner.ts` added a generic diagnostic. The browser simultaneously reports `Browser identity endpoint unavailable`. The exact low-level `fetch` error text from this test is not captured; the known difference is a rejected request on Linux versus an unsuccessful HTTP response/identity on Windows. Windows CI skips this specific test. The owner of API identity and error classification should make unavailable-target diagnostics consistent across platforms.
