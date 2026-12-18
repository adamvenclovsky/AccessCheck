import { test, expect } from "@playwright/test";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const projectPath = resolve("examples/team-docs-ui.json");
const apiProjectPath = resolve("examples/team-docs-api.json");
const serverPath = resolve("test-apps/team-docs/server.mjs");
const apiEnv = {
  ...process.env,
  TEAM_DOCS_API_ALICE_TOKEN: "teamdocs-alice-token",
  TEAM_DOCS_API_BOB_TOKEN: "teamdocs-bob-token",
  TEAM_DOCS_API_CHARLIE_TOKEN: "teamdocs-charlie-token",
};

async function compare(directory, before, after, expectedExit = 0) {
  const output = join(directory, "comparison.json");
  const result = await exec(process.execPath, ["dist/cli.js", "compare", before, after, output])
    .catch(error => ({ code: error.code, stderr: error.stderr }));
  expect(result.code ?? 0, result.stderr).toBe(expectedExit);
  return JSON.parse(await readFile(output, "utf8"));
}

async function startServer(bugMode) {
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: "0", ...(bugMode ? { BUG_MODE: bugMode } : { BUG_MODE: "" }) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stderr.on("data", chunk => { log += chunk.toString(); });
  const ready = new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error("Team Docs server did not start: " + log)), 10000);
    child.stdout.on("data", chunk => {
      log += chunk.toString();
      const match = /Team Docs running at (http:\/\/127\.0\.0\.1:\d+)/.exec(log);
      if (match) { clearTimeout(timer); resolveReady(match[1]); }
    });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", code => { clearTimeout(timer); reject(new Error(`Team Docs server exited (${code}): ${log}`)); });
  });
  try { return { child, origin: await ready }; }
  catch (error) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit");
    }
    throw error;
  }
}

async function reset(origin) {
  const response = await fetch(origin + "/__test/reset", { method: "POST" });
  if (!response.ok) throw new Error("Team Docs reset failed with HTTP " + response.status);
}

test("Team Docs UI checks pass healthy app, detect UI regression, and block failed prerequisite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "accesscheck-team-docs-"));
  const source = JSON.parse(await readFile(projectPath, "utf8"));
  const env = {
    ...process.env,
    TEAM_DOCS_ALICE_USER: "alice", TEAM_DOCS_ALICE_PASSWORD: "alice-pass",
    TEAM_DOCS_BOB_USER: "bob", TEAM_DOCS_BOB_PASSWORD: "bob-pass",
    TEAM_DOCS_CHARLIE_USER: "charlie", TEAM_DOCS_CHARLIE_PASSWORD: "charlie-pass",
  };
  let server;
  try {
    for (const variant of [
      { mode: undefined, expected: 0 },
      { mode: "ui_control", expected: 1 },
      { mode: "precondition_fail", expected: 2 },
    ]) {
      server = await startServer(variant.mode);
      await reset(server.origin);
      const config = { ...source, environment: { ...source.environment, baseURL: server.origin } };
      const configPath = join(directory, `project-${variant.mode ?? "healthy"}.json`);
      const reportPath = join(directory, `report-${variant.mode ?? "healthy"}.json`);
      const htmlPath = join(directory, `report-${variant.mode ?? "healthy"}.html`);
      await writeFile(configPath, JSON.stringify(config));
      let result;
      try {
        result = await exec(process.execPath, ["dist/cli.js", "run", configPath, reportPath, "--html", htmlPath], { env });
      } catch (error) {
        result = { code: Number(error.code), stdout: error.stdout, stderr: error.stderr };
      }
      const report = JSON.parse(await readFile(reportPath, "utf8"));
      // CI may preserve these reports on failure. They contain only fictional Team Docs data.
      if (process.env.TEAM_DOCS_DIAGNOSTICS_DIR) {
        const diagnostics = resolve(process.env.TEAM_DOCS_DIAGNOSTICS_DIR);
        await mkdir(diagnostics, { recursive: true });
        await copyFile(reportPath, join(diagnostics, `team-docs-${variant.mode ?? "healthy"}.json`));
        await copyFile(htmlPath, join(diagnostics, `team-docs-${variant.mode ?? "healthy"}.html`));
      }
      const outcomes = report.cases.map(item => ({id:item.caseId,failed:item.checks.filter(row => row.outcome === "FAIL").map(row => row.layer),incomplete:item.checks.filter(row => row.outcome === "INCONCLUSIVE").map(row => row.layer)}));
      expect(result.code ?? 0, `${variant.mode ?? "healthy"} run failed:\n${result.stderr ?? ""}\n${JSON.stringify(outcomes)}`).toBe(variant.expected);
      if (variant.expected === 0) expect(report).toMatchObject({ complete: true, failed: false });
      if (variant.expected === 1) expect(report).toMatchObject({ complete: true, failed: true });
      if (variant.expected === 2) expect(report).toMatchObject({ complete: false });
      expect(await readFile(htmlPath, "utf8")).toContain(report.runId);
      server.child.kill();
      await once(server.child, "exit");
      server = undefined;
    }
  } finally {
    if (server?.child.exitCode === null) {
      server.child.kill();
      await once(server.child, "exit");
    }
    // Reports contain only the fictional Team Docs seed data and live in the OS temp folder.
    await rm(directory, { recursive: true, force: true });
  }
});

test("Team Docs API checks pass healthy app and report the api_leak access", async () => {
  const directory = await mkdtemp(join(tmpdir(), "accesscheck-team-docs-api-"));
  const source = JSON.parse(await readFile(apiProjectPath, "utf8"));
  let server;
  try {
    for (const variant of [
      { mode: undefined, expected: 0 },
      { mode: "api_leak", expected: 1 },
    ]) {
      server = await startServer(variant.mode);
      await reset(server.origin);
      const config = { ...source, environment: { ...source.environment, baseURL: server.origin } };
      const configPath = join(directory, `project-${variant.mode ?? "healthy"}.json`);
      const reportPath = join(directory, `report-${variant.mode ?? "healthy"}.json`);
      await writeFile(configPath, JSON.stringify(config));
      let result;
      try {
        result = await exec(process.execPath, ["dist/cli.js", "run", configPath, reportPath], { env: apiEnv });
      } catch (error) {
        result = { code: Number(error.code), stdout: error.stdout, stderr: error.stderr };
      }
      const report = JSON.parse(await readFile(reportPath, "utf8"));
      const failedCases = report.cases.filter(item => item.checks.some(row => row.outcome === "FAIL")).map(item => item.caseId);
      expect(result.code ?? 0, `${variant.mode ?? "healthy"} API run failed:\n${result.stderr ?? ""}\n${JSON.stringify(failedCases)}`).toBe(variant.expected);
      if (variant.expected === 0) expect(report).toMatchObject({ complete: true, failed: false });
      if (variant.expected === 1) {
        expect(report).toMatchObject({ complete: true, failed: true });
        expect(failedCases).toContain("bob-list");
        expect(failedCases).toContain("bob-denied-mkt-1");
        expect(JSON.stringify(report)).toContain("doc-mkt-1");
      }
      server.child.kill();
      await once(server.child, "exit");
      server = undefined;
    }
    const healthy = join(directory, "report-healthy.json");
    const leaking = join(directory, "report-api_leak.json");
    const corrected = await compare(directory, leaking, healthy);
    expect(corrected.entries).toContainEqual(expect.objectContaining({
      caseId: "bob-denied-mkt-1", before: "FAIL", after: "PASS", change: "fixed",
    }));

    // Simulate older on-disk reports by removing the new field from real run output.
    const legacy = join(directory, "legacy.json");
    const legacyHealthy = join(directory, "legacy-healthy.json");
    for (const [input, target] of [[leaking, legacy], [healthy, legacyHealthy]]) {
      const report = JSON.parse(await readFile(input, "utf8"));
      for (const c of report.cases) delete c.apiDefinitionHash;
      await writeFile(target, JSON.stringify(report));
    }
    for (const later of [healthy, legacyHealthy]) {
      const comparison = await compare(directory, legacy, later);
      expect(comparison.summary.fixed).toBe(0);
      expect(comparison.warnings.join(" ")).toContain("lacks API test definitions");
    }
  } finally {
    if (server?.child.exitCode === null) {
      server.child.kill();
      await once(server.child, "exit");
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test("Team Docs API comparison detects definition changes and incomplete verification", async ({}, info) => {
  const server = await startServer();
  try {
    const config = JSON.parse(await readFile(apiProjectPath, "utf8"));
    config.environment.baseURL = server.origin;
    config.suite = ["bob-identity"];
    const scenario = config.scenarios.find(s => s.id === "bob-identity");
    scenario.description = "Check Bob's account";
    const role = scenario.expect.json.find(j => j.pointer === "/role");
    async function run(name, expectedExit, env = apiEnv) {
      const project = info.outputPath(name + "-project.json");
      const report = info.outputPath(name + "-report.json");
      await writeFile(project, JSON.stringify(config));
      const result = await exec(process.execPath, ["dist/cli.js", "run", project, report], { env })
        .catch(error => ({ code: error.code, stderr: error.stderr }));
      expect(result.code ?? 0, result.stderr).toBe(expectedExit);
      expect(await readFile(report, "utf8")).not.toContain(apiEnv.TEAM_DOCS_API_BOB_TOKEN);
      return report;
    }

    role.equals = "admin";
    const failed = await run("expected-admin", 1);
    const blocked = await run("missing-token", 2, { ...apiEnv, TEAM_DOCS_API_BOB_TOKEN: "" });
    const incomplete = await compare(info.outputDir, failed, blocked, 1);
    expect(incomplete.summary.fixed).toBe(0);
    expect(incomplete.entries[0]).toMatchObject({
      before: "FAIL", after: "INCOMPLETE", change: "newly-blocked", lostMismatch: true,
    });

    role.equals = "member";
    const passed = await run("expected-member", 0);
    const changed = await compare(info.outputDir, failed, passed);
    expect(changed.summary.fixed).toBe(0);
    expect(changed.entries[0]).toMatchObject({ before: "FAIL", after: "PASS", change: "test-changed" });

    config.requests["identity.read"].path = "/api/me?comparison=changed";
    const differentRequest = await run("changed-request", 0);
    const requestComparison = await compare(info.outputDir, passed, differentRequest);
    expect(requestComparison.entries[0]).toMatchObject({ before: "PASS", after: "PASS", change: "test-changed" });
  } finally {
    server.child.kill();
    await once(server.child, "exit");
  }
});
