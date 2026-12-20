# AccessCheck

AccessCheck compares observed application behavior with permission expectations supplied by a tester. UI checks show what each account can see or use on a prepared screen. Choose manual sign-in for an interactive desktop, saved sign-in for applications that accept a restored session, or form sign-in for unattended runs against a standard username and password form. The visual picker maps elements without activating their business actions. A UI result establishes what the interface displays. Server authorization and resulting application state require independent evidence.

## Install and start

Use Node.js 22.21 or later in the 22.x series. Install dependencies and Chromium once from the repository root in PowerShell, then open AccessCheck.

```powershell
npm.cmd ci
npx.cmd playwright install chromium
npm.cmd run ac
```

Use **Set up or update a project** to create or open a UI, API, or combined project. Choose a private project folder outside the checkout, then edit the generated YAML and use UI mapping for browser checks. **Run checks** compares observed permissions and saves reports. **Check project readiness** diagnoses setup and sign-in blockers. The `ac` command builds automatically each time. See the [unified project walkthrough](docs/unified-ui-api-milestone.md) for a runnable Team Docs project and the CI command.

The [first-check walkthrough](docs/first-ui-permission-check.md) covers a fictional local application, account setup, target selection and certificate recovery. The [configuration reference](docs/ui-observation.md) covers direct JSON configuration, supported checks and limitations.

The [manual acceptance walkthrough](docs/manual-acceptance.md) uses the same fictional app to exercise page readiness, report outcomes, and recovery.

Configure API checks in `api-checks.yaml`. Use GET for read permissions, the [PATCH lifecycle](docs/api-mutation-milestone.md) for a disposable update, or [CREATE and DELETE scenarios](docs/api-create-delete-milestone.md) for creation and deletion permissions. The mutation scenarios verify state independently and clean up confirmed fixtures. See [API permission checks](docs/api-checks.md) for the read engine and direct JSON format.

[Team Docs](test-apps/team-docs/) is the shared fictional UI and API integration target, with ready-to-run [UI](examples/team-docs-ui.json) and [API](examples/team-docs-api.json) projects.

For an unattended sample pipeline in GitHub Actions, follow the [CI quickstart](docs/ci-quickstart.md). It explains the Team Docs tester workflow, reports and exit codes, and how to adapt the project to another application.

## Commands and results

```powershell
$Project = 'C:\private-qa\project'
npm.cmd run ac -- onboard $Project
npm.cmd run ac -- run $Project
npm.cmd run ac -- doctor $Project
npm.cmd run ac -- run $Project --non-interactive
$LASTEXITCODE
```

Folder runs write uniquely named JSON and HTML reports in the project's `results` folder. Keep reports, mappings, session files and credentials private. Readiness is a setup check. Run compares observed permissions against the tester's expectations. An unavailable prerequisite leaves dependent permission checks unexecuted.

Use `--non-interactive` with `run` or `doctor` in CI. It accepts form and saved sign-in and rejects plans that require manual sign-in. Form accounts can read values from `credentials.env` next to `checks.yaml`. Process environment variables take precedence, so CI can inject its own secrets. If the overview says the form settings are unused for an account, check its effective `sign_in` mode. Set it to `form` if you intended automatic login, then reopen setup to map the form. See the [form sign-in walkthrough](docs/first-ui-permission-check.md#unattended-form-sign-in).

When a project run reports missing credentials or UI mappings, reopen onboarding and choose **Prepare or reload credentials.env** or **Open UI mapping setup**. Fill any blank credential entries in your editor, then reload them in the same session. Independent API checks can still run when the UI component is blocked.

The main menu returns after each action. Choose **Exit** when you are done. Standalone commands finish after reporting their result. If the login page cannot open or render, follow the [login setup recovery steps](docs/first-ui-permission-check.md#recover-login-page-setup).

| Exit | Meaning |
|---|---|
| 0 | Complete success |
| 1 | Demonstrated mismatch, including a finding alongside incomplete coverage |
| 2 | Invalid input or incomplete execution without a demonstrated mismatch |

### Advanced commands

Use the direct Node CLI for offline validation, explicit report filenames, and clean machine-readable output. Build once after code changes. Use new paths for explicit report outputs.

```powershell
npm.cmd run build
$Intent = Join-Path $Project 'checks.yaml'
node dist/cli.js validate $Intent
node dist/cli.js plan $Intent
node dist/cli.js doctor $Project --json --non-interactive
node dist/cli.js run $Intent (Join-Path $Project 'ci.json') --html (Join-Path $Project 'ci.html') --non-interactive
```

To see what changed between two runs, compare their saved JSON reports. The comparison is local and offline:

```powershell
node dist/cli.js compare results/before.json results/after.json results/compare.json --html results/compare.html
```

It exits 0 when nothing got worse, 1 on a new mismatch or a newly blocked check, and 2 when the reports cannot be compared. See [reading a report and comparing runs](docs/reports-and-compare.md).

## Configuration and execution model

The TypeScript CLI validates the project and builds a plan from the selected suite. In observation mode the runner opens isolated Playwright contexts using the configured profiles. It verifies the prepared address, identity, readiness, and required workspace, object and preconditions before recording permission evidence. Session paths resolve relative to the project file. Explicit report paths resolve from the calling directory.

Direct version 4 JSON projects send bearer-authenticated `GET` requests without a browser. API YAML adds the disposable document lifecycle. Both verify API identities before testing permissions. Server errors, rejected tokens, and unexpected responses can leave verification incomplete.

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
