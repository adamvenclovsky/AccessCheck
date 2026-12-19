# API mutation lifecycle 2A

This Team Docs walkthrough changes temporary test data. Review the origin, account permissions, state pointer, and cleanup policy before using mutation scenarios. Keep bearer tokens in the environment or private `credentials.env`.

## Configuration

Use the commented [Team Docs template](../examples/team-docs-mutation/api-checks.yaml). In onboarding, choose **Save a commented API mutation template** from a project with an enabled API component. This writes `api-mutation-template.yaml` alongside the existing GET template and configuration. Copy the relevant settings and scenarios into `api-checks.yaml`, then reload and validate. Set `kind: mutation` on each lifecycle scenario. Existing GET scenarios retain their existing syntax and may share the suite.

| Phase | Configuration and evidence |
|---|---|
| `prepare` | Select the owner account, POST collection path, accepted statuses, and JSON body. AccessCheck adds a unique value at the top-level `markerField` and requires the create response to echo it at `markerPointer`. `idPointer` extracts the returned ID. |
| Initial read | The account and GET path under `verify` read the new fixture before PATCH. The response must identify the same fixture and provide the state field. An allowed-update scenario requires an initial value different from its expected target. |
| `action` | Select the tested account, PATCH path, JSON body, and expected access and statuses. The response has its own verdict. |
| `verify` | Select a reader with an identity and token variable distinct from the tested account. Set GET statuses and a JSON Pointer to one scalar field. Use `expect: { equals: value }` for an allowed update or `expect: { unchanged: true }` for a denial. |
| `cleanup` | Select the cleanup account and accepted DELETE statuses. `timeoutMs` is bounded from 100 to 5000 milliseconds and defaults to 2000. |

Use the collection path followed by `/{fixtureId}` in PATCH, GET, and DELETE. This typed path binding accepts only the confirmed ID for this scenario. AccessCheck URL-encodes it as one segment. Both request bodies are JSON objects composed of literal values. The reserved marker field is supplied by the runner. Doctor verifies identities for all selected phases using the identity endpoint.

The report records identity readiness, creation, initial read, PATCH response, resulting state, and cleanup separately. The state check compares values in memory. Report rows record verdicts and fixed diagnostic text rather than copying the bodies or fixture ID. A rejection with changed state fails the state check. An allowed update with the wrong state also fails. The project keeps exit `1` for a demonstrated mismatch alongside incomplete coverage. A blocked or unverified run without a mismatch exits `2`. A clean run exits `0`.

## Reproduce with fictional Team Docs

Use supported Node.js `>=22.21.0 <23`, install the matching Playwright Chromium with `npx playwright install chromium`, and build with `npm run build`. From the checkout, start `node test-apps/team-docs/server.mjs` in one terminal. The default origin is `http://127.0.0.1:4176`.

Run the client commands from the checkout root in a second PowerShell terminal.

```powershell
$project = Join-Path ([System.IO.Path]::GetTempPath()) ('accesscheck-mutation-' + [guid]::NewGuid())
Copy-Item -Recurse examples/team-docs-mutation $project
$env:TEAM_DOCS_API_ALICE_TOKEN = 'teamdocs-alice-token'
$env:TEAM_DOCS_API_BOB_TOKEN = 'teamdocs-bob-token'
node dist/cli.js validate "$project"
node dist/cli.js plan "$project"
node dist/cli.js doctor "$project" --non-interactive --json
node dist/cli.js run "$project" --non-interactive --api-scenario owner-update
node dist/cli.js run "$project" --non-interactive --api-scenario forbidden-update
```

In the healthy demo both runs should exit `0` and report successful cleanup. Follow the links printed for each project summary to inspect the component report. In the server terminal, restart Team Docs with `$env:BUG_MODE = 'mutation_reject_mutates'`. Rerun `forbidden-update` from the client terminal. It should exit `1` with a passing PATCH response check, failing independent state check, and passing cleanup. With `mutation_unauthorized`, the PATCH response and state checks should both fail. Clear the server variable with `Remove-Item Env:BUG_MODE` after the demo.

Build the CLI before running the focused integration tests.

```sh
npx playwright test tests/api-mutation.spec.mjs tests/api.spec.mjs tests/unified-project.spec.mjs tests/team-docs.integration.test.mjs tests/compare-cli.spec.mjs
```

## Observed results

The documented template was copied into a fresh temporary directory and run against fictional Team Docs on loopback. Offline validation and planning exited `0`. Live doctor verified both identities and exited `0`.

| Server case | PATCH response | Resulting state | Cleanup | Exit |
|---|---|---|---|---|
| Healthy owner | PASS | PASS | PASS | `0` |
| Healthy forbidden update | PASS | PASS | PASS | `0` |
| Rejection with mutation | PASS | FAIL | PASS | `1` |
| Unauthorized update | FAIL | FAIL | PASS | `1` |

A separate scripted onboarding session generated the commented mutation template alongside GET, reloaded the edited configuration, and passed the selected owner trial with cleanup. The integration tests also cover missing credentials, failed independent reads, creation uncertainty, conflicting fixture identity, cleanup failure and timeout, cancellation, repeat-run isolation, and the `test-changed` comparison result.

On Windows with Node.js 22.21.0 and Playwright Chromium 159.0.8154.6, build and typecheck passed. The focused run passed 67 tests. The full suite passed 253 tests. Windows skipped two POSIX signal tests.

## Limits

The fixed sequence covers a single scalar state field and a synchronous API contract. The create response and independent read must describe the fixture accurately. Cleanup relies on the server honoring stable resource IDs and its DELETE response. A conflicting successful read blocks deletion. An unconfirmed create response can leave a temporary fixture, and the runner reports the uncertainty without retrying creation. The operator should review the test environment after an uncertain creation or failed cleanup. Cancellation stops new test operations and gives known-fixture cleanup a separate timeout. Force-killing the process cannot run cleanup.

The current scope uses one origin and bearer tokens. Generic workflows, loops, scripting, OAuth, graphical configuration, cleanup retries, and project-level historical comparison remain future work.
