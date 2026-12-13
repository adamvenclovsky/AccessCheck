# Team Docs: onboarding and running checks

This procedure starts from a clean checkout. Run commands from the repository root. The application and accounts use fictional data only.

## 1. Prepare the environment

Install Node.js `22.21.x` and Git. Then clone the repository and change into it:

```sh
git clone <URL-repozitare>
cd AccessCheck
```

The following commands are for Bash on Linux/macOS:

```sh
npm ci
npx playwright install chromium
```

In Windows PowerShell, use:

```powershell
npm.cmd ci
npx.cmd playwright install chromium
```

## 2. Build AccessCheck and run setup checks

Build the TypeScript CLI and check the types:

```sh
npm run build
npm run typecheck
```

In Windows PowerShell, use `npm.cmd run build` and `npm.cmd run typecheck`.

Validate the Team Docs configuration and display the check plan:

```sh
node dist/cli.js validate examples/team-docs-ui.json
node dist/cli.js plan examples/team-docs-ui.json
```

These two commands do not require the application to be running or any credentials.

## 3. Start Team Docs manually

Start the server in a separate terminal:

```sh
node test-apps/team-docs/server.mjs
```

Open <http://127.0.0.1:4176>. The sign-in accounts are:

| Username | Password | Role | Workspace |
|---|---|---|---|
| `alice` | `alice-pass` | admin | Marketing |
| `bob` | `bob-pass` | member | Marketing |
| `charlie` | `charlie-pass` | admin | Engineering |

The server binds to loopback only. Stop it with `Ctrl+C`.

## 4. Run AccessCheck against Team Docs

In another terminal, set the fictional credentials for the configuration. In Bash:

```sh
export TEAM_DOCS_ALICE_USER=alice TEAM_DOCS_ALICE_PASSWORD=alice-pass
export TEAM_DOCS_BOB_USER=bob TEAM_DOCS_BOB_PASSWORD=bob-pass
export TEAM_DOCS_CHARLIE_USER=charlie TEAM_DOCS_CHARLIE_PASSWORD=charlie-pass
```

In PowerShell:

```powershell
$env:TEAM_DOCS_ALICE_USER = 'alice'
$env:TEAM_DOCS_ALICE_PASSWORD = 'alice-pass'
$env:TEAM_DOCS_BOB_USER = 'bob'
$env:TEAM_DOCS_BOB_PASSWORD = 'bob-pass'
$env:TEAM_DOCS_CHARLIE_USER = 'charlie'
$env:TEAM_DOCS_CHARLIE_PASSWORD = 'charlie-pass'
```

Run the checks. Choose new output names so previous reports are not overwritten:

```sh
node dist/cli.js run examples/team-docs-ui.json results/team-docs.json --html results/team-docs.html
```

AccessCheck creates `results/team-docs.json` and `results/team-docs.html` during the run. These are local reports for a fictional demo environment. UI checks alone do not confirm API authorization.

## 5. Run the automated tests

For all automated tests, install Chromium (and, on Linux, system dependencies if needed), then run:

```sh
npx playwright install chromium
npm test
```

In Windows PowerShell, use `npx.cmd playwright install chromium` and `npm.cmd test`. The test suite builds the project and runs the Playwright tests, including the Team Docs integration test. Run the integration test by itself with:

```sh
npx playwright test tests/team-docs.integration.test.mjs
```

The test automatically starts and stops separate Team Docs instances, uses available ports, and resets the fictional data before each scenario. It starts `ui_control` mode for the known regression; it also checks the incomplete run when a precondition is not met.

## Notes from practical onboarding verification

- **Verification environment and result:** The procedure was followed on macOS from a clean clone of this branch in a temporary directory, using Node.js `v24.1.0`. The verified steps were `npm ci`, `npx playwright install chromium`, `npm run build`, `npm run typecheck`, `node dist/cli.js validate examples/team-docs-ui.json`, `node dist/cli.js plan examples/team-docs-ui.json`, `node dist/cli.js run examples/team-docs-ui.json ...`, and `npm test`; all 153 tests passed. `npm ci` printed an `EBADENGINE` warning because `package.json` specifies Node.js `>=22.21.0 <23`.
- **Help needed at steps 1 and 5 (install dependencies and run tests):** A new user on a machine without cached browser binaries must run `npx playwright install chromium` before `npm test` or `node dist/cli.js run`. Step 5 repeats the install command so the test setup is self-contained.
- **Help needed at steps 2 and 4 (validate/plan and run):** `validate` and `plan` need no running app or credentials, but `run` does. Before step 4, start the Team Docs server at the configured URL and port in a separate terminal and export the `TEAM_DOCS_*_USER` and `TEAM_DOCS_*_PASSWORD` variables. The integration test starts its own temporary server and sets these values automatically.
- **Help needed at steps 1 and 2 (supported Node.js version):** The clean-clone verification used Node.js `v24.1.0`, which is outside the range declared in `package.json` and causes the `EBADENGINE` warning during `npm ci`. The documented supported version is Node.js `22.21.x`; use it to avoid this warning. Despite the warning, build, typecheck, validate, plan, run, and all 153 tests completed successfully in the verification environment.
