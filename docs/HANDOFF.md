# AccessCheck handoff

## Functional scope

AccessCheck is a TypeScript/Node CLI for checking observed UI permissions and HTTP API permissions. UI runs support unattended form sign-in and report what the interface exposes. API runs cover GET checks and synchronous disposable PATCH, CREATE, and DELETE lifecycles with independent state verification and cleanup. Results distinguish complete success (exit 0), a demonstrated mismatch (exit 1), and invalid or incomplete verification without a mismatch (exit 2).

The sample tester workflow uses fictional local Team Docs data. It is separate from [development CI](../.github/workflows/ci.yml), which tests AccessCheck itself. The tester procedure and adaptation guidance are in the [CI quickstart](ci-quickstart.md).

## Verified results

Milestone 2B is at audited commit `f9ae493` (full commit `f9ae493a6c7550c36eba983b299a30d3609c9965`). The independent audit found no blocking defect. It reported 75 focused tests passed; the full suite passed 277 tests on Linux with Node 22.21.1 and alternative Chromium 158, with no retries; eight further real CLI scenarios passed against another local API; and GitHub CI passed on Linux and Windows for that commit.

The cause of earlier Windows timeouts and subprocess errors remains unknown. Those historical failures must not be described as fixed based on the results above.

Stage A added `.github/workflows/team-docs-sample.yml`. Stage B added normal-test failure diagnostics to `.github/workflows/ci.yml`. Stage C adds this quickstart and links it from the README. These milestone 3 changes have not yet had a true remote Actions run; local workflow verification is the next stage.

## Remaining limitations

- CREATE and DELETE depend on a configured authoritative, complete lookup contract. A YAML file cannot prove that a target API implements that contract correctly.
- Mutation execution is synchronous and does not support pagination or asynchronous job polling.
- The independent reader account can only verify objects visible under its real permissions and the configured endpoint semantics.
- A GitHub-hosted runner cannot reach an arbitrary local/private application unless it is exposed through an approved reachable test environment.
- Real credentials must use GitHub Secrets and must not be made available to untrusted pull-request code.
- The sample is fictional and is not a certification of another application or API.

## Next step

Use the quickstart in practice: prepare the UI/API project locally through onboarding, adapt the sample to the intended application and accounts, and review reports and cleanup behavior. Do not expand features automatically. After the workflow changes are pushed, verify the sample tester workflow and development CI on GitHub Actions, including a normal PASS and retained diagnostics for any intentionally induced development-test failure. Confirm uploaded report links after downloading the artifact.
