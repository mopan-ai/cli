# Mopan CLI

<p align="center">
  <br>
  <a href="https://mopan.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/mopan-ai/cli/main/.github/mopan-white.svg">
      <img src="https://raw.githubusercontent.com/mopan-ai/cli/main/.github/mopan-black.svg" width="240" alt="Mopan">
    </picture>
  </a>
</p>

Turn any idea into a playable browser game, from your terminal or from an agent such as Claude Code
or Codex. The [Mopan](https://mopan.ai) Agent makes the whole game, with its code, art and sound,
and you get a link to play and share.

![A sentence and a picture of a cat in a terminal, and the platformer Mopan made from them](https://raw.githubusercontent.com/mopan-ai/cli/main/.github/cli.webp)

## Get started

```sh
npm install -g @mopan/cli
mopan login
mopan create "A cozy farm game where a dog follows you around"
```

It needs Node.js 22.20 or later, and uses your Mopan account and Credits.

## Use it from your agent

Give Claude Code, Codex or another agent the Mopan Skill:

```sh
npx skills add mopan-ai/cli
```

Then ask for what you want:

> Use Mopan to make a platformer starring my cat. Play it yourself, and fix what's worst.

## Commands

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

`<game>` is a game's ID or its Mopan link.

- **Files.** End `create`, `edit` or `reply` with `--attach <file>...` to send pictures, audio, 3D
  models (GLB), videos, fonts, JSON or CSV data, or documents.
- **Playtesting.** `playtest` opens a game out of sight, in the Chrome on your computer. An agent
  looks at a picture, sends moves such as `"hold Right 600; tap Space"` and gets the next picture,
  and the game waits while it thinks. It needs no sign-in and uses no Credits.
- **Scripts.** Without a terminal nothing asks for input. A command prints what to run next, and
  exits 0 when it did what it says or 1 when it couldn't.

Signing in keeps a token in `~/.config/mopan/config.json` (`%APPDATA%\mopan` on Windows), readable
only by you. `mopan logout`, or Settings on mopan.ai, ends it.

## Development

TypeScript with no runtime dependencies, built and tested with [Bun](https://bun.sh).

```sh
bun install
bun test              # tests; those of a game in Chrome need Chrome here
bun run check         # types
bun run build         # dist/mopan.js, one file
```

`MOPAN_API_URL` points it at another Mopan server, such as one on your computer.
