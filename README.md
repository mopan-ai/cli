# Mopan CLI

`mopan` makes games on [Mopan](https://mopan.ai) from the command line: yourself, or from an agent
such as Claude Code or Codex. The Mopan Agent makes each game, as on mopan.ai, with your account
and Credits.

> **Not released yet.** It isn't on npm, and mopan.ai doesn't take its sign-in so far.

```sh
npm install -g mopan
mopan login
mopan create "A cozy farm game where a dog follows you around"
```

| Command | What it does |
| --- | --- |
| `mopan login` | Sign in: approve the code it shows on mopan.ai. |
| `mopan create "<idea>"` | Make a new game. |
| `mopan edit <game> "<change>"` | Change one of your games. |
| `mopan reply <game> "<answer>"` | Answer the Mopan Agent's question. |
| `mopan wait <game>` | Keep waiting for a game, such as after Ctrl-C. |
| `mopan games` | List your games, with a link to each. |
| `mopan logout` | Sign out on this computer. |

End `create`, `edit` or `reply` with `--attach <file>...` to send files with the message, as on
mopan.ai: pictures, audio, 3D models (GLB), videos, fonts, JSON or CSV data, and documents.
`<game>` is a game's ID or its Mopan link.

`create`, `edit` and `reply` stay with the game until it's ready or the Mopan Agent asks something.
In a terminal you see the Mopan Agent's messages as they come and answer its questions there, by an
option's number or in your own words. Ctrl-C stops watching; the game keeps being made, and
`mopan wait <game>` comes back to it. `mopan login` opens the sign-in page in your browser.

Run by an agent or a script, with no terminal, nothing asks for input. A command prints plain text
that ends with the next command to run, stops at a question with how to reply, waits 9 minutes at
most, and exits 0 when it did what it says or 1 when it couldn't.

## For agents

[`skills/mopan/SKILL.md`](skills/mopan/SKILL.md) teaches an agent to use Mopan well: what to put
in a brief, which files help, and which questions only the person may answer. Put the `mopan`
folder in the agent's skills folder, such as `~/.claude/skills/` for Claude Code.

## Where it keeps things

Signing in stores a token in `~/.config/mopan/config.json` (`$XDG_CONFIG_HOME/mopan`, or
`%APPDATA%\mopan` on Windows), readable only by you. Signing out from Settings on mopan.ai, or
with `mopan logout`, ends it.

## Working on it

TypeScript with no runtime dependencies: [Bun](https://bun.sh) tests and builds it, and Node.js 20 or
later runs the build. In `src/`, `main.ts` has the commands, `terminal.ts` how they look in a terminal
(the help and its mark, the questions, the list of games), `api.ts` the requests and `config.ts` the
file that keeps you signed in.

```sh
bun install
bun test              # unit tests
bun run check         # types
bun run build         # dist/mopan.js, one file
node dist/mopan.js
```

`MOPAN_API_URL` points it at another Mopan server, such as one on your computer.
