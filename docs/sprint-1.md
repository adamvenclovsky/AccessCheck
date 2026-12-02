# Sprint 1 handoff

The working live path covers a managed synthetic application on loopback. Node 22.21.0 and npm 10.9.4 were used on Windows. The editor demo returns 0. The full two-identity live suite returns 2.

## Implementation decisions

- A single strict TypeScript project keeps the core, adapter capabilities, runner, demo server, reporting, and CLI in separate modules. Zod validates versioned JSON at the boundary.
- The demo creates ephemeral bearer credentials and binds an ephemeral port. The browser and direct API client each call the identity endpoint before the case proceeds. Fixture setup stays in the server process. A separate observer reads the title on each fixture.
- Editor mutations use equivalent, distinct records. The observer normalizes the title into one of three values. The report retains this limited evidence and excludes credentials and HTTP bodies.
- A missing observation remains inconclusive. The evaluator preserves a demonstrated mismatch when another check is incomplete or cleanup fails. Reports are written through a temporary sibling file and rename.
- The live runner supports readonly UI checks and editor writes. The two faulty scenarios are synthetic evidence files for the replay command. Replay trusts the supplied observations and cannot establish their provenance.

## Acceptance status

| Criterion | Verification and scope |
|---|---|
| A. Correct application | Partial. Live editor identity, UI update, API update, and both observed states pass. Live readonly UI passes. Readonly API mutation coverage is missing. |
| B. Unauthorized update | Replay detects the API and state mismatches and returns 1. No live faulty server variant. |
| C. Denial with mutation | Replay passes the denial check, fails the state check, and returns 1. No live faulty server variant. |
| D. Invalid authentication | Live unknown identity produces INCONCLUSIVE with dependent checks NOT_RUN and exit 2. |
| E. Missing capability | Live plan and report expose the missing readonly API capability and return 2. |
| F. Conflicting rules | CLI rejects the configuration before starting the demo. |
| G. Empty suite | CLI rejects the selection with exit 2. |
| H. Repeatability | Two consecutive editor runs passed with distinct run IDs. Each started a fresh server. Same-server reuse was not tested. |
| I. Cleanup failure | A replay test records failed cleanup together with a demonstrated state mismatch. No live cleanup failure was injected. |
| J. Wrong subject | A replay test supplies the wrong API subject and confirms that dependent checks remain unexecuted. Live subject substitution was not tested. |

## Verification

A clean npm installation from the lockfile succeeded. Chromium installation, strict type checking, compilation, the Playwright Test suite, and the managed editor demo were exercised. Tests cover CLI exit codes and saved reports. Browser launch required permission to run outside the workspace sandbox on this machine.

## Remaining work

First add a live identity-substitution test at the authentication boundary, verifying both browser and API mismatches independently. Then exercise cleanup failure and signal handling against a running browser and verify partial-report persistence. Signal delivery, report-write failure, and abrupt process termination have no end-to-end coverage. The current runner embeds demo-specific browser and API interactions. Extract those bindings before introducing a second adapter.
