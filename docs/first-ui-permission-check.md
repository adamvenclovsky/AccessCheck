# First UI permission check

Write the intended permission in YAML, show AccessCheck where to find the UI evidence, then run the check. Start with one test account and a page that opens directly.

## 1. Write intent

From the repository root in PowerShell, install the dependencies and start the fictional Reading Room app.

```powershell
npm.cmd ci
npx.cmd playwright install chromium
node scripts/observation-demo.mjs
```

Leave that terminal open. From a second PowerShell terminal at the repository root, run:

```powershell
$ProjectDir = Join-Path $env:LOCALAPPDATA 'AccessCheck\Reading Room'
$ProjectDir
npm.cmd run onboard
```

Paste the value printed by `$ProjectDir` at the private folder prompt. Quoted paths work. AccessCheck creates `checks.yaml` in that folder and displays the full path. Edit it in any editor. For the fictional app, use this example:

```yaml
version: 1
name: Reading Room permissions
application:
  url: http://127.0.0.1:4175       # The site origin from the address bar.
  sign_in: manual                  # Optional. Defaults to manual.
  ignore_https_errors: false      # Keep certificate validation enabled.
accounts:
  reader:                          # Your label, independent of application roles.
    identity: Rae Finch            # The signed-in name displayed by the app.
checks:
  - id: reader-cannot-create       # A unique, stable check ID.
    description: Readers cannot create documents
    accounts: [reader]             # One or more labels listed under accounts.
    page: /picker?disabled-control=native
    workspace: null                # Explicitly no workspace requirement.
    control: Create document       # A human description of the control.
    expect: visible-disabled       # The permission expected by the tester.
```

Choose **I have filled in the file — validate and continue**. If validation fails, edit the file and choose Validate again. **Save and exit** lets you resume later with the same folder and file.

| Expectation | Meaning |
|---|---|
| `visible-enabled` | The mapped control is visible and enabled. |
| `visible-disabled` | The mapped control is visible and disabled. |
| `not-visible` | The mapped control is hidden or absent after identity, readiness and all configured prerequisites pass. |

Use the visible workspace name when the check requires one. For an item check, add `item: D-7` or the displayed identifier for the selected item. Keep required query parameters in `page`. Treat passwords and session files as private.

The starter explicitly sets `application.ignore_https_errors: false`. Certificate validation also stays enabled if the option is omitted. If Chromium rejects an HTTPS certificate, ask whether your team approves using that test site with an untrusted certificate. For an approved site, set the active value to `true`. A line beginning with `#` is a comment. Save the file and choose **I have edited checks.yaml. Validate and retry**. AccessCheck validates your edits before trying again. An affected account needs a new Chromium sign-in window when its browser settings change. Compatible mappings stay in the private folder.

Use an `accounts` array even for one account. In existing YAML, replace `account: reader` with `accounts: [reader]`. Compatible saved mappings carry over. To apply the same expectation to two accounts, write `accounts: [reader, operator]` and define both labels above. To check several pages, replace the check's `page` and `control` with a `targets` list. Give each target an ID, page path and control description appropriate to that page. Targets are independent page observations. Use separate checks when expectations differ. See the [grouped example](../examples/checks-grouped.yaml).

Define reusable workspace names under `workspaces` and select one with `workspace_ref`, or specify `workspace` inline. Use `workspace: null` for a check with no workspace requirement. Account labels and workspace references describe the test. They do not assign permissions or membership. If the configured workspace is inaccessible or the visible workspace differs, AccessCheck blocks control evaluation. Testing that an entire workspace is inaccessible requires separate evidence.

## 2. Map the UI

Choose **Continue mapping**. Sign in as **Rae Finch** in Chromium and confirm **I have signed in** in the terminal. The preview opens directly for each missing binding. Select **Rae Finch** in the signed-in account area, **Document library** as the loaded marker, and the disabled **Create document** control. A configured workspace or item also needs its visible label selected. Choose a heading specific to the page content. Avoid the sidebar, an application-wide header, and the permission control itself.

The picker opens a separate preview tab. Click the preview to highlight evidence, then choose **Confirm selection**. Use **Help** for an example, **Return to application** to reveal an element manually, or **Save and exit** to keep earlier selections. Escape cancels the current selection. Confirmed mappings save as you go, and the wizard moves to the next unresolved case. The preview does not activate the application control. Scroll the application tab before opening selection mode when the element is off screen. Enter `?` for help or `cancel` to preserve progress and exit. Use `back` to leave a selection step.

If the tested account cannot see the control, choose a configured account that can. That account supplies the mapping. The expectation still applies to the account specified in the check. If no such account is configured, add one under `accounts` and resume. The target must open directly with the mapped evidence available. AccessCheck cannot replay menus, intermediate navigation, or business actions to prepare the page.

If the preview is blank or the page changes during selection, wait for the application content and choose **Refresh preview from the application**. The picker disables selection until the new image is ready. To reveal an element or check the page address, choose **Return to application**, then choose **Reopen selection** in the terminal. Keep the signed-in application tab open. Closing the preview keeps completed mappings. Closing the application tab in manual mode prompts you to reopen it and sign in again.

If a selected workspace shows a different value from the YAML expectation, AccessCheck saves the locator and shows both values. Choose **I have edited the YAML — reload and validate** to review your edits, or **Return to application to correct the workspace** and then **Recheck workspace**. Choose **Keep the expectation and continue with this case blocked** if the difference is intentional or unresolved. Other cases can still be mapped and run.

## 3. Run and resume

Choose **Run now** to use the browser page that is already signed in. AccessCheck writes JSON and HTML reports in your private folder. These checks observe UI behavior. Server-side enforcement requires independent evidence.

On a later invocation, use the same folder with `npm.cmd run onboard`, or run directly in PowerShell:

```powershell
$Intent = Join-Path $ProjectDir 'checks.yaml'
node dist/cli.js validate $Intent
node dist/cli.js plan $Intent
node dist/cli.js run $Intent (Join-Path $ProjectDir 'run.json') --html (Join-Path $ProjectDir 'run.html')
$LASTEXITCODE
```

`validate` checks the YAML offline. `plan` lists which checks need mapping and exits 2 if any do. `doctor` checks live readiness. Run includes every planned case, including blocked and partially mapped cases. It checks available prerequisites again and reports missing mappings. Dependent permission checks stay `NOT_RUN` when their prerequisites are incomplete. Exit 0 means complete success, 1 means a demonstrated mismatch, and 2 means invalid or incomplete execution without a mismatch.

Edit `checks.yaml` to add or change a check, then reopen the folder. Expectation and description edits keep compatible mappings. A changed page, account identity, workspace, item, or control can require mapping again. Removed checks stop running. AccessCheck saves technical bindings in `checks-mappings.json` and leaves your YAML as written.

Manual sign-in requires a terminal and Chromium desktop. Each new invocation needs sign-in again. Use `sign_in: saved` in the application or for an individual account only when the app accepts a saved sign-in in a fresh browser session. Saved sessions are private `session-*.json` files in the same folder. Choose **Refresh a saved sign-in** when one expires. During a manual run, follow the recovery prompt to retry a connection or sign in again when indicated.

Existing JSON projects and onboarding drafts still open in their original workflow. `npm.cmd run onboard -- --rules` opens rule-based entry for JSON projects. See the [UI configuration reference](ui-observation.md) for advanced prerequisites and supported observations.

Use the [local acceptance walkthrough](manual-acceptance.md) to try pass, mismatch, incomplete and recovery outcomes.
