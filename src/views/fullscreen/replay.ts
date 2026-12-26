/* replay.ts: who plays on the playfield: nobody, who hits everything, or one of the difficulty's replays, from
 * osu!lazer or from osu! itself. While one is watched it's judged as the game did it: the accuracy up to now,
 * how early or late the last hits were, and each miss a click away. */
import { api, asApiError } from "../../lib/api";
import { date, esc, fixed, num, pct } from "../../lib/format";
import { hitsounds } from "../../lib/hitsounds";
import { t, tn } from "../../lib/i18n";
import { MOD_ORDER, type Mod } from "../../lib/mods";
import { canReplay, type Judged, MISS } from "../../lib/replay";
import { firstAfter } from "../../lib/sorted";
import type { MapRow, OnlineReplayEntry, ReplayData, ReplayEntry } from "../../lib/types";
import { player } from "../../player";
import { type MenuEntry, openMenu, toast } from "../../ui/controls";
import type { Field, Play, Watched } from "../../ui/fields";
import { icon } from "../../ui/icons";
import { fitCanvas } from "../../ui/playfield";
import { RESULT_LOOK } from "../../ui/results";
import { Texts } from "../../ui/texts";
import { clamp } from "../../ui/tween";

/** A replay there is, wherever it comes from. */
interface Source {
  id: string;
  user: string;
  mods: string[];
  rate: number;
  date?: number;
  accuracy?: number;
  read(): Promise<ReplayData>;
}

export type WatchedEntry = ReplayEntry & {
  /** it was played just now, and its id is the file's */
  live?: boolean;
};

const fromLazer = ({ id, user, live, rate = 1, ...entry }: WatchedEntry): Source => ({
  ...entry,
  id,
  rate,
  user: user ?? t("Someone"),
  read: () => (live ? api.liveReplay(id) : api.getReplay(id)),
});
const fromOsu = (entry: OnlineReplayEntry): Source => ({
  ...entry,
  id: `osu:${entry.id}`,
  rate: entry.rate ?? 1,
  user: entry.user ?? t("You"),
  read: async () => {
    const replay = await api.getOnlineReplay(entry.id);
    entry.cached = true;
    return replay;
  },
});

interface Watching {
  source: Source;
  frames: number[];
  /** null while there's no chart, or for a ghost that can't be judged on it */
  seen: Watched | null;
}

/** how long a hit is shown among the last ones, ms */
const RECENT = 3000;
/** where a miss is watched from: this long before it, ms */
const BEFORE_MISS = 2000;
const MOST_GHOSTS = 20;

const OSU = 0;
const shownMods = (mods: readonly string[]): string => mods.filter((mod) => mod !== "CL").join("");
const signed = (value: number, text: string): string => `${value < 0 ? "−" : "+"}${text}`;
const share = (accuracy?: number): string => (accuracy === undefined ? "–" : pct(accuracy));

export interface ReplayHost {
  field(): Field | null;
  misses(times: readonly number[]): void;
  kick(): void;
}

export class Replays {
  static readonly picker = `
    <button class="fs-pick" type="button" data-replay="menu" aria-label="${t("Who plays it")}">
      ${icon("user")}<span><small>${t("Played by")}</small><b class="fs-by"></b></span><i class="fs-by-more num"></i>${icon("chevron-down")}
    </button>`;

  static readonly panel = `
    <div class="fs-replay" hidden>
      <div class="fs-tile fs-acc" data-tip="${t("Judged the way osu!lazer judges it now. Scores from before mid-2025 were judged with older hit windows, so they can come out a little different here.")}">
        <small>${t("Accuracy so far")}</small><b class="num" data-live="acc"></b><span class="num" data-live="judged"></span>
      </div>
      <div class="fs-results num" data-live="results"></div>
      <div class="fs-ghost num" hidden><i></i><span data-live="ghost"></span></div>
      <div class="fs-errors">
        <canvas aria-label="${t("Hit errors")}"></canvas>
        <div class="num"><span>${t("early")}</span><span data-live="lean"></span><span>${t("late")}</span></div>
      </div>
      <div class="fs-misses">
        <small>${t("Misses")}</small><b class="num" data-live="misses"></b>
        <button class="icon-btn sm" type="button" data-replay="before" data-tip="${t("The miss before")}" aria-label="${t("The miss before")}">${icon("chevron-left")}</button>
        <button class="icon-btn sm" type="button" data-replay="next" data-tip="${t("The next miss")}" aria-label="${t("The next miss")}">${icon("chevron-right")}</button>
      </div>
    </div>`;

  private map: MapRow | null = null;
  /** osu!lazer's; null until they're there */
  private lazer: Source[] | null = null;
  /** the player's scores on osu!; null until asked for */
  private online: OnlineReplayEntry[] | "asking" | null = null;
  private watching: Watching | null = null;
  private ghost: Watching | null = null;
  private wish: { mapId: string; source: Source } | null = null;
  private misses: number[] = [];
  private job = 0;
  private readonly texts: Texts;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: ReplayHost,
  ) {
    this.texts = new Texts(root.querySelector(".fs-replay")!);
  }

  /** Watches a replay as soon as the difficulty is there. */
  ask(mapId: string, entry: WatchedEntry): void {
    this.wish = { mapId, source: fromLazer(entry) };
    this.grant();
  }

  /** The difficulty on the playfield; its chart may still be on its way. */
  show(map: MapRow | null): void {
    if (map?.id !== this.map?.id) {
      this.map = map;
      this.lazer = this.online = null;
      this.leave();
      if (map) void this.look(map.id);
    }
    const field = this.host.field();
    if (field && this.watching) this.judge();
    this.render();
    this.grant();
  }

  private grant(): void {
    if (!this.wish || !this.host.field() || this.wish.mapId !== this.map?.id) return;
    const { source } = this.wish;
    this.wish = null;
    void this.watch(source);
  }

  private async look(mapId: string): Promise<void> {
    const found = await api.replaysForMap(mapId).catch(() => []);
    if (mapId !== this.map?.id) return;
    this.lazer = found.map(fromLazer);
    this.render();
  }

  // ── watching one ───────────────────────────────────────────────────────────

  private async read(source: Source): Promise<Watching | null> {
    try {
      const { mode, frames } = await source.read();
      if (mode !== this.map?.mode) throw new Error(t("This replay is of another ruleset."));
      return { source, frames, seen: null };
    } catch (error) {
      toast(t("Couldn't read the replay: {error}", { error: asApiError(error).message }), { kind: "danger", timeout: 5000 });
      return null;
    }
  }

  private async watch(source: Source): Promise<void> {
    const job = ++this.job;
    const next = await this.read(source);
    if (!next || job !== this.job) return;
    this.race(null);
    this.watching = next;
    // at its own speed and with its mods; some of them make another chart, which gets judged once it's there
    player.setRate(source.rate);
    player.setMods(source.mods.filter((mod): mod is Mod => (MOD_ORDER as readonly string[]).includes(mod)));
    this.judge();
    player.audio.currentTime = 0;
    if (!player.playing) player.toggle();
    this.host.kick();
  }

  private play({ source: { mods, rate }, frames }: Watching): Play {
    return { frames, mods, rate, od: this.map!.od };
  }

  private judge(): void {
    const { watching, ghost } = this;
    const seen = (watching && this.host.field()?.watch(this.play(watching))) ?? null;
    if (!watching || !seen) return;
    watching.seen = seen;
    this.misses = seen.replay.judgements.filter(({ result }) => result === MISS).map(({ time }) => time);
    this.host.misses(this.misses);
    hitsounds.setPlay(seen.presses);
    if (ghost) this.race(ghost);
    this.render();
  }

  /** Nobody's play any more. */
  private leave(): void {
    this.job++;
    this.race(null);
    this.watching = null;
    this.misses = [];
    this.host.misses([]);
    hitsounds.setPlay(null);
    this.host.field()?.watch(null);
    this.render();
    this.host.kick();
  }

  private async raceAgainst(source: Source): Promise<void> {
    const { job } = this;
    const next = await this.read(source);
    if (next && job === this.job && this.watching) this.race(next);
  }

  /** A second play's cursor besides the first one's. */
  private race(ghost: Watching | null): void {
    this.ghost = ghost;
    const seen = this.host.field()?.ghost?.(ghost && this.play(ghost), this.watching?.source.mods ?? []);
    if (ghost) ghost.seen = seen ?? null;
    this.root.querySelector<HTMLElement>(".fs-ghost")!.hidden = !ghost;
    this.host.kick();
  }

  // ── what it shows ──────────────────────────────────────────────────────────

  private render(): void {
    const { watching, lazer } = this;
    const by = this.root.querySelector(".fs-by")!;
    const more = this.root.querySelector(".fs-by-more")!;
    if (watching) {
      const { user, accuracy, mods } = watching.source;
      by.textContent = user;
      more.textContent = [share(accuracy), shownMods(mods)].filter(Boolean).join(" · ");
    } else {
      by.textContent = "Autoplay";
      more.textContent = lazer?.length ? tn(lazer.length, "{n} replay", "{n} replays") : "";
    }
    this.root.querySelector<HTMLElement>(".fs-replay")!.hidden = !watching?.seen;
    this.root.classList.toggle("watching", !!watching?.seen);
  }

  /** The combo in the replay; null if there's none. */
  comboAt(ms: number): number | null {
    return this.watching?.seen?.combo.at(ms) ?? null;
  }

  frame(ms: number): void {
    const replay = this.watching?.seen?.replay;
    if (!replay) return;
    const { accuracy, counts, judged } = replay.stats(ms);
    const passed = firstAfter(this.misses, ms);
    this.texts.set({
      acc: judged ? pct(accuracy) : "–",
      judged: judged ? t("{n} judged", { n: num(judged) }) : t("nothing judged yet"),
      misses: this.misses.length ? t("{shown} of {n}", { shown: num(passed), n: num(this.misses.length) }) : t("none"),
    });
    const rows = replay.results.map((result) => {
      const { name, colour } = RESULT_LOOK[result];
      const part = judged ? (counts[result] / judged) * 100 : 0;
      return `<span style="--c:${colour};--part:${part.toFixed(1)}%"><i>${replay.names[result] ?? name}</i><b>${num(counts[result])}</b></span>`;
    });
    this.texts.html("results", rows.join(""));
    if (this.ghost) this.texts.html("ghost", this.lead(this.ghost, ms, judged ? accuracy : null));
    this.errors(replay, ms);
  }

  /** The ghost, and how far ahead of it the play is. */
  private lead({ source, seen }: Watching, ms: number, accuracy: number | null): string {
    const stats = seen?.replay.stats(ms);
    const name = esc([source.user, shownMods(source.mods)].filter(Boolean).join(" "));
    if (!stats?.judged) return name;
    const ahead = accuracy === null ? 0 : accuracy - stats.accuracy;
    const by = Math.abs(ahead) < 0.00005 ? "" : ` · <b class="${ahead > 0 ? "up" : "down"}">${signed(ahead, pct(Math.abs(ahead)))}</b>`;
    return `${name} · ${pct(stats.accuracy)} · ${num(seen!.combo.at(ms))}×${by}`;
  }

  /** The last hits: how early or late each was, and all together. */
  private errors(replay: Judged, ms: number): void {
    const windows = replay.barWindows();
    const box = this.root.querySelector<HTMLElement>(".fs-errors")!;
    box.hidden = !windows.length;
    const sheet = windows.length ? fitCanvas(box.querySelector("canvas")!) : null;
    if (!sheet) return;
    const { ctx, w, h } = sheet;
    const [, widest] = windows[0];
    const x = (offset: number): number => w / 2 + clamp(offset / widest, -1, 1) * (w / 2 - 3);
    const bar = (from: number, to: number, high: number, colour: string, alpha: number): void => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.roundRect(from, (h - high) / 2, to - from, high, 2);
      ctx.fill();
    };
    for (const [result, window] of windows) bar(x(-window), x(window), 6, RESULT_LOOK[result].colour, 0.24);
    const recent = replay.judgements.filter(({ time, tail, offset, result }) => time <= ms && ms - time < RECENT * player.rate && !tail && result !== MISS && !Number.isNaN(offset));
    for (const { time, offset, result } of recent) bar(x(offset) - 1.25, x(offset) + 1.25, h - 8, RESULT_LOOK[result].colour, 1 - (ms - time) / (RECENT * player.rate));
    bar(w / 2 - 0.75, w / 2 + 0.75, h, "#fff", 0.7);
    ctx.globalAlpha = 1;
    if (!recent.length) return this.texts.set({ lean: "" });
    const lean = recent.reduce((sum, { offset }) => sum + offset, 0) / recent.length;
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.moveTo(x(lean) - 5, 0);
    ctx.lineTo(x(lean) + 5, 0);
    ctx.lineTo(x(lean), 6);
    ctx.fill();
    this.texts.set({ lean: t("{ms} ms on average", { ms: signed(lean, fixed(Math.abs(lean / this.watching!.source.rate), 1)) }) });
  }

  // ── picking one ────────────────────────────────────────────────────────────

  click(target: Element): boolean {
    const button = target.closest<HTMLElement>("[data-replay]");
    if (!button) return false;
    if (button.dataset.replay === "menu") this.menu(button);
    else this.toMiss(button.dataset.replay === "next");
    return true;
  }

  private toMiss(next: boolean): void {
    const now = player.audio.currentTime * 1000;
    const starts = this.misses.map((time) => time - BEFORE_MISS);
    // the one that's being watched isn't the one before
    const to = next ? starts.find((start) => start > now + 50) : starts.findLast((start) => start < now - 300);
    if (to === undefined) return;
    player.audio.currentTime = Math.max(0, to) / 1000;
    this.host.kick();
  }

  private menu(anchor: HTMLElement): void {
    const { lazer, online, watching } = this;
    const mode = this.map?.mode;
    const row = (source: Source): MenuEntry => {
      const mods = shownMods(source.mods);
      return {
        label: [source.user, share(source.accuracy), mods].filter(Boolean).join(" · "),
        hint: source.date ? date(source.date) : undefined,
        checked: watching?.source.id === source.id,
        disabled: !canReplay(mode, source.mods),
        action: () => void this.watch(source),
      };
    };
    const entries: MenuEntry[] = [{ group: t("Played by") }, { label: "Autoplay", checked: !watching, action: () => this.leave() }];

    entries.push({ group: t("Replays in osu!lazer") });
    if (lazer?.length) entries.push(...lazer.map(row));
    else entries.push({ label: lazer ? t("No replays of this difficulty in lazer") : t("Looking for replays…"), disabled: true });

    entries.push({ group: t("Your scores on osu!") });
    if (!Array.isArray(online)) {
      const asking = online === "asking";
      entries.push({ label: asking ? t("Asking osu!…") : t("Find your replays on osu!"), icon: "search", disabled: asking, action: () => void this.askOsu(anchor) });
    } else if (!online.length) entries.push({ label: t("No other scores of yours on osu!"), disabled: true });
    else {
      for (const entry of online) {
        const how = !entry.hasReplay ? t("no replay on osu!") : entry.cached ? "" : t("download");
        const { disabled, ...rest } = row(fromOsu(entry)) as Exclude<MenuEntry, "sep" | { group: string }>;
        entries.push({ ...rest, disabled: disabled || !entry.hasReplay, hint: [date(entry.date), how].filter(Boolean).join(" · ") });
      }
    }

    const others = [...(lazer ?? []), ...(Array.isArray(online) ? online.filter(({ hasReplay }) => hasReplay).map(fromOsu) : [])].filter(({ id, mods }) => id !== watching?.source.id && canReplay(mode, mods));
    if (watching && mode === OSU && others.length) {
      entries.push({ group: t("Ghost beside it") }, { label: t("No ghost"), checked: !this.ghost, action: () => this.race(null) });
      for (const source of others.slice(0, MOST_GHOSTS)) entries.push({ ...(row(source) as object), checked: this.ghost?.source.id === source.id, action: () => void this.raceAgainst(source) } as MenuEntry);
    }
    openMenu(anchor, entries, { minWidth: 340 });
  }

  /** The player's scores on osu!, then the menu with them. */
  private async askOsu(anchor: HTMLElement): Promise<void> {
    const mapId = this.map!.id;
    this.online = "asking";
    try {
      const found = await api.onlineReplaysForMap(mapId);
      if (mapId !== this.map?.id) return;
      this.online = found;
      if (anchor.isConnected) this.menu(anchor);
    } catch (error) {
      if (mapId === this.map?.id) this.online = null;
      toast(t("Couldn't ask osu!: {error}", { error: asApiError(error).message }), { kind: "danger", timeout: 5000 });
    }
  }
}
