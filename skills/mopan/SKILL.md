---
name: mopan
description: Make, change and playtest browser games with Mopan (mopan.ai) through the mopan command. Use when the person asks you to make a game, to change, try out or improve one of their Mopan games, or mentions Mopan.
---

# Making games with Mopan

The Mopan Agent makes the whole game: its code, art, sound and hosting. Your part is to hand it the
person's brief, pass its questions to them, and bring back the link. Don't write the game yourself.

## Setup

- `mopan --version` shows whether it's installed. If not: `npm install -g @mopan/cli` (Node.js 20 or later).
- Before making or changing a game, run `mopan login`. If it prints a link and a code, give both to
  the person and wait until they say they approved it, then run `mopan login` again.
- If it can't reach Mopan, your sandbox may need to allow network access for `mopan`.

## Making a game

1. `mopan create "<brief>"` makes the game and stays with it until it's ready or the Mopan Agent
   asks something, up to 9 minutes: give the command a 10-minute timeout. `edit`, `reply` and
   `wait` do the same.
2. When it prints a question, answer it from what the person already told you, or ask them. Then
   `mopan reply <game> "<answer>"`.
3. If it says it's still working, or the command was cut off, run the `mopan wait <game>` its
   output names. Don't run `create` again: waiting never repeats work, and another `create`
   makes a second game.
4. When it's done, give the person its Play link and the Mopan Agent's summary. Show them links,
   not IDs.

To change a game, `mopan edit <game> "<change>"`. Put several changes in one message.
`mopan games` lists their games, each with its link, which works wherever a game's ID does.

## Playtesting

`mopan playtest <game>` opens a game for you to play and saves a picture of it. The game waits while
you look and think, and runs only during the moves you send. It needs no sign-in and uses no Credits.

1. Look at the picture, then send moves: `mopan playtest <game> "hold Right 600; tap Space"`. Keep
   them short, and look at each new picture before you send more.
2. Play it as someone new to it: find out from the screen what to do and how, play its main part
   through, lose once on purpose, and start again.
3. Tell the person what gets in a player's way, worst first: what you did, what happened, what you'd
   change, and the picture that shows it. Report only what you saw. You can't hear the game, and it
   waited for you: leave its sound, and how quick a player has to be, to them.
4. Changes use their Credits: ask which ones to make. Send those in one `mopan edit`, with the
   pictures attached, and play the same parts again once it's done. If they want you to keep
   improving it, agree on how many rounds first.

## The brief

- Write it as the person would to a game maker: what the game is, how it plays, how it looks and
  feels. Keep their own words; they carry what they want.
- Leave engines, libraries, files and code to the Mopan Agent: it chooses how to build.
- One game per `create`.

## Files

End `create`, `edit` or `reply` with `--attach <file>...` to send files with the message, as on
mopan.ai: pictures, audio, 3D models (GLB), videos, fonts, JSON or CSV data, and documents (TXT,
Markdown, PDF, Word).

- The Mopan Agent sees pictures and reads documents and data. It can't hear audio or watch video:
  say in the message what each one is for, and describe what matters in a video.
- For a character, attach its picture and say who it is in the game.
- For anything else, such as code or a website, write what matters into a `.md` file and attach it.
- Mopan checks each file before anything starts. If it refuses one, fix or drop it and run again.

## Questions and Credits

- Making games uses the person's Mopan Credits, as on mopan.ai. A finished task says what it used
  and what's left. If Credits run out, tell the person: they add more on mopan.ai.
- A question about generating 3D models is about spending Credits: always ask the person, without
  recommending an option, and pass on their choice. Only an option written exactly approves it.
- Up to three games can be in the making at once.
- Publishing a game, sharing it with the community and deleting it are done on mopan.ai.
