# Reading a report and comparing two runs

## The HTML report

Create it with `--html`. The file works offline. It has no script, no external resource and no network access.

1. **Overview.** Three groups: passed scenarios, demonstrated mismatches and incomplete scenarios. Each entry links to its details. A mismatch found alongside incomplete coverage stays a mismatch.
2. **Account × scenario matrix.** One row per account and one column per control, object and context. Each cell shows the result and which kinds of checks produced it. An empty cell means the account was not planned for that scenario.
3. **Problems.** One card per scenario that failed or is incomplete. It says who tested what, what was expected and what was observed, whether this is a *permission mismatch* or a *setup problem*, and which dependent checks did not run.
4. **Scenario details.** The full check table for every scenario.

### UI, API and state

Each scenario carries badges: *UI checked*, *API checked*, *State checked*, or the same with *not checked*. A scenario that verifies only the UI is marked **UI only — server enforcement not verified**. A UI-only PASS shows what the interface displays. It does not show that the server enforces the permission.

### Mismatch or setup problem?

| Kind | Meaning |
|---|---|
| Permission mismatch | A check ran and its result differs from the expectation. |
| Setup problem | A check could not be evaluated, for example a wrong signed-in identity, an unreachable page or an ambiguous control. Nothing is proven either way. |
| Did not run | A check that depended on a failed prerequisite. It neither passed nor failed. |

## Comparing two runs

```powershell
node dist/cli.js compare results/before.json results/after.json results/compare.json --html results/compare.html
$LASTEXITCODE
```

The command runs locally and reads only the two saved JSON reports. The two reports and the output files must be different files. The output holds scenario ids, titles and statuses. It contains no responses and no tokens.

| Exit | Meaning |
|---|---|
| 0 | Nothing got worse |
| 1 | At least one new mismatch or newly blocked check |
| 2 | The reports cannot be compared or an output could not be written |

### Change categories

Scenarios are matched by their id. A scenario counts as unchanged or fixed only when its test definition is identical in both runs. The definition covers the account, operation, expectations, required checks, object and context, and UI assertions.

| Category | Earlier → later |
|---|---|
| New mismatch | not a demonstrated mismatch → mismatch |
| Persisting mismatch | mismatch → mismatch |
| Previously failing, now verified | mismatch → complete PASS |
| Previously unverified, now PASS | incomplete → complete PASS |
| Newly blocked check | PASS or mismatch → incomplete. A mismatch that could not be re-verified is **not** reported as fixed. |
| Test changed | the scenario definition differs. This never claims that the application was fixed or broken. |
| Scenario added / removed | present in only one report. A removed scenario is **not** reported as fixed. |
| Still incomplete, unchanged | no change |

### Warnings

Reports with a different environment, target, adapter version, project schema version or configuration file can still be compared, but the page shows a warning first. A replay of saved evidence, a run that ended with an error and a pair of reports with no common scenario are called out too. A different report schema version stops the comparison with exit 2.
