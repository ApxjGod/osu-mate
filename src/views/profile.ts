import { openUrl } from "@tauri-apps/plugin-opener";
import { coachEvents, xpNow } from "../lib/coach";
import { api, asApiError, osuCoverUrl, thumbUrl } from "../lib/api";
import { esc, MODE_SHORT, num, pct, rankInfo, relativeTime } from "../lib/format";
import { historyNow, loadHistory, mapIndexOf, syncHistory } from "../lib/history";
import { go, goSection } from "../lib/router";
import { keep, kept } from "../lib/kept";
import { saveCard } from "../lib/share-card";
import { store } from "../lib/store";
import type { History, OsuAccount, Play, ProfileExtras } from "../lib/types";
import { reduceMotion, toast } from "../ui/controls";
import { icon } from "../ui/icons";
import { t, tn } from "../lib/i18n";
import { loginWithOsu } from "./settings";

const MODES = ["osu", "taiko", "fruits", "mania"] as const;
type Mode = (typeof MODES)[number];
/** the most best performances the page lists */
const MAX_BEST = 50;

/** osu!'s medal texts are HTML: only their words */
const plain = (html: unknown): string => typeof html === "string"
  ? (new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, " "), "text/html").body.textContent ?? "").replace(/\s+/g, " ").trim()
  : "";

/** The pill under the open mode or tab, moved over from where it was. */
function slidePill(to: Element | null, from: DOMRect | undefined): Promise<unknown> {
  if (!to || !from?.width || reduceMotion()) return Promise.resolve();
  const now = to.getBoundingClientRect();
  if (!now.width || now.left === from.left) return Promise.resolve();
  const pill = to.animate(
    [{ transform: `translateX(${from.left - now.left}px)`, width: `${from.width}px` }, { transform: "none", width: `${now.width}px` }],
    { duration: 280, easing: "cubic-bezier(.3, 1.25, .5, 1)", pseudoElement: "::before" },
  );
  return pill.finished.catch(() => undefined);
}

const OPEN_MODE = '.profile-modes [aria-selected="true"]';
const OPEN_TAB = '.profile-tabs [aria-current="page"]';

/** What render() just changed, for the page's entrances (data-motion in profile.css). */
type Motion = "enter" | "mode" | "tab" | "";

/** the profile as last loaded, for the next time it's opened */
let last: { account: OsuAccount | null; history: History | null; extras: ProfileExtras | null; mode: Mode } | null = null;

export class ProfileView {
  readonly el: HTMLElement;
  private account: OsuAccount | null = null;
  private history: History | null = null;
  private extras: ProfileExtras | null = null;
  private extrasError = false;
  /** the extras are a copy from then: osu! couldn't be reached */
  private savedAt: number | null = null;
  private tab: "overview" | "medals" = "overview";
  private showMoreBest = false;
  private medalQuery = "";
  private medalMode: "all" | "any" | Mode = "all";
  private mode: Mode = "osu";
  private busy = false;
  private html = "";
  private refreshing: Promise<void> | null = null;
  /** the statistics on screen, to count from one to the next */
  private counts = new Map<string, { value: number; text: (v: number) => string }>();
  private counting = 0;
  private offCoach: () => void;
  private click = (event: Event) => void this.onClick(event);

  constructor() {
    this.el = document.createElement("section");
    this.el.className = "view profile-view";
    this.el.addEventListener("click", this.click);
    // a pass while the page is open
    this.offCoach = coachEvents.on("coach", () => this.history && this.render());
    this.el.addEventListener("input", (e) => {
      const input = e.target as HTMLInputElement;
      if (!input.classList.contains("profile-medal-search")) return;
      this.medalQuery = input.value;
      const at = input.selectionStart;
      this.render();
      const next = this.el.querySelector<HTMLInputElement>(".profile-medal-search");
      next?.focus();
      next?.setSelectionRange(at, at);
    });
    // what was there last time, at once; else the heading, while osu! answers
    if (last) {
      ({ account: this.account, history: this.history, extras: this.extras, mode: this.mode } = last);
      this.render("enter");
    } else {
      this.el.innerHTML = `<header class="view-head profile-head"><div><h1 class="view-title">${t("Profile")}</h1><p class="view-sub">${t("Your osu! account and play history")}</p></div></header>`;
    }
    void this.refresh();
  }

  shown(): void {
    void this.refresh();
  }

  destroy(): void {
    this.el.removeEventListener("click", this.click);
    this.offCoach();
  }

  /** Asked twice at once (made, then shown), it loads and draws once. */
  private refresh(force = false): Promise<void> {
    if (this.refreshing && !force) return this.refreshing;
    const run = this.load(force).finally(() => {
      if (this.refreshing === run) this.refreshing = null;
    });
    this.refreshing = run;
    return run;
  }

  private async load(force: boolean): Promise<void> {
    const [account, history] = await Promise.all([
      api.osuAccount().catch(() => null),
      loadHistory(force).catch(() => historyNow()),
    ]);
    this.account = account;
    this.history = history;
    if (account?.mode && MODES.includes(account.mode)) this.mode = account.mode;
    await this.loadExtras();
    last = account ? { account, history, extras: this.extras, mode: this.mode } : null;
    this.render(this.html ? "" : "enter");
  }

  private async loadExtras(): Promise<void> {
    if (!this.account) { this.extras = null; return; }
    const key = `osu-mate:profile:v1:${this.account.id}:${this.mode}`;
    this.savedAt = null;
    try {
      this.extras = await api.getProfileExtras(this.mode);
      this.extrasError = false;
      try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), extras: this.extras })); } catch { /* full: no offline copy then */ }
    } catch {
      // osu! can't be reached: what it said last time
      this.extras = null;
      try {
        const old = JSON.parse(localStorage.getItem(key) ?? "null") as { at: number; extras: ProfileExtras } | null;
        if (old) [this.extras, this.savedAt] = [old.extras, old.at];
      } catch { /* unreadable: as if there were none */ }
      this.extrasError = !this.extras;
    }
  }

  private async onClick(event: Event): Promise<void> {
    const target = (event.target as Element).closest<HTMLElement>("[data-profile-action]");
    if (!target || this.busy) return;
    const action = target.dataset.profileAction;
    if (action === "mode") {
      const mode = target.dataset.mode as Mode;
      if (!MODES.includes(mode) || mode === this.mode) return;
      const from = this.el.querySelector(OPEN_MODE)?.getBoundingClientRect();
      this.mode = mode;
      this.showMoreBest = false;
      // the pill answers the click, the numbers follow once they're loaded
      this.el.querySelector(OPEN_MODE)?.setAttribute("aria-selected", "false");
      target.setAttribute("aria-selected", "true");
      await Promise.all([this.loadExtras(), slidePill(target, from)]);
      if (this.mode === mode) this.render("mode");
    } else if (action === "tab") {
      const tab = target.dataset.tab === "medals" ? "medals" : "overview";
      if (tab === this.tab) return;
      const from = this.el.querySelector(OPEN_TAB)?.getBoundingClientRect();
      this.tab = tab;
      this.render("tab");
      void slidePill(this.el.querySelector(OPEN_TAB), from);
    } else if (action === "more-best") {
      this.showMoreBest = !this.showMoreBest;
      this.render();
    } else if (action === "medal-mode") {
      this.medalMode = target.dataset.mode as ProfileView["medalMode"];
      this.render();
    } else if (action === "medal-goal") {
      const id = Number(target.dataset.medalId);
      const on = !kept("medals").includes(id);
      keep("medals", on ? [...kept("medals"), id] : kept("medals").filter((x) => x !== id));
      this.render();
      toast(on ? t("Set as a goal. It's at the top of your medals now.") : t("No longer a goal"));
    } else if (action === "share") {
      await this.share();
    } else if (action === "medal") {
      this.toggleMedal(target);
    } else if (action === "login") {
      await loginWithOsu();
      await this.refresh(true);
    } else if (action === "refresh") {
      this.busy = true;
      target.setAttribute("aria-busy", "true");
      try {
        this.account = await api.osuRefreshAccount();
        this.history = await loadHistory(true).catch(() => historyNow());
        await this.loadExtras();
        this.render();
      } catch (error) {
        toast(asApiError(error).message);
      } finally { this.busy = false; }
    } else if (action === "sync") {
      this.busy = true;
      target.setAttribute("aria-busy", "true");
      const result = await syncHistory();
      this.busy = false;
      if (!result.ok) toast(result.error.message);
      else {
        toast(t("Synced {n} plays", { n: num(result.summary.added) }));
        this.history = await loadHistory(true).catch(() => historyNow());
        await this.loadExtras();
      }
      this.render();
    } else if (action === "settings") {
      goSection({ name: "settings", section: "osu" });
    } else if (action === "osu-profile" && this.account) {
      await openUrl(`https://osu.ppy.sh/users/${this.account.id}/${this.mode}`);
    } else if (action === "map") {
      const map = this.libraryMap(target.dataset.map ?? "");
      const set = map && this.getSetFor(map.set);
      if (set) go({ name: "set", id: set.id, map: map.id });
    } else if (action === "open-set") {
      const id = target.dataset.set;
      if (id) await openUrl(`https://osu.ppy.sh/beatmapsets/${id}`);
    } else if (action === "open-favourites" && this.account) {
      await openUrl(`https://osu.ppy.sh/users/${this.account.id}/beatmapsets/favourite`);
    }
  }

  private render(motion: Motion = ""): void {
    const account = this.account;
    const mode = this.mode;
    const stats = account ? this.history?.stats[mode] : undefined;
    const name = account?.username ?? this.history?.player?.name ?? t("osu! player");
    const plays = (this.history?.plays ?? []).filter((play) => play.mode === MODES.indexOf(mode)).slice(0, 6);
    const allBest = (this.history?.plays ?? []).filter((play) => play.mode === MODES.indexOf(mode) && play.top !== undefined).sort((a, b) => (a.top ?? 999) - (b.top ?? 999)).slice(0, MAX_BEST);
    const best = allBest.slice(0, this.showMoreBest ? MAX_BEST : 5);
    const latest = plays[0];
    const cover = this.extras?.coverUrl || (latest ? this.cover(latest) : "");
    const avatar = account?.avatar || (account?.id ? `https://a.ppy.sh/${account.id}` : "");
    const before = this.counts;
    this.counts = new Map();
    const html = `
      <header class="view-head profile-head"><div><h1 class="view-title">${t("Profile")}</h1><p class="view-sub">${this.savedAt ? t("osu! can't be reached. Medals and favourites are from {when}.", { when: relativeTime(this.savedAt) }) : t("Your osu! account and play history")}</p></div>
        ${account ? `<div class="profile-actions"><button class="btn" type="button" data-profile-action="share">${icon("download")} ${t("Save as a picture")}</button><button class="btn" type="button" data-profile-action="refresh">${icon("refresh")} ${t("Refresh profile")}</button><button class="btn" type="button" data-profile-action="sync">${icon("download")} ${t("Sync scores")}</button></div>` : ""}</header>
      ${account ? `<section class="profile-hero" style="--profile-cover:url('${esc(cover)}')">
        <div class="profile-identity"><div class="profile-avatar">${avatar ? `<img src="${esc(avatar)}" alt="" />` : esc(name.slice(0, 1).toUpperCase())}</div>
          <div class="profile-who"><h2>${esc(name)}</h2><div class="profile-tags"><span>${esc(account.country ?? t("osu! player"))}</span><span>${MODE_SHORT[MODES.indexOf(mode)]}</span></div></div>
          <button class="btn profile-web" type="button" data-profile-action="osu-profile">${icon("external")} ${t("osu! profile")}</button>
        </div>
      </section>
      ${this.level()}
      <div class="seg-pill profile-modes" role="tablist" aria-label="${t("Ruleset")}">${MODES.map((m, i) => `<button type="button" role="tab" aria-selected="${m === mode}" data-profile-action="mode" data-mode="${m}">${MODE_SHORT[i]}</button>`).join("")}</div>
      <section class="profile-stats" aria-label="${t("Profile statistics")}">
        ${this.stat(t("Performance points"), stats?.pp ?? account.pp, "pp")}
        ${this.stat(t("Global rank"), stats?.rank ?? account.rank, "#")}
        ${this.stat(t("Country rank"), stats?.countryRank ?? account.countryRank, "#")}
        ${this.stat(t("Accuracy"), stats?.accuracy, "%", true)}
        ${this.stat(t("Play count"), stats?.playCount, "")}
        ${this.stat(t("Play time"), stats?.playTime, "time")}
      </section>
      <nav class="seg-tabs profile-tabs" aria-label="${t("Profile sections")}"><button type="button" data-profile-action="tab" data-tab="overview" aria-current="${this.tab === "overview" ? "page" : "false"}">${t("Overview")}</button><button type="button" data-profile-action="tab" data-tab="medals" aria-current="${this.tab === "medals" ? "page" : "false"}">${t("Medals")} ${this.extras ? `<span>${num(this.extras.achievements.filter((m) => m.achieved === true).length)}</span>` : ""}</button></nav>
      ${this.tab === "medals" ? this.medals() : `<section class="profile-lower ${this.extras?.pinned.length ? "with-pinned" : "profile-best-only"}"><div class="profile-panel profile-recent"><div class="profile-panel-head"><h2>${t("Best performances")}</h2><div class="profile-best-actions">${allBest.length > 5 ? `<button class="text-btn" type="button" data-profile-action="more-best">${this.showMoreBest ? t("Show less") : t("Show more")}</button>` : ""}<button class="text-btn" type="button" data-profile-action="sync">${t("Sync scores")}</button></div></div>
        ${best.length ? `<div class="profile-play-list">${best.map((play) => this.play(play, true)).join("")}</div>` : `<div class="profile-empty">${t("No best performances available yet. Sync scores from osu! to load your plays.")}</div>`}
      </div>${this.extras?.pinned.length ? `<div class="profile-panel profile-overview"><div class="profile-panel-head"><h2>${t("Pinned scores")}</h2></div><div class="profile-play-list">${this.extras.pinned.slice(0, 5).map((score) => this.rawScore(score, true)).join("")}</div></div>` : ""}</section>
      <section class="profile-panel profile-favourites"><div class="profile-panel-head"><h2>${t("Favourite beatmaps")}</h2><div class="profile-fav-actions"><span class="profile-fav-count">${this.extras ? t("{n} total", { n: num(this.extras.favouritesTotal) }) : ""}</span><button class="text-btn" type="button" data-profile-action="open-favourites">${t("View all")}</button></div></div>
        ${this.extras?.favourites.length ? `<div class="profile-fav-grid">${this.extras.favourites.slice(0, 12).map((set) => this.favourite(set)).join("")}</div>` : `<div class="profile-empty compact">${this.extrasError ? t("Could not load favourite beatmaps. Try refreshing.") : t("No favourite beatmaps")}</div>`}
      </section>
      <section class="profile-lower profile-recent-lower"><div class="profile-panel"><div class="profile-panel-head"><h2>${t("Recent plays")}</h2></div>
        ${plays.length ? `<div class="profile-play-list">${plays.map((play) => this.play(play)).join("")}</div>` : `<div class="profile-empty">${t("No plays found for this ruleset yet.")}</div>`}
      </div><div class="profile-panel profile-overview"><div class="profile-panel-head"><h2>${t("osu! profile")}</h2></div>
        <div class="profile-rankline"><span>${t("Global rank")}</span><strong>#${stats?.rank ? num(stats.rank) : "—"}</strong></div>
        <div class="profile-rankline"><span>${t("Country rank")}</span><strong>#${stats?.countryRank ? num(stats.countryRank) : "—"}</strong></div>
        <div class="profile-rankline"><span>${t("Maximum combo")}</span><strong>${stats?.maxCombo ? num(stats.maxCombo) : "—"}×</strong></div>
        <p class="profile-note">${t("Profile stats come from osu!. Play history includes synced osu! scores and local lazer records.")}</p>
      </div></section>`}</section>` : `<section class="profile-login card"><div class="profile-login-mark">${icon("radar")}</div><h2>${t("Log in with osu!")}</h2><p>${t("Connect your osu! account to see your profile, ranks and synced plays here.")}</p><button class="btn primary" type="button" data-profile-action="login">${t("Log in with osu!")}</button><button class="text-btn" type="button" data-profile-action="settings">${t("Account settings")}</button></section>`}`;
    // nothing new: what's there stays, with its pictures and whatever is still moving
    if (html === this.html) return void this.el.querySelectorAll("[aria-busy]").forEach((el) => el.removeAttribute("aria-busy"));
    this.html = html;
    this.el.dataset.motion = motion;
    this.el.innerHTML = html;
    if (motion === "enter" || motion === "mode") this.countUp(before);
    else cancelAnimationFrame(this.counting);
  }

  /** The statistics run from what they were to what they are. */
  private countUp(before: ProfileView["counts"]): void {
    cancelAnimationFrame(this.counting);
    if (reduceMotion()) return;
    const runs = [...this.el.querySelectorAll<HTMLElement>("[data-count]")].flatMap((el) => {
      const key = el.dataset.count!;
      const to = this.counts.get(key);
      const from = before.get(key)?.value ?? 0;
      return to && to.value !== from ? [{ el, from, to }] : [];
    });
    const start = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - start) / 750));
      const eased = 1 - (1 - p) ** 4;
      for (const { el, from, to } of runs) el.textContent = to.text(p === 1 ? to.value : from + (to.value - from) * eased);
      if (p < 1) this.counting = requestAnimationFrame(step);
    };
    if (runs.length) step(start);
  }

  /** The level, in all game modes: 10 XP a star for every pass. */
  private level(): string {
    const x = xpNow();
    const [have, need] = [x.xp - x.from, x.to - x.from];
    return `<section class="profile-level" aria-label="${t("Level {n}", { n: num(x.level) })}">
        <div class="profile-level-n num"><small>${t("Level")}</small><b>${num(x.level)}</b></div>
        <div class="profile-level-main">
          <div class="profile-level-row num"><strong>${num(have)} / ${num(need)} XP</strong><span>${t("{n} XP to level {level}", { n: num(need - have), level: num(x.level + 1) })}</span></div>
          <div class="profile-level-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${need}" aria-valuenow="${have}"><i style="width:${((have / need) * 100).toFixed(1)}%"></i></div>
          <div class="profile-level-row num"><span>${t("Every map you pass gives 10 XP per star.")}</span><span>${[tn(x.passes, "{n} pass", "{n} passes"), `${num(x.xp)} XP`, x.last ? t("last pass +{n} XP", { n: num(x.last) }) : ""].filter(Boolean).join(" · ")}</span></div>
        </div>
      </section>`;
  }

  private stat(label: string, value: number | null | undefined, suffix: string, accuracy = false): string {
    const text = (v: number) => accuracy ? pct(v) : suffix === "time" ? this.duration(v) : `${suffix === "#" ? "#" : ""}${num(Math.round(v))}${suffix === "#" ? "" : suffix}`;
    if (value != null) this.counts.set(label, { value, text });
    return `<article class="profile-stat"><span>${label}</span><strong class="num"${value == null ? "" : ` data-count="${esc(label)}"`}>${value == null ? "—" : text(value)}</strong></article>`;
  }

  /** the profile as a picture to post (lib/share-card) */
  private async share(): Promise<void> {
    const s = this.history?.stats[this.mode];
    const mode = MODES.indexOf(this.mode);
    const best = (this.history?.plays ?? []).filter((p) => p.mode === mode && p.top !== undefined && p.pp).sort((a, b) => a.top! - b.top!).slice(0, 5);
    const some = (v: number | null | undefined, f: (n: number) => string) => (v == null ? "—" : f(v));
    await saveCard({
      title: this.account?.username ?? this.history?.player?.name ?? "osu!",
      sub: [MODE_SHORT[mode], this.account?.country].filter(Boolean).join(" · "),
      stats: [
        { label: t("Global rank"), value: some(s?.rank, (n) => `#${num(n)}`) },
        { label: t("Performance points"), value: some(s?.pp, (n) => `${num(Math.round(n))}pp`) },
        { label: t("Accuracy"), value: some(s?.accuracy, (n) => pct(n)) },
        { label: t("Play time"), value: some(s?.playTime, (n) => this.duration(n)) },
      ],
      listTitle: t("Best performances"),
      rows: best.map((p) => {
        const map = p.map ? this.libraryMap(p.map) : undefined;
        const set = map && this.getSetFor(map.set);
        const o = p.beatmap !== undefined ? this.history?.beatmaps[p.beatmap] : undefined;
        return { bg: map?.bg ?? set?.bg, title: set?.title ?? o?.title ?? t("Beatmap"), sub: [set?.artist ?? o?.artist, map?.version ?? o?.version, (p.mods ?? []).filter((m) => m !== "CL").join(""), pct(p.acc, 1)].filter(Boolean).join(" · "), end: `${num(Math.round(p.pp!))}pp` };
      }),
      file: "osu-profile",
    });
  }

  private duration(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return h ? `${num(h)}h ${num(m)}m` : `${num(m)}m`;
  }

  private cover(play: Play): string {
    const map = play.map ? this.libraryMap(play.map) : undefined;
    if (map) {
      const row = this.getSetFor(map.set);
      const bg = map.bg ?? row?.bg;
      if (bg) return thumbUrl(bg, 900);
      if (row?.onlineId) return osuCoverUrl(row.onlineId);
    }
    const online = play.beatmap !== undefined ? this.history?.beatmaps[play.beatmap] : undefined;
    if (online?.setId) return osuCoverUrl(online.setId);
    return "";
  }

  private libraryMap(id: string) {
    const i = mapIndexOf(id);
    return i === undefined ? undefined : store.snap?.maps[i];
  }
  private getSetFor(index: number) { return store.snap?.sets[index]; }

  private play(play: Play, best = false): string {
    const map = play.map ? this.libraryMap(play.map) : undefined;
    const set = map ? this.getSetFor(map.set) : undefined;
    const online = play.beatmap !== undefined ? this.history?.beatmaps[play.beatmap] : undefined;
    const title = set ? `${set.artist} — ${set.title}` : online ? `${online.artist} — ${online.title}` : t("Beatmap");
    const version = map?.version ?? online?.version ?? "";
    const grade = rankInfo(play.rank).label;
    return `<button class="profile-play" type="button" ${play.map ? `data-profile-action="map" data-map="${esc(play.map)}"` : "disabled"}>
      <span class="profile-play-cover">${this.cover(play) ? `<img loading="lazy" src="${esc(this.cover(play))}" alt="" />` : icon("music")}</span>
      <span class="profile-play-info"><strong>${esc(title)}</strong><small>${esc(version)}${version ? " · " : ""}${MODE_SHORT[play.mode] ?? t("Custom")}</small></span>
      <span class="profile-play-result"><strong>${best && play.top ? `#${num(play.top)} · ` : ""}${grade}</strong><small>${pct(play.acc)}${play.pp ? ` · ${num(Math.round(play.pp))}pp` : ""}</small></span>
    </button>`;
  }

  private rawScore(score: Record<string, unknown>, pinned = false): string {
    const beatmap = (score.beatmap ?? {}) as Record<string, unknown>;
    const set = (score.beatmapset ?? {}) as Record<string, unknown>;
    const covers = (set.covers ?? {}) as Record<string, unknown>;
    const title = `${String(set.artist ?? "")} — ${String(set.title ?? t("Beatmap"))}`;
    const version = String(beatmap.version ?? "");
    const pp = typeof score.pp === "number" ? `${num(Math.round(score.pp))}pp` : "";
    const acc = typeof score.accuracy === "number" ? pct(score.accuracy) : "";
    const grade = String(score.rank ?? "");
    const image = String(covers.card ?? covers.cover ?? "");
    const setId = Number(set.id ?? beatmap.beatmapset_id ?? 0);
    return `<button class="profile-play" type="button" ${setId ? `data-profile-action="open-set" data-set="${setId}"` : "disabled"}>
      <span class="profile-play-cover">${image ? `<img loading="lazy" src="${esc(image)}" alt="" />` : icon("music")}</span>
      <span class="profile-play-info"><strong>${esc(title)}</strong><small>${esc(version)}${version ? " · " : ""}${pinned ? t("Pinned") : ""}</small></span>
      <span class="profile-play-result"><strong>${esc(grade)}</strong><small>${acc}${pp ? ` · ${pp}` : ""}</small></span>
    </button>`;
  }

  private favourite(set: Record<string, unknown>): string {
    const covers = (set.covers ?? {}) as Record<string, unknown>;
    const image = String(covers.card ?? covers.cover ?? "");
    const title = `${String(set.artist ?? "")} — ${String(set.title ?? t("Beatmap"))}`;
    const id = Number(set.id ?? 0);
    return `<button class="profile-fav" type="button" ${id ? `data-profile-action="open-set" data-set="${id}"` : "disabled"}>
      <span class="profile-fav-cover">${image ? `<img loading="lazy" src="${esc(image)}" alt="" />` : icon("music")}</span><strong>${esc(title)}</strong><small>${esc(String(set.creator ?? ""))}</small>
    </button>`;
  }

  /** every medal osu! has: the ones still to get first, then the player's own */
  private medals(): string {
    const every = this.extras?.achievements ?? [];
    const q = this.medalQuery.trim().toLowerCase();
    const all = every.filter((m) => (this.medalMode === "all" || (this.medalMode === "any" ? !m.mode : m.mode === this.medalMode)) && (!q || `${plain(m.name)} ${plain(m.description)} ${plain(m.grouping)}`.toLowerCase().includes(q)));
    if (!every.length) return `<section class="profile-panel profile-medals"><h2>${t("Medals")}</h2><div class="profile-empty">${this.extrasError ? t("Could not load medals. Try refreshing.") : t("No medals found on this profile.")}</div></section>`;
    const group = (title: string, list: Record<string, unknown>[], none: string) => `<section class="profile-panel profile-medals"><div class="profile-panel-head"><h2>${title}</h2><span>${num(list.length)}</span></div>
      ${list.length ? `<div class="profile-medal-grid">${list.map((medal) => this.medal(medal)).join("")}</div>` : `<div class="profile-empty compact">${none}</div>`}</section>`;
    const got = every.filter((m) => m.achieved === true).length;
    const aims = every.filter((m) => m.achieved !== true && kept("medals").includes(Number(m.id)));
    const narrow = !!q || this.medalMode !== "all";
    return `<div class="profile-panel profile-medal-top"><div class="profile-panel-head"><h2 class="num">${t("{n} of {all} medals", { n: num(got), all: num(every.length) })}</h2><span class="num">${pct(got / every.length, 0)}</span></div><div class="bt-bar"><i style="width:${(got / every.length) * 100}%"></i></div>
        <div class="profile-medal-tools"><label class="br-search">${icon("search")}<input class="profile-medal-search" type="search" spellcheck="false" value="${esc(this.medalQuery)}" placeholder="${t("Search medals")}" aria-label="${t("Search medals")}" /></label>
        <div class="seg-pill" role="group" aria-label="${t("Ruleset")}">${(["all", "any", ...MODES] as const).map((m) => `<button type="button" data-profile-action="medal-mode" data-mode="${m}" class="${m === this.medalMode ? "active" : ""}">${m === "all" ? t("All") : m === "any" ? t("Any ruleset") : MODE_SHORT[MODES.indexOf(m)]}</button>`).join("")}</div></div>
        <p class="profile-medal-hint">${t("Select a medal to see how to get it.")}</p></div>
      ${aims.length && !narrow ? group(t("Your medal goals"), aims, "") : ""}
      ${group(t("Unobtained"), all.filter((m) => m.achieved !== true), narrow ? t("No medals match.") : t("You have every medal."))}
      ${group(t("Obtained"), all.filter((m) => m.achieved === true), narrow ? t("No medals match.") : t("No medals obtained yet."))}`;
  }

  private medal(medal: Record<string, unknown>): string {
    const image = String(medal.icon_url ?? "");
    return `<button class="profile-medal${medal.achieved === true ? "" : " locked"}" type="button" aria-expanded="false" data-profile-action="medal" data-medal-id="${Number(medal.id)}"><span class="profile-medal-image">${image ? `<img loading="lazy" src="${esc(image)}" alt="" />` : icon("star")}</span><strong>${esc(plain(medal.name) || t("Medal"))}</strong></button>`;
  }

  /** opens a medal's details under it (closing the one open before), without redrawing the page */
  private toggleMedal(card: HTMLElement): void {
    const wasOpen = card.getAttribute("aria-expanded") === "true";
    this.el.querySelector(".profile-medal-detail")?.remove();
    this.el.querySelector('.profile-medal[aria-expanded="true"]')?.setAttribute("aria-expanded", "false");
    if (wasOpen) return;
    const medal = this.extras?.achievements.find((m) => Number(m.id) === Number(card.dataset.medalId));
    if (!medal) return;
    card.setAttribute("aria-expanded", "true");
    const description = plain(medal.description);
    const how = plain(medal.instructions);
    const mode = MODES.indexOf(medal.mode as Mode);
    const date = medal.achieved === true ? String(medal.achieved_at ?? "").slice(0, 10) : "";
    const facts = [plain(medal.grouping), mode >= 0 ? MODE_SHORT[mode] : "", date ? t("Obtained on {date}", { date }) : ""].filter(Boolean);
    card.insertAdjacentHTML("afterend", `<div class="profile-medal-detail" role="status"><strong>${esc(plain(medal.name) || t("Medal"))}</strong>${description ? `<p>${esc(description)}</p>` : ""}
      <h3>${t("How to get it")}</h3><p>${how ? esc(how) : t("osu! doesn't say how to get this medal.")}</p>${facts.length ? `<small>${esc(facts.join(" · "))}</small>` : ""}${medal.achieved === true ? "" : `<button class="btn btn-sm" type="button" data-profile-action="medal-goal" data-medal-id="${Number(medal.id)}">${icon("flag")}${kept("medals").includes(Number(medal.id)) ? t("Remove goal") : t("Set as a goal")}</button>`}</div>`);
    this.el.querySelector(".profile-medal-detail")?.scrollIntoView({ block: "nearest", behavior: reduceMotion() ? "auto" : "smooth" });
  }
}
