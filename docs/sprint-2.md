# Sprint 2

The CLI selects the managed loopback adapter from a local registry. The runner receives a typed adapter and a plan. The four-case example exercises two different state transitions, a title change and a boolean archive flag. Existing version 1 examples, replay files, JSON commands, and demo script names continue to work.

## Run on Windows

From the repository root, install once with `npm.cmd ci` and `npx.cmd playwright install chromium`.

```powershell
npm.cmd run typecheck
npm.cmd run build
node dist/cli.js run examples/sprint-2.json results/sprint-2.json --html results/sprint-2.html
npm.cmd test
```

Open `results/sprint-2.html` locally. The CLI writes JSON first. If HTML generation fails, the JSON remains available. Each file uses a temporary sibling and rename. A known mismatch takes precedence over an output error (exit 1). An output error without a demonstrated mismatch returns 2. A completed run can contain findings. The HTML gives outcome and coverage separate labels and includes partial cases, execution diagnostics, missing capabilities and cleanup.

## Adapter responsibilities

- `src/adapter-sdk.ts` defines the adapter, environment, case session and fixture interfaces. The adapter declares supported layers per operation and can further restrict them by subject. The CLI selects the integration using the validated environment target.
- The integration owns startup and shutdown, authenticated clients, fixture setup and teardown. Each case session returns independent browser and API subjects. The runner checks both against the configured subject before it requests any fixture or action.
- Each fixture represents a fresh, isolated target. The integration validates its initial state, inspects the UI, performs an enabled action, normalizes an API response, and independently reads resulting state. The runner uses different fixture instances for UI and API. Session teardown releases all resources acquired so far, including fixtures whose setup failed partway through.
- The adapter returns observations. The evaluator owns verdicts. Unknown responses, missing fields, failed authentication and unavailable layers cannot establish permission. Only normalized, nonsecret fields and synthetic subject identifiers belong in evidence. Raw headers, cookies, browser storage and transport errors stay inside the adapter.
- To add a demo operation, implement its application behavior in `src/demo.ts`, declare its capabilities in `src/demo-adapter.ts`, and bind its controls, request, response contract and observer projection there. Add reviewed expectations and suite selections to a project, then test both channels against separate fixtures.
- A future CertFlow adapter would need verified authentication and subject introspection for both clients, approved test data and cleanup, documented operation bindings, and an authorized observer with an explicit field projection. Register it only after its environment and contracts are known. This repository contains no CertFlow integration.

## State model and compatibility

Version 1 keeps the original title expectations and replay evidence. Version 2 uses exact scalar equality for each named field. For example, `{"state":{"equals":{"archived":false}}}` requires the observed boolean to be false. Missing fields are inconclusive; an observed contradictory value establishes a mismatch even if another field is missing. Extra observed fields do not affect the verdict. The two channels have separate state evidence.

To migrate the demo update rules, set the project schema version to 2 and replace `title_updated` with `{"equals":{"title":"updated"}}` or `title_unchanged` with `{"equals":{"title":"original"}}`. The latter refers to the verified initial value of this demo fixture. Version 2 takes flat string, numeric or boolean projections. It has no scripts, predicates or nested field expressions.

## Acceptance evidence

| Criterion | Evidence from the Windows Sprint 2 review |
|---|---|
| Runner independence | The contract test uses an in-memory library adapter, a librarian subject and a loan-release operation. It verifies separate fixtures, both actions, both resulting observations and resource closure. |
| Two live operations | The four-case CLI/HTTP/Chromium run returned 0. Both readonly controls were disabled and both API requests denied. The observer saw the original title or a false archive flag. Both editor actions succeeded through each channel. Cleanup succeeded in all four cases. |
| Completeness and identity | Existing identity substitution, missing capability, fixture isolation, cleanup and cancellation tests exercised the refactored runner. The structured-evidence tests cover partial projections and a missing channel with otherwise matching evidence. |
| HTML | A live run produced four cases and twenty passing checks. Renderer tests cover mixed partial results, missing checks, findings and escaped markup. A CLI replay test verifies that HTML-write failure preserves a JSON finding and exit 1. |
| Sprint 1 live fault detection | The project owner subsequently ran the full Windows suite after the refactor and confirmed both live fault tests passed. |

The correct legacy demo and the four-case Sprint 2 demo both returned 0. Build and typecheck succeeded. The filtered suite reported 30 passed, two platform skips, and zero failures. Inspection of the generated HTML confirmed the JSON run ID, four case headings and twenty passing check rows. POSIX SIGINT and SIGTERM tests require a POSIX host. Windows IPC cancellation was exercised. The owner's subsequent Windows verification recorded a successful build, 32 passed tests and two POSIX signal skips. The owner's attached-report review confirmed four cases, 20 passing checks, complete coverage and successful cleanup throughout. These are historical Sprint 2 results.

The current adapter runs synchronous operations against disposable local records. Tenant or ownership scopes, asynchronous jobs, external systems, a rule editor and hosting are outside this implementation.
