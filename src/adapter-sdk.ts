import type { Check, Rule } from "./core.js";

/** Only selected cases reach an adapter. Application bindings own the credentials. */
export interface PlannedCase {
  caseId: string;
  rule: Rule;
}

export interface AdapterCapabilities {
  version: string;
  operations: ReadonlyMap<string, readonly Check[]>;
  supports(subject: string, operation: string, check: Check): boolean;
}
