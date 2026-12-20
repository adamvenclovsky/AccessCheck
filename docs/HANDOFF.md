# AccessCheck handoff

## Functional scope

AccessCheck is a TypeScript/Node CLI for checking observed UI permissions and HTTP API permissions. UI runs support unattended form sign-in and report what the interface exposes. API runs cover GET checks and synchronous disposable PATCH, CREATE, and DELETE lifecycles with independent state verification and cleanup. Results distinguish complete success (exit 0), a demonstrated mismatch (exit 1), and invalid or incomplete verification without a mismatch (exit 2).

The sample tester workflow uses fictional local Team Docs data. It is separate from [development CI](../.github/workflows/ci.yml), which tests AccessCheck itself. The tester procedure and adaptation guidance are in the [CI quickstart](ci-quickstart.md).

## Verified results

Milestone 2B is at audited commit `f9ae493` (full commit `f9ae493a6c7550c36eba983b299a30d3609c9965`). The independent audit found no blocking defect. It reported 75 focused tests passed; the full suite passed 277 tests on Linux with Node 22.21.1 and alternative Chromium 158, with no retries; eight further real CLI scenarios passed against another local API; and GitHub CI passed on Linux and Windows for that commit.

The cause of earlier Windows timeouts and subprocess errors remains unknown. Those historical failures must not be described as fixed based on the results above.

Stage A added `.github/workflows/team-docs-sample.yml`. Stage B added normal-test failure diagnostics to `.github/workflows/ci.yml`. Stage C added the CI quickstart and linked it from the README.

Local test results on Windows with Node `22.21.x`: build and typecheck passed, and the full suite passed with 275 passed, 0 failed and 2 skipped. The two skipped tests are the SIGINT and SIGTERM interruption cases in `tests/lifecycle.spec.mjs`. An earlier run of the same stage failed two tests: the shell had `NO_COLOR` set, so a Node color warning appeared before the JSON output of one API CLI test, and the Team Docs UI integration test took 28.9 seconds against its 30 second limit. Both passed after clearing `NO_COLOR` and in the clean full run. The UI integration test is still close to its timeout, and the cause of the historical Windows failures remains unknown.

The local Team Docs sample procedure was verified from a fresh folder: validate, plan, doctor and the healthy combined UI/API run returned 0; the `api_leak` permission fault returned 1; removing Bob's API token returned 2 while the UI stayed PASS and the API was INCOMPLETE. PATCH and CREATE/DELETE sample runs returned 0, and the project summary links still resolved after moving the report folders.

Development CI writes diagnostics to `results/ci-diagnostics/`, outside Playwright's output directory. In local Windows Git Bash, the workflow scripts ran real Playwright in separate temporary projects using the installed CLI directly. One passing fixture returned `0` and one intentional failure returned `1`. Playwright removed a sentinel in `test-results/` in both runs. The test log and valid JSON remained in both, and failure collection recorded the worker count. Both workflow YAML files parsed locally, and the diagnostic production and upload paths agreed.

Remote verification on GitHub Actions:
- The sample tester workflow was started manually (`workflow_dispatch`) on commit `83257e4` on `main`. It succeeded in 45 seconds: validate=0, plan=0, doctor=0, combined run=0, PATCH=0, CREATE/DELETE=0. The job summary showed UI PASS and API PASS. The artifact `team-docs-sample-reports` was downloaded and checked: it contained the combined project summary, the UI and API reports and the PATCH and CREATE/DELETE reports, the relative links worked, and no credentials or session files were present.
- Development CI passed on commit `885244e` [on Linux and Windows].

Not yet verified on GitHub Actions: the failure paths of the sample workflow (exit 1 and exit 2 with reports still uploaded), the sample workflow on Windows, and the development CI diagnostics artifact upload. The diagnostics are uploaded only when the normal test step fails, so a green run produces no diagnostic artifact. They need one deliberately failing test run.

## Remaining limitations

- CREATE and DELETE depend on a configured authoritative, complete lookup contract. A YAML file cannot prove that a target API implements that contract correctly.
- Mutation execution is synchronous and does not support pagination or asynchronous job polling.
- The independent reader account can only verify objects visible under its real permissions and the configured endpoint semantics.
- A GitHub-hosted runner cannot reach an arbitrary local/private application unless it is exposed through an approved reachable test environment.
- Real credentials must use GitHub Secrets and must not be made available to untrusted pull-request code.
- The sample is fictional and is not a certification of another application or API.
- On Windows, the development CI excludes two tests from the normal test group: "Team Docs UI checks" (it runs separately in the Team Docs integration job) and "external unavailable target blocks dependent requests" (it is not run on Windows at all). This is a known coverage gap and not a fix for the historical Windows failures.

## Next step

Use the quickstart in practice: prepare the UI/API project locally through onboarding, adapt the sample to the intended application and accounts, and review reports and cleanup behavior. Do not expand features automatically.

Before relying on the pipeline, verify on GitHub Actions: the sample workflow's failure paths (reports uploaded when the result is 1 or 2), the sample workflow on Windows if needed, and the development CI diagnostics from one controlled failing test run. Verification with an independent tester and use on a real application are left for later work.