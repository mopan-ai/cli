import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Stop } from "./api.ts";

export type Account = { email: string | null; username: string | null };
/** Signed in to one API: its token, and the site its links open. */
export type Session = { api: string; site: string; token: string; account: Account };
/** A sign-in waiting for the person to approve its code. */
export type Pending = { api: string; secret: string; code: string; url: string; interval: number; expires_at: number };
export type Config = { session?: Session; pending?: Pending };

export function configDir(env: Record<string, string | undefined> = process.env, os = process.platform): string {
  if (os === "win32" && env.APPDATA) return join(env.APPDATA, "mopan");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "mopan");
}

export function readConfig(): Config {
  try {
    return JSON.parse(readFileSync(join(configDir(), "config.json"), "utf8")) as Config;
  } catch {
    return {};
  }
}

/** Only this account on this computer can read it: it holds the token. */
export function writeConfig(config: Config): void {
  const dir = configDir();
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "config.json");
    const temporary = `${file}.${process.pid}`;
    writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    // An agent's sandbox often allows writing only in its project.
    const reason = (error as NodeJS.ErrnoException).code ?? String(error);
    throw new Stop(`Couldn't save your sign-in in ${dir} (${reason}). Allow mopan to write there, then run this again.`);
  }
}
