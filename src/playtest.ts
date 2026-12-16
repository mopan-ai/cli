import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpError, Stop, call } from "./api.ts";
import { address, keyName, type Point, type Reply, type Request, type Step } from "./player.ts";

// Playing a game to find what to improve, for an agent: it looks at a picture, sends moves, and gets the
// next picture. The game waits for it in between (see clock.ts), in a Chrome of its own (see player.ts).

const MOST_SECONDS = 30;
const MOVES = [
  "hold Right+Space 300", "tap Enter", "wait 500", "click 640,360", "move 640,360", "drag 200,300 600,300 400", "scroll 300", "type Ada",
];

/** Opens the game from the start, or plays on with `moves`, and saves the picture to look at. */
export async function playtest(game: string, moves: string, { api, site }: { api: string; site: string }): Promise<number> {
  const steps = readMoves(moves);
  let opened: { title: string | null } | null = null;
  let reply: Reply | null;
  if (steps.length) {
    reply = await ask(game, { steps });
    if (!reply) {
      throw new Stop(`The game isn't open: it closes once it has changed, or after a while without moves. To open it from the start, run: mopan playtest ${game}`);
    }
  } else {
    opened = await call<{ title: string | null }>({ api }, "GET", `/api/games/${game}`).catch(error => {
      if (!(error instanceof HttpError && error.status === 404)) throw error;
      throw new Stop(`There's no version of this game to play yet. If it's being made, run: mopan wait ${game}`);
    });
    await ask(game, { close: true });
    await open(game, `${site}/play/${game}`);
    // As far as a player has seen it before they do anything: titles and cards have come in.
    reply = await ask(game, { steps: [{ run: 1000 }] });
    if (!reply) throw new Stop("The game closed as it opened. Run this again.");
  }
  const [width, height] = reply.size;
  if (opened) console.log(`${opened.title?.trim() || "The game"} is open. It waits while you look and think, and runs only during your moves.`);
  if (reply.stopped) console.log(`Stopped: ${reply.stopped}`);
  if (reply.ai) console.log("The game asked for AI here. That needs a signed-in player and their Credits, so a playtest goes on without it.");
  for (const error of reply.errors) console.log(`The game reported an error: ${error}`);
  if (!reply.picture) {
    console.log(`The game isn't on the screen any more. To open it from the start, run: mopan playtest ${game}`);
    return 1;
  }
  console.log(`Picture: ${save(game, Buffer.from(reply.picture, "base64"))}`);
  if (opened) {
    console.log(`\nMoves go one after another, joined with ";". Times are in milliseconds, positions in the picture's ${width}x${height} pixels:`);
    console.log(`  ${MOVES.join("\n  ")}`);
    console.log("Keys: Left, Right, Up, Down, Space, Enter, Esc, Shift, letters and digits. Mouse holds its button where it points.");
  } else console.log(`Played: ${reply.seconds.toFixed(1)} seconds so far`);
  console.log(`Next: look at the picture, then run: mopan playtest ${game} "<moves>"`);
  return reply.stopped ? 1 : 0;
}

/** For a game that has changed: what's open here is how it was before. */
export async function closePlaytest(game: string): Promise<void> {
  await ask(game, { close: true }).catch(() => undefined);
}

/** The steps that moves such as `hold Right 600; tap Space` stand for. */
export function readMoves(text: string): Step[] {
  const steps = text.split(/[;\n]/).map(move => move.trim()).filter(Boolean).flatMap(readMove);
  // A key that the next move holds too stays down between them: running on through a jump.
  steps.forEach((step, index) => {
    const next = steps[index + 1];
    if (!("release" in step) || !next || !("press" in next)) return;
    const kept = step.release.filter(key => next.press.includes(key));
    step.release = step.release.filter(key => !kept.includes(key));
    next.press = next.press.filter(key => !kept.includes(key));
  });
  const ms = steps.reduce((sum, step) => sum + ("run" in step ? step.run : "point" in step ? step.ms : 0), 0);
  if (ms > MOST_SECONDS * 1000) {
    throw new Stop(`That's ${Math.round(ms / 1000)} seconds of play. Send up to ${MOST_SECONDS} at a time, and look at the game in between.`);
  }
  return steps;
}

function readMove(move: string): Step[] {
  const [, name, rest] = /^(\w+)\s*(.*)$/.exec(move) ?? [];
  const at = "(\\d+)\\s*,\\s*(\\d+)";
  const ms = "(\\d+)(?:\\s*ms)?";
  const read = (pattern: string) => new RegExp(`^${pattern}$`, "i").exec(rest ?? "");
  const point = (x: string, y: string): Point => [Number(x), Number(y)];
  // A press long enough for any game to see, and its release before the next one.
  const brief = 80;
  const after = { run: 40 };
  let match: RegExpExecArray | null;
  switch (name?.toLowerCase()) {
    case "hold":
      if (!(match = read(`(\\S+)\\s+${ms}`))) break;
      return [{ press: keys(match[1]) }, { run: Number(match[2]) }, { release: keys(match[1]).toReversed() }];
    case "tap":
      if (!(match = read("(\\S+)"))) break;
      return [{ press: keys(match[1]) }, { run: brief }, { release: keys(match[1]).toReversed() }, after];
    case "wait":
      if (!(match = read(ms))) break;
      return [{ run: Number(match[1]) }];
    case "move":
      if (!(match = read(at))) break;
      return [{ point: point(match[1], match[2]), ms: 16 }];
    case "click":
      if (!(match = read(`${at}(?:\\s+${ms})?`))) break;
      return [{ point: point(match[1], match[2]), ms: 16 }, { press: ["mouse"] }, { run: Number(match[3] ?? brief) }, { release: ["mouse"] }, after];
    case "drag":
      if (!(match = read(`${at}\\s+${at}(?:\\s+${ms})?`))) break;
      return [{ point: point(match[1], match[2]), ms: 16 }, { press: ["mouse"] }, { run: brief },
        { point: point(match[3], match[4]), ms: Number(match[5] ?? 300) }, { release: ["mouse"] }, after];
    case "scroll":
      if (!(match = read("(-?\\d+)"))) break;
      return [{ scroll: Number(match[1]) }, { run: 200 }];
    case "type":
      if (!rest) break;
      return [...rest.replace(/^(["'])(.*)\1$/, "$2")].flatMap(letter => [{ press: [letter] }, { run: 30 }, { release: [letter] }, { run: 30 }]);
  }
  throw new Stop(`"${move}" isn't a move. Moves look like: ${MOVES.join("; ")}`);
}

function keys(text: string): string[] {
  return text.split("+").map(part => {
    const key = keyName(part);
    if (!key) throw new Stop(`"${part}" isn't a key. Keys: Left, Right, Up, Down, Space, Enter, Esc, Shift, letters, digits and Mouse, joined with "+".`);
    return key;
  });
}

/** Starts the game's player, which stays after this command ends, and waits until the game is open. */
async function open(game: string, url: string): Promise<void> {
  const player = spawn(process.execPath, [process.argv[1], "__player", game, url],
    { detached: true, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  const said = await new Promise<string>(done => {
    let text = "";
    player.stdout.setEncoding("utf8").on("data", part => {
      text += part;
      if (text.includes("\n")) done(text);
    }).on("end", () => done(text));
    player.on("error", error => done(JSON.stringify({ error: error.message })));
  });
  player.stdout.destroy();
  player.unref();
  const { error } = said ? JSON.parse(said) as { error: string | null } : { error: "The game's player couldn't start. Run this again." };
  if (error) throw new Stop(error);
}

/** The player's answer, or null when the game isn't open. */
async function ask(game: string, request: Request): Promise<Reply | null> {
  const text = await new Promise<string | null>((done, fail) => {
    let heard = "";
    const socket = connect(address(game), () => socket.end(JSON.stringify(request)));
    socket.setEncoding("utf8").on("data", part => { heard += part; }).on("end", () => done(heard));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (["ENOENT", "ECONNREFUSED", "ECONNRESET", "EPIPE"].includes(error.code ?? "")) done(null);
      else fail(new Stop(`Couldn't reach the open game (${error.code ?? error.message}). Let mopan run outside the sandbox, then run this again.`));
    });
  });
  return text ? JSON.parse(text) as Reply : null;
}

/** Keeps each picture beside the agent's work, where it can look at it, attach it and show it. */
function save(game: string, picture: Buffer): string {
  // Also from inside their folder, where an agent may have gone to attach some.
  const here = process.cwd().replace(/[\\/]mopan-playtest([\\/].*)?$/, "");
  for (const parent of [here, tmpdir()]) {
    const folder = join(parent, "mopan-playtest", game.slice(0, 8));
    try {
      mkdirSync(folder, { recursive: true });
      const ignore = join(parent, "mopan-playtest", ".gitignore");
      if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
      const last = Math.max(0, ...readdirSync(folder).map(name => Number.parseInt(name, 10) || 0));
      const path = join(folder, `${String(last + 1).padStart(3, "0")}.jpg`);
      writeFileSync(path, picture);
      return path;
    } catch {
      // A folder an agent may not write in: the system's temporary one then.
    }
  }
  throw new Stop("Couldn't save the picture here or in the temporary folder. Run mopan where it may write.");
}
