import { arch, platform } from "node:os";

export const VERSION = "0.1.0";

/** Something to tell the person, already worded: the command prints it and fails. */
export class Stop extends Error {}

/** An answer from Mopan other than success, with the API's `detail`. */
export class HttpError extends Error {
  constructor(readonly status: number, readonly detail: unknown) {
    super(typeof detail === "string" ? detail : `HTTP ${status}`);
  }
}

/** The agent running this command, as its environment shows it: for the device's name. */
export function agentName(env: Record<string, string | undefined> = process.env): string | null {
  if (env.CLAUDECODE) return "Claude Code";
  if (Object.keys(env).some(key => key.startsWith("CODEX_") && key !== "CODEX_HOME")) return "Codex";
  if (env.GEMINI_CLI) return "Gemini CLI";
  if (env.CURSOR_AGENT) return "Cursor";
  return null;
}

export type Client = { api: string; token?: string };

export async function call<T>(client: Client, method: string, path: string, body?: unknown): Promise<T> {
  const agent = agentName();
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": `mopan-cli/${VERSION} (${platform()}; ${arch()}${agent ? `; ${agent}` : ""})`,
  };
  if (client.token) headers.Authorization = `Bearer ${client.token}`;
  let payload: FormData | string | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let status: number;
  let text: string;
  try {
    const response = await fetch(`${client.api}${path}`, { method, headers, body: payload });
    status = response.status;
    text = await response.text();
  } catch {
    throw new Stop(`Couldn't reach Mopan at ${client.api}. Check your connection, then try again.`);
  }
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON: a proxy's error page, say. The status still says what happened.
  }
  if (status < 200 || status >= 300) throw new HttpError(status, (data as { detail?: unknown } | null)?.detail);
  return data as T;
}
