import type { AdapterCapabilities } from "./adapter-sdk.js";

export const demoAdapter: AdapterCapabilities = {
  version: "0.1.0",
  operations: new Map([["records.update", ["ui", "api", "state"]]]),
  supports(subject, operation, check) {
    return (
      operation === "records.update" &&
      (check !== "api" || subject === "editor" || subject === "readonly")
    );
  },
};
