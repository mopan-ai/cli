import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { VERSION, agentName } from "./api.ts";
import type { Asked, Question } from "./main.ts";

// How things look in a terminal, and what only a person there sees: an agent or a script reads plain
// lines and is never asked.

/** A person reads the output: a terminal, and not one an agent runs commands in (some give them one). */
export function watched(env: Record<string, string | undefined> = process.env, tty = Boolean(process.stdout.isTTY)): boolean {
  return tty && !agentName(env);
}

/** A person can also answer here. */
export function interactive(): boolean {
  return Boolean(process.stdin.isTTY) && watched();
}

/** Bold and dim where a person reads it, unless NO_COLOR asks for none (no-color.org). */
export function colorOn(env: Record<string, string | undefined> = process.env, tty = Boolean(process.stdout.isTTY)): boolean {
  return watched(env, tty) && !env.NO_COLOR && env.TERM !== "dumb";
}

export function styles(on = colorOn()) {
  const wrap = (code: number) => (text: string) => (on ? `\x1b[${code}m${text}\x1b[22m` : text);
  return { bold: wrap(1), dim: wrap(2) };
}

// ---- Help ----

/** Mopan's mark, after its icon, in braille: a character holds dots two across and four down. */
export const LOGO = [
  "  ⢀⣠⣤⣤⡄⢀⣴⠋",
  " ⣰⠟⠁ ⣠⣴⠟⣅",
  " ⣿ ⣠⣾⡿⠋ ⣿",
  " ⢹⣶⠟⠋ ⢀⣴⠏",
  "⣠⠟⠁⠘⠛⠛⠋⠁",
];

const COMMANDS: [string, string][] = [
  ["login", "Sign in with your Mopan account"],
  ['create "<idea>"', "Make a new game, and follow it until it's ready"],
  ['edit <game> "<change>"', "Change one of your games, by its link or ID"],
  ['reply <game> "<answer>"', "Answer the Mopan Agent's question"],
  ["wait <game>", "Keep waiting for a game"],
  ["games", "List your games, with a link to each"],
  ["logout", "Sign out on this computer"],
];

const EXAMPLES = [
  'mopan create "A cozy farm game where a dog follows you around"',
  'mopan create "A platformer starring my cat" --attach cat.png',
  'mopan edit <game> "Make the jumps floatier"',
];

const FLAGS: [string, string][] = [
  ["--attach <file>...", "Send files: pictures, audio, 3D models, documents"],
  ["-h, --help", "Show this help"],
  ["-v, --version", "Show the version"],
];

/** The help, with the mark beside the name for a person and plain lines for an agent. */
export function help({ mark, color, account }: { mark: string[] | null; color: boolean; account: string | null }): string[] {
  const { bold, dim } = styles(color);
  const title = `${bold("Mopan CLI")} ${dim(VERSION)}`;
  const tagline = "Make every passion playable";
  const status = account ? `Signed in as ${account}` : "Start with: mopan login";
  const beside = ["", title, tagline, dim(status)];
  const table = (rows: [string, string][]) => rows.map(([name, text]) => `  ${name.padEnd(26)}${text}`);
  return [
    ...(mark ? mark.map((row, index) => `${row.padEnd(13)}${beside[index] ?? ""}`.trimEnd()) : [`${title} · ${tagline}`, status]),
    "",
    bold("Usage:"),
    "  mopan <command> [arguments] [--attach <file>...]",
    "",
    bold("Commands:"),
    ...table(COMMANDS),
    "",
    bold("Examples:"),
    ...EXAMPLES.map(example => `  ${dim("$")} ${example}`),
    "",
    bold("Flags:"),
    ...table(FLAGS),
  ];
}

const RING_MS = 600;
const STROKE_MS = 250;

/**
 * When the brush gets to a dot of the mark: round the ring from the lower left, then up the stroke.
 * The mark is 20 dots a side, and the stroke runs up its diagonal, where x + y is 19.
 */
function reached(x: number, y: number): number {
  if (Math.abs(x + y - 19) <= 2) return RING_MS + (x - y + 19) / 38 * STROKE_MS;
  return (Math.atan2(y - 9.5, x - 9.5) / (2 * Math.PI) + 0.625) % 1 * RING_MS;
}

/** The mark as far as it's painted after `ms`. */
export function painted(ms: number): string[] {
  const places = [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [0, 3], [1, 3]]; // Each bit's dot in its character.
  return LOGO.map((row, line) => Array.from(row, (char, column) => {
    const dots = places.reduce((sum, [dx, dy], bit) =>
      char !== " " && char.charCodeAt(0) & 1 << bit && reached(column * 2 + dx, line * 4 + dy) <= ms ? sum | 1 << bit : sum, 0);
    return dots ? String.fromCharCode(0x2800 + dots) : " ";
  }).join(""));
}

/**
 * Prints the help and paints its mark in. The text is there to read from the start; only what fits the
 * window is, though, as a line that has scrolled away can't be painted on. The rest follows.
 */
export async function welcome(lines: (mark: string[]) => string[]): Promise<void> {
  const { columns: width = 0, rows: height = 0 } = process.stdout;
  const fits = height > LOGO.length + 1 && lines(LOGO).every(line => columns(stripVTControlCharacters(line)) <= width);
  if (!fits || !colorOn()) return console.log(lines(LOGO).join("\n"));
  const all = lines(painted(-1));
  const first = all.slice(0, height - 1);
  console.log(first.join("\n"));
  const start = performance.now();
  for (let ms = 0; ms < RING_MS + STROKE_MS;) {
    await sleep(25);
    ms = performance.now() - start;
    process.stdout.write(`\x1b7\x1b[${first.length}A${painted(ms).map(row => `\r${row}`).join("\n")}\x1b8`);
  }
  if (all.length > first.length) console.log(all.slice(first.length).join("\n"));
}

/** The command a mistyped one most likely meant: one slip, or two in a word that starts right. */
export function closest(word: string, choices: string[]): string | null {
  const typed = word.toLowerCase();
  let best: string | null = null;
  let fewest = Infinity;
  for (const choice of choices) {
    const edits = distance(typed, choice);
    const allowed = typed[0] === choice[0] ? 2 : 1;
    if (edits <= allowed && edits < typed.length && edits < fewest) [best, fewest] = [choice, edits];
  }
  return best;
}

/** Edits from one word to another, a swap of two neighbouring letters counting as one. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

// ---- The games list ----

const TWO_COLUMNS = /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;
const NO_COLUMN = /[\p{Mn}\p{Me}\p{Cf}]/u;

/** The terminal columns a text takes: a Chinese, Japanese or Korean character or an emoji takes two. */
export function columns(text: string): number {
  let taken = 0;
  for (const char of text) taken += NO_COLUMN.test(char) ? 0 : TWO_COLUMNS.test(char) ? 2 : 1;
  return taken;
}

function shorten(text: string, room: number): string {
  if (columns(text) <= room) return text;
  let kept = "";
  for (const char of text) {
    if (columns(kept + char) >= room) break;
    kept += char;
  }
  return `${kept.trimEnd()}…`;
}

/**
 * Games under a header, each long title cut. In a terminal too narrow for the links beside the titles,
 * each link goes under its game.
 */
export function gamesTable(games: [title: string, state: string, link: string][], { width, color }: { width: number; color: boolean }): string {
  const { bold, dim } = styles(color);
  const widest = (texts: string[]) => Math.max(...texts.map(columns));
  const states = widest(games.map(([, state]) => state)) + 2;
  const links = widest(games.map(([, , link]) => link));
  const beside = width - states - links - 2 >= 16;
  const room = Math.min(40, Math.max(16, width - states - 2 - (beside ? links : 0)));
  const titles = games.map(([title]) => shorten(title, room));
  const first = widest(["Game", ...titles]) + 2;
  const row = (title: string, state: string, link: string) =>
    title + " ".repeat(first - columns(title)) + (beside ? state.padEnd(states) + link : state);
  return [
    bold(row("Game", "Status", "Link")),
    ...games.map(([, state, link], index) => row(titles[index], state, dim(link)) + (beside ? "" : `\n  ${dim(link)}`)),
  ].join("\n");
}

// ---- The browser ----

/** How this computer opens a link; none where there is no desktop to open it on. */
export function browserCommand(url: string, os: string = process.platform,
  env: Record<string, string | undefined> = process.env): [string, string[]] | null {
  if (os === "darwin") return ["open", [url]];
  if (os === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", url]];
  return env.DISPLAY || env.WAYLAND_DISPLAY ? ["xdg-open", [url]] : null;
}

export function openBrowser(url: string): void {
  const command = browserCommand(url);
  if (!command) return;
  try {
    const child = spawn(command[0], command[1], { stdio: "ignore", detached: true });
    // The link is printed too: opening it is only a convenience.
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // As above.
  }
}

// ---- Following a game ----

/** Time spent watching, on one line that the next message replaces. */
export function progress() {
  const { dim } = styles();
  const started = Date.now();
  let shown = false;
  return {
    show() {
      const seconds = Math.floor((Date.now() - started) / 1000);
      process.stdout.write(`\r\x1b[2K${dim(`Working on it… ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`)}`);
      shown = true;
    },
    clear() {
      if (shown) process.stdout.write("\r\x1b[2K");
      shown = false;
    },
  };
}

/** One question's answer from what a person typed: an option's number or words, or their own words. */
export function pick(asked: Pick<Asked, "type" | "options">, typed: string): string[] | null {
  const text = typed.trim();
  if (!text) return null;
  const options = asked.options ?? [];
  const numbers = text.split(/[\s,，、]+/).filter(Boolean);
  if (options.length && numbers.every(number => /^\d+$/.test(number))) {
    const chosen = [...new Set(numbers.map(number => options[Number(number) - 1]))];
    const fits = chosen.every(Boolean) && (asked.type === "multi" || chosen.length === 1);
    return fits ? chosen : null;
  }
  return [options.find(option => option.trim().toLowerCase() === text.toLowerCase()) ?? text];
}

/** The answer as the question card on mopan.ai sends it: each question's choices, and a line for each. */
export function answerOf(question: Question, picks: string[][]) {
  return {
    answers: question.questions.map((asked, index) => ({ question_id: asked.id, selected: picks[index] })),
    content: question.questions.map((asked, index) => `${asked.text}: ${picks[index].join(", ")}`).join("\n"),
  };
}

/** Asks a person each question in turn. Null when the Mopan Agent stops waiting for it meanwhile. */
export async function ask(question: Question, moved: AbortSignal, interrupt: () => void): Promise<string[][] | null> {
  const { bold, dim } = styles();
  const prompts = createInterface({ input: process.stdin, output: process.stdout });
  prompts.on("SIGINT", interrupt);
  const count = question.questions.length;
  try {
    const picks: string[][] = [];
    for (const [index, asked] of question.questions.entries()) {
      console.log(bold(`The Mopan Agent asks${count > 1 ? ` (${index + 1} of ${count})` : ""}: ${asked.text}`));
      const options = asked.options ?? [];
      options.forEach((option, number) => console.log(`  ${dim(`${number + 1}.`)} ${option}`));
      const prompt = !options.length ? "Your answer: "
        : asked.type === "multi" ? "Type numbers, like 1 3, or your own answer: " : "Type a number or your own answer: ";
      for (;;) {
        const picked = pick(asked, await prompts.question(prompt, { signal: moved }));
        if (picked) {
          picks.push(picked);
          break;
        }
        if (options.length) console.log(dim(`Type 1 to ${options.length}, or your own answer.`));
      }
    }
    return picks;
  } catch (error) {
    if (moved.aborted) return null;
    throw error;
  } finally {
    prompts.close();
  }
}
