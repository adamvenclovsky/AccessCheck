# AccessCheck — architecture proposal

Date: December 2, 2026. This document describes the proposed implementation. The system is still in the design stage.

This design extends the original proposal and removes the fixed limit of three roles and three operations. We will deliver working features incrementally and measure their value. The core will support multiple applications, operations, and rule types. The original four-week plan covered only part of the product described here.

## 1. What we are building

AccessCheck connects a permission requirement to the test that checks it and the evidence that explains the result. One rule can trigger checks of the UI, a direct API request, and the resulting application state. Each check has its own result. The applicable layers can vary by operation.

For example, a tester might edit the rule “A read-only user cannot edit records in this namespace.” The adapter knows how to sign that user in, find the right record, open the relevant screen, construct the request, and verify the outcome. The core selects the checks and compares the observations with the expectations.

The person responsible for permissions determines the correct behavior from product requirements. Neither the current implementation nor a previous passing run establishes that behavior on its own.

## 2. Main design decisions

| Area | Proposal | Rationale |
|---|---|---|
| Structure | Modular monolith with one core repository | A small team can operate it without running a network of services |
| Language | TypeScript on Node.js, with supported versions pinned during implementation | Rules, adapters, the runner, and the editor share types |
| Automation | Playwright Test and APIRequestContext | Reuse browser and API execution, isolation, timeouts, and reporters |
| Initial interface | CLI for validating, previewing, and running suites | Supports day-to-day QA and later CI use |
| User interface | A local React + Vite dashboard and a small Node HTTP layer in a later release | The rule editor and results view share the same core |
| Configuration | YAML/JSON with schema validation, for example using Zod | Changes and their history are readable in Git |
| Results | JSON manifest, separate evidence files, and an HTML report | Results are portable without a database server |
| History | A rebuildable SQLite index of runs in a later release | The first working version can run without it |
| Deployment | Local process or self-hosted CI runner, optionally in Docker | Tests run in an environment that can reach the application |

These choices are recommendations for a new project. Existing tests can stay in place. The core and adapter communicate through a typed interface. We will add Kubernetes, Redis, or a separate queue only if a concrete need arises.

## 3. System components

```mermaid
flowchart TD
  CLI["CLI"] --> CORE["Core: validation, planning, evaluation"]
  WEB["Local editor and dashboard"] --> CORE
  CONFIG["Rules and configuration in Git"] --> CORE
  CORE --> RUN["Playwright runner"]
  RUN --> ADAPTER["Application adapter"]
  ADAPTER --> TARGET["Application under test"]
  RUN --> STORE["Results and evidence"]
  STORE --> WEB
```

**Core.** The core loads rules, checks for gaps and conflicts, builds concrete test cases, and evaluates normalized observations. It has no knowledge of certificates, specific endpoints, or CSS selectors.

**Runner.** The runner turns the plan into parameterized Playwright tests. Each case has a stable identifier. Each layer runs as a named step with its own result. A custom reporter preserves outcomes beyond Playwright’s standard pass/fail distinction.

**Adapter.** The adapter handles login, operation mappings, UI selectors, API requests, data setup, and postconditions. For example, it knows how to recognize when a job has been accepted and when it reaches its final state. The rules specify whether access should be granted or denied.

**Reporting.** Reports bring together expectations, observations, and evidence. The editor uses the same core evaluation logic as the CLI.

**Version 3 onboarding and diagnostics.** `onboard` uses a versioned private draft and an input interface shared by the terminal and integration tests. It captures isolated Playwright session files, assists with scoped locator entry, validates the completed project and invokes the CLI's existing observation plan and run. It updates session references in existing version 3 projects after verification and confirmation. Advanced mapping stays in the version 3 JSON schema. `doctor` follows the observation plan's browser visits, reuses its prerequisite and locator readers, and returns readiness diagnostics with stable codes. It checks control mapping availability without comparing enabled, disabled, text or value expectations. See the [interactive walkthrough](docs/first-ui-permission-check.md).

## 4. Data model

| Object | Contents |
|---|---|
| Project | Application under test, adapter version, suite locations |
| Environment | UI/API addresses, permitted targets, TLS trust settings, run limits |
| Identity | Credential references, verified identity, roles, and scope memberships |
| Resource context | Owner, namespace, or another relevant property of the test object |
| Operation | Stable action ID, available checks, side effects, adapter binding |
| Rule | Identity or role, scope, operation, UI/API/state expectations, requirement source |
| Suite | Selected rules, identities, and data, along with required layers and limits |
| Case | Specific combination of rule, identity, operation, and relationship to the test data |
| Run | Immutable configuration snapshot, plan, environment metadata, results, and evidence |

Two users with the same role may belong to different namespaces, so a role alone cannot identify a user. Likewise, one person’s API token and browser session may have different permissions. We record their authentication profiles separately. A cross-layer comparison is valid only when the relationship between their permissions has been verified or explicitly documented.

The first version uses explicit conditions such as `same_namespace`, `other_namespace`, and `own_resource`. A general language for arbitrary attribute-based access control (ABAC) rules is outside its scope. If multiple matching rules conflict, validation fails regardless of row order. A missing rule indicates a gap in the specification and implies neither permission nor denial.

### Example rule

The YAML below illustrates the intended format. The schema is provisional, and the example makes no assumptions about application-specific roles or endpoints.

```yaml
schemaVersion: 1
id: readonly-record-update
operation: records.update
subject:
  role: readonly
resourceContext: same_namespace
expect:
  ui: disabled
  api: deny
  state: unchanged
requiredChecks: [ui, api, state]
requirement: REQ-PERM-012
```

The suite and fixture provider supply the specific identity, namespace, and object. The adapter implements `records.update`. The verified contract for that operation defines which HTTP status codes and error structure indicate denial. The UI requirement can specify a hidden, disabled, read-only, or enabled control. An API denial alone does not determine button visibility.

## 5. Adapter interface

The adapter is trusted code with access to test accounts and data. Rules are stored as data and cannot execute scripts. The following contract is a sketch. The types will be refined during implementation.

```ts
interface ApplicationAdapter {
  id: string;
  version: string;
  operations: Record<string, OperationBinding>;
  preflight(ctx: RunContext): Promise<EnvironmentObservation>;
  authenticate(identity: IdentityRef): Promise<AuthContexts>;
  verifyIdentity(auth: AuthContexts): Promise<IdentityObservation>;
  createFixture(input: FixtureRequest): Promise<FixtureHandle>;
  cleanup(fixture: FixtureHandle): Promise<CleanupResult>;
}

interface OperationBinding {
  capabilities: CheckCapability[];
  sideEffects: "none" | "reversible" | "external";
  observeUi?(ctx: CaseContext): Promise<UiObservation>;
  executeUi?(ctx: CaseContext): Promise<ActionObservation>;
  executeApi?(ctx: CaseContext): Promise<ActionObservation>;
  readState?(ctx: ObserverContext): Promise<StateObservation>;
  awaitCompletion?(ctx: JobContext): Promise<CompletionObservation>;
}
```

Observations record facts and technical errors. The adapter classifies the HTTP response. The core evaluates whether the rules permit the user to perform the action.

List and detail views also require content checks. HTTP 200 alone cannot establish that data is properly isolated. A fixture can contain known records belonging to the user and to others. The check verifies the presence or absence of specific items or protected fields.

## 6. Test run lifecycle

1. **Validate and plan.** Load a snapshot of the rules, check references and conflicts, and determine adapter capabilities. The preview shows the number of cases, missing layers, and operations with side effects.
2. **Verify prerequisites.** Check target reachability, TLS, test identities, and relevant roles and scopes. A signed-in page alone cannot establish the user’s identity. If the API lacks a reliable identity endpoint, the adapter must provide another documented check.
3. **Prepare data.** Create or reserve isolated objects with the run ID and record their initial state. Use separate clients for privileged setup and the role under test.
4. **Check the UI.** Verify that the control’s availability matches the requirement. For an allowed action, perform the interaction and verify its outcome. A hidden control alone cannot satisfy an API check.
5. **Check the API.** Independently attempt the corresponding request as the test identity and compare the response with the contract. Keep setup account cookies and tokens out of this request.
6. **Check state.** Read the relevant fields through a separate, authorized observer. If the test role cannot read the object, its failed GET request reveals nothing about whether the object changed.
7. **Evaluate and clean up.** Save the results and run cleanup even after an error. Record cleanup failures separately so that an authorization failure remains visible.
8. **Report.** Record scope, coverage, versions, evidence, and duration, and return the CI result.

UI and API tests that modify data use separate, equivalent fixtures by default. Otherwise, a UI action could remove or modify the object before the API check. Concurrent tests must use separate mutable objects. The adapter can require conflicting operations to run sequentially.

Automatic retries are disabled for requests that modify data. An action may have taken effect even if the request timed out. A retry requires a new isolated case or documented idempotency. Read-only retries and polling have both an attempt limit and a time limit.

### Asynchronous actions

The architecture accommodates asynchronous actions. Implementation follows the synchronous workflow. HTTP 202 or a newly created job ID establishes acceptance only. The adapter tracks access to the operation, job creation, completion, and resulting state separately. Polling follows the ID associated with the specific operation until a deadline.

Unexpected acceptance of a forbidden operation is a finding even if the job never completes. For an allowed operation, a timeout with an ambiguous outcome cannot establish an authorization denial. Depending on the evidence, we classify the result as inconclusive or record a specific functional failure. For forbidden asynchronous actions, we also report the observation period. A finite test can establish what happened only within that period.

## 7. Results and evidence

| Check status | Meaning |
|---|---|
| PASS | The observation met the explicit expectation |
| FAIL | Evidence shows a discrepancy with the expectation |
| INCONCLUSIVE | Authentication, data, network conditions, or observations prevented a decision |
| NOT_RUN | The check did not run, lacked a binding, or was not selected |
| NOT_APPLICABLE | The approved specification excludes this check for the case |

Case and run results also include a completeness flag. A known FAIL takes precedence, and all outstanding checks remain visible. A complete passing run requires every required check to pass. Missing API support cannot justify marking a check NOT_APPLICABLE.

Findings are classified separately as server authorization issues, UI mismatches, functional regressions, response/state inconsistencies, or environment problems. A failed UI expectation alone does not establish a security breach.

Evidence includes the rule and case IDs, actual identity and scope with secrets omitted, expectations, normalized response, permitted portions of the before and after state, timestamps, and an optional screenshot. Each run records the rules hash, adapter version, and application build version when available. Flag a build change during a run and disclose when the build cannot be identified.

Playwright traces can contain secrets and full responses. By default, traces stay private and are excluded from automatic CI artifact uploads. Prefer limited, redacted evidence. Sensitive images and traces require special handling and limited retention.

Run comparisons distinguish changes in application behavior, rules, and coverage. Results obtained under different specifications do not automatically indicate a regression. JSON is the complete primary output from which the HTML and JUnit reports are derived. CI reports success only when the selected scope is complete and passes. Findings and incomplete runs have distinct exit codes. If both occur, the exit code signals the finding and JSON also records the incomplete coverage.

## 8. Interfaces and storage

The following commands are proposed for implementation.

```bash
accesscheck validate --project ./project.yaml
accesscheck plan --suite namespace-access --environment staging
accesscheck run --suite namespace-access --environment staging
accesscheck report --run <run-id>
accesscheck compare --before <run-a> --after <run-b>
accesscheck serve --local
```

The dashboard covers projects and environments, identities and scopes, the operation catalog, a rules table, a run preview, and detailed results. Editing a rule produces a validated configuration. Each run uses its own snapshot, so edits take effect only in subsequent runs. YAML is the source of truth. SQLite serves as an index and may also store drafts that are exported to a snapshot before a run.

The local HTTP layer can validate configurations, preview plans, start and cancel runs, and report status. By default it listens only on the loopback address, verifies request origins, and protects state-changing operations. A token for the application under test cannot authenticate a user to the dashboard. A shared network deployment requires its own access controls beyond those of the local editor.

## 9. application integration

An application with custom execution requirements can use a dedicated adapter. The following areas are candidates for mapping against the actual documentation and approved permissions. Specific roles and endpoints still need verification.

| Area | Example checks | Notes |
|---|---|---|
| Namespaces | Access to the user’s namespace and direct access to an object in another namespace | Test the combination of identity, membership, and object |
| Certificates | List, detail view, and permitted metadata changes | First verify which fields are editable and confirm the API contract |
| Integrations | Viewing and making permitted changes to test configuration | Exclude secrets from evidence |
| Jobs and logs | Who can see a specific job’s details and result | Also check content isolation between namespaces |
| Access management | Ability to change membership or permissions | Use a separate suite with dedicated accounts |
| Issuance, renewal, deployment, or revocation | Permission to start an operation and observe its result | Requires dedicated lab resources and explicit authorization for the suite |

Browser login and API token authentication are separate paths. An invalid API token cannot establish that an operation was correctly denied. Verify the identity and token scope first. If permissions differ from the UI session, the report must disclose the difference and the rules must describe each path separately.

A UI suite can be delivered before a working API is available, with the missing API coverage clearly identified. Later API bindings can add checks to the same operations. Map internal endpoints from verified documentation or approved observation of the application. Endpoint names alone are insufficient.

Group operations by impact: reads, reversible changes to dedicated data, and changes to external systems. Each environment specifies the groups it permits. An authorization defect could allow a forbidden action to succeed during a negative test, so even these tests must target resources where execution is acceptable. The default suite excludes revoking real certificates, changing actual deployments, and exporting private keys.

The public repository contains the core and a synthetic demo. A company adapter and its rules can live in a private local package using the same interface. This allows work on the general project without publishing company URLs, accounts, rules, or findings.

## 10. Repository structure

| Path | Purpose |
|---|---|
| `apps/cli/` | Commands, suite selection, and exit codes |
| `apps/dashboard/` | Future editor and run overview |
| `packages/core/` | Model, validation, planning, and evaluation |
| `packages/runner-playwright/` | Case generation, execution, and reporting |
| `packages/adapter-sdk/` | Types, helpers, and contract tests |
| `packages/reporting/` | JSON, HTML, JUnit, and run comparisons |
| `adapters/demo/` | Reference adapter without company data |
| `examples/demo-app/` | Application with correct and faulty variants |
| `examples/rules/` | Sample rules and configuration |
| `docs/` | Architecture, design decisions, and adapter guide |

The core has no dependency on a specific adapter. Adapters use the SDK. The runner brings together the core, SDK, and Playwright. The CLI and dashboard call the same services. The SDK starts as a small module and can be published to a registry later. Binary results, authentication state, and local configuration stay out of Git.

## 11. Implementation and validation sequence

**A — End-to-end foundation.** Build the rule schema, adapter SDK, CLI, one complete UI/API/state scenario in the demo, and a JSON report. This phase is complete when the tool distinguishes correct behavior, a failure, an invalid identity, and a missing binding. The first operation is an implementation milestone. The product can support additional operations.

**B — Usable core.** Add multiple identities and operations, resource relationships, the fixture lifecycle, positive and negative cases, bounded concurrency, and an HTML report. This phase is complete when repeated runs leave each other’s data intact and failed prerequisites cannot produce a false pass.

**C — Real application integration.** Map application rules, verify accounts and access paths, and gradually add relevant operations. Keep the demo available for testing known defects in isolation. Testing needs and available data determine the number of cases, without the previous arbitrary limit.

**D — Advanced workflows.** Add namespace and ownership scenarios, asynchronous jobs, time-limited observation, and controlled cleanup. Ground each extension in a concrete scenario.

**E — Usability and integration.** Add the rule editor, history, run comparisons, and CI integration. Test management and issue tracker integrations can follow once the result format stabilizes. The first version can simply export supporting evidence.

Tests for the tool itself should cover conflicting rules, expired sessions, identity mix-ups, missing required checks, exposure of another user’s object, a state change despite a denial, a timeout after acceptance, cleanup failures, and concurrent fixtures. The demo should allow each known defect to be enabled independently. Detecting those defects does not establish complete coverage of the application’s security.

Measure the benefit on a recurring QA task, including technical setup and maintenance. Compare the workflow with manual testing, AuthMatrix within its applicable scope, and custom Playwright tests written with AI assistance. The number of real vulnerabilities found is only one measure of usefulness.

## 12. Differentiation and design risks

AuthMatrix already supports matrices, regression runs, response checks, and request chaining. Playwright supports browser and API testing and verification of resulting state. AccessCheck’s intended contribution is a maintainable shared specification, an adapter contract, evidence, and reporting for QA. Claiming a new authorization testing method would be unjustified.

The main risk is building a framework that costs more to integrate than writing custom tests. Introduce a general abstraction only when the same need recurs across operations or adapters. A second small demonstration adapter can later test portability without requiring immediate support for dozens of products.

Other risks include unreliable selectors, differences in token permissions, inadequate data isolation, and false conclusions based on HTTP status alone. The adapter contract and run lifecycle described above address these risks. Automatically inferring correct permissions with AI is outside the plan. AI can draft rules and code. People approve the requirements, and explicit checks determine the results.

## Technical references

The official documentation was checked when preparing this proposal. It establishes platform capabilities. AccessCheck’s own implementation has yet to be benchmarked.

- [Playwright — API testing](https://playwright.dev/docs/api-testing) covers API requests and verification of resulting state.
- [Playwright — Authentication](https://playwright.dev/docs/auth) describes isolated browser contexts and handling authentication state.
- [Playwright — Reporters](https://playwright.dev/docs/test-reporters) documents custom and built-in reporters.
- [AuthMatrix](https://github.com/SecurityInnovation/AuthMatrix) documents existing capabilities and provides a competing workflow for comparison.
- [OWASP — Authorization Testing Automation](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Testing_Automation_Cheat_Sheet.html) explains the rationale for repeated testing and explicit permission matrices.
