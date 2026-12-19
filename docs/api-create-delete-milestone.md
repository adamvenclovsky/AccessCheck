# API CREATE and DELETE permissions (2B)

The scenarios in this milestone change temporary test data. Review the origin, the independent reader's visibility, and the cleanup account before running them. Use the fictional local Team Docs example for the walkthrough.

## Configure a scenario

Open an API-enabled project with `node dist/cli.js onboard PROJECT_FOLDER` and choose **Save commented API CREATE and DELETE templates**. AccessCheck writes `api-create-delete-template.yaml` alongside the existing configuration. Copy the relevant accounts and scenarios to `api-checks.yaml`, select their IDs under `suite`, and reload and validate. The existing GET and `kind: mutation` PATCH formats continue to work in the same suite.

| Phase | CREATE (`kind: create`) | DELETE (`kind: delete`) |
|---|---|---|
| Before writing | Look up a fresh marker and establish zero matches. | Look up a fresh marker and establish zero matches, POST a fixture as the owner, then confirm exactly one fixture by marker and by ID. |
| `action` | Select the tested account, POST path, JSON body, marker field, expected access and statuses. | Select the tested account, DELETE path with `{fixtureId}`, expected access and statuses. |
| `verify` | The independent reader looks up the marker even after rejection or timeout. An allowed CREATE expects one object with the configured `values`. A denied CREATE expects zero. | The independent reader looks up the original ID. An allowed DELETE expects zero objects. A denied DELETE expects the original ID and marker. |
| `cleanup` | The fixture manager deletes only IDs from a complete, verified marker lookup and confirms absence. | If the fixture is still present, the fixture manager deletes it and confirms absence. A valid independent absence result skips DELETE. |

Use the [commented example](../examples/team-docs-create-delete/api-checks.yaml) for all field names. The marker is generated for one attempt and inserted into a reserved top-level field. JSON bodies contain literal values. The DELETE path must be the same collection path as creation, followed by `/{fixtureId}`. AccessCheck encodes the bound ID. IDs that could be interpreted as path syntax are rejected. All requests stay on one origin and redirects are left unfollowed.

### Independent lookup and absence contract

Configure GET with `{marker}` as one complete query value. DELETE also requires `byIdPath` with `{fixtureId}` as one complete query value. Configure JSON Pointers for the items array, total match count, explicit completeness flag, and each item's ID and marker. The reader must have comprehensive visibility for the fixture regardless of the tested account's access. The endpoint must guarantee that the results apply to the exact filter and that `complete: true` means all matches are returned. The total must equal the array length. Malformed results, partial results, duplicate IDs, foreign markers, 401/403, and transport failures leave verification incomplete. A complete empty result proves absence. This milestone uses one complete response per lookup and does not traverse pages.

Prepare the configured variable names with `node dist/cli.js credentials PROJECT_FOLDER`, then provide values through the environment or private `credentials.env`. Doctor verifies phase identities with safe reads. Validation and planning are offline. Use the onboarding trial or add `--api-scenario ID` to a project run to select one scenario.

The report records the response, independent state, and cleanup separately. A finding exits `1` even if cleanup or another verification is incomplete. Incomplete evidence without a finding exits `2`. Complete success exits `0`. Changing the scenario definition changes its comparison fingerprint.

## Reproduce with Team Docs

Use Node.js `>=22.21.0 <23`, install the matching Playwright browser with `npx playwright install chromium`, and build with `npm run build`. Start `node test-apps/team-docs/server.mjs` from the checkout in a separate terminal. The default origin is `http://127.0.0.1:4176`.

Run the client commands from the checkout in PowerShell.

```powershell
$project = Join-Path ([System.IO.Path]::GetTempPath()) ('accesscheck-2b-' + [guid]::NewGuid())
Copy-Item -Recurse examples/team-docs-create-delete $project
node dist/cli.js validate "$project"
node dist/cli.js plan "$project"
node dist/cli.js credentials "$project"
$env:TEAM_DOCS_API_ALICE_TOKEN = 'teamdocs-alice-token'
$env:TEAM_DOCS_API_BOB_TOKEN = 'teamdocs-bob-token'
$env:TEAM_DOCS_API_CHARLIE_TOKEN = 'teamdocs-charlie-token'
node dist/cli.js doctor "$project" --non-interactive --json
node dist/cli.js run "$project" --non-interactive --api-scenario allowed-create
node dist/cli.js run "$project" --non-interactive --api-scenario forbidden-delete
node dist/cli.js run "$project" --non-interactive
```

In the healthy demo the suite should exit `0`. The output gives the project summary path with links to the API reports. To see the independent check detect a contradictory response, restart the server with `$env:BUG_MODE = 'create_reject_mutates'` and run `forbidden-create` with `--api-scenario`. The POST response should pass, the state check should fail, cleanup should pass, and the run should exit `1`. The `delete_reject_mutates` mode gives the same response and state verdicts for `forbidden-delete`, with cleanup skipped after confirmed absence. Clear `BUG_MODE` in the server terminal after testing.

```sh
npx playwright test tests/api-create-delete.spec.mjs tests/api-mutation.spec.mjs tests/api.spec.mjs tests/unified-project.spec.mjs tests/team-docs.integration.test.mjs tests/compare-cli.spec.mjs
```

## Observed walkthrough

The bundled YAML was copied to a fresh temporary directory. Offline validation, planning, and credential preparation exited `0`. Doctor verified all three fictional identities, both selected trials passed, and the complete four-scenario suite exited `0`.

| Fault injection | Response | State | Cleanup | Exit |
|---|---|---|---|---|
| Rejected CREATE still creates | PASS | FAIL | PASS | `1` |
| Rejected DELETE still deletes | PASS | FAIL | NOT_APPLICABLE | `1` |
| CREATE times out after creating | INCONCLUSIVE | PASS | PASS | `2` |

A separate scripted onboarding session generated both templates alongside the existing GET starter, reloaded the edited YAML, prepared credentials, verified readiness, and passed the selected CREATE and DELETE trial.

### Windows diagnostic

One concurrent focused run failed in an existing comparison test because its `replay` subprocess left no `correct.json`. The test helper had discarded the subprocess result. Replaying the saved failing input directly produced the report with exit `0`. The helper now checks the expected exit code and report existence and includes subprocess diagnostics. All nine comparison tests passed in isolation with that change. The original missing report was transient in these checks, and its root cause and any connection to the earlier Windows CI failure remain unconfirmed.

The initial full run passed 265 tests, skipped two POSIX signal tests on Windows, and hit seven UI test timeouts. A separate control run built an untouched archive of `0c94791` and ran only the affected Team Docs UI test with one worker. That test reproduced the same 30-second timeout on the baseline. This establishes that this timeout can occur without the 2B code. The run did not establish the underlying Windows or CI cause.

On Node.js 22.21.0 and Playwright's matching Chromium 159.0.8154.6, the final build and typecheck passed. The focused run passed 87 of 89 tests, including all 22 new 2B cases and the nine comparison cases. The older Team Docs UI integration and unified-project walkthrough exceeded their 30-second test limits.

The final full run used `npx playwright test --workers=2 --retries=0` after the focused run finished, with a separate temporary output directory. It passed 242 tests, skipped two POSIX signal tests on Windows, and reported 33 timeout, abort, or subprocess failures. Some cases that passed in the focused run timed out during the full run. Full-suite verification remains incomplete on this Windows host. The test time limits and existing assertions stayed in place.

## Limits

The lifecycle assumes a synchronous API and authoritative read visibility. HTTP 202 or a timed-out request with unchanged state leaves the outcome open. An independently observed forbidden change remains a finding even in that case. An interrupted or timed-out server request can finish after the runner has checked. Inspect the test environment if write or cleanup evidence is incomplete. The runner sends each tested write once and stops new test actions on cancellation. Safe recovery reads and cleanup share a separate budget of at most five seconds. A conflict or incomplete lookup can leave test data for manual review. Force termination ends the process before it can clean up.
