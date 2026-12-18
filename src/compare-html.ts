import { changeOrder, type Change, type ChangeEntry, type ComparisonReport } from "./compare.js";
import { display, escape, page } from "./html.js";

const meta: Record<Change, { label: string; note: string }> = {
  "new-mismatch": { label: "New mismatch",
    note: "The earlier run did not show this mismatch. The later run did." },
  "persisting-mismatch": { label: "Persisting mismatch",
    note: "Demonstrated in both runs. Nothing has been fixed." },
  "newly-blocked": { label: "Newly blocked check",
    note: "Verified before, but not verified in the later run. This is not a fix. A mismatch marked below was not re-verified." },
  "test-changed": { label: "Test changed",
    note: "The scenario definition differs or could not be verified to match, so the two results cannot be compared. This says nothing about whether the application was fixed or broken." },
  "removed": { label: "Scenario removed",
    note: "Missing from the later report. Nothing was verified, so this is not a fix." },
  "added": { label: "Scenario added",
    note: "Not present in the earlier report. Its result is shown but has nothing to compare with." },
  "fixed": { label: "Previously failing, now verified",
    note: "Same test definition. It was a demonstrated mismatch and now passes with complete evidence." },
  "now-verified": { label: "Previously unverified, now PASS",
    note: "Same test definition. It could not be verified before and now passes." },
  "still-incomplete": { label: "Still incomplete",
    note: "Not verified in either run." },
  "unchanged": { label: "Unchanged", note: "Same test definition and the same result." },
};

const extraStyle = `.runs th,.runs td:nth-child(3){white-space:nowrap}
.summary td:last-child{text-align:right;font-variant-numeric:tabular-nums}
.change.new-mismatch,.change.persisting-mismatch{border-left-color:#b42318}.change.newly-blocked,.change.test-changed{border-left-color:#9a6700}
.change.fixed,.change.now-verified{border-left-color:#1a7f37}
.change{border-left:.5rem solid #bac8d0;padding:0 1rem;margin:1.5rem 0}details>summary{cursor:pointer;font-weight:600}`;

const run = (title: string, r: ComparisonReport["before"]) =>
  `<tr><th scope="row">${title}</th><td><code>${escape(r.runId)}</code></td><td>${escape(r.mode)}</td><td>${display(r.startedAt)}</td>
<td>${r.environment ? display(r.environment.id) + " &middot; " + display(r.environment.target) : "Unavailable"}</td></tr>`;

function table(entries: ChangeEntry[]) {
  return `<table><thead><tr><th>Account</th><th>Scenario</th><th>Earlier</th><th>Later</th><th>Note</th></tr></thead><tbody>${entries.map(e =>
    `<tr><td>${display(e.account)}</td><td>${display(e.title)}<br><small>${display(e.caseId)}</small></td><td>${display(e.before ?? "absent")}</td>
<td>${display(e.after ?? "absent")}</td><td>${e.lostMismatch ? "The earlier mismatch was not re-verified. It is not fixed." : ""}</td></tr>`).join("")}</tbody></table>`;
}

export function renderComparisonHTML(c: ComparisonReport) {
  const attention = c.summary["new-mismatch"] + c.summary["newly-blocked"];
  const sections = changeOrder.filter(change => c.summary[change]).map(change => {
    const entries = c.entries.filter(e => e.change === change);
    const body = `<p>${escape(meta[change].note)}</p>${table(entries)}`;
    return `<section class="change ${change}"><h2>${escape(meta[change].label)} <span class="count">${entries.length}</span></h2>
${change === "unchanged" ? `<details><summary>Show ${entries.length} unchanged scenario${entries.length === 1 ? "" : "s"}</summary>${body}</details>` : body}</section>`;
  }).join("\n");
  return page("AccessCheck comparison", `<h1>AccessCheck comparison</h1>
<p>${attention ? `<strong>${c.summary["new-mismatch"]} new mismatch${c.summary["new-mismatch"] === 1 ? "" : "es"} and ${c.summary["newly-blocked"]} newly blocked check${c.summary["newly-blocked"] === 1 ? "" : "s"}.</strong>` : "<strong>No new mismatch and no newly blocked check.</strong>"}
A scenario counts as fixed only when its test definition is unchanged and the later result is a verified PASS.</p>
${c.warnings.length ? `<p class="warn"><strong>Check before relying on this comparison.</strong></p><ul>${c.warnings.map(w => `<li>${escape(w)}</li>`).join("")}</ul>` : ""}
<table class="runs"><thead><tr><th></th><th>Run</th><th>Mode</th><th>Started</th><th>Environment</th></tr></thead><tbody>${run("Earlier", c.before)}${run("Later", c.after)}</tbody></table>
<h2>Summary</h2>
<table class="summary"><tbody>${changeOrder.map(change => `<tr><td>${escape(meta[change].label)}</td><td>${c.summary[change]}</td></tr>`).join("")}</tbody></table>
${sections}`, extraStyle);
}
