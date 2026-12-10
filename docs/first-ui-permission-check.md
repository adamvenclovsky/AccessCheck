# First UI permission check

Prepare two test accounts with different permissions, one existing test object that both accounts can open, and the expected behavior of one control for each account. You need a stable link to the object and visible evidence for the signed-in user and object. If a workspace matters, identify where the application displays the active workspace. Use nonsecret names and values because the plan and reports include configured expectations.

## Try it with Reading Room

Use Node.js 22.21 or later in the 22.x series. In PowerShell, from the repository root, install the dependencies and start the fictional app.

```powershell
npm.cmd ci
npx.cmd playwright install chromium
npm.cmd run build
node scripts/observation-demo.mjs
```

Keep that window open. From a second PowerShell window at the repository root, pick a new private directory outside the checkout and start onboarding.

```powershell
$ProjectDir = Join-Path $env:LOCALAPPDATA ("AccessCheck\Reading Room " + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$ProjectDir
node dist/cli.js onboard
```

Paste the displayed directory at the prompt. The project name can be `reading-room`. Use `http://127.0.0.1:4175` as the application origin and leave the certificate exception off.

1. Use profiles `editor` and `reader`, with expected identities **Morgan Vale** and **Rae Finch**. Use `/documents/7` as the prepared object path and `D-7` as the visible identifier. You can leave the active context optional for this first check.
2. In each browser window select the corresponding fictional account, then enter `done` in the terminal. With a real test environment, enter credentials in the application. AccessCheck writes Playwright session state to separate private files. Treat these files like login credentials and keep them with the project in a directory your account controls.
3. Call the control `archiveButton`. Enter `enabled` for the editor and `disabled` for the reader. These are the expected behaviors you want to test.
4. Map the following locations. The wizard shows the match count and highlights a unique visible match when Chromium supports highlighting. Accept the correct match or revise it. Container names tell AccessCheck where to search.

| What the wizard asks for | Container | Form and value |
|---|---|---|
| Account region | | `test-id`, `account` |
| Detail region | | `role`, `main`, name `Document` |
| Signed-in identity | `account` | `account-text` uses each profile's own expected name |
| Loaded marker | `detail` | `role`, `heading`, name `Spring index` |
| Prepared object | `detail` | `test-id`, `key` |
| Active context, if selected | `account` | `test-id`, `workspace`. Expected text is `Field notes`. |
| Permission control | `detail` | `role`, `button`, name `Archive` |

5. Choose `simple` when asked about additional setup evidence. Review the project, let the wizard verify the saved sessions and the screen, then choose `save`. The plan appears in the terminal. Choose `finish` to run the commands below yourself, or `run` to start the observation and save JSON and HTML reports in the displayed private directory.

## Resume, check readiness and run

Enter `:cancel` or press Ctrl+C to stop. Start `node dist/cli.js onboard` again, enter the same private directory and choose `resume`. The wizard saves completed parts in `onboarding-draft.json`. During locator entry, `:back` opens recovery options for revising a mapping or signing in again.

```powershell
$Project = Join-Path $ProjectDir 'project.json'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Json = Join-Path $ProjectDir "run-$Stamp.json"
$Html = Join-Path $ProjectDir "run-$Stamp.html"
node dist/cli.js validate $Project
node dist/cli.js doctor $Project
node dist/cli.js plan $Project
node dist/cli.js run $Project $Json --html $Html
$LASTEXITCODE
```

Use `node dist/cli.js doctor $Project --json` for structured output. Exit 0 means the readiness checks completed without blockers. Exit 2 means invalid configuration, a blocker, an interruption or incomplete checks. The output names the profile and, where applicable, the screen evidence or element involved. A disabled control can resolve successfully even if the run expects it to be enabled. An intentional absence can leave the mapping unconfirmed. Verify that mapping under a profile that exposes the control if one is available. The application or account session can change after the checks finish.

If a session expires, start onboarding with the same directory. The wizard looks for `project.json` in that directory. Select `refresh`, choose the profile, sign in, and confirm `update` after the fresh-context identity check. The project changes only its reference to that profile's session. Older session files remain in the private directory. In a draft, use the recovery options to recapture. Some login flows rely on state that Playwright storageState cannot restore. Ask the tester responsible for the application's authentication setup for help if fresh-context verification still fails.

The run compares the observed UI with your expectations and exits 0 for a complete match, 1 for a demonstrated mismatch or 2 for an incomplete run without a mismatch. AccessCheck observes the Archive control without clicking it. UI observation alone cannot establish server-side authorization.

## When to ask for help

Use container scoping and exact names to resolve duplicates. If the screen has no suitable account, ready or object marker, ask an application engineer for accessible markup or stable test IDs. A role badge shared by several accounts cannot identify the signed-in user. An active workspace indicator establishes where the user is working. The object's owning workspace needs its own evidence if the scenario depends on ownership.

For required setup conditions, choose `advanced` and ask a technical tester to complete `advanced-candidate.json` in the private directory. Use `fixtures[].preconditions` for required text on the target screen and `scenarios[].steps` for ordered prerequisite screens, including a separate verification profile where needed. Review every affected scenario before resuming and selecting `review`. See [cross-screen setup conditions](ui-observation.md#cross-screen-setup-conditions).

Use the existing JSON configuration for additional objects, screens, profiles, or advanced assertions. Flows requiring unsupported UI structures, business actions, API checks or verification of resulting state need technical assistance. The automated walkthrough verifies the workflow with fictional accounts. A junior tester unfamiliar with AccessCheck still needs to assess whether the prompts and mapping instructions are understandable without help.
