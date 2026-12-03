import type { Check, Rule, StateFields } from "./core.js";
import type { Observation } from "./evaluation.js";

export interface PlannedCase {
  caseId: string;
  rule: Rule;
  expectedSubject?: string;
  missing: Check[];
}

export interface Fixture {
  initial?: StateFields;
  observe(): Promise<StateFields>;
  inspectUI(): Promise<Observation["ui"]>;
  actUI(): Promise<void>;
  requestAPI(): Promise<Observation["api"]>;
}

export interface CaseSession {
  browserSubject(): Promise<string | null>;
  apiSubject(): Promise<string | null>;
  createFixture(): Promise<Fixture>;
  close(): Promise<boolean>;
}

export interface AdapterEnvironment {
  session(subject: string, operation: string): CaseSession;
  close(): Promise<void>;
}

export interface ApplicationAdapter {
  version: string;
  operations: ReadonlyMap<string, readonly Check[]>;
  supports(subject: string, operation: string, check: Check): boolean;
  open(runId: string, signal: AbortSignal): Promise<AdapterEnvironment>;
  /** Optional evidence projection for schema version 1 consumers. */
  legacyEvidence?(operation: string, observation: Observation): void;
}
