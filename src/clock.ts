/// <reference lib="dom" />

declare global {
  interface Window {
    /** On the Play page: how often the game said it was ready, why it couldn't start, and if it asked for AI. */
    mopanGame?: { ready: number; failed: string | null; ai: boolean };
    /** In the game's frame: its time. */
    mopanClock?: { readonly held: boolean; hold(): void; run(ms: number): Promise<void>; flow(on: boolean): Promise<void>; shown(): Promise<void> };
  }
}

/**
 * Runs in the Play page and in the game's frame before any code of theirs, sent as text: it can use
 * nothing from outside itself.
 *
 * An agent looks and thinks for seconds between moves, and a game doesn't wait for that. So the game
 * gets clocks of its own. They are the browser's until it's held. From then on its time stands still,
 * and passes only while `run` does: a 60th of a second at a time, and no faster than a player would see
 * it, so that what the page animates by itself (CSS, sound) keeps up.
 */
export function clock(): void {
  if (window === top) {
    const game: NonNullable<Window["mopanGame"]> = { ready: 0, failed: null, ai: false };
    window.mopanGame = game;
    addEventListener("message", event => {
      const { data, source } = event;
      if (data?.type === "GAME_READY") game.ready++;
      if (data?.type === "GAME_ERROR" && !game.ready) game.failed = String(data.message ?? "");
      // A game's AI is for a signed-in player and their Credits. It hears so here, and the page doesn't ask
      // anyone to sign in.
      if (data?.type === "AI_REQUEST" && data.op !== "hello") {
        game.ai = true;
        event.stopImmediatePropagation();
        (source as Window).postMessage({ type: "AI_EVENT", id: data.id, event: "error", code: "signin_required" }, "*");
      }
    });
    return;
  }

  const FRAME = 1000 / 60;
  const RealDate = Date;
  const realNow = performance.now.bind(performance);
  const later = window.setTimeout.bind(window);
  const dropLater = window.clearTimeout.bind(window);
  const nextFrame = window.requestAnimationFrame.bind(window);
  const dropFrame = window.cancelAnimationFrame.bind(window);

  let held: number | null = null;
  let ids = 0;
  const now = () => held ?? realNow();
  const guard = (run: () => void) => {
    try {
      run();
    } catch (error) {
      reportError(error); // As the browser does: the game's error, and the next callback still runs.
    }
  };

  // Timers and frames wait in the browser's own queue until the game is held, and here after that.
  type Timer = { at: number; every: number | null; run: () => void; native: number };
  const timers = new Map<number, Timer>();
  const frames = new Map<number, { run: FrameRequestCallback; native: number }>();
  const fire = (id: number) => {
    const timer = timers.get(id);
    if (!timer) return;
    if (timer.every === null) timers.delete(id);
    else timer.at = now() + timer.every;
    guard(timer.run);
    if (held === null && timers.has(id)) timer.native = later(() => fire(id), timer.at - now());
  };
  const addTimer = (repeats: boolean) => (handler: TimerHandler, ms = 0, ...args: unknown[]) => {
    const id = ++ids;
    const wait = Math.max(1, Number(ms) || 0);
    const run = typeof handler === "function" ? () => handler(...args) : () => (0, eval)(String(handler));
    timers.set(id, { at: now() + wait, every: repeats ? wait : null, run, native: held === null ? later(() => fire(id), wait) : 0 });
    return id;
  };
  const dropTimer = (id?: number) => {
    const timer = timers.get(Number(id));
    if (timer) dropLater(timer.native);
    timers.delete(Number(id));
  };
  window.setTimeout = addTimer(false) as typeof window.setTimeout;
  window.setInterval = addTimer(true) as typeof window.setInterval;
  window.clearTimeout = dropTimer as typeof window.clearTimeout;
  window.clearInterval = dropTimer as typeof window.clearInterval;
  window.requestAnimationFrame = run => {
    const id = ++ids;
    const native = held === null ? nextFrame(time => {
      frames.delete(id);
      run(time);
    }) : 0;
    frames.set(id, { run, native });
    return id;
  };
  window.cancelAnimationFrame = id => {
    const frame = frames.get(id);
    if (frame) dropFrame(frame.native);
    frames.delete(id);
  };

  performance.now = now;
  const origin = RealDate.now() - realNow();
  window.Date = new Proxy(RealDate, {
    construct: (target, args, as) => Reflect.construct(target, args.length ? args : [origin + now()], as === window.Date ? target : as),
    apply: () => new RealDate(origin + now()).toString(),
    get: (target, key) => (key === "now" ? () => Math.floor(origin + now()) : Reflect.get(target, key)),
  });

  // CSS animations and sound keep time by themselves: they rest with the game, and go on with it.
  const media = new Set<HTMLMediaElement>();
  const contexts = new Set<AudioContext>();
  const resting: (() => unknown)[] = [];
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    media.add(this);
    return play.call(this);
  };
  window.AudioContext = class extends AudioContext {
    constructor(options?: AudioContextOptions) {
      super(options);
      contexts.add(this);
    }
  };
  const flow = async (on: boolean) => {
    const changes: unknown[] = [];
    if (on) for (const start of resting.splice(0)) changes.push(start());
    else {
      for (const animation of document.getAnimations()) {
        if (animation.playState !== "running") continue;
        animation.pause();
        resting.push(() => animation.play());
      }
      for (const element of media) {
        if (element.paused) continue;
        element.pause();
        resting.push(() => play.call(element));
      }
      for (const context of contexts) {
        if (context.state !== "running") continue;
        changes.push(context.suspend());
        resting.push(() => context.resume());
      }
    }
    // Done before anything else happens, unless there's nothing here to play sound with.
    await Promise.race([Promise.allSettled(changes), new Promise(done => later(done, 250))]);
  };

  // Lets everything a callback set off (promises, messages) happen before the next one.
  const channel = new MessageChannel();
  const settled: (() => void)[] = [];
  channel.port1.onmessage = () => settled.shift()?.();
  const settle = () => new Promise<void>(done => {
    settled.push(done);
    channel.port2.postMessage(0);
  });
  const frame = () => new Promise(nextFrame);

  window.mopanClock = {
    get held() {
      return held !== null;
    },
    hold() {
      if (held !== null) return;
      held = realNow();
      for (const timer of timers.values()) dropLater(timer.native);
      for (const waiting of frames.values()) dropFrame(waiting.native);
    },
    async run(ms) {
      if (held === null) return;
      const start = held;
      const began = realNow();
      while (held < start + ms - 0.01) {
        await frame();
        if (realNow() - began < held - start) continue;
        const until: number = Math.min(held + FRAME, start + ms);
        for (;;) {
          let due: [number, Timer] | null = null;
          for (const entry of timers) if (entry[1].at <= until && (!due || entry[1].at < due[1].at)) due = entry;
          if (!due) break;
          held = Math.max(held, due[1].at);
          fire(due[0]);
          await settle();
        }
        held = until;
        const time = held;
        for (const id of [...frames.keys()]) {
          const waiting = frames.get(id);
          frames.delete(id);
          if (waiting) guard(() => waiting.run(time));
        }
        await settle();
      }
    },
    flow,
    /** Once what the game last drew is on the screen. */
    async shown() {
      await frame();
      await frame();
    },
  };
}
