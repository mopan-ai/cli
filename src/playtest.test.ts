import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Stop } from "./api.ts";
import { address, findChrome, type Step } from "./player.ts";
import { readMoves } from "./playtest.ts";

describe("moves", () => {
  test("keys are pressed together, for as long as the move says, and let go", () => {
    expect(readMoves("hold Right+Space 300")).toEqual([
      { press: ["right", "space"] }, { run: 300 }, { release: ["space", "right"] }] as Step[]);
    expect(readMoves("tap ArrowUp; wait 500")).toEqual([
      { press: ["up"] }, { run: 80 }, { release: ["up"] }, { run: 40 }, { run: 500 }] as Step[]);
  });

  test("a key held by one move after another stays down between them", () => {
    expect(readMoves("hold Right 300; hold Right+Space 200; hold D 100")).toEqual([
      { press: ["right"] }, { run: 300 }, { release: [] },
      { press: ["space"] }, { run: 200 }, { release: ["space", "right"] },
      { press: ["d"] }, { run: 100 }, { release: ["d"] }] as Step[]);
  });

  test("the mouse clicks, moves, drags and scrolls in the picture's pixels", () => {
    expect(readMoves("click 640, 360")[0]).toEqual({ point: [640, 360], ms: 16 });
    expect(readMoves("click 640,360 900")).toContainEqual({ run: 900 });
    expect(readMoves("drag 200,300 600,300")).toContainEqual({ point: [600, 300], ms: 300 });
    expect(readMoves("move 5,6; hold W+Mouse 600")).toContainEqual({ press: ["w", "mouse"] });
    expect(readMoves("scroll -300")[0]).toEqual({ scroll: -300 });
  });

  test("typing is a key for each letter, in its own case", () => {
    const letters = (moves: string) => readMoves(moves).flatMap(step => ("press" in step ? step.press : []));
    expect(letters("type Ada")).toEqual(["A", "d", "a"]);
    expect(letters('type "你好 1"; tap Enter')).toEqual(["你", "好", " ", "1", "enter"]);
  });

  test("what isn't a move, or is too long, says what to send", () => {
    expect(() => readMoves("jump 300")).toThrow('"jump 300" isn\'t a move. Moves look like: hold Right+Space 300;');
    expect(() => readMoves("hold Right")).toThrow(Stop);
    expect(() => readMoves("tap Jump")).toThrow('"Jump" isn\'t a key.');
    expect(() => readMoves("wait 20000; hold Up 20000")).toThrow("That's 40 seconds of play. Send up to 30 at a time");
    expect(readMoves("")).toEqual([]);
  });
});

test("finds the Chrome on this computer, or one made from it", () => {
  const having = (...paths: string[]) => (path: string) => paths.includes(path);
  expect(findChrome({}, "darwin", having("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")))
    .toBe("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
  expect(findChrome({ PATH: "/usr/bin:/snap/bin" }, "linux", having("/snap/bin/chromium"))).toBe("/snap/bin/chromium");
  expect(findChrome({ ProgramFiles: "C:\\Program Files" }, "win32", having("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe")))
    .toBe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
  expect(findChrome({ PATH: "/usr/bin" }, "linux", () => false)).toBeNull();
  expect(findChrome({ CHROME_PATH: "/opt/chrome" }, "linux", () => false)).toBe("/opt/chrome");
});

// The whole command as Node.js runs it, with the Chrome on this computer and a stand-in for mopan.ai's Play
// page. The game tells how it stands as an error when P is tapped, as a playtest reports those in words.
describe.skipIf(!findChrome())("a game in Chrome", () => {
  const GAME = "6f1c2a9e-1b2c-4d3e-8f4a-5b6c7d8e9f0a";
  const BROKEN = "00000000-1b2c-4d3e-8f4a-5b6c7d8e9f0a";
  const folder = mkdtempSync(join(tmpdir(), "mopan-test-"));
  let server: ReturnType<typeof Bun.serve>;
  let counted = 0;

  const game = `<!doctype html><style>
      body { margin: 0; background: #135 } input { position: fixed; top: 0 }
      #in { width: 50px; height: 50px; background: red; animation: in 600ms linear both } @keyframes in { from { opacity: 0 } }
    </style><div id="in"></div><input><script>
    const now = () => ({ clock: performance.now(), date: Date.now() });
    const start = now(), held = {}, down = {};
    const state = { frames: 0, ticks: 0, presses: 0, repeats: 0, held, at: null, wheel: 0, ai: null, entered: false };
    const frame = () => { state.frames++; requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    setInterval(() => state.ticks++, 100);
    document.getElementById("in").onanimationend = () => { state.entered = true; };
    addEventListener("keydown", ({ key, repeat }) => {
      if (repeat) return state.repeats++;
      state.presses++;
      down[key] = performance.now();
      if (key === "x") throw new Error("It broke");
      if (key === "r") location.reload();
      if (key === "l") for (;;);
      if (key === "i") parent.postMessage({ type: "AI_REQUEST", id: "1", op: "chat" }, "*");
      if (key === "p") console.error("STATE " + JSON.stringify({ ...state, typed: document.querySelector("input").value,
        clock: performance.now() - start.clock, date: Date.now() - start.date }));
    });
    addEventListener("keyup", ({ key }) => { held[key] = performance.now() - down[key]; });
    addEventListener("pointerdown", ({ clientX, clientY }) => { state.at = [clientX, clientY]; });
    addEventListener("wheel", ({ deltaY }) => { state.wheel += deltaY; });
    addEventListener("message", ({ data }) => { if (data.type === "AI_EVENT") state.ai = data.code; });
    parent.postMessage({ type: "GAME_READY" }, "*");
  </script>`;

  beforeAll(async () => {
    await Bun.build({ entrypoints: [join(import.meta.dir, "cli.ts")], target: "node", outdir: folder });
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname === `/api/games/${GAME}` || pathname === `/api/games/${BROKEN}`) return Response.json({ title: "Lantern Run" });
        if (pathname.endsWith("/play") && request.method === "POST") return new Response(String(++counted));
        if (pathname.endsWith("/agent-turn")) return Response.json({ id: "1", status: "completed", question: null, message: null, playable: true });
        const id = /^\/play\/(.+)$/.exec(pathname)?.[1];
        if (!id) return Response.json({ detail: "Not found" }, { status: 404 });
        const html = id === GAME ? game : `<script>parent.postMessage({ type: "GAME_ERROR", message: "No picture of the farm" }, "*")</script>`;
        return new Response(`<!doctype html><style>body { margin: 64px 320px 0 0 } iframe { border: 0; width: 1280px; height: 720px }</style>
          <iframe sandbox="allow-scripts" srcdoc="${html.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe>
          <script>addEventListener("message", ({ data }) => {
            if (data.type === "GAME_READY") fetch("/api/games/${id}/play", { method: "POST" });
            if (data.type === "AI_REQUEST") document.body.textContent = "Sign in";
          })</script>`, { headers: { "Content-Type": "text/html" } });
      },
    });
  });

  afterAll(async () => {
    for (const id of [GAME, BROKEN]) await close(id);
    void server.stop(true);
    rmSync(folder, { recursive: true, force: true });
  });

  const env = () => ({ ...process.env, MOPAN_API_URL: `http://127.0.0.1:${server.port}`, XDG_CONFIG_HOME: join(folder, "config") });

  async function run(args: string[], cwd = folder): Promise<{ code: number; out: string }> {
    const child = Bun.spawn(["node", join(folder, "cli.js"), ...args], { cwd, env: env(), stdout: "pipe", stderr: "pipe" });
    const [out, errors] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code: await child.exited, out: out + errors };
  }
  const mopan = (...args: string[]) => run(["playtest", ...args]);

  /** Ends the game's player as another opening would. */
  async function close(id: string): Promise<void> {
    process.env.XDG_CONFIG_HOME = join(folder, "config");
    await Bun.connect({ unix: address(id), socket: { open: socket => { socket.end('{"close":true}'); }, data: () => undefined } }).catch(() => undefined);
    await sleep(300);
  }

  type State = { frames: number; ticks: number; presses: number; repeats: number; held: Record<string, number>; at: [number, number];
    wheel: number; ai: string; entered: boolean; typed: string; clock: number; date: number };
  /** Sends moves, then has the game tell how it stands. */
  async function play(moves: string): Promise<State & { out: string }> {
    const { out } = await mopan(GAME, `${moves}; tap p`);
    const state = /STATE (.+)/.exec(out)?.[1];
    if (!state) throw new Error(out);
    return { ...JSON.parse(state) as State, out };
  }

  test("opens it, with a picture and how to play on", async () => {
    const { code, out } = await mopan(`http://localhost/play/${GAME}`);
    expect(out).toContain("Lantern Run is open.");
    expect(out).toContain("positions in the picture's 1280x720 pixels");
    expect(out).toContain(`mopan playtest ${GAME} "<moves>"`);
    expect(code).toBe(0);
    const picture = readFileSync(/Picture: (.+)/.exec(out)![1]);
    expect(picture.subarray(0, 3).toString("hex")).toBe("ffd8ff");
    expect(readdirSync(join(folder, "mopan-playtest"))).toContain(".gitignore");
    const pictures = join(folder, "mopan-playtest", GAME.slice(0, 8));
    expect(readdirSync(pictures)).toEqual(["001.jpg"]);
    await run(["playtest", GAME, "wait 100"], pictures);
    expect(readdirSync(pictures).toSorted()).toEqual(["001.jpg", "002.jpg"]);
  }, 60_000);

  test("its time passes only during moves, the same on every clock", async () => {
    const before = await play("wait 500");
    await sleep(1500);
    const after = await play("hold Right 1000");
    // The move, its tap of P before and after, and nothing of the second and a half between.
    expect(after.clock - before.clock).toBeWithin(1119, 1121);
    expect(after.date - before.date).toBeWithin(1118, 1122);
    expect(after.frames - before.frames).toBeWithin(66, 70);
    expect(after.ticks - before.ticks).toBeWithin(11, 13);
    expect(after.held.ArrowRight).toBeWithin(999, 1001);
    expect(after.repeats - before.repeats).toBe(11);
    expect(after.entered).toBe(true);
  }, 30_000);

  test("takes the mouse, the wheel and typing", async () => {
    const state = await play("click 10,10; type Ada; click 640,360; scroll 300");
    expect(state.at).toEqual([640, 360]);
    expect(state.typed).toBe("Ada");
    expect(state.wheel).toBe(300);
    const outside = await mopan(GAME, "click 1400,360");
    expect(outside.out).toContain("Stopped: 1400,360 is outside the picture, which is 1280x720.");
    expect(outside.code).toBe(1);
  }, 30_000);

  test("reports the game's errors, and goes on without its AI", async () => {
    expect((await mopan(GAME, "tap x")).out).toContain("The game reported an error: Error: It broke");
    const { ai, out } = await play("tap i");
    expect(ai).toBe("signin_required");
    expect(out).toContain("The game asked for AI here.");
    expect((await mopan(GAME, "wait 100")).out).not.toContain("AI");
  }, 30_000);

  test("waits again after the game starts itself over", async () => {
    const before = await play("tap r; wait 300");
    expect(before.presses).toBe(1);
    await sleep(800);
    expect((await play("wait 100")).clock - before.clock).toBeWithin(219, 221);
  }, 30_000);

  test("opens it afresh when asked for it without moves, and none of it counts as a Play", async () => {
    await mopan(GAME);
    expect((await play("wait 100")).presses).toBe(1);
    expect(counted).toBe(0);
  }, 60_000);

  test("closes it once it has changed, so that nobody plays the version before", async () => {
    const api = `http://127.0.0.1:${server.port}`;
    mkdirSync(join(folder, "config", "mopan"), { recursive: true });
    writeFileSync(join(folder, "config", "mopan", "config.json"),
      JSON.stringify({ session: { api, site: api, token: "mopan_test", account: { email: null, username: "ada" } } }));
    expect((await mopan(GAME, "wait 100")).code).toBe(0);
    expect((await run(["wait", GAME])).out).toContain("Done.");
    const { code, out } = await mopan(GAME, "wait 100");
    expect(out).toContain(`The game isn't open: it closes once it has changed`);
    expect(code).toBe(1);
  }, 30_000);

  // It takes as long as the player waits for an answer.
  test.skipIf(!process.env.CI)("gives up on a game that hangs, and opens it again", async () => {
    await mopan(GAME);
    const { code, out } = await mopan(GAME, "tap l; wait 500");
    expect(out).toContain("Stopped: The game stopped responding.");
    expect(out).toContain(`To open it from the start, run: mopan playtest ${GAME}`);
    expect(code).toBe(1);
    expect((await mopan(GAME)).code).toBe(0);
  }, 90_000);

  test("says when a game can't be played", async () => {
    const broken = await mopan(BROKEN);
    expect(broken.out).toContain("The game didn't start: No picture of the farm");
    expect(broken.code).toBe(1);
    expect((await mopan(BROKEN, "tap Enter")).out).toContain(`The game isn't open`);
    expect((await mopan(GAME.replace("6f", "7f"))).out).toContain("There's no version of this game to play yet.");
  }, 60_000);
});
