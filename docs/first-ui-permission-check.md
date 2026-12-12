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
npm.cmd run ac -- onboard $ProjectDir
```

You can also run `npm.cmd run ac`, choose **Set up or update a project**, and paste the folder path. Paths with spaces and matching quotes work. AccessCheck creates `checks.yaml` in a new project and displays its path. Edit it in any editor. The following example uses the fictional app.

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

Choose **Run now** to use the browser page that is already signed in. AccessCheck writes uniquely named JSON and HTML reports in the project's `results` folder and prints their saved paths. These checks observe UI behavior. Server-side enforcement requires independent evidence.

For later runs, use the same project folder. Use setup again to update mappings.

```powershell
npm.cmd run ac -- run $ProjectDir
$LASTEXITCODE
npm.cmd run ac -- doctor $ProjectDir
```

`validate` checks the YAML offline. `plan` lists which checks need mapping and exits 2 if any do. `doctor` checks live readiness. Run includes every planned case, including blocked and partially mapped cases. It checks available prerequisites again and reports missing mappings. Dependent permission checks stay `NOT_RUN` when their prerequisites are incomplete. Exit 0 means complete success, 1 means a demonstrated mismatch, and 2 means invalid or incomplete execution without a mismatch.

Edit `checks.yaml` to add or change a check, then reopen the folder. Expectation and description edits keep compatible mappings. A changed page, account identity, workspace, item, or control can require mapping again. Removed checks stop running. AccessCheck saves technical bindings in `checks-mappings.json` and leaves your YAML as written.

Manual sign-in requires a terminal and Chromium desktop. Each new invocation needs sign-in again. Use `sign_in: saved` in the application or for an individual account only when the app accepts a saved sign-in in a fresh browser session. Saved sessions are private `session-*.json` files in the same folder. Choose **Refresh a saved sign-in** when one expires. During a manual run, follow the recovery prompt to retry a connection or sign in again when indicated.

Existing JSON projects and onboarding drafts still open in their original workflow. `npm.cmd run onboard -- --rules` opens rule-based entry for JSON projects. See the [UI configuration reference](ui-observation.md) for advanced prerequisites and supported observations.

Use the [local acceptance walkthrough](manual-acceptance.md) to try pass, mismatch, incomplete and recovery outcomes.

## Unattended form sign-in

Choose `manual` for interactive sign-in, `saved` if a saved session works in a new browser context, or `form` for a single-page username and password login. AccessCheck fills the inputs and activates the application's sign-in button once. Both browser form submission and JavaScript-handled sign-in are supported on the configured origin. SSO, MFA, CAPTCHA, multi-step sign-in, and sign-in outside that origin or tab are outside its scope.

In `checks.yaml`, update the existing application and account entries and add a top-level `login`. Keep your existing checks and mappings.

```yaml
application:
  url: https://app.example.test
  sign_in: form
  ignore_https_errors: false
login:
  page: /sign-in
  timeout_ms: 30000
accounts:
  reader:
    identity: Rae Finch
    credentials:
      username_env: AC_READER_USERNAME
      password_env: AC_READER_PASSWORD
```

An account can override the application mode with its own `sign_in`. Each account using form mode needs both variable names. `identity` remains the expected visible signed-in name or ID. The username sent to the form comes from the environment variable.

`login.timeout_ms` is optional and defaults to 30000. Use a whole number from 1 to 120000. It is a limit per stage for opening the page, waiting for the login inputs, filling and activating the button, and waiting for sign-in evidence. Each stage continues as soon as its condition is met. An explicit retry or recheck starts a fresh wait. Permission checks use their existing time limits.

If the overview says form settings are unused, choose **Edit sign-in mode in checks.yaml**. Set `application.sign_in: form` to change the default, or set `sign_in: form` under the affected account. Save the file and choose **Reload checks.yaml**. AccessCheck shows the effective mode before opening Chromium.

Choose **Prepare or reload credentials.env** in setup or **Finish project setup** if an interactive run finds a blocker. Create the private file next to `checks.yaml` using **Create credentials.env with the required variable names**. AccessCheck writes empty entries for the names in YAML. For an existing file, **Append missing variable names to credentials.env** preserves its existing contents. Open the file in your editor and enter values for your test accounts. Keep it out of source control and build artifacts.

```dotenv
AC_READER_USERNAME=
AC_READER_PASSWORD=
```

Quote values that contain spaces or `#` using single or double quotes. Save the file and choose **I have edited credentials.env — reload and check** in the running wizard. Values already set in the process environment take precedence, including empty values. If the process environment supplies every value, you can skip the file. AccessCheck verifies the sign-in separately.

Choose **Continue mapping**. If the sign-in form is unmapped, select the username or email input, password input, and sign-in button. AccessCheck saves the bindings and then asks whether to sign in when credentials are available. You can also save the login field mappings before adding credentials with **Map or replace the sign-in form**. A different login page requires mapping the new form.

After sign-in, use the same picker to map and verify the signed-in name, page readiness, any workspace or object evidence, and the permission control. AccessCheck keeps each account's signed-in browser page for mapping and **Run now**. Use **Review or replace a UI mapping** to update a saved case. To add checks, edit `checks.yaml` and reopen the same folder. Compatible mappings are reused.

You can resume from **Run checks** in the main menu or use `npm.cmd run ac -- run $ProjectDir` in a terminal. Existing cases saved as blocked by a workspace mismatch remain runnable alongside completed cases. Workspace evidence is checked again during the run.

Leave the fields empty while mapping. The picker can select a greyed-out submit button by its text or icon. If you retry the button selection, the confirmed field selections carry over. During sign-in, AccessCheck fills the fields and waits for the button to become actionable. If it stays unavailable, AccessCheck reports a sign-in blocker and skips submission.

```powershell
$ProjectDir = 'C:\private-qa\project'
npm.cmd run ac -- onboard $ProjectDir
npm.cmd run ac -- doctor $ProjectDir --non-interactive
npm.cmd run ac -- run $ProjectDir --non-interactive
$LASTEXITCODE
```

An unattended invocation opens headless Chromium and signs in once in an isolated session for each required form account. AccessCheck verifies the expected identity on the prepared page. Missing credentials identify the required environment variable, and rejected login or wrong identity leaves dependent permission observations incomplete. Other accounts can proceed. For a previously verified form session, an HTTP 401 on a prepared page permits one automatic sign-in and case restart. Other blockers are reported for review.

The login controls disappearing can indicate that it is time to check the prepared page. The signed-in identity must still pass before permission checks proceed. If the login stays on the page and the mapped identity appears, AccessCheck can continue there. A timeout means sign-in evidence did not arrive in time.

When the form mapping is missing, unattended runs skip authentication and dependent permission checks for that account and print the project-specific `npm.cmd run ac -- onboard` command. Reports include the affected cases as incomplete with permission checks marked `NOT_RUN`.

### Recover login page setup

AccessCheck shows the sanitized sign-in address resolved from `application.url` and `login.page`. It waits for the page to begin loading, then checks for a visible password input before opening the picker. Background requests can continue while you map the form.

If setup times out, inspect the application tab Chromium keeps open. Use **Retry opening the configured sign-in page** once, or choose **Recheck the application tab and continue if the login form is visible** if the form has appeared at the configured address. If you corrected the login address or changed the project’s approved HTTPS exception, save `checks.yaml` and choose **I have edited checks.yaml — reload and retry**. You can also return to the main menu or save and exit. Existing mappings remain available.

If you share a failure, copy the bracketed category, **Requested login URL**, **Final observed URL**, **Failed stage**, **Timeout** if shown, and **Authentication** lines. AccessCheck redacts URL query and fragment values. A final address of `about:blank` means the application tab had no login page to inspect at the time of the failure.

In CI, inject the named variables from the pipeline's secret store. A local file is optional. Install dependencies and Playwright Chromium, supply the mapped project privately, and give the runner network access to the configured site. Publish the JSON and HTML from the project's `results` folder in an artifact step that runs even when AccessCheck exits 1 or 2. Use the [advanced direct CLI](../README.md#advanced-commands) when you need explicit report paths or machine-readable readiness output.
