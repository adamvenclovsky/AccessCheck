# AccessCheck

AccessCheck compares observed application behavior with permission expectations supplied by a tester. Use a version 3 project to check what each account can see or use on a prepared screen. Profiles can reuse saved sign-in for unattended runs or keep a manually authenticated Chromium window for one invocation. Manual mode requires an interactive desktop. The visual picker maps elements without activating their business actions. A UI result establishes what the interface displays. Server authorization and resulting application state require independent evidence.

## Install and start

Use Node.js 22.21 or later in the 22.x series. From the repository root in PowerShell, run:

```powershell
npm.cmd ci
npx.cmd playwright install chromium
npm.cmd run build
npm.cmd run onboard
```

Choose a private project folder outside the checkout. For a new project, onboarding creates a commented checks.yaml. List the test accounts for each check in an array such as `accounts: [reader]`. Validate the file, map the UI in Chromium, then run. HTTPS certificate validation is enabled by default. For an approved test site with an untrusted certificate, edit `application.ignore_https_errors` and use the wizard?s **I have edited checks.yaml. Validate and retry** option. To resume, enter the same folder. Keep session files, configuration, and reports private. The [first-check walkthrough](docs/first-ui-permission-check.md) covers a fictional local application, account setup, target selection, recovery and reporting. The [configuration reference](docs/ui-observation.md) covers direct JSON configuration, supported checks, ordered prerequisites and limitations.

The [manual acceptance walkthrough](docs/manual-acceptance.md) uses the same fictional app to exercise page readiness, report outcomes, and recovery.

## Commands and results

```powershell
$Project = 'C:\private-qa\checks.yaml'
node dist/cli.js validate $Project
node dist/cli.js plan $Project
node dist/cli.js doctor $Project --json
node dist/cli.js run $Project results/run.json --html results/run.html
$LASTEXITCODE
```

Validation and planning are offline. Doctor checks live readiness for version 3. Run evaluates the suite against the tester's expectations. JSON and optional self-contained HTML record coverage and findings separately. An unavailable prerequisite leaves dependent permission checks unexecuted.

| Exit | Meaning |
|---|---|
| 0 | Complete success |
| 1 | Demonstrated mismatch, including a finding alongside incomplete coverage |
| 2 | Invalid input or incomplete execution without a demonstrated mismatch |

## Configuration and execution model

The TypeScript CLI validates the project and builds a plan from the selected suite. In observation mode the runner opens isolated Playwright contexts using the configured profiles. It verifies the prepared address, identity, readiness, and required workspace, object and preconditions before recording permission evidence. Session paths resolve relative to the project file. Report destinations resolve from the calling directory.

Versions 1 and 2 use execution adapters for the managed or standalone demo. The adapters verify independent browser and API subjects, isolate fixtures by channel, observe initial and resulting state, and attempt cleanup. Version 1 supports title expectations. Version 2 compares named scalar fields with exact equality. Missing evidence makes a check inconclusive. The evaluator preserves a demonstrated contradiction even when other evidence is missing. Reports are written through temporary sibling files, JSON before HTML.

## Run the fictional execution demos

```powershell
npm.cmd run demo
npm.cmd run demo:unauthorized-update
npm.cmd run demo:denied-but-mutated
node dist/cli.js replay examples/project.json examples/unauthorized-update.json results/replayed.json
```

The two fault-injection commands deliberately produce findings and exit 1. Replay evaluates supplied execution evidence offline. For update and archive field-equality examples, see [the four-case project](examples/sprint-2.json).

To exercise the standalone adapter, start `node dist/standalone.js` in one terminal. From another terminal in the same checkout run:

```powershell
node --env-file=secrets/demo.env dist/cli.js run examples/external.json results/external.json --html results/external.html
```

Each server start generates disposable browser sessions and bearer tokens in the ignored secrets directory. Existing environment variables take precedence over env-file entries. The standalone adapter requires an origin-only base URL, loopback HTTP or verified HTTPS, separate actor credentials, an independent observer and a fixture manager. It verifies both subjects before actions, creates fixtures with unique ownership keys and attempts per-key cleanup on cancellation. Forced termination can leave in-memory records until the server restarts. Stop the server with Ctrl+C in its own terminal.

## Development

```powershell
npm.cmd run typecheck
npm.cmd run build
npx.cmd playwright test tests/navigation.spec.mjs tests/onboarding.spec.mjs
npm.cmd test
```

Focused browser tests import compiled modules from `dist`. Build before running them directly. The full test command builds first. Use fictional local applications for regression fixtures. Playwright uses its installed Chromium by default. To select an existing compatible executable, set `ACCESSCHECK_CHROMIUM_EXECUTABLE_PATH`.
