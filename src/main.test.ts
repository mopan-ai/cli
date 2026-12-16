import { describe, expect, test } from "bun:test";
import { HttpError, Stop, agentName } from "./api.ts";
import { chmodSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configDir, writeConfig } from "./config.ts";
import { answers, describeQuestion, explain, gameId, gameRow, inputId, parse, promptDocument, type Question } from "./main.ts";
import { LOGO, answerOf, browserCommand, closest, colorOn, columns, gamesTable, help, painted, pick, watched } from "./terminal.ts";

const GAME = "6f1c2a9e-1b2c-4d3e-8f4a-5b6c7d8e9f0a";

describe("arguments", () => {
  test("words are the message and --attach takes the rest", () => {
    expect(parse(["create", "a", "farm game", "--attach", "farm.png", "dog.glb"]))
      .toEqual({ command: "create", args: ["a", "farm game"], attach: ["farm.png", "dog.glb"] });
    expect(parse(["edit", GAME, "bigger", "--attach=one.png", "--attach", "two.png"]))
      .toEqual({ command: "edit", args: [GAME, "bigger"], attach: ["one.png", "two.png"] });
    expect(parse([])).toEqual({ command: "", args: [], attach: [] });
  });

  test("a game is its ID or any Mopan link that holds it", () => {
    expect(gameId(GAME)).toBe(GAME);
    expect(gameId(`https://mopan.ai/workspace/${GAME.toUpperCase()}?tab=play`)).toBe(GAME);
    expect(gameId(`https://mopan.ai/play/${GAME}`)).toBe(GAME);
    expect(() => gameId("farm")).toThrow(Stop);
    expect(() => gameId(undefined)).toThrow(Stop);
  });
});

describe("messages", () => {
  const question = (options: string[] | null, more = false): Question => ({
    token: "t", phase: "initial", approval: null, timeout_s: null,
    questions: [{ id: "q1", text: "Which style?", type: "single", options, default_options: null },
      ...(more ? [{ id: "q2", text: "How long?", type: "text", options: null, default_options: null }] : [])],
  });

  test("an option written exactly chooses it; other words stay words", () => {
    expect(answers(question(["Pixel", "Painted"]), " pixel ")).toEqual([{ question_id: "q1", selected: ["Pixel"] }]);
    expect(answers(question(["Pixel", "Painted"]), "Pixel, but brighter")).toEqual([]);
    expect(answers(question(null), "Pixel")).toEqual([]);
    expect(answers(question(["Pixel"], true), "Pixel")).toEqual([]);
  });

  test("files follow the words as the composer places them", () => {
    expect(promptDocument("Make a farm", [{ asset_id: "a", label: "farm.png", sha256: "f".repeat(64) },
      { asset_id: "b", label: "theme.mp3", sha256: null }])).toEqual({ version: 1, parts: [
      { type: "text", text: "Make a farm" },
      { type: "text", text: " " }, { type: "asset", asset_id: "a", usage_mode: "single", label: "farm.png", sha256: "f".repeat(64) },
      { type: "text", text: " " }, { type: "asset", asset_id: "b", usage_mode: "single", label: "theme.mp3" }] });
  });

  test("the same message to the same task keeps one identity", () => {
    const id = inputId(["task", "", "Make it red"]);
    expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-5[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    expect(inputId(["task", "", "Make it red"])).toBe(id);
    expect(inputId(["task", "token", "Make it red"])).not.toBe(id);
    expect(inputId(["other", "", "Make it red"])).not.toBe(id);
  });
});

describe("what the Agent asks", () => {
  test("an approval names its options exactly and recommends none", () => {
    const lines = describeQuestion(GAME, {
      token: "t", phase: "approval", timeout_s: null, approval: { kind: "3d", always: "Always generate" },
      questions: [{ id: "q1", text: "Generate one 3D file for this game (farm)?", type: "single",
        options: ["Generate", "Don't generate", "Always generate"], default_options: null }],
    });
    expect(lines).toContain(`Options: "Generate", "Don't generate", "Always generate"`);
    expect(lines.at(-1)).toBe(`Reply: mopan reply ${GAME} "<option>"`);
    expect(lines.join("\n")).not.toMatch(/recommend|suggest/i);
  });

  test("questions with a default say when it applies", () => {
    const lines = describeQuestion(GAME, {
      token: "t", phase: "execution", timeout_s: 120, approval: null,
      questions: [{ id: "a", text: "Which palette?", type: "single", options: ["Warm", "Cool"], default_options: ["Warm"] },
        { id: "b", text: "Anything else?", type: "text", options: null, default_options: null }],
    });
    expect(lines).toEqual(["The Mopan Agent asks:", "1. Which palette?", `   Options: "Warm", "Cool"`, "2. Anything else?",
      "With no answer in 2 minutes, it goes with: Warm.", `Reply to all of them in one message: mopan reply ${GAME} "<answer>"`]);
  });
});

describe("refusals", () => {
  const site = "https://mopan.ai";
  test("each says what to do next", () => {
    expect(explain(new HttpError(401, "Invalid token"), site)).toBe("You're signed out. Run: mopan login");
    expect(explain(new HttpError(402, { code: "insufficient_credits", balance: 120.4, required: 400 }), site))
      .toBe("Not enough Credits: a task needs 400 to start. Add Credits at https://mopan.ai/credits, then run this again.");
    expect(explain(new HttpError(402, { code: "insufficient_credits", reason: "model_not_covered", balance: 0, model_label: "GPT" }), site))
      .toBe("Your Credits don't cover GPT. Add Credits at https://mopan.ai/credits, then run this again.");
    expect(explain(new HttpError(403, { code: "invite_required" }), site)).toBe("This account can't make games yet. Open https://mopan.ai to get access.");
    expect(explain(new HttpError(503, { code: "generation_paused" }), site)).toBe("Making games is paused for a moment. Try again later.");
    expect(explain(new HttpError(404, "Game not found"), site)).toBe("Game not found");
    expect(explain(new HttpError(502, undefined), site)).toBe("Mopan couldn't do this (502). Try again in a moment.");
  });
});

describe("this computer", () => {
  test("the config folder follows the platform's convention", () => {
    expect(configDir({ XDG_CONFIG_HOME: "/x" }, "linux")).toBe("/x/mopan");
    expect(configDir({ APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, "win32")).toMatch(/Roaming[\\/]mopan$/);
  });

  test("a config folder it can't write is named, not a crash", () => {
    const locked = mkdtempSync(join(tmpdir(), "mopan-test-"));
    chmodSync(locked, 0o500);
    const saved = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = locked;
    try {
      expect(() => writeConfig({})).toThrow(new Stop(
        `Couldn't save your sign-in in ${join(locked, "mopan")} (EACCES). Allow mopan to write there, then run this again.`));
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved;
      chmodSync(locked, 0o700);
    }
  });

  test("the agent running it names the device", () => {
    expect(agentName({ CLAUDECODE: "1" })).toBe("Claude Code");
    expect(agentName({ CODEX_SANDBOX: "seatbelt" })).toBe("Codex");
    expect(agentName({ CODEX_HOME: "/x" })).toBeNull();
    expect(agentName({})).toBeNull();
  });
});

describe("help", () => {
  test("a person sees the mark beside the name; an agent reads plain lines", () => {
    const person = help({ mark: LOGO, color: true, account: "ada@example.com" });
    expect(person[0]).toBe(LOGO[0]);
    expect(person[1]).toBe(`${LOGO[1].padEnd(13)}\x1b[1mMopan CLI\x1b[22m \x1b[2m0.1.0\x1b[22m`);
    expect(person[3]).toContain("Signed in as ada@example.com");
    expect(person).toContain("\x1b[1mUsage:\x1b[22m");
    const agent = help({ mark: null, color: false, account: null });
    expect(agent.slice(0, 2)).toEqual(["Mopan CLI 0.1.0 · Make every passion playable", "Start with: mopan login"]);
    const text = agent.join("\n");
    expect(text).not.toMatch(/\x1b|[\u2800-\u28ff]/);
    for (const command of ["login", "create", "edit", "playtest", "reply", "wait", "games", "logout"]) expect(text).toContain(`  ${command}`);
    expect(text).toContain("--attach <file>...");
  });

  test("fits a window of 80 columns and 28 rows, with the prompt under it", () => {
    const lines = help({ mark: LOGO, color: false, account: "ada@example.com" });
    expect(lines.length).toBeLessThanOrEqual(27);
    expect(Math.max(...lines.map(columns))).toBeLessThanOrEqual(80);
  });

  test("the mark is painted as a ring, then the stroke through it", () => {
    expect(painted(-1).join("").trim()).toBe("");
    const ring = painted(599).map(row => row.trimEnd());
    expect(ring[0]).toBe("  ⢀⣠⣤⣤⡄");
    expect(ring[2]).toBe(` ⣿${" ".repeat(6)}⣿`);
    expect(painted(Infinity)).toEqual(LOGO);
  });

  test("colour only on a terminal that shows it, and never with NO_COLOR", () => {
    expect(colorOn({}, true)).toBe(true);
    expect(colorOn({ NO_COLOR: "1" }, true)).toBe(false);
    expect(colorOn({ TERM: "dumb" }, true)).toBe(false);
    expect(colorOn({}, false)).toBe(false);
  });

  test("an agent's terminal is not a person's: it gets plain lines and is never asked", () => {
    expect(watched({}, true)).toBe(true);
    expect(watched({ GEMINI_CLI: "1" }, true)).toBe(false);
    expect(watched({ CODEX_SANDBOX: "seatbelt" }, true)).toBe(false);
    expect(colorOn({ CLAUDECODE: "1" }, true)).toBe(false);
  });

  test("a mistyped command names the one it most likely meant", () => {
    const commands = ["login", "logout", "games", "create", "edit", "playtest", "reply", "wait"];
    expect(closest("crate", commands)).toBe("create");
    expect(closest("wiat", commands)).toBe("wait");
    expect(closest("Login", commands)).toBe("login");
    expect(closest("loign", commands)).toBe("login");
    expect(closest("logut", commands)).toBe("logout");
    expect(closest("deploy", commands)).toBeNull();
    expect(closest("x", commands)).toBeNull();
  });
});

describe("a person at a terminal", () => {
  test("signing in opens the link where there is a desktop to open it on", () => {
    const url = "https://mopan.ai/cli/login?code=BCDF-GHJK";
    expect(browserCommand(url, "darwin", {})).toEqual(["open", [url]]);
    expect(browserCommand(url, "win32", {})).toEqual(["rundll32", ["url.dll,FileProtocolHandler", url]]);
    expect(browserCommand(url, "linux", { DISPLAY: ":0" })).toEqual(["xdg-open", [url]]);
    expect(browserCommand(url, "linux", {})).toBeNull();
  });

  test("an option's number or words choose it; anything else is their own answer", () => {
    const single = { type: "single", options: ["Pixel", "Painted", "Paper"] };
    expect(pick(single, "2")).toEqual(["Painted"]);
    expect(pick(single, " paper ")).toEqual(["Paper"]);
    expect(pick(single, "Pixel, but brighter")).toEqual(["Pixel, but brighter"]);
    expect(pick(single, "4")).toBeNull();
    expect(pick(single, "1 3")).toBeNull();
    expect(pick(single, "  ")).toBeNull();
    expect(pick({ type: "multi", options: ["Jump", "Dash", "Swim"] }, "1, 3")).toEqual(["Jump", "Swim"]);
    expect(pick({ type: "text", options: null }, "A fox")).toEqual(["A fox"]);
  });

  test("the answer goes as the question card on mopan.ai sends it", () => {
    const question: Question = { token: "t", phase: "initial", approval: null, timeout_s: null, questions: [
      { id: "q1", text: "How do you play?", type: "single", options: ["Versus the computer", "Two players"], default_options: null },
      { id: "q2", text: "Which board?", type: "single", options: ["Wood", "Stone"], default_options: null }] };
    expect(answerOf(question, [["Two players"], ["Jade"]])).toEqual({
      answers: [{ question_id: "q1", selected: ["Two players"] }, { question_id: "q2", selected: ["Jade"] }],
      content: "How do you play?: Two players\nWhich board?: Jade",
    });
  });
});

describe("the games list", () => {
  const play = "https://mopan.ai/play/57463c7d-0000-4000-8000-000000000000";
  const workspace = "https://mopan.ai/workspace/2bbd530f-0000-4000-8000-000000000000";
  const rows: [string, string, string][] = [["五子棋", "Playable", play], ["Cat Gate: the game of a very patient cat", "Being made", workspace]];

  test("a header over aligned columns, a Chinese character taking two", () => {
    expect([columns("五子棋"), columns("Gomoku"), columns("🐱 Café")]).toEqual([6, 6, 7]);
    expect(gamesTable(rows, { width: Infinity, color: false }).split("\n")).toEqual([
      "Game                                      Status      Link",
      `五子棋                                    Playable    ${play}`,
      `Cat Gate: the game of a very patient cat  Being made  ${workspace}`,
    ]);
    expect(gamesTable([["Pong", "Playable", play]], { width: Infinity, color: true }).split("\n"))
      .toEqual(["\x1b[1mGame  Status    Link\x1b[22m", `Pong  Playable  \x1b[2m${play}\x1b[22m`]);
  });

  test("a long title is cut, and a narrow terminal has each link on a line of its own", () => {
    expect(gamesTable([["A title that goes on for much longer than forty columns", "Playable", play]], { width: Infinity, color: false }))
      .toContain("A title that goes on for much longer th…  Playable");
    const wide = gamesTable(rows, { width: 100, color: false }).split("\n");
    expect(wide[2]).toBe(`Cat Gate: the game of…  Being made  ${workspace}`);
    expect(Math.max(...wide.map(columns))).toBeLessThanOrEqual(100);
    expect(gamesTable(rows, { width: 80, color: false }).split("\n")).toEqual([
      "Game                                      Status",
      "五子棋                                    Playable",
      `  ${play}`,
      "Cat Gate: the game of a very patient cat  Being made",
      `  ${workspace}`,
    ]);
  });

  test("each game links to Play once it can be played, and to its Workspace while someone is needed there", () => {
    const card = { id: "g1", title: " Cat Gate ", playable: true, is_building: false, needs_reply: false };
    expect(gameRow(card, "https://mopan.ai")).toEqual(["Cat Gate", "Playable", "https://mopan.ai/play/g1"]);
    expect(gameRow({ ...card, is_building: true }, "https://mopan.ai")).toEqual(["Cat Gate", "Being made", "https://mopan.ai/workspace/g1"]);
    expect(gameRow({ ...card, needs_reply: true, title: null }, "https://mopan.ai"))
      .toEqual(["Untitled game", "Needs a reply", "https://mopan.ai/workspace/g1"]);
    expect(gameRow({ ...card, playable: false }, "https://mopan.ai")[1]).toBe("Not playable yet");
  });
});
