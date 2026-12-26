/* live.ts: what osu! does, for a page in OBS. It asks tosu itself: osu!mate's window is slowed down while it's
 * behind the game, a source in OBS isn't. */
import { Emitter } from "../lib/emitter";
import { backToStart, readTosu, STATE, StartHold, TosuClock, type TosuNow } from "../lib/tosu";
import { Feel } from "../lib/vis/feel";

const AGAIN_AFTER = 2000;
/** ms from one message to the next that are more than the song trembling */
const MOVES = 30;

/** A map is played, or its results are shown. */
export const inMap = (state: number): boolean => state === STATE.play || state === STATE.resultScreen;

/**
 * Does the map begin with this message? While osu!lazer loads one, the menu's music is still what tosu reports;
 * the time jumps back to the start as the playfield comes in, and stands there until the song does (docs/tosu.md).
 * If that jump wasn't to be seen, the first hit will do, or for a page that was opened during a map (`sawIt` is
 * false) that the song moves.
 */
export function mapBegins(now: TosuNow, before: TosuNow | null, sawIt: boolean): boolean {
  if (before?.md5 !== now.md5) return false;
  if (backToStart(now.live, before.live)) return true;
  const hit = now.play.hits > before.play.hits;
  const moves = !now.paused && now.live >= before.live + MOVES;
  return before.state === STATE.play && (hit || (moves && !sawIt));
}

/** The connection to tosu, made again whenever it's gone. */
class Line {
  private url = "";
  private socket: WebSocket | null = null;

  constructor(
    private readonly said: (now: TosuNow) => void,
    private readonly gone: () => void,
  ) {}

  to(url: string): void {
    if (url === this.url) return;
    this.url = url;
    this.socket?.close();
    this.open();
  }

  private open(): void {
    if (!this.url) return;
    const socket = (this.socket = new WebSocket(this.url));
    socket.onmessage = ({ data }) => {
      const now = this.socket === socket ? readTosu(JSON.parse(data as string)) : null;
      if (now) this.said(now);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.gone();
      setTimeout(() => this.socket === socket && this.open(), AGAIN_AFTER);
    };
  }
}

class Live {
  /** what tosu said last */
  now: TosuNow | null = null;
  /** the map on the screen is really being played, no longer loaded */
  begun = false;
  /** every message; a map that begins; one that's left, by its MD5 */
  readonly bus = new Emitter<{ message: TosuNow; begin: TosuNow; leave: string }>();
  readonly feel = new Feel();
  private readonly clock = new TosuClock();
  private readonly loading = new StartHold();
  private readonly line = new Line((now) => this.take(now), () => this.take(null));
  /** osu! was seen going into this map */
  private sawIt = false;

  /** From this tosu. */
  use(url: string): void {
    this.line.to(url);
  }

  /** What tosu says, or null when it's gone. Also for a play that's made up (arranged.ts). */
  take(now: TosuNow | null): void {
    const before = this.now;
    this.now = now;
    const ms = performance.now();
    if (now?.md5 !== before?.md5) this.clock.reset();
    if (now) this.clock.update(now.live, now.rate, ms);

    const playing = now?.state === STATE.play;
    const played = before?.state === STATE.play;
    if (!now || !playing) this.loading.clear();
    else if (played) this.loading.update(now.live, ms);
    else if (before) this.loading.begin(now.live, before.md5 === now.md5 ? before.live : null, ms);

    if (before && inMap(before.state) && !(now && inMap(now.state))) this.bus.emit("leave", before.md5);
    this.sawIt = playing && (this.sawIt || (!!before && !played));
    const begins = playing && !this.begun && mapBegins(now, before, this.sawIt);
    this.begun = playing && (this.begun || begins);
    if (begins) this.bus.emit("begin", now);

    if (!now) return this.feel.stop();
    this.feel.feed(now, ms / 1000);
    this.bus.emit("message", now);
  }

  /** ms into the song, between two messages as well */
  private at(ms: number): number {
    const at = this.clock.at(ms);
    return Number.isNaN(at) ? this.now?.live ?? 0 : at;
  }

  /** Seconds into osu!'s song, and whether it's on. */
  song(): { pos: number; playing: boolean } | null {
    if (!this.now?.md5) return null;
    const ms = performance.now();
    const at = this.at(ms);
    // before the first second there's only silence, and while a map loads it's the menu's music
    if (this.loading.on || at < 0) return { pos: 0, playing: false };
    return { pos: at / 1000, playing: !this.now.paused && this.now.state !== STATE.resultScreen && this.clock.running(ms) };
  }

  /** How far through the notes, 0 to 1; null outside of a map. */
  progress(): number | null {
    if (!this.now || !inMap(this.now.state)) return null;
    const { firstObject, lastObject } = this.now;
    const first = firstObject ?? 0;
    if (lastObject === null || lastObject <= first) return null;
    return Math.max(0, Math.min(1, (this.at(performance.now()) - first) / (lastObject - first)));
  }
}

export const live = new Live();
