import type { HttpResult } from "./evidence.js";
import type { Json } from "./json-pointer.js";

export const maxBodyBytes = 1024 * 1024;

export interface HttpClientOptions {
  baseURL: string;
  timeoutMs: number;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

async function readLimited(response: Response): Promise<string | undefined> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > maxBodyBytes || !response.body) {
    await response.body?.cancel();
    return undefined;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength;
    if (size > maxBodyBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(response: Response): Promise<NonNullable<Extract<HttpResult, { kind: "response" }>["body"]>> {
  const type = response.headers.get("content-type") ?? "";
  if (!/^application\/([\w.+-]+\+)?json\b/iu.test(type)) {
    await response.body?.cancel();
    return { kind: "unreadable" };
  }
  const text = await readLimited(response);
  if (text === undefined) return { kind: "unreadable" };
  try {
    return { kind: "json", value: JSON.parse(text) as Json };
  } catch {
    return { kind: "unreadable" };
  }
}

/**
 * Sends one bearer-authenticated GET to a same-origin path. Redirects are not followed, so the
 * token never reaches another location, and transport errors map to fixed reasons: no message
 * from the network stack, header or body is returned. Cancellation of `signal` is rethrown.
 */
export async function getJson(options: HttpClientOptions, path: string, token: string, signal: AbortSignal): Promise<HttpResult> {
  return requestJson(options,path,token,signal,{method:"GET"});
}

export async function requestJson(options: HttpClientOptions, path: string, token: string, signal: AbortSignal,
  request: { method:"GET" | "DELETE" } | { method:"POST" | "PATCH"; body:Json; readBody?:false }): Promise<HttpResult> {
  signal.throwIfAborted();
  const url = new URL(path, options.baseURL);
  if (url.origin !== options.baseURL) throw Error("Refusing a request outside the configured origin");
  const timeout = AbortSignal.timeout(options.timeoutMs);
  try {
    const response = await (options.fetch ?? fetch)(url, {
      method: request.method,
      redirect: "manual",
      headers: { Authorization: "Bearer " + token, Accept: "application/json",
        ...("body" in request && {"Content-Type":"application/json"}) },
      ...("body" in request && {body:JSON.stringify(request.body)}),
      signal: AbortSignal.any([signal, timeout]),
    });
    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel().catch(() => undefined);
      return { kind: "response", status: response.status };
    }
    if (request.method === "DELETE" || request.method === "PATCH" || ("readBody" in request && request.readBody === false)) {
      await response.body?.cancel().catch(() => undefined);
      return { kind:"response", status:response.status };
    }
    const body = await readJson(response).catch(() => {
      signal.throwIfAborted();
      return timeout.aborted ? undefined : { kind: "unreadable" as const };
    });
    if (!body) return { kind: "failed", reason: "timeout" };
    return { kind: "response", status: response.status, body };
  } catch {
    signal.throwIfAborted();
    return { kind: "failed", reason: timeout.aborted ? "timeout" : "unreachable" };
  }
}
