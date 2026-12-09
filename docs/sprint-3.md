# Sprint 3 handoff

## Run the standalone target on Windows

From the repository root, use Node.js 22.21 or later in the 22.x series. In the first PowerShell window run:

```powershell
npm.cmd ci
npx.cmd playwright install chromium
npm.cmd run typecheck
npm.cmd run build
node dist/standalone.js
```

Wait for the ready message at `http://127.0.0.1:4173`. The process owns the application and its in-memory data. Each start generates fresh credentials and replaces its three local demo files in `secrets/`. Use this directory for disposable demo credentials. For an additional instance use a separate port and directory, for example `node dist/standalone.js 4174 secrets/second`, and adjust the example's URL, storageState paths and Node env-file path accordingly.

In a second PowerShell window, from the same repository root:

```powershell
node dist/cli.js validate examples/external.json
node dist/cli.js plan examples/external.json
node --env-file=secrets/demo.env dist/cli.js run examples/external.json results/external.json --html results/external.html
$LASTEXITCODE
Start-Process .\results\external.html
Get-Content .\results\external.json -Raw | ConvertFrom-Json | Select-Object runId,complete,failed
npm.cmd test
```

The suite accepts the reviewed readonly and editor rules for update and archive. The expected result is exit 0, four complete cases and twenty passing checks. Exit 1 signals a demonstrated mismatch and takes precedence over incomplete coverage. Exit 2 signals invalid or incomplete execution without a demonstrated mismatch. Run the CLI again against the same target to use fresh fixtures. Stop the target with Ctrl+C in its own window when finished.

## Authentication and fixture contract

- Version 2 selects `external-demo` with an origin-only `baseURL`. HTTP is accepted on loopback and HTTPS uses normal certificate verification. Configuration validation and planning do not need live credentials.
- Each declared logical identity has a profile containing its expected authenticated identifier, storageState file path relative to the project JSON, and API bearer environment-variable name. The template contains only references. The browser opens an isolated Playwright context and navigates to `/me` using its session cookie. An independent API client calls `/me` using its bearer credential. A wrong or unavailable subject on either channel blocks both actions. A profile name may differ from the expected identifier.
- The standalone demo provisions separate browser cookies and API tokens, plus `AC_OBSERVER` and `AC_MANAGER`. Node loads the latter credentials and actor API tokens from the ignored env file. Existing process environment variables take precedence, so use a shell without stale `AC_*` assignments. Restarting the target invalidates its previous credentials. Reports contain normalized subjects, field values and fixed diagnostics. They omit storageState contents, credential values and raw HTTP errors.
- Before fixture setup the adapter checks the observer and manager identities through HTTP. For each channel it generates a key containing the run UUID and a fresh fixture UUID. It registers that key locally before sending a create request so that cleanup can handle a lost acknowledgement. The server rejects duplicate creates. Create and delete require the manager credential. Delete also checks a per-run ownership secret. There is no bulk cleanup endpoint. A missing record needs no further cleanup.
- The observer reads the isolated record before the action and checks its expected initial shape and value. It reads again after the action. The case retains initial fields, available UI/API evidence, resulting projections and cleanup status. Only a recognized authenticated denial counts as a denial. Missing observations or execution errors leave coverage incomplete. JSON and escaped, self-contained HTML derive from the same result.
- Cancellation closes the run's browser, stops scheduling dependent actions and attempts per-key cleanup. HTTP operations use five-second timeouts, including deletion. The application remains available. A hard kill or unavailable target can leave records. The demo has no persistent cleanup journal and restarting it discards all of its in-memory records.

## Verification and supported scope

On Windows with Node 22.21.0, `npm.cmd run typecheck` and `npm.cmd run build` succeeded. The final unfiltered `npm.cmd test` run had 41 passes, two POSIX-only signal skips and zero failures. Both live fault regressions passed. The sandbox initially denied Playwright worker and browser launches with `spawn EPERM`. Approved runs outside the sandbox completed successfully.

The two-window workflow above returned exit 0. JSON and HTML for run `e8f03eb4-52fa-4a94-86d0-ab7f2f8b2c24` shared the run ID, four complete cases and 20 passing checks. All four cleanup results were successful. An authenticated observer request to the standalone process returned HTTP 200 after the CLI exited. The verification target was then stopped separately.

The unfiltered Windows suite covers the managed workflow, both existing live fault regressions and standalone HTTP/Chromium execution. Standalone tests exercise update and archive on both channels, logical identity aliases, independent credential substitution, missing credentials, expired browser authentication, observer and manager authentication failure, target unavailability and cancellation. The happy path checks the server after CLI exit, checks all eight owned record IDs for deletion and reads back a record created before the run. The server's mutation counter independently checks that identity failures sent zero mutation requests.

The Sprint 2 handoff distinguishes the project owner's earlier 32-pass Windows run from Sprint 3 verification. POSIX signal delivery requires a POSIX host. Windows automated cancellation uses IPC. The external adapter implements only the fixed synthetic demo contract. It has no interactive login, automatic session refresh, generic HTTP scripting, durable data store or generic application binding.

## application integration checklist

Obtain these details from the responsible product and QA owners for an approved test environment:

- Test environment URL and permitted scope for automated tests.
- Test identity names and expected authenticated identifiers for each channel.
- Browser session provisioning, API authentication and identity-verification mechanisms.
- Product-approved permission expectations and their requirement references.
- Selected UI controls, API operations and documented success and denial responses.
- Independent observer access, initial state and resulting fields to verify.
- Fixture creation, ownership, isolation, cleanup and recovery capabilities.
