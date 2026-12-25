/* friends.ts — people you add by name: where they stand, what they just played, and the maps where
 * they're just ahead of you; challenges to and from them; and mappers whose new sets you want to
 * hear about. The names stay in osu!mate; osu! is only asked about them. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError } from "../lib/api";
import { beats, readChallenge } from "../lib/challenge";
import { coachMode, coachEvents } from "../lib/coach";
import { needOnline } from "../lib/consent";
import { esc, MODE_LABEL, num, pct, rankInfo, relativeTime, srChip } from "../lib/format";
import { historyNow } from "../lib/history";
import { keep, kept, keptEvents } from "../lib/kept";
import { rankNumber } from "../lib/live";
import { store } from "../lib/store";
import type { Friend, Mapper, OtherScore, Play } from "../lib/types";
import { attachSegIndicator, toast } from "../ui/controls";
import { cardDiffs, onlineCard, previewButton, wireCovers } from "../ui/cards";
import { icon } from "../ui/icons";
import { playPreview, previewEvents, stopPreview, syncPreviews } from "../ui/preview";
import { openSet } from "./actions";
import { clubHtml, copyClub, loadClub, makeClub, takeClub } from "./club";
import { openImport } from "./import";
import { t, tn } from "../lib/i18n";

type Tab = "friends" | "snipe" | "club" | "challenges" | "mappers";
const RULESET = ["osu", "taiko", "fruits", "mania"] as const;
/** asked again only after this long */
const FRESH = 5 * 60_000;
/** friends and mappers at most: each is a few questions to osu! */
const MOST = 30;

const friends = new Map<string, { at: number; f: Friend }>();
const mappers = new Map<number, { at: number; m: Mapper }>();

/** Your best on a difficulty by osu!'s id. */
function mine(beatmap: number, mode: number): Play | undefined {
  return historyNow()?.plays.filter((p) => p.beatmapId === beatmap && p.mode === mode && !p.failed).sort((a, b) => (b.pp ?? 0) - (a.pp ?? 0) || b.score - a.score)[0];
}

export interface Snipe {
  friend: string;
  score: OtherScore;
  you: Play | undefined;
  gap: number;
}

/** Where friends are just ahead: maps you've both played, the smallest gap in pp first. */
export function snipes(list: readonly Friend[], yours: (beatmap: number) => Play | undefined, within = 0.25): Snipe[] {
  const out: Snipe[] = [];
  for (const f of list)
    for (const s of f.best) {
      const you = yours(s.beatmapId);
      if (!you?.pp || !s.pp || you.pp >= s.pp || s.pp > you.pp * (1 + within)) continue;
      out.push({ friend: f.name, score: s, you, gap: s.pp - you.pp });
    }
  return out.sort((a, b) => a.gap - b.gap);
}

export class FriendsView {
  readonly el: HTMLElement;
  private tab: Tab = "friends";
  private busy = false;
  private errors = new Map<string, string>();
  private offs: (() => void)[] = [];

  constructor() {
    this.el = document.createElement("section");
    this.el.className = "view friends-view";
    this.el.innerHTML = `
      <header class="view-head"><div class="view-head-text"><h1 class="view-title">${t("Friends")}</h1><div class="view-sub num"></div></div>
        <form class="view-tools fr-add"><label class="br-search">${icon("user")}<input name="who" type="text" maxlength="30" spellcheck="false" autocomplete="off" /></label><button class="btn btn-primary" type="submit">${icon("plus")}<span></span></button>
        <button class="icon-btn" type="button" data-act="again" data-tip="${t("Refresh")}" aria-label="${t("Refresh")}">${icon("refresh")}</button></form></header>
      <nav class="seg-tabs tr-tabs" aria-label="${t("Friends")}">
        <button type="button" data-tab="friends">${t("Friends")}</button><button type="button" data-tab="snipe">${t("Snipe list")}</button><button type="button" data-tab="challenges">${t("Challenges")}</button><button type="button" data-tab="club">${t("Club")}</button><button type="button" data-tab="mappers">${t("Followed mappers")}</button>
      </nav>
      <div class="tr-body"></div>`;
    wireCovers(this.el);
    this.el.addEventListener("click", (e) => void this.click(e.target as Element));
    this.el.querySelector("form")!.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.add();
    });
    const sync = () => syncPreviews(this.el);
    previewEvents.add(sync);
    this.offs.push(() => previewEvents.delete(sync), keptEvents.on("kept", (k) => (k === "challenges" || k === "club") && !this.el.hidden && this.render()), coachEvents.on("coach", () => !this.el.hidden && this.render()));
    attachSegIndicator(this.el.querySelector<HTMLElement>(".tr-tabs")!);
    this.render();
  }

  shown(): void {
    this.render();
    void this.load(false);
  }
  hidden(): void {
    stopPreview();
  }
  destroy(): void {
    this.hidden();
    this.offs.forEach((off) => off());
  }

  private key = (id: number): string => `${id}/${coachMode()}`;

  private async load(force: boolean): Promise<void> {
    if (this.tab === "club") return loadClub(force, () => !this.el.hidden && this.tab === "club" && this.render());
    const mode = RULESET[coachMode()];
    const people = kept("friends");
    const makers = kept("mappers");
    if (this.busy || (!people.length && !makers.length) || !(await needOnline())) return;
    this.busy = true;
    this.errors.clear();
    this.render();
    const old = (at: number | undefined) => force || !at || Date.now() - at > FRESH;
    // one after the other: osu! asks programs to go easy
    for (const p of people) {
      const k = this.key(p.id);
      if (!old(friends.get(k)?.at)) continue;
      try {
        friends.set(k, { at: Date.now(), f: await api.osuFriend(p.name, mode) });
      } catch (e) {
        this.errors.set(k, asApiError(e).message);
      }
      this.render();
    }
    if (this.tab === "mappers")
      for (const m of makers) {
        if (!old(mappers.get(m.id)?.at)) continue;
        try {
          mappers.set(m.id, { at: Date.now(), m: await api.osuMapper(m.name) });
        } catch (e) {
          this.errors.set(`m${m.id}`, asApiError(e).message);
        }
      }
    this.busy = false;
    this.render();
  }

  private async add(): Promise<void> {
    const input = this.el.querySelector<HTMLInputElement>(".fr-add input")!;
    const text = input.value.trim();
    if (!text) return;
    if (this.tab === "challenges") {
      if (addChallenge(text)) input.value = "";
      else toast(t("That isn't a challenge link."), { kind: "danger" });
      return;
    }
    if (takeClub(text)) return void ((input.value = ""), this.render(), this.load(true));
    const maker = this.tab === "mappers";
    if ((maker ? kept("mappers") : kept("friends")).length >= MOST) return void toast(t("{n} is the most osu!mate follows at once.", { n: MOST }));
    if (!(await needOnline())) return;
    const btn = this.el.querySelector<HTMLButtonElement>(".fr-add [type=submit]")!;
    btn.disabled = true;
    try {
      if (maker) {
        const m = await api.osuMapper(text);
        mappers.set(m.id, { at: Date.now(), m });
        if (!kept("mappers").some((x) => x.id === m.id)) keep("mappers", [...kept("mappers"), { id: m.id, name: m.name, seen: Date.now() }]);
      } else {
        const f = await api.osuFriend(text, RULESET[coachMode()]);
        friends.set(this.key(f.id), { at: Date.now(), f });
        if (!kept("friends").some((x) => x.id === f.id)) keep("friends", [...kept("friends"), { id: f.id, name: f.name }]);
      }
      input.value = "";
      this.render();
    } catch (e) {
      toast(asApiError(e).message, { kind: "danger" });
    } finally {
      btn.disabled = false;
    }
  }

  private render(): void {
    const mode = coachMode();
    this.el.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === this.tab));
    this.el.querySelector(".view-sub")!.textContent = this.busy ? t("Asking osu!…") : `${MODE_LABEL[mode]} · ${tn(kept("friends").length, "{n} friend", "{n} friends")}`;
    const input = this.el.querySelector<HTMLInputElement>(".fr-add input")!;
    input.maxLength = this.tab === "challenges" || this.tab === "club" ? 600 : 30;
    input.placeholder = this.tab === "challenges" ? t("Paste a challenge link") : this.tab === "club" ? t("Paste a club code, or add a friend") : this.tab === "mappers" ? t("Mapper's osu! name") : t("Friend's osu! name");
    input.setAttribute("aria-label", input.placeholder);
    this.el.querySelector(".fr-add [type=submit] span")!.textContent = this.tab === "mappers" ? t("Follow") : t("Add");
    const body = this.el.querySelector<HTMLElement>(".tr-body")!;
    body.innerHTML = this.tab === "friends" ? this.people(mode) : this.tab === "snipe" ? this.snipeHtml(mode) : this.tab === "challenges" ? this.challengeHtml() : this.tab === "club" ? clubHtml() : this.makers();
    syncPreviews(body);
  }

  private empty(what: string, sub: string): string {
    return `<div class="empty-state">${icon("user")}<div class="empty-title">${what}</div><div class="empty-sub">${sub}</div></div>`;
  }

  private people(mode: number): string {
    const list = kept("friends");
    if (!list.length) return this.empty(t("Nobody here yet"), t("Add someone by their osu! name to see their rank and latest plays. They aren't told."));
    const you = historyNow()?.stats[RULESET[mode]];
    const rows = list.map((p) => ({ p, f: friends.get(this.key(p.id))?.f, err: this.errors.get(this.key(p.id)) })).sort((a, b) => (b.f?.pp ?? 0) - (a.f?.pp ?? 0));
    return `<div class="fr-list">${rows.map(({ p, f, err }) => {
      const gap = f?.pp && you?.pp ? f.pp - you.pp : null;
      return `<article class="bt"><div class="fr-top"><span class="fr-avatar">${f?.avatar ? `<img src="https://a.ppy.sh/${p.id}" alt="" />` : esc(p.name.slice(0, 1).toUpperCase())}${f?.online ? `<i data-tip="${t("Online")}"></i>` : ""}</span>
        <div><h2>${esc(p.name)}</h2><span class="num">${f ? [f.rank ? `#${num(f.rank)}` : "", f.pp ? `${num(Math.round(f.pp))}pp` : "", f.accuracy ? pct(f.accuracy, 1) : ""].filter(Boolean).join(" · ") || t("No rank in this ruleset") : esc(err ?? t("Loading…"))}</span></div>
        ${gap !== null ? `<b class="num fr-gap ${gap > 0 ? "down" : "up"}">${gap > 0 ? t("{n}pp ahead of you", { n: num(Math.round(gap)) }) : t("{n}pp behind you", { n: num(Math.round(-gap)) })}</b>` : ""}
        <button class="icon-btn" type="button" data-user="${p.id}" data-tip="${t("Open profile")}" aria-label="${t("Open profile")}">${icon("external")}</button>
        <button class="icon-btn" type="button" data-unfriend="${p.id}" data-tip="${t("Remove")}" aria-label="${t("Remove {name}", { name: esc(p.name) })}">${icon("x")}</button></div>
        ${f?.recent.length ? `<div class="fr-plays">${f.recent.slice(0, 4).map((s) => this.score(s)).join("")}</div>` : f ? `<div class="bt-hint">${t("Nothing played in the last 24 hours.")}</div>` : ""}</article>`;
    }).join("")}</div>`;
  }

  private score(s: OtherScore, end?: string, sub?: string): string {
    const g = rankInfo(s.passed ? rankNumber(s.rank) : -1);
    return `<button type="button" class="fr-play" data-beatmap="${s.beatmapId}" data-set="${s.setId}"><img src="https://assets.ppy.sh/beatmaps/${s.setId}/covers/list.jpg" alt="" loading="lazy" />
      <span><b>${esc(s.title)}</b><small>${srChip(s.sr)} ${esc(s.version)}${s.mods.length ? ` · ${esc(s.mods.join(""))}` : ""}</small></span>
      <span class="fr-end num"><b style="color:${g.color}">${g.label}</b><small>${end ?? `${pct(s.acc, 1)}${s.pp ? ` · ${num(Math.round(s.pp))}pp` : ""}`}</small><small>${sub ?? relativeTime(Date.parse(s.date))}</small></span></button>`;
  }

  private snipeHtml(mode: number): string {
    if (!kept("friends").length) return this.empty(t("Nobody here yet"), t("Add friends first: this shows the maps where they're just ahead of you."));
    const list = snipes(kept("friends").flatMap((p) => friends.get(this.key(p.id))?.f ?? []), (b) => mine(b, mode)).slice(0, 40);
    if (!list.length) return this.empty(this.busy ? t("Asking osu!…") : t("No close calls"), t("None of your friends' top plays are just ahead of one of yours."));
    return `<p class="bt-hint tr-intro">${t("Maps you've both played where a friend is up to a quarter ahead in pp, closest first.")}</p><div class="bt fr-plays wide">${list.map((s) => this.score(s.score, t("{n}pp to go", { n: num(Math.ceil(s.gap)) }), t("{name}: {pp}pp, you: {you}pp", { name: esc(s.friend), pp: num(Math.round(s.score.pp!)), you: num(Math.round(s.you!.pp!)) }))).join("")}</div>`;
  }

  private challengeHtml(): string {
    const list = kept("challenges");
    if (!list.length) return this.empty(t("No challenges yet"), t("Right-click a difficulty you've passed and pick “Challenge a friend”: that copies a link with your score. Paste one you got up there."));
    return `<div class="bt fr-plays wide">${list.map((c, i) => `<div class="fr-play" role="group"><span class="fr-flag">${icon(c.done ? "check" : "flag")}</span>
      <span><b>${esc(c.title)}</b><small>${t("{acc} or more", { acc: pct(c.acc) })}${c.mods.length ? ` · ${esc(c.mods.join(""))}` : ""}${c.from ? ` · ${t("from {name}", { name: esc(c.from) })}` : ""}</small></span>
      <span class="fr-end">${c.done ? `<b class="up">${t("Beaten")}</b>` : `<button class="btn btn-sm" type="button" data-challenge="${i}">${t("Open the map")}</button>`}</span>
      <button class="icon-btn" type="button" data-unchallenge="${i}" aria-label="${t("Remove")}" data-tip="${t("Remove")}">${icon("x")}</button></div>`).join("")}</div>`;
  }

  private makers(): string {
    const list = kept("mappers");
    if (!list.length) return this.empty(t("No mappers followed"), t("Follow a mapper by their osu! name to see their newest sets here, ranked or not."));
    const have = new Set((store.snap?.sets ?? []).map((s) => s.onlineId));
    return list.map((x) => {
      const m = mappers.get(x.id)?.m;
      const err = this.errors.get(`m${x.id}`);
      return `<section class="section"><div class="tr-sec-head"><h2 class="section-title">${esc(x.name)}</h2><button class="icon-btn" type="button" data-unfollow="${x.id}" data-tip="${t("Stop following")}" aria-label="${t("Stop following")}">${icon("x")}</button></div>
        ${m ? (m.sets.length ? `<div class="map-grid">${m.sets.slice(0, 6).map((s) => onlineCard({
          set: s.id, title: s.title, artist: s.artist, badge: `<span class="img-badge card-badge">${Date.parse(s.updated) > x.seen ? t("New") : esc(s.status)}</span>`,
          diffs: cardDiffs(s.stars, relativeTime(Date.parse(s.updated))), attrs: `data-mapset="${s.id}" data-set="${s.id}"`,
          over: `${previewButton()}${have.has(s.id) ? "" : `<span class="card-act"><button class="btn btn-sm" type="button" data-get="${s.id}">${icon("plus")}${t("Add")}</button></span>`}`,
        })).join("")}</div>` : `<div class="bt-hint">${t("No sets yet.")}</div>`) : `<div class="bt-hint">${esc(err ?? t("Loading…"))}</div>`}</section>`;
    }).join("");
  }

  private async click(target: Element): Promise<void> {
    const at = (sel: string) => target.closest<HTMLElement>(sel);
    const tab = at("[data-tab]")?.dataset.tab as Tab | undefined;
    if (tab && tab !== this.tab) {
      // what's new in the mappers' sets has been seen once the tab is left
      if (this.tab === "mappers") keep("mappers", kept("mappers").map((m) => ({ ...m, seen: Date.now() })));
      this.tab = tab;
      this.render();
      return void this.load(false);
    }
    if (at('[data-act="again"]')) return void this.load(true);
    const club = at("[data-club]")?.dataset.club;
    if (club === "copy") return copyClub();
    if (club === "make") return makeClub().then(() => this.load(true));
    const drop = (sel: string, key: string) => { const id = at(sel)?.dataset[key]; return id === undefined ? null : +id; };
    let id = drop("[data-unfriend]", "unfriend");
    if (id !== null) return keep("friends", kept("friends").filter((x) => x.id !== id)), this.render();
    id = drop("[data-unfollow]", "unfollow");
    if (id !== null) return keep("mappers", kept("mappers").filter((x) => x.id !== id)), this.render();
    id = drop("[data-unchallenge]", "unchallenge");
    if (id !== null) return keep("challenges", kept("challenges").filter((_, i) => i !== id));
    id = drop("[data-user]", "user");
    if (id !== null) return void openUrl(`https://osu.ppy.sh/users/${id}`);
    id = drop("[data-get]", "get");
    if (id !== null) return void openImport(`https://osu.ppy.sh/beatmapsets/${id}`);
    const card = at("[data-mapset]");
    if (card) {
      if (at(".br-play")) return playPreview({ id: +card.dataset.mapset! });
      return void openUrl(`https://osu.ppy.sh/beatmapsets/${card.dataset.mapset}`);
    }
    id = drop("[data-challenge]", "challenge");
    if (id !== null) return void openBeatmap(kept("challenges")[id].beatmap ?? 0);
    const play = at("[data-beatmap]");
    if (play) openBeatmap(+play.dataset.beatmap!);
  }
}

/** A difficulty by osu!'s id: its page in the library, else on osu!'s site. */
export function openBeatmap(id: number): void {
  const i = store.snap?.maps.findIndex((m) => m.onlineId === id) ?? -1;
  if (i >= 0) openSet(store.snap!.maps[i].set, i);
  else if (id) void openUrl(`https://osu.ppy.sh/beatmaps/${id}`);
}

/** Takes a pasted challenge link in; false when it isn't one. */
export function addChallenge(text: string): boolean {
  const c = readChallenge(text);
  if (!c) return false;
  const m = store.snap?.maps.find((x) => x.onlineId === c.beatmap);
  const set = m && store.snap!.sets[m.set];
  if (!kept("challenges").some((x) => x.beatmap === c.beatmap && x.acc === c.acc && x.from === c.from))
    keep("challenges", [{ from: c.from, map: m?.id ?? "", beatmap: c.beatmap, title: set ? `${set.title} [${m.version}]` : t("Beatmap {n}", { n: c.beatmap }), mods: c.mods, acc: c.acc, at: Date.now() }, ...kept("challenges")].slice(0, 50));
  toast(t("Challenge added. It's on the Friends page."), { kind: "success" });
  return true;
}

/** Marks the challenges your plays have answered since they came. */
export function settleChallenges(): void {
  const list = kept("challenges");
  const plays = historyNow()?.plays;
  if (!plays || !list.some((c) => !c.done)) return;
  let won = 0;
  const next = list.map((c) => {
    if (c.done || !plays.some((p) => (p.beatmapId === c.beatmap || (!!c.map && p.map === c.map)) && p.date >= c.at && beats(c, p))) return c;
    won++;
    return { ...c, done: Date.now() };
  });
  if (!won) return;
  keep("challenges", next);
  toast(tn(won, "You beat a challenge", "You beat {n} challenges"), { kind: "success" });
}
