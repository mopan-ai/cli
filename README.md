# Mopan CLI

`mopan` makes games on [Mopan](https://mopan.ai) from the command line: yourself, or from an agent
such as Claude Code or Codex. The Mopan Agent makes each game, as on mopan.ai, with your account
and Credits.

```sh
npm install -g @mopan/cli
mopan login
mopan create "A cozy farm game where a dog follows you around"
```

| Command | What it does |
| --- | --- |
| `mopan login` | Sign in. |
| `mopan create "<idea>"` | Make a new game. |
| `mopan edit <game> "<change>"` | Change a game. |
| `mopan playtest <game>` | Play a game to find what to improve. |
| `mopan reply <game> "<answer>"` | Answer the Mopan Agent's question. |
| `mopan wait <game>` | Wait until a game is ready. |
| `mopan games` | List your games. |
| `mopan logout` | Sign out. |

End `create`, `edit` or `reply` with `--attach <file>...` to send files with the message, as on
mopan.ai: pictures, audio, 3D models (GLB), videos, fonts, JSON or CSV data, and documents.
`<game>` is a game's ID or its Mopan link.

`create`, `edit` and `reply` stay with the game until it's ready or the Mopan Agent asks something.
In a terminal you see the Mopan Agent's messages as they come and answer its questions there, by an
option's number or in your own words. Ctrl-C stops watching; the game keeps being made, and
`mopan wait <game>` comes back to it. `mopan login` opens the sign-in page in your browser.

`playtest` lets an agent play a game and say what to improve. It opens the game out of sight, in the
Chrome on this computer, and saves a picture. The agent looks, sends moves such as
`mopan playtest <game> "hold Right 600; tap Space"`, and gets the next picture; the game waits in
between. It needs no sign-in, uses no Credits and doesn't count as a Play. Pictures go to
`mopan-playtest/` in the current folder, and the game closes after 15 minutes without moves.

Run by an agent or a script, with no terminal, nothing asks for input. A command prints plain text
that ends with the next command to run, stops at a question with how to reply, waits 9 minutes at
most, and exits 0 when it did what it says or 1 when it couldn't.

## For agents

[`skills/mopan/SKILL.md`](skills/mopan/SKILL.md) teaches an agent to use Mopan well: what to put
in a brief, which files help, how to playtest, and which questions only the person may answer. It
comes with the package: copy it to the agent's skills folder. For Claude Code:

```sh
mkdir -p ~/.claude/skills && cp -R "$(npm root -g)/@mopan/cli/skills/mopan" ~/.claude/skills/
```

## Where it keeps things

Signing in stores a token in `~/.config/mopan/config.json` (`$XDG_CONFIG_HOME/mopan`, or
`%APPDATA%\mopan` on Windows), readable only by you. Signing out from Settings on mopan.ai, or
with `mopan logout`, ends it.

## Working on it

TypeScript with no runtime dependencies: [Bun](https://bun.sh) tests and builds it, and Node.js 20 or
later runs the build. In `src/`, `main.ts` has the commands, `terminal.ts` how they look in a terminal
(the help and its mark, the questions, the list of games), `api.ts` the requests and `config.ts` the
file that keeps you signed in. `playtest.ts` reads an agent's moves; `player.ts` is the process that
keeps the game open in Chrome and plays them, and `clock.ts` what makes the game wait.

```sh
bun install
bun test              # tests; those of a game in Chrome need Chrome here
bun run check         # types
bun run build         # dist/mopan.js, one file
node dist/mopan.js
```

`MOPAN_API_URL` points it at another Mopan server, such as one on your computer.
