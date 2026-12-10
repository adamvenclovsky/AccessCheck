# Version 3 UI observation handoff

The shared CLI accepts version 3 browser observation projects alongside version 1 and 2 execution projects. A tester can supply profiles, a stable prepared-object URL, scoped identity and object signals, optional workspace context, preconditions, assertions and stable scenario IDs. The application-specific mapping lives in the project supplied on the command line. The two example layouts use the same Playwright implementation.

## Implementation

- `src/ui-project.ts` defines the structural schema, reference and consistency checks, and offline observation plans. The checked-in JSON Schema is tested against the runtime input schema.
- `src/runner.ts` dispatches explicit observe and execute plans. `src/ui-observation.ts` opens isolated Chromium contexts, reads configured elements, checks prerequisites and hovers for tooltip text. Versions 1 and 2 continue to use their existing fixture lifecycle and identity checks.
- The CLI shares cancellation handling, run metadata, outcome aggregation, JSON output, exit precedence and HTML rendering. Report rows distinguish prerequisites, permission observations and untested layers. A missing prerequisite leaves dependent permission checks unexecuted.
- The two fictional screen configurations, starter template and local server are documented in [the onboarding guide](ui-observation.md). Private application projects and their session files are supplied from a separate location.

## Verification on Windows

| Command or workflow | Observed result |
|---|---|
| `npm.cmd run build` and `npm.cmd run typecheck` | Both exited 0 with Node 22.21.0. |
| `.\node_modules\.bin\playwright.cmd test tests/observation.spec.mjs` | 12 passed. |
| `npm.cmd test` | Full unfiltered suite: 53 passed, two Windows skips for POSIX signals, zero failures. Both existing live fault regressions passed. |
| Offline validate and plan of the document example; validate of the starter | Exit 0. Tests also planned against an unreachable loopback origin with a nonexistent session file. |
| Shared CLI run of the document and board examples | Both exited 0. Each JSON and HTML pair shared a run ID and reported two complete scenarios, ten prerequisite passes, three permission passes and four out-of-scope rows. |
| Cases with adverse observations | Verified mixed mismatch and incomplete coverage returns 1, missing sessions and prerequisites return 2, ambiguity cannot pass, and the synthetic action counter remains zero. |

Early verification exposed a final near-zero-duration poll that could erase a text mismatch and an intermittent navigation timeout under concurrent browser load. Assertion reading now has bounded sampling, and document navigation has its own deadline. The focused and unfiltered suites were rerun after these changes.

Verification covered Windows Chromium and local fictional applications. External applications, workplace integrations, other browsers, automatic login and version 3 replay were outside the verification scope. POSIX signal behavior was not rerun on a POSIX host. Complex or state-changing workflows still require adapter work.


## Ordered prerequisite visits

Version 3 now accepts optional ordered steps per scenario. Each visit uses its own profile session, checks the screen and its declared workspace or object binding, then reads configured text fields. A step condition mismatch is incomplete setup. The dependent permission assertions remain NOT_RUN. The permission screen re-establishes identity, object identity and active workspace. Applying a workspace-wide summary also requires evidence of the object's workspace. An object-specific status visit can identify the same object on both screens without making an ownership claim.

The fictional workspace summary and document status example returned exit 0 for each of the shared validate, plan and run commands. Two permission scenarios produced four successful cross-screen conditions, three permission assertions and zero business actions. The generated JSON and HTML shared their run ID; purpose, scope and timestamps were inspected. Live negative cases exercised nonzero counts, mismatched identities and bindings, ambiguity, loading and unavailable summaries, exit-code precedence, and cancellation during a later visit. The cancellation test confirmed that the pending HTTP connection closed and earlier evidence survived.

The first verification exposed a test row filter that also matched a local precondition and an intermittent connection reset in the existing external demo test. The filter was corrected. The external test client now awaits its CLI subprocess asynchronously so its HTTP and IPC event loop can continue; its assertions and timeouts are preserved.
Final Windows verification: npm.cmd run build and npm.cmd run typecheck exited 0. The unfiltered npm.cmd test run passed 73 tests with two POSIX-only signal skips and zero failures, including both live faulty-demo regressions.

After separating active context from optional ownership evidence for object-specific visits, `npm.cmd run typecheck` and `npm.cmd test` both exited 0. The full Windows run built the CLI and passed 74 tests, with two POSIX signal tests skipped. The new Chromium case verified the object and context on both screens, checked the viewer's control, and recorded zero actions. Offline validation also reports the missing ownership binding when a scenario applies a workspace-wide summary.
