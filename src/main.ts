import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { HttpError, Stop, VERSION, agentName, call, type Client } from "./api.ts";
import { readConfig, writeConfig, type Config, type Pending, type Session } from "./config.ts";
import { player } from "./player.ts";
import { closePlaytest, playtest } from "./playtest.ts";
import { LOGO, answerOf, ask, closest, colorOn, gamesTable, help, interactive, openBrowser, progress, styles, watched, welcome }
  from "./terminal.ts";

const WAIT_MINUTES = 9;
const POLL_SECONDS = 5;

export type Asked = { id: string; text: string; type: string; options: string[] | null; default_options: string[] | null };
export type Question = {
  token: string;
  phase: string | null;
  questions: Asked[];
  /** A spending approval: only one of its options, chosen exactly, approves it. */
  approval: { kind: string; always: string | null } | null;
  timeout_s: number | null;
};
type Turn = {
  id: string;
  status: "running" | "completed" | "failed" | "cancelled";
  question: Question | null;
  message: string | null;
  playable: boolean;
};
export type Attached = { asset_id: string; label: string; sha256: string | null };

export async function main(argv: string[]): Promise<number> {
  const { command, args, attach } = parse(argv);
  if (!command || command === "help" || argv.includes("--help") || argv.includes("-h")) {
    const lines = (mark: string[] | null) => help({ mark, color: colorOn(), account: signedInAs() });
    if (!argv.length && watched()) await welcome(lines);
    else console.log(lines(watched() ? LOGO : null).join("\n"));
    return 0;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    console.log(VERSION);
    return 0;
  }
  if (command === "__player") return player(args);
  const commands: Record<string, () => Promise<number>> = {
    login,
    logout,
    games,
    create: () => create(args, attach),
    edit: () => send("edit", args, attach),
    reply: () => send("reply", args, attach),
    wait: () => wait(args),
    // Anyone with its link plays a game, so this needs no signing in.
    playtest: () => playtest(gameId(args[0]), args.slice(1).join(" "), { api: api(), site: current()?.site ?? api() }),
  };
  if (!commands[command]) {
    const meant = closest(command, Object.keys(commands));
    console.error(`Unknown command: ${command}.${meant ? ` Did you mean: mopan ${meant}?` : ""}`);
    console.error("To see every command, run: mopan --help");
    return 1;
  }
  if (attach.length && !["create", "edit", "reply"].includes(command)) {
    console.error("--attach goes with create, edit or reply.");
    return 1;
  }
  try {
    return await commands[command]();
  } catch (error) {
    if (error instanceof Stop) console.error(error.message);
    else if (error instanceof HttpError) console.error(explain(error, current()?.site ?? api()));
    else throw error;
    return 1;
  }
}

/** Words are the message; `--attach` takes every argument after it. */
export function parse(argv: string[]): { command: string; args: string[]; attach: string[] } {
  const [command = "", ...rest] = argv;
  const args: string[] = [];
  const attach: string[] = [];
  let attaching = false;
  for (const arg of rest) {
    if (arg === "--attach") attaching = true;
    else if (arg.startsWith("--attach=")) {
      attaching = true;
      attach.push(arg.slice("--attach=".length));
    } else (attaching ? attach : args).push(arg);
  }
  return { command, args, attach };
}

/** A game's ID, from the ID itself or any Mopan link that holds it. */
export function gameId(value: string | undefined): string {
  const match = value ? /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i.exec(value) : null;
  if (!match) throw new Stop("Name the game by its ID or its Mopan link. To see your games, run: mopan games");
  return match[0].toLowerCase();
}

function api(): string {
  return (process.env.MOPAN_API_URL || "https://mopan.ai").replace(/\/+$/, "");
}

function current(config: Config = readConfig()): Session | null {
  return config.session?.api === api() ? config.session : null;
}

/** Who the token on this computer belongs to, from the file alone: for the help's first lines. */
function signedInAs(): string | null {
  const session = current();
  if (!session) return null;
  let host = "";
  try {
    host = new URL(session.site).host;
  } catch {
    // An odd site: name the account alone.
  }
  return host && host !== "mopan.ai" ? `${who(session)} · ${host}` : who(session);
}

function who(session: Session): string {
  return session.account.email ?? (session.account.username ? `@${session.account.username}` : "your account");
}

function signedIn(): { session: Session; client: Client } {
  const session = current();
  if (!session) throw new Stop("You're not signed in. Run: mopan login");
  return { session, client: { api: session.api, token: session.token } };
}

export function explain(error: HttpError, site: string): string {
  const detail = error.detail as { code?: string; reason?: string; required?: number; model_label?: string } | string | undefined;
  if (error.status === 401) return "You're signed out. Run: mopan login";
  if (error.status === 402 && typeof detail === "object") {
    return detail.reason === "model_not_covered"
      ? `Your Credits don't cover ${detail.model_label ?? "this model"}. Add Credits at ${site}/credits, then run this again.`
      // Its balance is what this model may use, not the account's: say what starting needs.
      : `Not enough Credits${typeof detail.required === "number" ? `: a task needs ${count(detail.required)} to start` : ""}. `
        + `Add Credits at ${site}/credits, then run this again.`;
  }
  if (typeof detail === "object" && detail?.code === "invite_required") return `This account can't make games yet. Open ${site} to get access.`;
  if (typeof detail === "object" && detail?.code === "generation_paused") return "Making games is paused for a moment. Try again later.";
  if (typeof detail === "string" && detail) return detail;
  return `Mopan couldn't do this (${error.status}). Try again in a moment.`;
}

function count(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

// ---- Signing in ----

async function login(): Promise<number> {
  const config = readConfig();
  const session = current(config);
  if (session) {
    try {
      await greet(session);
      return 0;
    } catch (error) {
      // Signed out elsewhere, from Settings say: sign in again.
      if (!(error instanceof HttpError && error.status === 401)) throw error;
      delete config.session;
      writeConfig(config);
    }
  }
  const person = interactive();
  // A sign-in started earlier is collected once approved, even after its code expires.
  let pending = config.pending?.api === api() ? config.pending : null;
  if (pending) {
    const result = await collect(pending);
    if (result === "signed_in") return 0;
    if (result === "ended") pending = null;
  }
  const waiting = Boolean(pending);
  if (!pending) pending = await startSignIn();
  if (!person) {
    if (waiting) console.log("Not approved yet.");
    console.log(`To sign in, open this link and approve the code ${pending.code}:\n  ${pending.url}`);
    console.log("After approving it, run: mopan login");
    return waiting ? 1 : 0;
  }
  console.log(`To sign in, approve the code ${pending.code} in your browser:\n  ${pending.url}`);
  openBrowser(pending.url);
  console.log("Waiting for you to approve it…");
  while (Date.now() < pending.expires_at) {
    await sleep(pending.interval * 1000);
    const result = await collect(pending);
    if (result === "signed_in") return 0;
    if (result === "ended") break;
  }
  throw new Stop("This sign-in expired. Run: mopan login");
}

async function startSignIn(): Promise<Pending> {
  const agent = agentName();
  const device = `${hostname().replace(/\.local$/, "")}${agent ? ` (${agent})` : ""}`;
  const started = await call<{ code: string; url: string; device_secret: string; expires_in: number; interval: number }>(
    { api: api() }, "POST", "/api/cli/sign-ins", { device_name: device });
  const pending: Pending = {
    api: api(), secret: started.device_secret, code: started.code, url: started.url,
    interval: started.interval, expires_at: Date.now() + started.expires_in * 1000,
  };
  writeConfig({ ...readConfig(), pending });
  return pending;
}

async function collect(pending: Pending): Promise<"signed_in" | "pending" | "ended"> {
  type Collected = { status: "pending" } | { status: "signed_in"; token: string; site: string; account: Session["account"] };
  let result: Collected;
  try {
    result = await call<Collected>({ api: pending.api }, "POST", "/api/cli/sign-ins/collect", { device_secret: pending.secret });
  } catch (error) {
    if (!(error instanceof HttpError && (error.status === 404 || error.status === 410))) throw error;
    const config = readConfig();
    delete config.pending;
    writeConfig(config);
    return "ended";
  }
  if (result.status !== "signed_in") return "pending";
  const session: Session = { api: pending.api, site: result.site, token: result.token, account: result.account };
  const config = readConfig();
  delete config.pending;
  writeConfig({ ...config, session });
  await greet(session);
  return "signed_in";
}

async function greet(session: Session): Promise<void> {
  const credits = await call<{ balance: number }>({ api: session.api, token: session.token }, "GET", "/api/me/credits");
  console.log(`Signed in as ${who(session)} · ${count(credits.balance)} Credits.`);
  console.log(`Next: mopan create "<what to make>"`);
}

async function logout(): Promise<number> {
  const config = readConfig();
  const session = current(config);
  if (session) {
    // Signing out locally does not wait on Mopan: the token is forgotten either way.
    await call({ api: session.api, token: session.token }, "POST", "/api/cli/sign-out").catch(() => undefined);
    delete config.session;
  }
  delete config.pending;
  writeConfig(config);
  console.log("Signed out.");
  return 0;
}

// ---- Making and changing games ----

async function create(args: string[], files: string[]): Promise<number> {
  const what = args.join(" ").trim();
  if (!what) throw new Stop(`Say what to make: mopan create "<what to make>"`);
  const { session, client } = signedIn();
  // Every file is checked by uploading it before the game exists: a refused file starts nothing.
  const uploaded = await upload(client, files);
  const game = await call<{ id: string }>(client, "POST", "/api/games/create", { activate: false });
  const attached = await attach(client, game.id, uploaded);
  try {
    await start(client, game.id, what, attached);
  } catch (error) {
    if (error instanceof HttpError && error.status !== 401) {
      console.error(explain(error, session.site));
      console.error(`The game is saved: once that's fixed, run: mopan edit ${game.id} "<what to make>"`);
      return 1;
    }
    throw error;
  }
  console.log("Making your game. This usually takes a few minutes.");
  console.log(`Watch it: ${session.site}/workspace/${game.id}`);
  return follow(client, session, game.id);
}

/** As in the Workspace's one box: a new task, a message to the running one, or an answer. */
async function send(command: "edit" | "reply", args: string[], files: string[]): Promise<number> {
  const game = gameId(args[0]);
  const text = args.slice(1).join(" ").trim();
  if (!text) {
    throw new Stop(command === "reply" ? `Say your answer: mopan reply ${game} "<answer>"`
      : `Say what to change: mopan edit ${game} "<change>"`);
  }
  const { session, client } = signedIn();
  let turn = await status(client, game);
  const attached = await attach(client, game, await upload(client, files));
  for (let attempt = 0; ; attempt++) {
    try {
      if (turn?.status === "running") {
        await input(client, game, turn, text, attached);
        console.log(turn.question ? "Answered." : "Sent: the Mopan Agent reads it while it works.");
      } else {
        await start(client, game, text, attached);
        console.log("Working on it. This usually takes a few minutes.");
        console.log(`Watch it: ${session.site}/workspace/${game}`);
      }
      return follow(client, session, game);
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 409)) throw error;
      if (typeof error.detail === "string" && error.detail.startsWith("This input was already submitted")) {
        console.log("Already sent.");
        return follow(client, session, game);
      }
      // A task started, finished or stopped asking in the meantime: send it the other way, once.
      if (attempt) throw error;
      turn = await status(client, game);
    }
  }
}

function status(client: Client, game: string): Promise<Turn | null> {
  return call<Turn | null>(client, "GET", `/api/games/${game}/agent-turn`);
}

async function start(client: Client, game: string, text: string, attached: Attached[]): Promise<void> {
  await call(client, "POST", `/api/games/${game}/agent-turns`, {
    prompt: text,
    ...(attached.length ? {
      prompt_document: promptDocument(text, attached),
      asset_refs: attached.map(asset => ({ asset_id: asset.asset_id, usage_mode: "single" })),
    } : {}),
  });
}

async function input(client: Client, game: string, turn: Turn, text: string, attached: Attached[],
  chosen?: { question_id: string; selected: string[] }[]): Promise<void> {
  const question = turn.question;
  const payload: Record<string, unknown> = {
    protocol: "agent.v1",
    task_id: turn.id,
    content: text,
    // The same message sent again, as when a command is retried, is kept once.
    input_id: inputId([turn.id, question?.token ?? "", text, ...attached.map(asset => asset.sha256 ?? asset.asset_id)]),
  };
  if (attached.length) payload.prompt_document = promptDocument(text, attached);
  if (question) Object.assign(payload, { question_token: question.token, answers: chosen ?? answers(question, text) });
  await call(client, "POST", `/api/games/${game}/messages`, { type: question ? "user.answer" : "user.text", payload });
}

/** The words, then each file after a space, as the composer on mopan.ai places an upload. */
export function promptDocument(text: string, attached: Attached[]) {
  return {
    version: 1,
    parts: [{ type: "text", text }, ...attached.flatMap(asset => [{ type: "text", text: " " }, {
      type: "asset", asset_id: asset.asset_id, usage_mode: "single", label: asset.label.slice(0, 240),
      ...(asset.sha256 ? { sha256: asset.sha256 } : {}),
    }])],
  };
}

/** A reply that is exactly one of a single question's options chooses it; anything else is words. */
export function answers(question: Question, text: string): { question_id: string; selected: string[] }[] {
  if (question.questions.length !== 1) return [];
  const [asked] = question.questions;
  const chosen = asked.options?.find(option => option.trim().toLowerCase() === text.trim().toLowerCase());
  return chosen ? [{ question_id: asked.id, selected: [chosen] }] : [];
}

/** A UUID (version 5) named by its parts: the same message to the same task has the same identity. */
export function inputId(parts: string[]): string {
  const namespace = Buffer.from("8f0d3b8a6c2e4f5a9b1d7e3c5a2f4b6d", "hex");
  const hash = createHash("sha1").update(namespace).update(parts.join("\u0000")).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Uploads to the account's Assets, as on mopan.ai. Mopan says which files it can't take. */
async function upload(client: Client, files: string[]): Promise<string[]> {
  for (const file of files) {
    let isFile = false;
    try {
      isFile = statSync(file).isFile();
    } catch {
      throw new Stop(`${file}: no such file`);
    }
    if (!isFile) throw new Stop(`${file}: not a file`);
  }
  const uploaded: string[] = [];
  for (const file of files) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(readFileSync(file))]), basename(file));
    try {
      uploaded.push((await call<{ asset_id: string }>(client, "POST", "/api/assets/upload", form)).asset_id);
    } catch (error) {
      if (error instanceof HttpError && error.status !== 401 && error.status < 500 && typeof error.detail === "string") {
        throw new Stop(`${file}: ${error.detail}`);
      }
      throw error;
    }
  }
  return uploaded;
}

async function attach(client: Client, game: string, uploaded: string[]): Promise<Attached[]> {
  const attached: Attached[] = [];
  for (const id of uploaded) {
    const asset = await call<{ asset_id: string; label: string | null; filename: string | null; sha256: string | null }>(
      client, "POST", `/api/assets/${id}/attach`, { game_id: game, usage_mode: "single" });
    attached.push({ asset_id: asset.asset_id, label: asset.label || asset.filename || "Asset", sha256: asset.sha256 });
  }
  return attached;
}

// ---- Following a game ----

async function wait(args: string[]): Promise<number> {
  const game = gameId(args[0]);
  const { session, client } = signedIn();
  return follow(client, session, game);
}

/**
 * Follows a game's task until it's done or someone has to act. An agent gets the question and how
 * to reply, within 9 minutes; a person is asked it here, and watched for as long as they like.
 */
async function follow(client: Client, session: Session, game: string): Promise<number> {
  const person = interactive();
  const { dim } = styles();
  const ticker = person ? progress() : null;
  const deadline = person ? Infinity : Date.now() + WAIT_MINUTES * 60_000;
  if (person) {
    console.log(dim("Ctrl-C stops watching: the game keeps being made on Mopan."));
    process.once("SIGINT", () => leave(game, ticker));
  } else {
    // At once, so that a command its caller cuts off still says how to go on, rather than start over.
    console.log(`Waiting for the Mopan Agent (up to ${WAIT_MINUTES} minutes). If this is cut off, run: mopan wait ${game}`);
  }
  let said: string | null = null;
  let seen: string | null = null;
  let misses = 0;
  for (;;) {
    let turn: Turn | null;
    try {
      turn = await status(client, game);
      misses = 0;
    } catch (error) {
      // Mopan restarting or a dropped connection: keep waiting, a while.
      const passing = error instanceof Stop || error instanceof HttpError && error.status >= 500;
      if (!passing || ++misses >= 5 || Date.now() >= deadline) throw error;
      await pause(ticker, deadline);
      continue;
    }
    if (!turn) throw new Stop(`Nothing has been asked of this game yet. Run: mopan edit ${game} "<change>"`);
    const words = turn.message?.trim() || null;
    if (turn.status !== "running") {
      ticker?.clear();
      return finished(client, session, game, turn, words === said ? null : words);
    }
    // A person reads the Mopan Agent's words as they come, as in the chat on mopan.ai: each once it
    // has stopped changing, as they arrive while it writes them.
    if (person && words && words !== said && (words === seen || turn.question)) {
      ticker?.clear();
      console.log(`${dim("Mopan Agent:")} ${words}\n`);
      said = words;
    }
    seen = words;
    if (turn.question) {
      if (!person) {
        if (words) console.log(`${words}\n`);
        console.log(describeQuestion(game, turn.question).join("\n"));
        return 0;
      }
      ticker?.clear();
      await answerHere(client, game, turn, turn.question);
      continue;
    }
    if (Date.now() >= deadline) {
      console.log(`Still working. To keep waiting, run: mopan wait ${game}`);
      return 0;
    }
    await pause(ticker, deadline);
  }
}

/** Asks a person the Mopan Agent's question, and sends their answer unless it moved on meanwhile. */
async function answerHere(client: Client, game: string, turn: Turn, question: Question): Promise<void> {
  const { dim } = styles();
  const note = defaults(question);
  if (note) console.log(dim(note));
  // Answered on mopan.ai, or gone on with its default: stop asking.
  const moved = new AbortController();
  const watching = setInterval(() => {
    status(client, game).then(now => {
      if (now?.status !== "running" || now.question?.token !== question.token) moved.abort();
    }, () => undefined);
  }, POLL_SECONDS * 1000);
  let picks: string[][] | null;
  try {
    picks = await ask(question, moved.signal, () => leave(game, null));
  } finally {
    clearInterval(watching);
  }
  if (picks) {
    const { answers: chosen, content } = answerOf(question, picks);
    try {
      await input(client, game, turn, content, [], chosen);
      console.log("Answered.\n");
      return;
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 409)) throw error;
    }
  }
  console.log("\nThe Mopan Agent has moved on from this question.\n");
}

/** Waits until the next look, keeping a person's clock moving. */
async function pause(ticker: ReturnType<typeof progress> | null, deadline: number): Promise<void> {
  const until = Math.min(Date.now() + POLL_SECONDS * 1000, deadline);
  while (Date.now() < until) {
    ticker?.show();
    await sleep(Math.min(1000, until - Date.now()));
  }
}

function leave(game: string, ticker: ReturnType<typeof progress> | null): never {
  ticker?.clear();
  console.log(`\nStopped watching. The game keeps being made on Mopan.\nTo come back to it, run: mopan wait ${game}`);
  process.exit(130);
}

function defaults(question: Question): string | null {
  const chosen = question.questions.flatMap(asked => asked.default_options ?? []);
  if (!question.timeout_s || !chosen.length) return null;
  const minutes = Math.max(1, Math.round(question.timeout_s / 60));
  return `With no answer in ${minutes} minute${minutes === 1 ? "" : "s"}, it goes with: ${chosen.join(", ")}.`;
}

export function describeQuestion(game: string, question: Question): string[] {
  const many = question.questions.length > 1;
  const lines = ["The Mopan Agent asks:"];
  question.questions.forEach((asked, index) => {
    lines.push(`${many ? `${index + 1}. ` : ""}${asked.text}`);
    if (asked.options?.length) lines.push(`${many ? "   " : ""}Options: ${asked.options.map(option => `"${option}"`).join(", ")}`);
  });
  const note = defaults(question);
  if (note) lines.push(note);
  if (question.approval) {
    lines.push("Only one of the options, written exactly, approves this. Any other reply declines it.");
    lines.push(`Reply: mopan reply ${game} "<option>"`);
  } else {
    lines.push(`Reply${many ? " to all of them in one message" : ""}: mopan reply ${game} "<answer>"`);
  }
  return lines;
}

async function finished(client: Client, session: Session, game: string, turn: Turn, words: string | null): Promise<number> {
  const [used, credits] = await Promise.all([
    call<{ group: { delta_credits: number } }>(client, "GET", `/api/me/credits/usage/agent_turn/${turn.id}`)
      .then(usage => Math.abs(usage.group.delta_credits), () => null),
    call<{ balance: number }>(client, "GET", "/api/me/credits").then(account => account.balance, () => null),
  ]);
  const spent = [used !== null && `used ${count(used)}`, credits !== null && `${count(credits)} left`].filter(Boolean).join(" · ");
  if (turn.status === "completed") {
    await closePlaytest(game);
    console.log("Done.");
    if (words) console.log(`${words}\n`);
    if (turn.playable) console.log(`Play: ${session.site}/play/${game}`);
    if (spent) console.log(`Credits: ${spent}`);
    console.log(`Next: mopan edit ${game} "<change>"`);
    return 0;
  }
  console.log(turn.status === "cancelled" ? "This task was stopped." : "The Mopan Agent couldn't finish this task.");
  if (spent) console.log(`Credits: ${spent}`);
  console.log(`To try again, run: mopan edit ${game} "<change>"`);
  return 1;
}

export type Card = { id: string; title: string | null; playable: boolean; is_building: boolean; needs_reply: boolean };

/** A game as a row: its title, how it stands, and the link that fits that. */
export function gameRow(game: Card, site: string): [string, string, string] {
  const title = game.title?.trim() || "Untitled game";
  const workspace = `${site}/workspace/${game.id}`;
  if (game.needs_reply) return [title, "Needs a reply", workspace];
  if (game.is_building) return [title, "Being made", workspace];
  return game.playable ? [title, "Playable", `${site}/play/${game.id}`] : [title, "Not playable yet", workspace];
}

async function games(): Promise<number> {
  const { session, client } = signedIn();
  const { items, next_cursor } = await call<{ items: Card[]; next_cursor: string | null }>(client, "GET", "/api/games/me?limit=24");
  if (!items.length) {
    console.log(`No games yet. Next: mopan create "<what to make>"`);
    return 0;
  }
  const width = watched() ? process.stdout.columns || 80 : Infinity;
  console.log(`${gamesTable(items.map(game => gameRow(game, session.site)), { width, color: colorOn() })}\n`);
  if (next_cursor) console.log(`These are your ${items.length} latest games. All of them: ${session.site}/games`);
  console.log(items.some(game => game.needs_reply)
    ? "To see what a game is asking, run: mopan wait <link>"
    : `Next: mopan edit <link> "<change>"`);
  return 0;
}
