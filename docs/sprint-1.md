# Sprint 1 verification

## Latest verification — live fault scenarios completed

The missing live B and C scenarios are implemented and verified on Linux with Node.js 22.21.0, Playwright 1.65.2 and Chromium 158.0.8127.0. The final full suite passed **28 tests with no skips**, including IPC, SIGINT and SIGTERM interruption tests. Build and typecheck passed.

Playwright's bundled Chromium download was blocked by HTTP 403 in this environment, and the system Chromium launcher had no executable behind it. Verification used a separately installed Chromium executable through `ACCESSCHECK_CHROMIUM_EXECUTABLE_PATH`. The browser was obtained from `@sparticuz/chromium` outside the repository; no browser binary or new dependency was added to this project. The default continues to use Playwright's browser.

| Live command | Readonly API | Readonly API state | Editor checks | Complete | Exit |
|---|---|---|---|---|---|
| `npm run demo` | PASS (denied) | PASS (unchanged) | All PASS | true | 0 |
| `npm run demo:unauthorized-update` | FAIL (allowed) | FAIL (changed) | All PASS | true | 1 |
| `npm run demo:denied-but-mutated` | PASS (denied) | FAIL (changed) | All PASS | true | 1 |

All three full-suite commands and the editor-only command were executed separately and their JSON reports inspected. Readonly identity/UI/UI-state checks passed in both faulty modes. Each new live test also verified cleanup, zero remaining records, four distinct fixtures and browser/server shutdown. The same rules, adapter and evaluator were used in every mode; no replay observations feed live runs. `complete: true` means all selected checks were evaluated, not that they passed.

Criteria A–J now have the documented coverage below, with B and C upgraded to live integration. This closes the missing fault-detection work; it does not establish production readiness or completion of the broader architecture. The demo remains bound into the runner, and general application bindings are future work.

**Subsequent Windows baseline (user-provided).** Typecheck and build succeeded, 26 tests passed, and the two POSIX signal tests were skipped. The correct demo and both live fault detection tests passed. Manual Windows console Ctrl+C remains unverified. This baseline predates the Sprint 2 adapter changes.

## Earlier Windows baseline and acceptance evidence

The original uploaded implementation was verified on Windows in PowerShell using Node.js 22.21.0 and headless Chromium. At that time, B and C were replay-only. The baseline details below are retained with B/C updated to the latest Linux evidence.

## Commands

From the repository root, install with `npm ci` and `npx playwright install chromium`. The following commands use the Windows npm launcher.

```powershell
npm.cmd run build
npm.cmd run typecheck
npm.cmd test
npm.cmd run demo
npm.cmd run demo:unauthorized-update
npm.cmd run demo:denied-but-mutated
node dist/cli.js run examples/editor.json results/editor.json
node dist/cli.js replay examples/project.json examples/unauthorized-update.json results/unauthorized-update.json
node dist/cli.js replay examples/project.json examples/denied-but-mutated.json results/denied-but-mutated.json
```

The default demo writes `results/demo.json`; faulty live modes write `results/live-unauthorized-update.json` and `results/live-denied-but-mutated.json`. Faulty modes deliberately exit 1, indicating detection. Replay commands remain separate and have no HTTP server or browser. Run commands individually so an expected nonzero result does not stop a shell chain.

## Acceptance evidence

Test names below are in `tests/cli.spec.mjs` (CLI) and `tests/lifecycle.spec.mjs` (lifecycle). The earlier Windows suite reported 24 passed and two platform skips. The updated Linux suite reported 28 passed with no skips.

| Criterion | Behavior and verification | Verification status |
|---|---|---|
| A. Correct application | CLI, “two complete live runs verify both identities on fresh fixtures”. Each client authenticated as the selected subject. The runner verified HTTP success, record ID and original title before checking the form. Readonly controls were disabled, the API returned the specified 403 and a separate observer read the original title. Both editor fixtures changed. Ten checks passed in the full report. | Passed, live |
| B. Unauthorized update | Lifecycle, “live unauthorized-update detects the readonly mutation and cleans up”. Actual CLI/server/Chromium: API FAIL (server authorization), API state FAIL, unaffected editor, complete report and exit 1. Replay test retained. | Passed, live on Linux and in the user-reported Windows baseline |
| C. Denial with mutation | Lifecycle, “live denied-but-mutated detects the readonly mutation and cleans up”. Actual CLI/server/Chromium: API PASS, API state FAIL (response/state inconsistency), unaffected editor, complete report and exit 1. Replay test retained. | Passed, live on Linux and in the user-reported Windows baseline |
| D. Invalid authentication | CLI, “unknown demo identity cannot execute dependent checks”. Identity was INCONCLUSIVE, dependent checks were NOT_RUN and the CLI exited 2. | Passed, live |
| E. Missing capability | CLI, “live plan and run expose the missing API capability”. The unbound subject also lacks credentials. The separate unit test “missing required capability prevents PASS even with matching evidence” isolates the capability prerequisite. | Passed, live and unit |
| F. Conflicting rules | CLI, “rejects conflict”. Planning rejected conflicting rules before application startup, with exit 2. | Passed, CLI integration |
| G. Empty suite | CLI, “rejects empty suite”. Configuration validation rejected an empty selection with exit 2. | Passed, CLI integration |
| H. Repeatability | Lifecycle, “two full runs clean up four distinct fixtures each”. Each run used its own server, three mutation requests and four fixtures. All eight keys were distinct and both servers reported zero remaining fixtures. | Passed, live |
| I. Cleanup failure | Lifecycle, “fixture removal failure with mismatch=false/true”. Failed deletion left two records until the isolated demo was disposed. Case observations retained the cleanup failure and all five outcomes. Passing checks returned 2. A deliberately conflicting UI expectation retained FAIL and returned 1. Both reports were incomplete. | Passed, live |
| J. Wrong subject | Lifecycle, “wrong authenticated browser/api prevents both mutation requests”. Each substituted credential authenticated as readonly while the other client authenticated as editor. The server counted zero PUTs. Identity was INCONCLUSIVE, all dependent checks were NOT_RUN, exit 2. | Passed, live |

## Reporting and shutdown

- Lifecycle tests for an invalid report destination use a regular file as the parent path. They observed fixture cleanup, server closure, Chromium termination, a report-write diagnostic and no report. A passing case exited 2. A UI finding exited 1. The separate CLI test “report-write failure preserves a replayed authorization finding” verified exit 1, the mismatch diagnostic and an intact blocking file for a known authorization finding.
- Lifecycle tests interrupt a forked CLI after the authenticated record-page request arrives. Windows IPC cancellation returned 2 within the 20-second test bound, preserved the verified identity in partial JSON, and reported the run incomplete. The server recorded zero mutations and zero remaining fixtures, its listener closed, and the Chromium process exited. The loopback server runs inside the CLI process.
- SIGINT and SIGTERM have separate child-process tests. Both were skipped on Windows because Node child-process signal delivery there does not exercise the POSIX handlers. The latest Linux run passed both POSIX tests; manual Windows console Ctrl+C remains unverified. Forced termination has no verified graceful cleanup path.
- The final demo JSON recorded each identity, normalized API response and observed title. Inspection of 18 JSON reports found no bearer headers or named credential fields. The observed CLI summaries contained case identifiers and outcomes.

## Implementation boundaries

- `src/demo.ts` reads and validates the demo-only startup mode. Only authenticated readonly updates are affected by the deliberate faults; the correct mode is the default.
- `scripts/demo.mjs` selects a mode and imports the actual CLI in the same process, preserving its exit code and signal handlers. It does not interpret results.
- `src/runner.ts` only adds an optional Chromium executable override. It neither reads nor branches on the demo fault mode.
- `tests/lifecycle.spec.mjs` adds independent expected outcomes for both faults and verifies that editor behavior and cleanup remain correct. Tests select correct mode by default to avoid inheriting a fault mode unintentionally.
- No changes were made to permission rules, the evaluator, the adapter's authorization expectations or the lockfile.
