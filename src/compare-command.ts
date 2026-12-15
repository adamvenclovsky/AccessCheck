import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildComparison, changeOrder, compatibility, parseReport, regressionCount } from "./compare.js";
import { renderComparisonHTML } from "./compare-html.js";
import { save, saveText } from "./reporting.js";

export const compareUsage = "node dist/cli.js compare OLD_REPORT NEW_REPORT OUTPUT [--html FILE]";

async function load(path: string, label: string) {
  let text: string;
  try { text = await readFile(path, "utf8"); } catch { throw Error(`Cannot read ${label}: ${resolve(path)}`); }
  return parseReport(text, label);
}

/** Exit code: 0 nothing got worse, 1 a new mismatch or newly blocked check, 2 the reports cannot be compared. */
export async function compareCommand(args: string[]): Promise<number> {
  const [oldPath, newPath, output, flag, html] = args;
  const valid = args.length === 3 || (args.length === 5 && flag === "--html" && Boolean(html));
  if (!oldPath || !newPath || !output || !valid) throw Error("Usage: " + compareUsage);
  const paths = [oldPath, newPath, output, ...(html ? [html] : [])].map(p => {
    const full = resolve(p);
    return process.platform === "win32" ? full.toLowerCase() : full;
  });
  if (new Set(paths).size !== paths.length) throw Error("The two reports and the output files must all be different files.");
  const before = await load(oldPath, "Earlier report");
  const after = await load(newPath, "Later report");
  const compat = compatibility(before, after);
  if (compat.errors.length) {
    for (const error of compat.errors) console.error("Cannot compare: " + error);
    return 2;
  }
  const comparison = buildComparison(before, after);
  console.log(`Compared earlier run ${before.runId} with later run ${after.runId}.`);
  for (const change of changeOrder) if (comparison.summary[change]) console.log(`${change}: ${comparison.summary[change]}`);
  for (const warning of comparison.warnings) console.log("Warning: " + warning);
  const worse = regressionCount(comparison);
  console.log(worse ? `Attention: ${worse} new mismatch or newly blocked check.` : "No new mismatch and no newly blocked check.");
  let writeFailed = false;
  try {
    await save(output, comparison);
    console.log("JSON comparison saved to " + resolve(output));
  } catch {
    writeFailed = true;
    console.error("Comparison write failed. Could not save JSON to " + resolve(output) + ".");
  }
  if (html) {
    try {
      await saveText(html, renderComparisonHTML(comparison));
      console.log("Readable HTML comparison saved to " + resolve(html));
    } catch {
      writeFailed = true;
      console.error("HTML comparison write failed. Could not save to " + resolve(html) + ".");
    }
  }
  return worse ? 1 : writeFailed ? 2 : 0;
}
