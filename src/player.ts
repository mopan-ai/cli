import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { Stop } from "./api.ts";
import { clock } from "./clock.ts";
import { configDir } from "./config.ts";

// The player: a process of its own that keeps one game open in Chrome between commands, plays the moves
// it's sent and answers with a picture. It closes by itself, and Chrome with it.

export type Point = [x: number, y: number];
/** What the player does, one after another. Only `run` and moving the pointer take the game's time. */
export type Step = { press: string[] } | { release: string[] } | { run: number } | { point: Point; ms: number } | { scroll: number };
export type Request = { steps: Step[] } | { close: true };
export type Reply = {
  picture: string | null;
  size: Point;
  /** How long the game has been played since it opened. */
  seconds: number;
  errors: string[];
  /** The game asked for AI, which a playtest has none of. */
  ai: boolean;
  /** Why the moves ended early. */
  stopped: string | null;
};

const IDLE_MINUTES = 15;
const LOAD_SECONDS = 60;
const ANSWER_SECONDS = 30;
// What a player with a laptop sees: the Play page with its header and information column, the game 1280 x 720.
const PAGE = { width: 1600, height: 784 };

/** Where the player of a game listens: only this account on this computer can reach it. */
export function address(game: string): string {
  const name = `playtest-${game.slice(0, 8)}`;
  if (process.platform === "win32") return `\\\\.\\pipe\\mopan-${name}`;
  const path = join(configDir(), `${name}.sock`);
  return path.length < 100 ? path : join(tmpdir(), `mopan-${name}.sock`); // The system allows no longer ones.
}

/** Runs the player until it's told to close, or nobody has played for a while. */
export async function player([game, url]: string[]): Promise<never> {
  const profile = mkdtempSync(join(tmpdir(), "mopan-playtest-"));
  const path = address(game);
  const tell = (error: string | null, then?: () => void) => process.stdout.write(`${JSON.stringify({ error })}\n`, then);
  const unlink = () => { if (process.platform !== "win32") rmSync(path, { force: true }); };
  let chrome: Chrome | null = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    chrome?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    unlink();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit());
  process.on("exit", close);

  let open: Game;
  try {
    const found = findChrome();
    if (!found) throw new Stop("Playtesting needs Google Chrome on this computer, and it isn't here. Install it, then run this again.");
    chrome = new Chrome(found, profile, () => process.exit());
    open = await Game.open(chrome, url);
    mkdirSync(configDir(), { recursive: true, mode: 0o700 });
    unlink(); // Left by one that was killed.
  } catch (error) {
    tell(messageOf(error), () => process.exit());
    return new Promise<never>(() => undefined);
  }

  let idle: NodeJS.Timeout;
  const rearm = () => {
    clearTimeout(idle);
    idle = setTimeout(() => process.exit(), IDLE_MINUTES * 60_000);
  };
  rearm();
  let last: Promise<unknown> = Promise.resolve();
  const server = createServer({ allowHalfOpen: true }, socket => {
    let text = "";
    socket.setEncoding("utf8").on("data", part => { text += part; }).on("error", () => undefined).on("end", () => {
      const request = JSON.parse(text) as Request;
      if ("close" in request) {
        // Gone before it answers, so that the next one can take its place.
        close();
        return socket.end("{}", () => process.exit());
      }
      last = last.then(async () => {
        rearm();
        socket.end(JSON.stringify(await open.play(request.steps)));
        rearm();
      });
    });
  });
  server.on("error", error => tell(error.message, () => process.exit()));
  server.listen(path, () => tell(null));
  return new Promise<never>(() => undefined);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---- Chrome ----

/** The browser on this computer that can open a game: Chrome, or one made from it. */
export function findChrome(env: Record<string, string | undefined> = process.env, os: string = process.platform,
  exists: (path: string) => boolean = existsSync): string | null {
  if (env.CHROME_PATH) return env.CHROME_PATH;
  let places: string[];
  if (os === "darwin") {
    places = ["Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser"].flatMap(name =>
      ["/", `${homedir()}/`].map(root => `${root}Applications/${name}.app/Contents/MacOS/${name}`));
  } else if (os === "win32") {
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(Boolean);
    places = ["Google\\Chrome\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe"].flatMap(app =>
      roots.map(root => `${root}\\${app}`));
  } else {
    places = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"].flatMap(name =>
      (env.PATH ?? "").split(":").filter(Boolean).map(folder => `${folder}/${name}`));
  }
  return places.find(exists) ?? null;
}

const FLAGS = [
  "--headless=new", "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check", "--disable-sync",
  "--disable-extensions", "--disable-component-update", "--disable-background-networking", "--password-store=basic",
  "--use-mock-keychain", "--mute-audio", "--autoplay-policy=no-user-gesture-required",
  // The game's frame in the page's process: a script set on the page then runs in it too, before the game's own.
  "--disable-site-isolation-trials",
  // 3D where there is no graphics card, as on a server.
  "--enable-unsafe-swiftshader",
];

type Data = any; // The protocol's answers, read where they're used.
type Listener = (params: Data) => void;

/** Chrome, told what to do over its debugging pipe: with this process gone, the pipe closes and so does it. */
class Chrome {
  /** The page that commands go to, once there is one. */
  private page?: string;
  private readonly child: ChildProcess;
  private readonly waiting = new Map<number, { done: (result: Data) => void; fail: (error: Error) => void; late: NodeJS.Timeout }>();
  private readonly listeners = new Map<string, Listener>();
  private ids = 0;
  private heard = false;
  private said = "";
  private gone: Error | null = null;

  constructor(path: string, profile: string, closed: () => void) {
    this.child = spawn(path, [...FLAGS, `--user-data-dir=${profile}`, "about:blank"],
      { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], windowsHide: true });
    const [, , errors, commands, answers] = this.child.stdio as unknown as NodeJS.ReadStream[];
    errors.setEncoding("utf8").on("data", part => { this.said = (this.said + part).slice(-2000); });
    commands.on("error", () => undefined);
    let parts: string[] = [];
    answers.setEncoding("utf8").on("data", (chunk: string) => {
      const ends = chunk.split("\0");
      for (const [index, part] of ends.entries()) {
        parts.push(part);
        if (index === ends.length - 1) break;
        this.hear(parts.join(""));
        parts = [];
      }
    });
    this.child.on("error", error => this.end("Chrome closed.", error.message));
    this.child.on("exit", () => {
      if (this.gone) return;
      const reason = this.said.trim().split("\n").filter(line => /ERROR|FATAL|not supported|denied|permitted/i.test(line)).at(-1);
      this.end("Chrome closed.", reason?.replace(/^\[[^\]]*\]\s*/, "").slice(0, 200));
      if (this.heard) closed();
    });
  }

  /** Nothing more comes from Chrome: what waits for it hears why, and so does what's asked of it later. */
  private end(why: string, reason?: string): void {
    this.gone ??= new Stop(this.heard ? why : `Chrome couldn't start${reason ? ` (${reason})` : ""}. An agent's sandbox often stops it: `
      + "let mopan run outside the sandbox, then run this again.");
    for (const { fail, late } of this.waiting.values()) {
      clearTimeout(late);
      fail(this.gone);
    }
    this.waiting.clear();
    this.close();
  }

  private hear(text: string): void {
    this.heard = true;
    const { id, result, error, method, params } = JSON.parse(text) as Data;
    if (!id) return this.listeners.get(method)?.(params);
    const waiting = this.waiting.get(id);
    this.waiting.delete(id);
    clearTimeout(waiting?.late);
    if (error) waiting?.fail(new Error(error.message));
    else waiting?.done(result);
  }

  on(method: string, listener: Listener): void {
    this.listeners.set(method, listener);
  }

  send(method: string, params: object = {}): Promise<Data> {
    return new Promise((done, fail) => {
      if (this.gone) return fail(this.gone);
      const id = ++this.ids;
      // A game caught in an endless loop holds up its page too: neither ever answers.
      const late = setTimeout(() => this.end("The game stopped responding."), ANSWER_SECONDS * 1000);
      this.waiting.set(id, { done, fail, late });
      (this.child.stdio[3] as Writable).write(`${JSON.stringify({ id, method, params, sessionId: this.page })}\0`);
    });
  }

  /** Opens a page to work with, and gives the ID of its main frame. */
  async open(): Promise<string> {
    await this.send("Browser.setDownloadBehavior", { behavior: "deny" });
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank" });
    this.page = (await this.send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    return targetId;
  }

  /** What an expression comes to in the page, or in one of its frames. */
  async evaluate(expression: string, contextId?: number): Promise<Data> {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate",
      { expression, contextId, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  close(): void {
    this.child.kill("SIGKILL");
  }
}

// ---- The game ----

/** A key as the browser reports it: its value, its place on the keyboard and its old number. */
const KEYS: Record<string, [key: string, code: string, number: number]> = {
  left: ["ArrowLeft", "ArrowLeft", 37], up: ["ArrowUp", "ArrowUp", 38], right: ["ArrowRight", "ArrowRight", 39],
  down: ["ArrowDown", "ArrowDown", 40], space: [" ", "Space", 32], enter: ["Enter", "Enter", 13],
  esc: ["Escape", "Escape", 27], tab: ["Tab", "Tab", 9], backspace: ["Backspace", "Backspace", 8],
  shift: ["Shift", "ShiftLeft", 16], ctrl: ["Control", "ControlLeft", 17], alt: ["Alt", "AltLeft", 18],
};
const SAME: Record<string, string> = { arrowleft: "left", arrowup: "up", arrowright: "right", arrowdown: "down",
  return: "enter", escape: "esc", control: "ctrl" };
const MODIFIERS: Record<string, number> = { alt: 1, ctrl: 2, shift: 8 };

/** The name moves use for a key, or null: arrows, Space and the like, a letter, a digit, or the mouse. */
export function keyName(text: string): string | null {
  const name = text.toLowerCase();
  const known = SAME[name] ?? name;
  return Object.hasOwn(KEYS, known) || known === "mouse" || /^[a-z\d]$/.test(known) ? known : null;
}

/** A letter that's typed has its own case, and may be in no place on the keyboard. */
function keyOf(name: string): [key: string, code: string, number: number] {
  if (Object.hasOwn(KEYS, name)) return KEYS[name];
  if (name === " ") return KEYS.space;
  const letter = name.toUpperCase();
  return /^[A-Z\d]$/.test(letter) ? [name, /\d/.test(name) ? `Digit${name}` : `Key${letter}`, letter.charCodeAt(0)] : [name, "", 0];
}

class Game {
  /** Where scripts run in the game's frame: a new place each time the game loads. */
  private frame = 0;
  private starts = 0;
  private seconds = 0;
  private pointer: Point = [0, 0];
  /** Keys held down, and how long the last one pressed has been: a keyboard repeats it after a moment. */
  private readonly down = new Set<string>();
  private since = 0;
  private readonly errors: string[] = [];

  private constructor(private readonly chrome: Chrome) {}

  static async open(chrome: Chrome, url: string): Promise<Game> {
    const game = new Game(chrome);
    const page = await chrome.open();
    chrome.on("Runtime.executionContextCreated", ({ context }) => {
      if (context.auxData.frameId !== page) game.frame = context.id;
    });
    chrome.on("Runtime.exceptionThrown", ({ exceptionDetails: { exception, executionContextId, text } }) => {
      if (executionContextId === game.frame) game.errors.push(exception?.description ?? exception?.value ?? text);
    });
    chrome.on("Runtime.consoleAPICalled", ({ type, args, executionContextId }) => {
      if (type !== "error" || executionContextId !== game.frame) return;
      game.errors.push(args.map((arg: Data) => arg.description ?? (typeof arg.value === "object" ? JSON.stringify(arg.value) : String(arg.value ?? arg.type))).join(" "));
    });
    // A test is no visit and no Play: the page hears that they were counted, and nobody else does.
    chrome.on("Fetch.requestPaused", ({ requestId }) => void chrome.send("Fetch.fulfillRequest", { requestId, responseCode: 200 }).catch(() => undefined));
    await Promise.all([
      chrome.send("Fetch.enable", { patterns: ["*/api/games/*/play", "https://www.googletagmanager.com/*"].map(urlPattern => ({ urlPattern })) }),
      chrome.send("Emulation.setDeviceMetricsOverride", { ...PAGE, deviceScaleFactor: 1, mobile: false }),
      chrome.send("Emulation.setFocusEmulationEnabled", { enabled: true }),
      chrome.send("Page.enable"),
      chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: `(${clock.toString()})()` }),
      chrome.send("Runtime.enable"),
    ]);
    await chrome.send("Page.navigate", { url });
    await game.still(LOAD_SECONDS);
    const { x, y, width, height } = await game.box();
    game.pointer = [x + width / 2, y + height / 2];
    return game;
  }

  /** The game ready and held: after it opens, and again when it starts itself over. */
  private async still(seconds = 15): Promise<void> {
    if (this.frame && await this.chrome.evaluate("Boolean(window.mopanClock?.held)", this.frame).catch(() => false)) return;
    for (const until = Date.now() + seconds * 1000; ; await sleep(100)) {
      const { ready, failed } = await this.chrome.evaluate("window.mopanGame ?? { ready: 0, failed: null }");
      if (ready > this.starts && this.frame) {
        this.starts = ready;
        break;
      }
      if (failed === null && Date.now() < until) continue;
      const why = failed || this.errors.at(-1);
      throw new Stop(`The game didn't start${failed === null ? ` within ${seconds} seconds` : ""}${why ? `: ${why.slice(0, 300)}` : "."}`);
    }
    await this.chrome.evaluate("mopanClock.hold(), mopanClock.flow(false)", this.frame);
  }

  async play(steps: Step[]): Promise<Reply> {
    let stopped: string | null = null;
    try {
      await this.still();
      // As after a player's first click: the keys go to the game.
      await this.chrome.evaluate('document.querySelector("iframe").focus()');
      if (steps.length) {
        await this.chrome.evaluate("mopanClock.flow(true)", this.frame);
        for (const step of steps) await this.take(step);
        await this.still();
        await this.chrome.evaluate("mopanClock.flow(false)", this.frame);
      }
      await this.chrome.evaluate("mopanClock.shown()", this.frame);
    } catch (error) {
      stopped = messageOf(error);
    }
    let picture: string | null = null;
    let size: Point = [0, 0];
    let ai = false;
    try {
      ai = await this.chrome.evaluate("Boolean(window.mopanGame?.ai) && !(mopanGame.ai = false)");
      const { x, y, width, height } = await this.box();
      size = [width, height];
      picture = (await this.chrome.send("Page.captureScreenshot",
        { format: "jpeg", quality: 90, clip: { x, y, width, height, scale: 1 } })).data;
    } catch (error) {
      stopped ??= messageOf(error);
    }
    const errors = [...new Set(this.errors.splice(0))].map(text => text.slice(0, 400));
    return { picture, size, seconds: this.seconds, errors, ai, stopped };
  }

  /** Where the game is on the page. */
  private box(): Promise<{ x: number; y: number; width: number; height: number }> {
    return this.chrome.evaluate(`(() => {
      const box = document.querySelector("iframe")?.getBoundingClientRect();
      return box ? { x: box.x, y: box.y, width: Math.round(box.width), height: Math.round(box.height) }
        : { x: 0, y: 0, width: innerWidth, height: innerHeight };
    })()`);
  }

  private async take(step: Step): Promise<void> {
    if ("press" in step) for (const key of step.press) await this.press(key);
    else if ("release" in step) for (const key of step.release) await this.release(key);
    else if ("run" in step) await this.run(step.run);
    else if ("scroll" in step) await this.mouse("mouseWheel", step.scroll);
    else {
      const { x, y, width, height } = await this.box();
      if (step.point[0] > width || step.point[1] > height) {
        throw new Stop(`${step.point} is outside the picture, which is ${width}x${height}.`);
      }
      const from = this.pointer;
      const to: Point = [x + step.point[0], y + step.point[1]];
      const moves = Math.max(1, Math.round(step.ms / 16));
      for (let move = 1; move <= moves; move++) {
        this.pointer = [from[0] + (to[0] - from[0]) * move / moves, from[1] + (to[1] - from[1]) * move / moves];
        await this.mouse("mouseMoved");
        await this.run(step.ms / moves);
      }
    }
  }

  /** The game goes on for this long, the last key pressed repeating as on a keyboard. */
  private async run(ms: number): Promise<void> {
    for (let left = ms; left > 0.01;) {
      const key = [...this.down].filter(name => name !== "mouse").at(-1);
      const next = Math.min(left, !key ? 500 : this.since < 500 ? 500 - this.since : 50);
      try {
        await this.chrome.evaluate(`mopanClock.run(${next})`, this.frame);
      } catch {
        await this.still(); // It started itself over, as some do to play again.
        await this.chrome.evaluate("mopanClock.flow(true)", this.frame);
      }
      this.seconds += next / 1000;
      this.since += next;
      left -= next;
      if (key && this.since >= 500) await this.press(key, true);
    }
  }

  private async press(name: string, repeat = false): Promise<void> {
    if (!repeat) {
      this.down.add(name);
      this.since = 0;
    }
    if (name === "mouse") return this.mouse("mousePressed");
    const [key, code, number] = keyOf(name);
    const text = key.length === 1 ? key : name === "enter" ? "\r" : undefined;
    await this.chrome.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, text, autoRepeat: repeat,
      windowsVirtualKeyCode: number, modifiers: this.modifiers() });
  }

  private async release(name: string): Promise<void> {
    this.down.delete(name);
    if (name === "mouse") return this.mouse("mouseReleased");
    const [key, code, number] = keyOf(name);
    await this.chrome.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: number, modifiers: this.modifiers() });
  }

  private async mouse(type: "mouseMoved" | "mousePressed" | "mouseReleased" | "mouseWheel", deltaY = 0): Promise<void> {
    const pressed = type === "mousePressed" || type === "mouseReleased";
    await this.chrome.send("Input.dispatchMouseEvent", { type, x: this.pointer[0], y: this.pointer[1], modifiers: this.modifiers(), deltaX: 0, deltaY,
      button: pressed || this.down.has("mouse") ? "left" : "none", buttons: this.down.has("mouse") ? 1 : 0, clickCount: pressed ? 1 : 0 });
  }

  private modifiers(): number {
    return [...this.down].reduce((sum, name) => sum | (MODIFIERS[name] ?? 0), 0);
  }
}
