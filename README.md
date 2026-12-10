# AccessCheck

AccessCheck checks observed application behavior against reviewed permission rules. Sprint 1 implements a managed local demo for editor and readonly UI, API, and resulting-state checks, plus offline evaluation of supplied evidence. The broader product design follows below.

## Observe a configured application

AccessCheck is an independent permission regression testing project. Version 3 supports browser-only observations of prepared objects using tester-supplied configuration and authenticated sessions. Start with [First UI permission check](docs/first-ui-permission-check.md) to create and check a private project through the CLI. See the [version 3 reference](docs/ui-observation.md) for advanced configuration.

## Test a running application

Sprint 3 adds an external adapter for the standalone synthetic demo. Start the target in one PowerShell window. These commands assume Node.js 22.21 or later in the 22.x series.

```powershell
npm.cmd ci
npx.cmd playwright install chromium
npm.cmd run build
node dist/standalone.js
```

After the ready message, run the following in a second PowerShell window in the repository root.

```powershell
node --env-file=secrets/demo.env dist/cli.js run examples/external.json results/external.json --html results/external.html
$LASTEXITCODE
Start-Process .\results\external.html
```

The target generates fresh local storageState files and bearer credentials in the ignored `secrets/` directory. AccessCheck reads the configured sessions, verifies each identity through Chromium and a separate API client, and uses the fixture-management and observer interfaces over HTTP. The CLI leaves the target running. Press Ctrl+C in the target window when finished. The existing managed demo still starts its own disposable target. See the [Sprint 3 handoff](docs/sprint-3.md) for configuration, verification, limitations and the application onboarding checklist.

## Sprint 2

The managed demo supports title updates and archiving. The four-case example checks editor and readonly access to each operation on separate browser and API fixtures. To build it and generate a self-contained HTML report alongside JSON, run the following in PowerShell after installation.

```powershell
npm.cmd run build
node dist/cli.js run examples/sprint-2.json results/sprint-2.json --html results/sprint-2.html
```

Open `results/sprint-2.html` in a browser. Each case lists the verified subjects, required outcomes, normalized observations, cleanup and coverage gaps. Both live runs and replay accept the optional trailing `--html FILE` argument. Existing examples and the default demo continue to use version 1 rules. The four-case example uses version 2 field equality. See [Sprint 2 implementation and verification](docs/sprint-2.md).

## Install and run

Use Node.js 22.21 or later in the 22.x series and npm. From the repository root:

```sh
npm ci
npx playwright install chromium
npm run typecheck
npm test
npm run demo
```

The demo builds TypeScript, starts a loopback HTTP server, launches headless Chromium, runs both identities, and writes the full report to `results/demo.json`. Each run owns its server and synthetic fixtures. The following commands deliberately inject faults into that local synthetic server; they do not target external applications.

| Command | Server behavior | Report | Expected exit |
|---|---|---|---|
| `npm run demo` | Correct authorization for both identities | `results/demo.json` | 0 |
| `npm run demo:unauthorized-update` | Readonly API update is incorrectly accepted | `results/live-unauthorized-update.json` | 1 |
| `npm run demo:denied-but-mutated` | Readonly update changes data despite a denial response | `results/live-denied-but-mutated.json` | 1 |

Exit 1 in the faulty demos means AccessCheck successfully detected the injected defect. Run each command separately; a shell chain using `&&` will stop at the first expected nonzero result. In PowerShell, inspect `$LASTEXITCODE` immediately after each command. `npm.cmd` may be used in place of `npm`.

```sh
npm run build
node dist/cli.js validate examples/editor.json
node dist/cli.js plan examples/project.json
node dist/cli.js run examples/editor.json results/editor.json
node dist/cli.js replay examples/project.json examples/unauthorized-update.json results/unauthorized.json
node dist/cli.js replay examples/project.json examples/denied-but-mutated.json results/mutated.json
```

The default demo returns 0 when both identities pass. The editor example selects only the editor rule; `npm run demo:editor` builds and runs it. The two replay commands above evaluate supplied observations without starting a browser/server. They are separate from the live faulty demos. Reports identify live runs and replays.

Only the demo launcher and server read `ACCESSCHECK_DEMO_MODE`, which defaults to `correct` and rejects unknown values. The named full-demo scripts select their mode explicitly. Direct CLI runs use the default unless this variable is explicitly set. Faults affect only authenticated readonly updates; identity verification, the UI, editor behavior and observer reads remain unchanged. The same rules, adapter and evaluator are used in all three modes.

By default, the runner uses Playwright's installed Chromium. For a constrained local or CI environment, `ACCESSCHECK_CHROMIUM_EXECUTABLE_PATH` can explicitly select another installed Chromium executable. Compatibility with arbitrary browser versions is not guaranteed. The verification environment and browser override used for this change are recorded in [the sprint handoff](docs/sprint-1.md); ordinary Windows use does not require the override.

PASS records a verified expectation, FAIL a contradiction, INCONCLUSIVE insufficient evidence, NOT_RUN an unexecuted check, and NOT_APPLICABLE a check outside the selected requirements. Exit 0 means the selected run completed and passed. Exit 1 means a demonstrated mismatch, including when another check was incomplete. Exit 2 means invalid configuration or an incomplete run without a demonstrated mismatch. Cleanup errors affect completeness. A report-write failure prints a diagnostic and returns 1 for a known mismatch or 2 otherwise. See [the sprint handoff](docs/sprint-1.md) for verification and limitations.

## Product design
**One permission rule. Checks across the UI, API, and resulting application state.**

AccessCheck is a proposed authorization regression testing toolkit for QA teams. It connects human-reviewed access rules to repeatable checks of what users see, what the server allows, and what actually happens to application data.

> Status: architecture and product design. The features below describe the intended product, not an already implemented or validated release.

## GitHub repository description

Authorization regression testing for QA teams: connect permission rules to UI, API, and state checks through application-specific adapters.

Suggested topics: `authorization`, `access-control`, `qa`, `regression-testing`, `playwright`, `api-testing`, `typescript`.

## Why AccessCheck?

A hidden button does not prove that the server blocks the corresponding request. A rejected request does not, by itself, prove that no data changed. Conversely, an authorized user being blocked is a functional regression that also matters to QA.

AccessCheck aims to make these checks part of one maintainable workflow. Testers maintain expected permissions for mapped operations; developers provide application bindings for authentication, UI interactions, API calls, test data, and state verification.

The expected behavior comes from reviewed product requirements. AccessCheck does not treat the current application behavior or a previous test run as the source of truth.

## Intended workflow

1. Connect the application using an adapter and configure a test environment.
2. Register test identities and relevant resource scopes, such as ownership or namespace membership.
3. Define rules for operations: who may perform them, on which resources, and what the UI should show.
4. Validate the configuration and preview the planned checks.
5. Execute selected suites locally or in CI.
6. Review a unified report with expected behavior, observed behavior, evidence, and coverage gaps.

An operation can support UI checks, API checks, state checks, or a combination. Missing required checks remain visible; an API-only run is never presented as full UI/API coverage.

## Example

For a rule stating that a read-only user cannot edit a record:

| Observation | Interpretation |
|---|---|
| The edit control matches the UI requirement, the API rejects the edit, and the checked fields remain unchanged | The selected checks pass |
| The control is hidden, but a direct request changes the record | Server authorization violation |
| The control is visible contrary to the requirement, while the API correctly rejects the request | UI requirement mismatch |
| The API reports rejection, but the record changes | Response/state inconsistency requiring investigation |
| The test identity cannot authenticate or the fixture is missing | Inconclusive, not a pass |

Positive checks also verify that allowed operations remain available and work as expected.

## Planned capabilities

- Versioned permission rules separated from application integration code.
- Role-, identity-, ownership-, and namespace-aware scenarios where supported by the adapter.
- Browser UI checks, direct API requests, and explicit postconditions.
- Separate browser and API authentication, with identity verification before evaluation.
- Isolated fixtures, repeatable setup, and tracked cleanup.
- Optional asynchronous operation checks with bounded polling and explicit completion criteria.
- A CLI and machine-readable results, followed by a local rule editor and run history.
- HTML reports, CI output, and comparisons between compatible runs.

There is no architectural limit of three roles or three operations. Suites explicitly select meaningful combinations rather than blindly executing every possible combination.

## Architecture

```mermaid
flowchart TD
  UI["CLI / local dashboard"] --> CORE["Rules, planning and evaluation"]
  CORE --> RUN["Runner with Playwright"]
  RUN --> ADAPTER["Application adapter"]
  ADAPTER --> APP["Application UI and API"]
  RUN --> RESULTS["Results and evidence"]
  RESULTS --> UI
```

The proposed implementation uses TypeScript and Playwright in a modular monolith. Application adapters isolate product-specific behavior from the reusable rules and reporting model. See [ARCHITECTURE.md](ARCHITECTURE.md) for the detailed design, execution lifecycle, data model, and implementation sequence.

## Relationship to existing tools

[AuthMatrix](https://github.com/SecurityInnovation/AuthMatrix) already supports users, roles, requests, repeatable runs, response checks, and request chaining. [Playwright](https://playwright.dev/docs/api-testing) already provides browser and API automation, including checks of resulting state.

AccessCheck's proposed contribution is a QA workflow built on these existing technical possibilities: shared expectations, application bindings, coverage reporting, and changes to rules without changing test code for already mapped operations. Lower setup and maintenance effort is a hypothesis to measure, not a proven competitive advantage.

## Application integrations

A synthetic demo application will exercise the reusable engine and known failure cases. A separate adapter can then connect another application. Its exact permissions, endpoints, authentication mechanisms, and allowed test operations must be verified during integration.

Company-specific adapters, credentials, internal URLs, and reports can remain in a private repository. The public core and demo do not need access to company systems.

## Delivery sequence

1. Core rule model, adapter contract, CLI, and an end-to-end demo scenario.
2. Reusable UI/API/state execution, isolated identities and fixtures, and reliable reports.
3. Real application integration, scope isolation checks, and selected asynchronous operations.
4. Rule editor, run comparisons, and CI integration.

This sequence delivers usable increments; it does not cap the eventual product at a fixed number of roles or operations. The commands available in this implementation are listed above.

## Boundaries

AccessCheck tests configured authorization expectations. It is not an authorization server, an IAM platform, or a guarantee of application security. New operations require integration work. The initial product runs locally or inside a team's infrastructure; a hosted multi-customer service is outside the initial architecture.

AI tools can assist with adapter implementation and test drafting. Human-reviewed rules and deterministic checks determine results.

## Evidence and validation

[OWASP's authorization testing guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Testing_Automation_Cheat_Sheet.html) recommends repeatable authorization checks as applications change. The project will evaluate total tester and developer effort, maintenance cost, and correctness against manual testing and existing tools. No measured time savings or confirmed customer demand are claimed yet.

## License

To be selected by the project team before external distribution. Public availability alone does not grant an open-source license.
