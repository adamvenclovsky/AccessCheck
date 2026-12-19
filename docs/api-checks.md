# API permission checks

API checks verify which accounts can read which data through an application's HTTP API. They use a configured API and test accounts without a browser session or application adapter. For `api-checks.yaml` and live readiness, start with the [unified project workflow](unified-ui-api-milestone.md). This page describes the engine and its direct JSON format.

Example: Alice may read document A. Bob may not read document A, but he may read his own document B.

## Before you start

- The data must already exist in the target application. Version 4 sends only `GET` requests. It never creates, changes or deletes anything.
- Each test account needs a bearer token. Keep tokens out of the project file. The project names an environment variable for each account. AccessCheck reads the variable from the process environment first, then from `credentials.env` next to the project file.
- The application needs an endpoint that returns the signed-in account, such as `/api/me`. AccessCheck calls it before sending any other request for that account.

## Project file

See [examples/api-documents.json](../examples/api-documents.json) for a complete project.

| Field | Meaning |
|---|---|
| `environment.baseURL` | An HTTPS origin, or HTTP on `localhost`, `127.0.0.1` or `[::1]`. Origin only, with no path. |
| `environment.timeoutMs` | Timeout for each request. Default 5000. |
| `identity.path`, `identity.pointer` | The identity endpoint (without parameters, `.` or `..` segments) and the [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901) to the field that identifies the account, such as `/user/email`. |
| `accounts.<name>.tokenEnv` | Name of the variable that holds the account's bearer token. |
| `accounts.<name>.expectedIdentity` | The value the identity field must contain for this token. |
| `requests.<name>` | `{"method": "GET", "path": "/api/documents/{id}"}`. `{id}` is a parameter. Values are URL-encoded, so a value cannot add path segments or a query. A path that would contain a `.` or `..` segment is rejected, because it would reach a different endpoint. |
| `scenarios[]` | One account, one request with parameter values and one expectation. `object` is `own` or `foreign` and is shown in reports. |
| `suite` | The scenario IDs to run, in order. |

Use separate scenarios for an account's own object and for another account's object, even when the account and the request are the same.

### Expectations

```json
{ "access": "allow", "status": [200],
  "json": [{ "pointer": "/id", "equals": "doc-A" }] }
{ "access": "deny", "status": [403, 404] }
```

- `allow` lists the accepted 2xx statuses. Optional `json` expectations compare selected values in the response:
  - `{"pointer": "/id", "equals": "doc-A"}` requires the field to have this value.
  - `{"pointer": "/user/salary", "absent": true}` requires the field to be missing. The object that would hold it (`/user`) must exist; otherwise the check is INCONCLUSIVE, because a misspelled or moved parent proves nothing. A typo in the last token cannot be detected, so pair a leak check with an `equals` check on a sibling field, such as `/user/email`.
  - `{"pointer": "/items", "someMatch": {"pointer": "/id", "equals": "doc-B"}}` requires at least one array item with this value.
  - `{"pointer": "/items", "noneMatch": {"pointer": "/id", "equals": "doc-A"}}` requires that no array item has this value. Use it to check that a list hides other accounts' data.
- `deny` lists the statuses that count as a correct denial. Some APIs answer `404` to hide another account's object, so list every status you accept. `401` is not allowed here, because it means the token was rejected.

## How results are decided

| Response | Result |
|---|---|
| 2xx when `deny` is expected | **FAIL**: the server granted forbidden access (`server authorization`). Exit 1. |
| A listed denial status when `deny` is expected | PASS |
| Any 4xx except `401` when `allow` is expected, including `404` | **FAIL**: the account lost access (`functional regression`). |
| A `json` expectation differs | **FAIL**. `absent` and `noneMatch` failures are data leaks (`server authorization`). |
| 5xx, timeout, unreachable application | INCONCLUSIVE (`environment problem`). A server error never counts as a denial. |
| 401, missing token, wrong identity | INCONCLUSIVE (`invalid credential`). The account's requests are not sent. |
| Redirect, unlisted status, unreadable JSON, missing compared field | INCONCLUSIVE (`unexpected response`). Redirects are not followed. |

A `noneMatch` check is INCONCLUSIVE when the list is empty or no item has the compared field, because the pointer may be wrong or the page may be filtered. Add a `someMatch` check for an object the account should see, so the list cannot be empty in a correct run.

The exit codes are the same as in other modes: 0 for complete success, 1 when at least one finding exists, and 2 for incomplete verification without a finding.

## Run

```powershell
npm.cmd run build
$env:AC_API_ALICE = '<token>'; $env:AC_API_BOB = '<token>'
node dist/cli.js validate examples\api-documents.json
node dist/cli.js plan examples\api-documents.json
node dist/cli.js run examples\api-documents.json results\api.json --html results\api.html
```

`validate`, `plan` and `run` warn about each token variable that is set neither in the environment nor in `credentials.env` next to the project. `plan` then exits 2. The variable names are printed, never their values. `doctor` checks UI observation projects only.

To try it against a fictional local API, run `npm.cmd run demo:api`. To see a deliberate data leak and exit 1, run `npm.cmd run demo:api-leak`.

## What reports contain

Reports mark each case as an API check and show the method, the path template and whether the object is the account's own or another account's. They record statuses, the observed identity value and the compared values only, shortened to 120 characters. They never contain tokens, headers or response bodies. An `absent` failure records only that the field was present, never its value.

`replay` is not available for version 4. The JSON Schema in `schemas/api-checks-v4.json` is generated from the runtime structural schema in `src/api/schema.ts`. `validate` additionally checks references, path parameters, same-origin paths and suite selection.
