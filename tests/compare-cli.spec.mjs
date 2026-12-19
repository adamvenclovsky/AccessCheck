import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const read = path => JSON.parse(readFileSync(path, "utf8"));
const node = (...args) => spawnSync(process.execPath, ["dist/cli.js", ...args], { encoding: "utf8", timeout: 25000 });

/** A real report produced by the real CLI from saved evidence, so no browser or server is needed. */
function makeReport(info, name, evidence, status) {
  const evidencePath = info.outputPath(name + "-evidence.json");
  const report = info.outputPath(name + ".json");
  writeFileSync(evidencePath, JSON.stringify(evidence));
  const replay = node("replay", "examples/project.json", evidencePath, report);
  const diagnostic = [replay.error?.message, replay.signal, replay.stdout, replay.stderr].filter(Boolean).join("\n");
  expect(replay.status, diagnostic).toBe(status);
  expect(existsSync(report), diagnostic).toBe(true);
  return report;
}
const reports = info => {
  const blocked = read("examples/correct.json");
  blocked.observations[0].apiSubject = "editor"; // wrong API identity: the case cannot be verified
  return {
    correct: makeReport(info, "correct", read("examples/correct.json"), 0),
    mismatch: makeReport(info, "mismatch", read("examples/unauthorized-update.json"), 1),
    blocked: makeReport(info, "blocked", blocked, 2),
  };
};
function compare(info, before, after, extra = []) {
  const out = info.outputPath("comparison.json");
  const html = info.outputPath("comparison.html");
  const r = node("compare", before, after, out, "--html", html, ...extra);
  return { r, text: r.stdout + r.stderr, json: existsSync(out) ? read(out) : undefined,
    html: existsSync(html) ? readFileSync(html, "utf8") : undefined };
}
// The test reports are replays, so that one warning is expected. Anything else would be a surprise.
const surprises = c => c.json.warnings.filter(w => !w.includes("replay of saved evidence"));
const entry = (c, change) => c.json.entries.find(e => e.change === change);

test("a new mismatch exits 1 and is shown first in the HTML", async ({}, info) => {
  const p = reports(info);
  const c = compare(info, p.correct, p.mismatch);
  expect(c.r.status, c.text).toBe(1);
  expect(c.json.summary["new-mismatch"]).toBe(1);
  expect(c.html).toContain("New mismatch");
  expect(c.html).toContain("1 new mismatch and 0 newly blocked checks.");
  expect(surprises(c)).toEqual([]);
});

test("a verified fix exits 0 and is reported as fixed", async ({}, info) => {
  const p = reports(info);
  const c = compare(info, p.mismatch, p.correct);
  expect(c.r.status, c.text).toBe(0);
  expect(c.json.summary.fixed).toBe(1);
  expect(c.html).toContain("Previously failing, now verified");
});

test("a mismatch that could not be verified this time is not reported as fixed", async ({}, info) => {
  const p = reports(info);
  const c = compare(info, p.mismatch, p.blocked);
  expect(c.r.status, c.text).toBe(1);
  expect(c.json.summary.fixed).toBe(0);
  expect(entry(c, "newly-blocked")).toMatchObject({ before: "FAIL", after: "INCOMPLETE", lostMismatch: true });
  expect(c.html).toContain("not re-verified");
});

test("a removed scenario is not reported as fixed", async ({}, info) => {
  const p = reports(info);
  const later = read(p.mismatch);
  later.cases = later.cases.filter(x => x.rule.subject !== "readonly"); // drop the failing scenario
  const trimmed = info.outputPath("trimmed.json");
  writeFileSync(trimmed, JSON.stringify(later));
  const c = compare(info, p.mismatch, trimmed);
  expect(c.r.status, c.text).toBe(0);
  expect(c.json.summary).toMatchObject({ removed: 1, fixed: 0 });
});

test("a changed expectation is a test change, not a fix", async ({}, info) => {
  const p = reports(info);
  const later = read(p.correct);
  later.cases[0].rule.expect.api = later.cases[0].rule.expect.api === "deny" ? "allow" : "deny";
  const changed = info.outputPath("changed.json");
  writeFileSync(changed, JSON.stringify(later));
  const c = compare(info, p.mismatch, changed);
  expect(c.json.summary["test-changed"]).toBeGreaterThanOrEqual(1);
  expect(c.json.summary.fixed).toBe(0);
  expect(c.html).toContain("says nothing about whether the application was fixed");
});

test("identical reports exit 0 without extra warnings and different configurations only warn", async ({}, info) => {
  const p = reports(info);
  const copy = info.outputPath("copy.json");
  const other = read(p.correct);
  writeFileSync(copy, JSON.stringify(other));
  const equal = compare(info, p.correct, copy);
  expect(equal.r.status, equal.text).toBe(0);
  expect(surprises(equal)).toEqual([]);
  other.rulesHash = "different";
  other.environment = { id: "staging", target: "external-demo" };
  writeFileSync(copy, JSON.stringify(other));
  const warned = compare(info, p.correct, copy);
  expect(warned.r.status, warned.text).toBe(0);
  expect(warned.json.warnings.join(" ")).toContain("configuration file differs");
  expect(warned.html).toContain("Check before relying on this comparison");
});

test("unusable input exits 2 and writes nothing", async ({}, info) => {
  const p = reports(info);
  const garbage = info.outputPath("garbage.json");
  writeFileSync(garbage, "{nope");
  const future = read(p.correct);
  future.schemaVersion = 2;
  const futurePath = info.outputPath("future.json");
  writeFileSync(futurePath, JSON.stringify(future));
  for (const [bad, message] of [
    [garbage, "Earlier report is not valid JSON"],
    ["examples/project.json", "Earlier report is not an AccessCheck report"],
    [info.outputPath("missing.json"), "Cannot read Earlier report"],
    [futurePath, "schema version 2"],
  ]) {
    const c = compare(info, bad, p.correct);
    expect(c.r.status, c.text).toBe(2);
    expect(c.text).toContain(message);
    expect(c.json).toBeUndefined();
    expect(c.html).toBeUndefined();
  }
});

test("wrong arguments and overlapping files are rejected", async ({}, info) => {
  const p = reports(info);
  const out = info.outputPath("o.json");
  for (const args of [[], [p.correct], [p.correct, p.mismatch], [p.correct, p.mismatch, out, "--html"],
    [p.correct, p.mismatch, p.correct], [p.correct, p.mismatch, out, "--html", out]]) {
    const r = node("compare", ...args);
    expect(r.status, args.join(" ")).toBe(2);
    expect(r.stderr).toMatch(/Usage:|must all be different/);
  }
  expect(readFileSync(p.correct, "utf8")).toContain('"schemaVersion"'); // the input was not overwritten
  expect(node("--help").stdout).toContain("compare OLD_REPORT NEW_REPORT OUTPUT");
});

test("the comparison contains neither responses nor tokens and renders hostile text inertly", async ({}, info) => {
  const p = reports(info);
  const later = read(p.mismatch);
  later.cases[0].presentation = { description: "d", target: '<script>alert(1)</script>', control: '<img src=x onerror=alert(2)>' };
  later.cases[0].observation.leak = "SECRET-RESPONSE-BODY";
  const hostile = info.outputPath("hostile.json");
  writeFileSync(hostile, JSON.stringify(later));
  const c = compare(info, p.correct, hostile);
  const text = JSON.stringify(c.json);
  expect(text).not.toContain("SECRET-RESPONSE-BODY");
  expect(text).not.toContain('"checks"');
  expect(c.html).not.toMatch(/<(script|img|svg|iframe)/i);
  expect(c.html).not.toMatch(/<[^>]*\son\w+=/i);
  expect(c.html).not.toMatch(/<script|<link|<img|https?:\/\//i);
  expect(c.html).toContain("default-src 'none'");
});
