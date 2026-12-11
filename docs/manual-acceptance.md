# Local manual acceptance

Use the fictional Reading Room app and the two checks in [checks-acceptance.yaml](../examples/checks-acceptance.yaml). The editor and reader visit the same prepared page. The project keeps sessions and mappings in the private folder.

## Start and map

From the repository root in PowerShell, run the following. After starting the app, leave this terminal open.

```powershell
npm.cmd ci
npx.cmd playwright install chromium
$ProjectDir = Join-Path $env:LOCALAPPDATA ('AccessCheck\Acceptance-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $ProjectDir
Copy-Item .\examples\checks-acceptance.yaml (Join-Path $ProjectDir 'checks.yaml')
Set-Content (Join-Path $ProjectDir 'demo-state.txt') 'normal'
$ProjectDir
node scripts/observation-demo.mjs --acceptance (Join-Path $ProjectDir 'demo-state.txt')
```

Open a second PowerShell terminal in the checkout. Assign the printed path to `$ProjectDir`, then run:

```powershell
$ProjectDir = 'C:\Users\you\AppData\Local\AccessCheck\Acceptance-20260101-120000'
$Checks = Join-Path $ProjectDir 'checks.yaml'
$State = Join-Path $ProjectDir 'demo-state.txt'
npm.cmd run onboard
```

Enter that folder, validate and choose **Continue mapping**. For the editor sign in as **Morgan Vale**. For the reader sign in as **Rae Finch**. Map the signed-in name, **Document library** heading, **Field notes** workspace, and **Create document** button. The editor sees an enabled button and the reader sees a disabled button. Toggle **Help** in the picker for selection instructions. Confirm in the preview. To try resuming, choose **Save and exit** in a preview, then reopen the same folder and continue mapping. After both cases are mapped, choose **Run now**.

## Four report outcomes

For each row, set the state using `Set-Content $State 'normal'` with the actual state name, edit only the expectations shown, and run the standalone command below. Sign in as each prompted account and confirm in the terminal. If a readiness or workspace problem opens a recovery menu, choose **Save progress and exit** to produce the incomplete report.

| State | Editor expects | Reader expects | Result | Exit |
|---|---|---|---|---|
| `normal` | `visible-enabled` | `visible-disabled` | Two passed | 0 |
| `normal` | `visible-disabled` | `visible-disabled` | One failed, one passed | 1 |
| `loading` | `visible-enabled` | `not-visible` | One passed, one incomplete | 2 |
| `loading` | `visible-disabled` | `not-visible` | One failed, one incomplete | 1 |

```powershell
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
node dist/cli.js run $Checks (Join-Path $ProjectDir "run-$Stamp.json") --html (Join-Path $ProjectDir "run-$Stamp.html")
$LASTEXITCODE
```

The loading state keeps the account and workspace shell visible, replaces **Document library** with **Loading**, and removes the reader control. The reader permission row must be `NOT_RUN`. In the mixed run, the editor mismatch remains a failure.

## Inspect other conditions with the same checks

Use the same commands and update only the contents of `demo-state.txt`. These states affect the reader on the prepared acceptance page.

| State or action | What to check |
|---|---|
| `hidden` or `absent` | Expect `not-visible` for the reader. Both should pass. To exercise alternate-account mapping, open onboarding with the absent state, choose **Continue mapping** and the reader case, then use the editor account when asked who can see the control. |
| `wrong-account` or `wrong-workspace` | The account or workspace prerequisite blocks the reader check. |
| `duplicate` | Two copies of the mapped control make the reader observation inconclusive. |
| `stale` | The demo replaces the old control with **New entry**. With the original `visible-disabled` expectation, Doctor diagnoses an unresolved mapping and Run reports that the expected control is missing. Restore normal state to recover the original element. |
| Sign out | During a standalone run, sign in in Chromium. Before confirming in the terminal, navigate the account tab to `http://127.0.0.1:4175/demo/sign-out`. Confirm in the terminal, choose **Sign in again**, and sign in as the same account. |
| Close the browser tab | Close it before confirming sign-in. Confirm in the terminal, then use **Reopen Chromium and sign in**. |
| Interrupt connectivity | While waiting for sign-in confirmation, stop the demo with Ctrl+C. Confirm in the terminal to exercise connection recovery. Restart the same command and choose Retry. Restarting invalidates earlier demo sign-ins, so sign in again if required. |

The browser preview never clicks application controls. Check the demo counter after selection and observation:

```powershell
Invoke-RestMethod http://127.0.0.1:4175/demo/evidence
```

The counter should show `businessActions: 0`. Demo sign-ins and sign-outs are outside this counter.

## Reset and try HTTPS

Set the state file to `normal` and restore the original YAML expectations from the example. This keeps compatible mappings. Restart the app to reset its action count and invalidate its disposable sign-ins. For a completely fresh mapping exercise, choose a new private folder and copy the example again.

To exercise certificate recovery, use a fresh private folder with the same example and change its application URL to `https://127.0.0.1:4176`. Start `node scripts/observation-demo.mjs --acceptance-https $State` in the server terminal. The test certificate is self-signed. Run onboarding, then set the active `ignore_https_errors` value to `true` and choose **I have edited checks.yaml. Validate and retry**. This option applies to the demo project. Your system trust settings stay as they are.

## Four-case workspace acceptance

For this scenario, copy [checks-workspace-acceptance.yaml](../examples/checks-workspace-acceptance.yaml) into a private folder as `checks.yaml`. Use the same fictional app with the state set to `normal`. The fourth case expects **Archive team** while the application opens **Field notes**. Keep the intentional mismatch.

Map the first three cases normally. For the fourth, select the visible **Field notes** workspace and choose **Keep the expectation and continue with this case blocked**. Run the plan. Expect two passes, one failure, one incomplete case, incomplete coverage, and exit code 1. The workspace row should show both values. The control row should be `NOT_RUN`.

To exercise the application correction separately, choose **Return to application to correct the workspace** on the mismatch menu. Write `workspace-corrected` to the state file and refresh the application tab, then choose **Recheck workspace**. To exercise YAML reload separately, set the state to `normal`, change only the fourth case's workspace to **Field notes**, and choose **I have edited the YAML — reload and validate**. Restore the original YAML and the `normal` state to repeat the intentional mismatch.

### Trace enabled and disabled readings

If two cases with the same control report different states, keep the same YAML and mappings. Before repeating the run, enable the optional local JSON trace in PowerShell:

```powershell
$env:ACCESSCHECK_UI_TRACE = '1'
npm.cmd run onboard
Remove-Item Env:ACCESSCHECK_UI_TRACE
```

Open the same private folder, validate and choose **Run now**. For the fictional four-case run use state `normal`. In the JSON report compare the reader cases' readiness and permission rows. The trace records sample times, locator and container match counts, and the control's Playwright enabled state with nearby HTML, ARIA and pointer-event flags. It adds no credentials or page dumps. Keep the report private.

Enabled and disabled checks take one reading after readiness and other prerequisites pass. A readiness marker that appears before permissions initialize can expose a provisional state. When the application exposes a marker that appears after initialization, map that marker instead of a persistent shell element.
