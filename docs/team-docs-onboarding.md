# Team Docs: onboarding and running checks

This procedure starts from a clean checkout. Run commands from the repository root. The application and accounts use fictional data only.

## 1. Prepare the environment

Install Node.js `>=22.21.0 <23` and Git, matching the supported range in `package.json`. Then clone the repository and change into it:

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

Validate both Team Docs configurations and display the UI check plan:

```sh
node dist/cli.js validate examples/team-docs-ui.json
node dist/cli.js plan examples/team-docs-ui.json
node dist/cli.js validate examples/team-docs-api.json
```

These commands work offline without credentials. API validation may warn about
missing token variables and still succeed if the configuration is valid.

The API plan also works offline. It lists the checks and exits with code 2
if any selected account's token variable is missing. Set the fictional bearer
tokens in the terminal you will use for planning and running AccessCheck.

In Bash:

```sh
export TEAM_DOCS_API_ALICE_TOKEN=teamdocs-alice-token
export TEAM_DOCS_API_BOB_TOKEN=teamdocs-bob-token
export TEAM_DOCS_API_CHARLIE_TOKEN=teamdocs-charlie-token
```

In PowerShell:

```powershell
$env:TEAM_DOCS_API_ALICE_TOKEN = 'teamdocs-alice-token'
$env:TEAM_DOCS_API_BOB_TOKEN = 'teamdocs-bob-token'
$env:TEAM_DOCS_API_CHARLIE_TOKEN = 'teamdocs-charlie-token'
```

```sh
node dist/cli.js plan examples/team-docs-api.json
```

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

Run the API checks from the terminal where you set the demo bearer tokens in step 2:

```sh
node dist/cli.js run examples/team-docs-api.json results/team-docs-api.json --html results/team-docs-api.html
```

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

The test automatically starts and stops separate Team Docs instances, uses available ports, and resets the fictional data before each scenario. It checks healthy UI and API runs, `ui_control` and `api_leak` regressions, and the incomplete UI run when a precondition is not met.

## Notes from practical onboarding verification

- **Local practical run:** On macOS with Node.js `v24.1.0`, `npm run build && npm run typecheck && npx playwright test tests/team-docs.integration.test.mjs` completed with both integration tests passing. This records the local verification environment; it is outside the project's supported Node.js range (`>=22.21.0 <23`). The UI test covers healthy, `ui_control`, and failed-precondition runs; the API test covers healthy and `api_leak` runs, including the reported Bob access to `doc-mkt-1`.
- **Supported CI run:** GitHub Actions [CI #8 for commit `6ec9251`](https://github.com/adamvenclovsky/AccessCheck/actions?query=commit%3A6ec9251) completed successfully on Linux and Windows using Node.js `22.21.x`, the supported project and CI version.
- **Help needed at steps 1 and 5 (install dependencies and run tests):** A new user on a machine without cached browser binaries must run `npx playwright install chromium` before `npm test` or `node dist/cli.js run`. Step 5 repeats the install command so the test setup is self-contained.
- **Help needed at steps 2 and 4 (validate/plan and run):** Set the API token variables before running the API plan. Validation and planning work offline. For live checks, start Team Docs at the configured URL and port and supply the UI sign-in credentials or API tokens as appropriate. The integration tests start their own temporary servers and set the demo credentials automatically.
- **Help needed at steps 1 and 2 (supported Node.js version):** Use a Node.js release in the `>=22.21.0 <23` range declared in `package.json`; the separate local practical run above used `v24.1.0`, outside that range.
