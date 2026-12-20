# AccessCheck tester pipeline quickstart

This guide runs AccessCheck against the fictional local Team Docs application in GitHub Actions. It is a tester pipeline: the job starts the application, runs permission checks against it, and uploads reports. The separate [development CI](../.github/workflows/ci.yml) tests AccessCheck itself.

## Prepare and onboard locally

Use the [Team Docs onboarding guide](team-docs-onboarding.md) to install Node.js `22.21.x`, install dependencies and matching Playwright Chromium, start the fictional app, and prepare the project. Onboarding is where a tester identifies the accounts and roles, chooses representative allowed and denied objects, maps UI identity/readiness/permission controls, and confirms the independent API reader and fixture manager contracts. Start from the bundled project and lifecycle examples in `examples/team-docs-project`, `examples/team-docs-mutation`, and `examples/team-docs-create-delete`.

The sample action workflow is [team-docs-sample.yml](../.github/workflows/team-docs-sample.yml), started with **Actions → AccessCheck tester sample (Team Docs) → Run workflow**. It copies the bundled project into a fresh runner folder. The project manifest points to `checks.yaml` and `api-checks.yaml`; the sample also invokes the existing PATCH and CREATE/DELETE YAML examples. The UI configuration uses mapped form sign-in, so it does not need a saved browser session.

The UI and GET API example checks Bob's own document and a forbidden document. The additional API examples exercise allowed and denied PATCH, CREATE, and DELETE cases using disposable fixtures. For your application, replace the Team Docs configs and mapping with files made during onboarding. Keep the manifest and its relative filenames aligned. Configure API origin, identity endpoint, account token variable names, request paths and status/JSON expectations. For mutation scenarios, configure actor, independent reader, fixture manager, exact marker and ID lookups, state expectations, and cleanup. Use fresh project and report folders for every run.

CREATE and DELETE require an authoritative, complete lookup of the object according to the configured contract. The lookup must establish whether the exact marker or ID exists and whether all matches were returned. YAML alone does not guarantee compatibility with any API: confirm the endpoint's semantics, visibility, completeness flag, count, item shape, and cleanup behavior against the target application before relying on the result.

## Get a specific AccessCheck revision

The sample workflow in this repository uses the checked-out revision of AccessCheck. For a tester pipeline in another repository, pin AccessCheck to an approved tag or commit instead of using a moving branch. For example, check out a specific commit with `actions/checkout` into a subdirectory:

```yaml
- uses: actions/checkout@v4
  with:
    repository: <owner>/AccessCheck
    ref: <full-commit-sha>
    path: tools/AccessCheck
```

Then run `npm ci`, `npx playwright install --with-deps chromium`, and `npm run build` from `tools/AccessCheck`. Use that checkout's `dist/cli.js`. Review the exact commit's supported Node range and pinned Playwright version before updating the workflow.

## Accounts, network, and secrets

The sample's `alice`, `bob`, `charlie`, passwords, and bearer tokens are fictional and belong only to Team Docs. A real target requires accounts with the roles and visibility needed by the scenarios. UI checks need an unattended form login or another supported unattended session method. API checks need separate bearer tokens. Mutation checks may also need an independent reader with comprehensive object visibility and a fixture manager authorized to clean up. The independent reader is only as authoritative as the endpoint and account contract the tester configured; it cannot establish completeness if the API omits objects or lies about completeness.

The runner must be able to reach the target application and every API origin. A local service started on the GitHub-hosted runner is reachable from that runner, as Team Docs is in the sample. A service running on a tester's laptop or private network is not automatically reachable from GitHub-hosted runners; use an approved reachable test environment or an appropriately managed self-hosted runner.

For real credentials, add each value as a GitHub Actions repository or environment Secret. Pass it to the relevant step using the `env:` mapping and keep only the variable names in project YAML. Do not echo, print, or write secret values into artifacts. Do not expose real secrets to untrusted pull-request code: forked pull requests do not receive repository secrets, and privileged workflows must not execute untrusted PR code while secrets are available. The sample workflow uses fictional inline values and must not be repurposed as a place to paste real credentials.

## Run and read the result

The sample performs `validate`, `plan`, and `doctor`, then runs the combined UI/GET project and the PATCH and CREATE/DELETE examples with `--non-interactive`. It captures each command's exit code. Doctor is a readiness diagnostic; an incomplete doctor result does not stop the run from collecting independent component results. Invalid configuration should be corrected from the CLI diagnostic before trusting any report.

Exit meanings are:

- **0 — PASS:** verification completed with no demonstrated permission mismatch.
- **1 — FAIL:** at least one demonstrated mismatch. A finding remains a failure even if other checks are incomplete.
- **2 — INCOMPLETE:** configuration is invalid or verification did not complete, with no demonstrated mismatch. Check missing credentials, unavailable targets, mappings, preconditions, and cleanup evidence.

The GitHub job succeeds only when the checks return 0. It uploads the combined project summary and detailed component reports, plus the standalone lifecycle reports, even when a run returns 1 or 2. The job summary lists command/component exit codes and the artifact name `team-docs-sample-reports`. Download that artifact from the completed workflow run and open `project.html` for the combined run, then follow its relative links to the UI and API details. Open the standalone PATCH and CREATE/DELETE HTML reports from the artifact as well. Their JSON reports and `command-exits.txt` are included. If setup failed before reports existed, the job summary says no report was produced; a missing report cannot be interpreted as PASS.

On **FAIL**, inspect the finding and its observed evidence, reproduce against a reset or known fixture, then correct the application or expected rule as appropriate. On **INCOMPLETE**, resolve the named blocker and rerun; do not treat missing evidence as a pass. If cleanup is incomplete, inspect the target application for the marker/fixture before rerunning, remove only the identified test data using the approved fixture manager, and confirm its absence. Forced process termination or an unavailable cleanup endpoint can leave disposable test data behind.

The CLI executes API phases synchronously. It does not support asynchronous job polling or pagination in this workflow. A single response must satisfy the configured lookup contract; do not use this approach where eventual consistency or multi-page collection is required. The independent reader must be distinct from the actor where the lifecycle contract requires it and must have complete visibility of the exact test objects.

## Development CI diagnostics

The separate [AccessCheck development CI](../.github/workflows/ci.yml) runs build/typecheck and the normal tests on Linux and Windows. If the normal test group fails, its platform-specific diagnostic artifact contains the test log, Playwright JSON report (including failed test names and errors), and environment/browser/worker details. This diagnoses the tool's own tests; it is not a permission report for an application.
