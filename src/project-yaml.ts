import { parseDocument, isAlias, visit } from "yaml";
import { z } from "zod";

export function parseYaml(raw: string, label: string): unknown {
  const doc = parseDocument(raw, { version: "1.2", schema: "core", uniqueKeys: true });
  const error = doc.errors[0] ?? doc.warnings[0];
  if (error) {
    const line = error.linePos?.[0]?.line;
    throw Error(`${label}: malformed YAML${line ? " at line " + line : ""}. Check indentation, duplicate keys and syntax.`);
  }
  visit(doc, (_, node) => {
    if (isAlias(node) || (node && "tag" in Object(node) && (node as { tag?: string }).tag))
      throw Error(`${label}: YAML aliases and explicit tags are unsupported. Write the values directly.`);
  });
  return doc.toJS({ maxAliasCount: 0 });
}

export function configurationIssues(error: z.ZodError): string {
  return error.issues.map(issue => {
    const field = issue.path.join(".") || "configuration";
    if (issue.code === "unrecognized_keys") return `${field}: unsupported fields ${issue.keys.join(", ")}`;
    return `${field}: ${issue.message.split("\n")[0]}`;
  }).join("\n");
}
