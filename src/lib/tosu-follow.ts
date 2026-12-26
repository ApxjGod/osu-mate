/* tosu-follow.ts: osu!mate goes along with osu!. While tosu tells what osu! does (tosu-line.ts), the song
 * osu! plays also plays here, at the same place but silent, so the visualizer has something to move to; and
 * every try at a map is kept. It's on as long as the setting `followOsu` is. What the app makes of it is in
 * shell/playing.ts. */
import { api, isTauri } from "./api";
import { type Attempt, AttemptTracker } from "./attempts";
import { startAnalyser } from "./eq";
import { heart } from "./heart";
import { averageIn } from "./heart-stats";
import { mapIndexOf } from "./history";
import { chartMods } from "./mods";
import { hardest } from "./practice";
import { Emitter, store } from "./store";
import { StartHold, STATE, TosuClock, type TosuNow } from "./tosu";
import { tosu } from "./tosu-line";
import { Feel } from "./vis/feel";
import { player } from "../player";

/** ms from one time the song is put right to the next, and how far off it can be */
const EVERY = 100;
const OFF = 90;
/** ms until it's tried again to play it: a browser may not let it before a click */
const PLAY_AGAIN = 1000;
/** ms until a map that isn't in the library is looked for again; it can have been added */
const LOOK_AGAIN = 2000;
/** ms between two looks whether osu! is still open; tosu alone just goes on with the last it knew */
const OSU_OPEN = 2000;

export type FollowStatus =
  | { kind: "off" }
  /** tosu isn't there */
  | { kind: "connecting" }
  /** it is, but no map is */
  | { kind: "waiting" }
  | { kind: "following"; title: string }
  /** the map isn't in the library */
  | { kind: "missing"; title: string };

const inMap = ({ state }: TosuNow): boolean => state === STATE.play || state === STATE.resultScreen;

class Follow {
  /** `play`: a map was started and its song is on (its place in the library). `leave`: it was left again, or
   * osu! was closed (its MD5). `map`: another difficulty ("" for none). `attempt`: a try that was kept. */
  readonly bus = new Emitter<{ status: FollowStatus; map: string; play: number; leave: string; attempt: Attempt; tosu: TosuNow }>();
  status: FollowStatus = { kind: "off" };
  /** how the play is going, for the visualizer */
  readonly feel = new Feel();
  /** what osu! does now; null if it isn't there */
  latest: TosuNow | null = null;

  private readonly tries = new AttemptTracker();
  private readonly clock = new TosuClock();
  private readonly loading = new StartHold();
  private timers: number[] = [];
  private listening = false;

  /** the difficulty that's on, and where it is in the library */
  private md5 = "";
  private map: number | null = null;
  private readonly found = new Map<string, string>();
  private search = { job: 0, at: 0 };
  /** a map was started, and `play` hasn't been said yet */
  private begun = false;
  private triedToPlay = 0;
  /** the player is used for something else until osu! goes on */
  private givenAway = false;

  /** how it is with osu! itself */
  private osu = { seen: false, closed: false, tosuStarted: false };

  get on(): boolean {
    return this.status.kind !== "off";
  }
  get connected(): boolean {
    return !!this.latest;
  }
  get current(): string {
    return this.latest?.md5 ?? "";
  }
  /** What plays here is osu!'s song. */
  get alongside(): boolean {
    return this.connected && !this.givenAway && this.has;
  }
  private get has(): boolean {
    return this.map !== null && player.now?.map === this.map;
  }

  start(): void {
    if (this.on) return;
    this.listen();
    this.tell({ kind: "connecting" });
    tosu.open(this);
    this.timers = [window.setInterval(() => this.sync(), EVERY)];
    if (isTauri) this.timers.push(window.setInterval(() => void this.checkOsu(), OSU_OPEN));
  }
  stop(): void {
    if (!this.on) return;
    this.timers.forEach(clearInterval);
    tosu.close(this);
    this.osu = { seen: false, closed: false, tosuStarted: false };
    this.end();
    this.tell({ kind: "off" });
  }
  /** Only now, as the player and this need each other. */
  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    tosu.bus.on("message", (message) => this.on && !this.osu.closed && this.take(message));
    tosu.bus.on("gone", () => {
      if (!this.on) return;
      this.end();
      this.tell({ kind: "connecting" });
    });
    player.bus.on("track", (track) => {
      if (this.map !== null && track && track.map !== this.map) this.yieldPlayer();
    });
  }
  private tell(status: FollowStatus): void {
    this.status = status;
    this.bus.emit("status", status);
  }

  /** The player is the user's, and to be heard, until there's another map in osu! or one is started. */
  yieldPlayer(): void {
    if (!this.connected) return;
    this.givenAway = true;
    player.setSilent(false);
  }
  private takePlayer(): void {
    this.givenAway = false;
    player.setSilent(true);
  }

  // ── what osu! does ──

  private take(now: TosuNow): void {
    const before = this.latest;
    const at = performance.now();
    this.latest = now;
    if (!before) {
      startAnalyser();
      player.setSilent(true);
    }
    this.watchPlay(now, before, at);
    // by now it can be on another map; it's the one before that was left
    if (before && inMap(before) && !inMap(now)) this.bus.emit("leave", before.md5);

    if (now.md5 !== this.md5) {
      this.takePlayer();
      this.md5 = now.md5;
      this.map = null;
      this.clock.reset();
      this.bus.emit("map", now.md5);
      if (player.playing) player.audio.pause();
      void this.look(now);
    } else if (this.map === null && at - this.search.at > LOOK_AGAIN) void this.look(now);

    this.clock.update(now.live, now.rate, at);
    this.feel.feed(now, at / 1000);
    this.keep(this.tries.feed(now, Date.now()));
    this.bus.emit("tosu", now);
    if (!now.md5 && this.status.kind !== "waiting") this.tell({ kind: "waiting" });
  }

  private watchPlay(now: TosuNow, before: TosuNow | null, at: number): void {
    if (now.state !== STATE.play) {
      this.begun = false;
      this.loading.clear();
    } else if (before?.state === STATE.play) this.loading.update(now.live, at);
    else {
      this.begun = true;
      this.takePlayer();
      this.loading.begin(now.live, before?.md5 === now.md5 ? before.live : null, at);
    }
  }

  /** osu! or tosu isn't there any more. */
  private end(): void {
    const { latest } = this;
    this.keep(this.tries.end(Date.now()));
    this.feel.stop();
    if (this.alongside && player.playing) player.audio.pause();
    if (latest) this.bus.emit("leave", latest.md5);
    this.latest = null;
    this.md5 = "";
    this.map = null;
    this.begun = false;
    this.givenAway = false;
    this.loading.clear();
    this.clock.reset();
    this.search.job++;
    if (latest?.md5) this.bus.emit("map", "");
    player.setSilent(false);
  }

  private async checkOsu(): Promise<void> {
    const open = await api.osuRunning().catch(() => null);
    if (!open || !this.on) return;
    const { osu } = this;
    if (open.lazer || open.stable) {
      osu.seen = true;
      osu.closed = false;
      if (this.latest || osu.tosuStarted || !store.prefs.tosuAutostart) return;
      // once for each time osu! is opened, so it can also be closed again
      osu.tosuStarted = true;
      api.startTosu().catch((error: unknown) => console.warn("[tosu] starting it:", error));
    } else if (osu.seen) {
      // if it never was seen, it can't be seen on this computer
      this.osu = { seen: false, closed: true, tosuStarted: false };
      if (!this.latest) return;
      this.end();
      this.tell({ kind: "waiting" });
    }
  }

  // ── its song ──

  private async look({ md5, artist, title, version }: TosuNow): Promise<void> {
    const job = ++this.search.job;
    this.search.at = performance.now();
    if (!md5) return;
    const id = this.found.get(md5) ?? (await api.mapByMd5(md5).catch(() => null));
    if (id) this.found.set(md5, id);
    if (job !== this.search.job || this.givenAway) return;

    const name = `${artist} - ${title} [${version}]`;
    const map = id ? mapIndexOf(id) : undefined;
    if (map === undefined) {
      if (this.status.kind !== "missing" || this.status.title !== name) this.tell({ kind: "missing", title: name });
      return;
    }
    this.map = map;
    this.tell({ kind: "following", title: name });
    const { set } = store.snap!.maps[map];
    if (player.now?.set === set) return player.selectMap(map);
    const at = this.loading.on ? 0 : this.clock.at(performance.now()) / 1000;
    player.playSet(set, map, [set], { at: Math.max(0, at || 0) });
  }

  /** Puts the song here where it is in osu!. */
  private sync(): void {
    const { latest: now, clock } = this;
    if (!now || !this.alongside) return;
    if (this.begun) {
      this.begun = false;
      this.bus.emit("play", this.map!);
    }
    if (Math.abs(player.rate - now.rate) > 0.001) player.setRate(now.rate);
    player.setPitch(now.pitch);

    const at = performance.now();
    const place = clock.at(at);
    // while the map loads osu! still plays the menu's music; and before the first note there can be a wait
    if (this.loading.on) return this.stand(0);
    const goes = clock.running(at) && !now.paused && now.state !== STATE.resultScreen;
    if (!goes) {
      if (player.playing) this.stand(now.live / 1000, 0);
      return;
    }
    if (place < 0) return this.stand(0);

    const { audio } = player;
    if (player.playing) {
      if (Math.abs(audio.currentTime * 1000 - place) > OFF && !audio.seeking) audio.currentTime = place / 1000;
    } else if (at - this.triedToPlay >= PLAY_AGAIN) {
      this.triedToPlay = at;
      audio.currentTime = place / 1000;
      player.toggle();
    }
  }
  /** The song stops at a place, if it isn't there yet (give or take `off` s). */
  private stand(place: number, off = 0.05): void {
    const { audio } = player;
    if (player.playing) audio.pause();
    if (!audio.seeking && Math.abs(audio.currentTime - place) > off) audio.currentTime = Math.max(0, place);
  }

  // ── the tries ──

  private keep(tries: Attempt[]): void {
    for (const one of tries) {
      void withHardest(one)
        .then(async (whole) => this.bus.emit("attempt", { ...whole, id: await api.saveAttempt(whole) }))
        .catch((error: unknown) => console.warn("[tries] keeping one:", error));
    }
  }
  /** From the heart rate monitor. */
  pulse(bpm: number, contact: boolean | null, spacings: readonly number[] = []): void {
    this.tries.pulse(bpm, contact, spacings);
  }
}

/** A try with a pulse also gets the one in the map's hardest part, for which its chart is needed. */
async function withHardest(one: Attempt): Promise<Attempt> {
  if (!one.heart) return one;
  try {
    const id = await api.mapByMd5(one.md5);
    if (!id) return one;
    const { a, b } = hardest(await api.getChart(id, chartMods([], one.mode)));
    const fast = averageIn(one.heart.samples, a, b);
    return { ...one, heart: { ...one.heart, fast: fast && Math.round(fast * 10) / 10 } };
  } catch {
    return one;
  }
}

export const follow = new Follow();
heart.bus.on("reading", ({ bpm, contact, rr }) => follow.pulse(bpm, contact, rr));
