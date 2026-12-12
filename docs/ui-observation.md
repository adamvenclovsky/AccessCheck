# Observe permissions in a web UI

A version 3 project describes a browser identity, a page or prepared item, and the UI behavior required of a profile. AccessCheck navigates to the configured URL, establishes the prerequisites, then reads controls. A tooltip check can hover. The runner never clicks the tested control, submits a form or manages fixture data in this mode.

Use the [interactive walkthrough](first-ui-permission-check.md) for a first UI check. From PowerShell, run `npm.cmd run ac -- doctor FOLDER` to check a YAML project's live readiness. Use the direct `node dist/cli.js doctor PROJECT --json` command after building when a script needs clean JSON on stdout. Both can take `--non-interactive`. The rest of this guide covers direct JSON configuration and the version 3 reference.

For beginner projects, [write YAML intent and map the UI](first-ui-permission-check.md). The [intent schema](../schemas/checks-v1.json) describes the version 1 YAML format. AccessCheck derives a version 3 observation plan from current YAML and separate generated bindings. Advanced ordered prerequisites and custom locator rules are configured in version 3 JSON.

A YAML check expands into one case per account and target. `plan` lists the full set and mapping status before login. Use an `accounts` array for every check, including a single account. Replace the former `account: reader` with `accounts: [reader]`. The case ID derives from the check and account labels, plus the target ID when present. Compatible prior mappings carry over after correcting the syntax or expanding a check. Reordering entries preserves case identities. Workspace references resolve to the visible expected workspace name before mapping and execution. Named workspace checks establish observed UI context and do not establish workspace isolation.

YAML execution includes partially mapped cases. It rechecks available prerequisites using the current page. An onboarding workspace block retains the locator and the YAML expectation. The run reads fresh evidence and reports a differing value as incomplete coverage, with dependent permission checks `NOT_RUN`. When the workspace matches but the control mapping is still absent, the report identifies the missing mapping.

A missing form mapping blocks authentication and dependent permission checks for that account before Chromium opens for it. Interactive YAML runs can use the existing picker directly and resume the selected run. Unattended runs report `login_mapping_missing` and continue with independent runnable cases.

Interactive login setup keeps the application tab available during navigation recovery. Its diagnostics distinguish navigation, login-page readiness, and preview failures before authentication. See [login setup recovery](first-ui-permission-check.md#recover-login-page-setup).

Set `application.ignore_https_errors` to `true` only for an approved test site with an untrusted certificate. The default is `false`. Onboarding can reload the edited YAML after a certificate rejection. When the setting changes, AccessCheck starts a new Chromium window for an account as it next needs to sign in with those settings. Doctor and run apply the same project setting.

New visual readiness mappings retain short visible marker text when available. They verify that text alongside the locator. Pages with missing, ambiguous or changed readiness evidence leave dependent permission observations incomplete. Choose a marker specific to the loaded page and separate from the permission control.

Enabled and disabled comparisons use one observation after prerequisites pass. They do not poll for the expected control state. Choose readiness evidence that reflects permission initialization if the UI initially renders provisional controls. For local troubleshooting, set `ACCESSCHECK_UI_TRACE=1` to add timing, match counts and control-state flags to JSON. See [the trace walkthrough](manual-acceptance.md#trace-enabled-and-disabled-readings).

Reports count executable cases. A case with a permission mismatch is failed even when its coverage is incomplete. Incomplete coverage is counted separately and can overlap failed cases. Identity, workspace, readiness and other prerequisite assertions stay in the evidence table. They do not add to the case count.

## Try two fictional screens on Windows

Use Node 22.21 or later in the 22.x series. In the first PowerShell terminal, from the repository root:

```powershell
npm.cmd ci
npx.cmd playwright install chromium
npm.cmd run build
node scripts/observation-demo.mjs
```

The example binds to loopback port 4175. Each start generates fresh synthetic editor and viewer sessions under `results/observation-sessions/`. Keep that terminal open. From a second terminal at the same repository root:

```powershell
node dist/cli.js validate examples/observe-documents.json
node dist/cli.js plan examples/observe-documents.json
node dist/cli.js run examples/observe-documents.json results/observe-documents.json --html results/observe-documents.html
$LASTEXITCODE
node dist/cli.js run examples/observe-board.json results/observe-board.json --html results/observe-board.html
$LASTEXITCODE
```

Open either HTML file to compare prerequisites and permission observations. Both projects use the same adapter. The board substitutes an account navigation region, card identity, detail route and Close card control for the document layout. Press Ctrl+C in the first terminal to stop the server. Versions 1 and 2, the managed demo and the standalone demo retain their existing commands.

## Prepare a project for another application

1. Copy `examples/observation-starter.json` into a private directory outside the public checkout. Keep private projects, sessions, exports, screenshots and reports there. Pass the private JSON path explicitly to the CLI. Paths for session files resolve relative to the project file. Report paths resolve against the calling directory.
2. Set an HTTPS origin in `environment.baseURL`. HTTP is supported for loopback development. Set `timeoutMs` for UI expectations (100 to 30000 ms, default 3000). Initial document navigation has a separate 15-second deadline. Certificate verification is enabled by default. For a test environment that intentionally uses an untrusted HTTPS certificate, set `"ignoreHTTPSErrors": true` inside that private project's `environment` object. Playwright applies this exception to requests in each browser context for that run, including subresources. Other projects keep their own settings.
3. For each profile provide the expected signed-in user identifier. Set `"authMode": "manual"` for interactive sign-in on each invocation. Manual profiles need no session file and require an interactive PowerShell terminal and desktop Chromium. For unattended checks use `"authMode": "saved"` (the default) and provide a local Playwright storageState file. From the repository root, an example session capture is `npx.cmd playwright open --save-storage=C:\private-qa\editor.json https://fictional.example/login`. Complete login and close the window while still signed in. Repeat in a fresh window for the second account. Use the actual URL and file paths for your private environment. A session must remain valid in a fresh browser context; refresh it separately when it expires. The public demo generates its own sessions. Session capture is a separate command: for an intentionally untrusted staging certificate, add `--ignore-https-errors` to that capture command as well.
4. Name screen containers, then define elements inside them. Use a user-specific signal inside the account header for `identity`, a loaded-screen marker for `ready`, and an object identifier inside the detail region for `object`. A role badge shared by several users cannot establish account identity. If the scenario depends on a workspace, name its actual UI element as `context`. If both active workspace and object workspace matter, add the object's workspace as a separate precondition.
5. For each fixture enter its final same-origin path (including any query), exact object text and expected context text. Add visible text preconditions for facts such as document stage. Prepare the object ahead of the run. The fixture ID is only a reference. Use a readiness marker that appears when permission-dependent controls have finished loading.
6. Each scenario is a permission rule with its own stable ID, profile, fixture, operation label, explicit `observe` mode and assertions. Select scenario IDs in `suite`. Two scenarios can use the same profile and operation for different objects or workspaces. Re-run offline validation and planning after edits. Validation checks declarations and references; the live run checks their correspondence with the UI.

An item fixture uses `objectText` and a screen with an `object` element, as in existing projects. For a page fixture, set `"scope":"page"` and omit both fields. The page still needs identity and readiness elements. Optional workspace evidence works for either fixture. Ordered prerequisite visits remain available for item fixtures.

A private invocation can use `node dist/cli.js run C:\private-qa\project.json C:\private-qa\reports\run.json --html C:\private-qa\reports\run.html`. Use distinct output filenames to retain previous runs.

For YAML form sign-in, see the [one-time mapping and unattended commands](first-ui-permission-check.md#unattended-form-sign-in). In direct version 3 JSON, use `"authMode": "form"` and give the profile a `form` object with a same-origin `page`, `credentials` with `username_env` and `password_env`, and `bindings` with `username`, `password`, and `submit` locators. Optional `form.timeoutMs` sets the login stage limit. It defaults to 30000 and accepts integers from 1 to 120000. Process environment values take precedence over `credentials.env` beside the project file. Form profiles fill the inputs and activate the configured sign-in button in an isolated browser context. Native and JavaScript submissions on the configured origin are supported. Permission controls remain read-only observations.

## Cross-screen setup conditions

Start with one working permission scenario. The optional version 3 `scenarios[].steps` array adds up to eight read-only visits in declaration order. Existing projects without steps use the same execution semantics as before. The [workspace and document example](../examples/observe-multiscreen.json) can run against the same local server:

```powershell
node dist/cli.js validate examples/observe-multiscreen.json
node dist/cli.js plan examples/observe-multiscreen.json
node dist/cli.js run examples/observe-multiscreen.json results/multiscreen.json --html results/multiscreen.html
```

For example, the following entry belongs inside a scenario's `steps` array:

```json
{
  "id": "workspace-idle",
  "purpose": "Confirm the workspace has no active jobs",
  "screen": "workspace-summary",
  "path": "/workspace/overview",
  "profile": "editor",
  "binding": "fixtureContext",
  "assertions": [
    {"element": "jobs", "check": "text", "equals": "0"}
  ]
}
```

- A step references a named screen and an explicit same-origin destination. Its expected workspace comes from the scenario fixture's `contextText`. The step verifies the signed-in user, loaded screen and visible workspace. A `fixtureObject` binding additionally requires the screen's visible object identifier to match the fixture's `objectText`. A `fixtureContext` screen may omit the object locator.
- Map the active workspace and the prepared object's identifier on the permission screen. When all steps are object-specific, verifying the same object and active context on both screens is sufficient. Include `objectContext` when ownership is part of the requirement. Applying a workspace-wide summary to an object (`fixtureContext`) also requires its owning workspace. A workspace switcher establishes active context only. Cross-workspace isolation is a separate permission scenario.
- Omit `profile` to use the scenario profile, or specify an account that can see the complete summary. Saved-mode visits open a fresh context. Manual visits reuse the chosen account?s live tab. After the steps, the permission profile independently verifies its own identity and target bindings. Each scenario repeats its own steps.
- Bind a short visible fact to an explicit expected text value. Choose a loaded marker, confirm which records the summary includes and check relevant filter indicators as additional text conditions. A blank table, a restricted viewer's empty list, or a zero unrelated to the relevant field does not establish that the workspace has no active jobs.
- A missing or contradictory setup observation yields incomplete coverage and blocks the dependent permission checks. Another scenario can still run. Once the prerequisites hold, a demonstrated permission mismatch takes precedence over incomplete cases.
- Each step row includes the step, profile, screen, expected scope, observation time and outcome. Step text comparisons record up to 200 characters of the scoped observed value, including on mismatch. Use short nonsecret fields; never bind credentials or page-wide text. Reports for private targets belong outside the public repository.
- Observations are sequential and do not form an atomic snapshot. Data, filters or another user's actions may change between screens. Tests requiring a transactional snapshot, navigation by executing a business operation, or privileged backend truth need a custom adapter.

## Locators and observations

The supported locator forms are `{"by":"testId","testId":"account"}`, `{"by":"label","label":"Title"}` and `{"by":"role","role":"button","name":"Archive"}`. Roles come from the enumerated schema vocabulary. Role names and labels match exactly. Every element names a container with `within`; the container must be unique and visible. A control matching more than once cannot yield a verdict. Prefer a test ID when checking a hidden control whose accessible name changes when hidden.

The visual wizard can also save a `markup` rule. It specifies an HTML tag and can constrain an allowed attribute, the element's text or a visible descendant's exact text. For example, `{"by":"markup","tag":"tr","contains":"D-7"}` can identify a row containing D-7. The runner resolves this rule in the same scope as other locators and requires a unique match.

Prefer an independently located account field whose visible text identifies the user. If it has no stable identifier, an element can use `{"by":"exactText","text":{"from":"expectedIdentity"}}` inside the configured account container. A literal such as `{"by":"exactText","text":"Field notes"}` works for other scoped elements. Text locators are unavailable on containers. Playwright matches exact, case-sensitive text and filters to visible elements; the reader also checks rendered inner text. Locator comparison trims whitespace and collapses runs of whitespace (including newlines) to a single space. The separate text expectation retains its usual trimmed inner-text equality. Hidden duplicates do not count; two visible matches are ambiguous. A missing identity match leaves permission checks unexecuted. Use structural locators for checks that distinguish hidden from absent.

| Check | Evidence after prerequisites pass |
|---|---|
| visible | Exactly one matched element is visible according to Playwright. |
| hidden | Exactly one matched element exists and is hidden. |
| absent | The verified container exists and has zero matching elements. |
| notVisible | The verified container has zero matching elements or one hidden match. Multiple matches are still ambiguous. |
| enabled / disabled | A unique visible native control or supported ARIA control has the expected Playwright enabled state. Native disabled attributes, disabled fieldsets and applicable ARIA disabled semantics are supported. Visual styling alone has no effect. |
| text | Trimmed visible inner text equals the supplied string, case sensitively. |
| value | Current input value equals the supplied string without trimming. Supports select, textarea and text, number, search, email, URL and telephone inputs. |
| tooltip | Hover the visible trigger, then compare the trimmed visible text at the explicit tooltip locator. Supply application markup locators for both trigger and tooltip. |

The JSON Schema in `schemas/ui-observation-v3.json` is generated from the runtime structural schema. The CLI additionally checks cross-references, unique IDs, same-origin paths, paired context, contradictory expectations and suite selection. Use `validate` as the authoritative check. The runtime schema is in `src/ui-project.ts`.

## Reading results and understanding limits

A verified discrepancy produces FAIL. An unavailable session, redirect, unsuccessful HTTP response, missing or ambiguous scope, unreadable observation, or unverified prerequisite produces incomplete coverage. After readiness, a definite missing control can contradict a positive requirement. The runner rechecks prerequisites before accepting each permission verdict. Session state, raw pages and screenshots are excluded from reports. Expected strings are reportable data; point locators at reviewed, nonsecret UI signals. For target text and input comparisons the report records whether the value matched without copying a differing value.

Exit 0 means complete success in the declared scope, 1 means a demonstrated mismatch (including mixed incomplete cases), and 2 means invalid or incomplete execution without a demonstrated mismatch. UI-only reports mark server authorization and resulting application state outside scope.

Version 3 supports a final detail URL per prepared object and optional read-only prerequisite URLs. Accounts use isolated contexts and flat same-document observations. Onboarding, doctor and run check the prepared address after navigation and around each observation. During initial navigation a fragment-only change gets up to 400 ms to return to the exact target. A persistent change blocks evaluation. Onboarding can retain an explicitly inspected, simple exact fragment in the fixture path. Origin, path, query and all screen prerequisites still apply. Saved mode captures Playwright storageState after sign-in. Manual mode keeps the authenticated page in memory until the invocation ends. The JSON observation records interruption timestamps, profiles, causes and restart decisions. Login protocol automation, iframe traversal, custom scripts, arbitrary CSS, operation execution, asynchronous job management, general API mapping and offline replay of v3 results are outside this scope. Complex workflows can use a separate adapter. Versions 1 and 2 normalize to execute mode and retain their original browser/API identity requirements and actions on enabled controls.

