/** JSON Pointer (RFC 6901) resolution over parsed JSON values. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Resolved = { found: true; value: Json } | { found: false };

export function isPointer(value: string) {
  return value === "" || /^(\/([^~]|~[01])*)+$/u.test(value);
}

function tokens(pointer: string) {
  return pointer === "" ? [] : pointer.slice(1).split("/").map(token => token.replaceAll("~1", "/").replaceAll("~0", "~"));
}

export function resolvePointer(document: Json, pointer: string): Resolved {
  let current: Json = document;
  for (const token of tokens(pointer)) {
    if (Array.isArray(current)) {
      if (!/^(0|[1-9]\d*)$/u.test(token) || Number(token) >= current.length) return { found: false };
      current = current[Number(token)]!;
    } else if (current !== null && typeof current === "object" && Object.hasOwn(current, token)) {
      current = current[token]!;
    } else {
      return { found: false };
    }
  }
  return { found: true, value: current };
}
