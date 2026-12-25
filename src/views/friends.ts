/* friends.ts — people you add by name: where they stand, and a page for each with their challenges,
 * the maps where they're just ahead of you and what they just played; and mappers whose new sets
 * you want to hear about. The names stay in osu!mate; osu! is only asked about them. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError } from "../lib/api";
import { beats, ownerOf, readChallenge, readMapLink, readWho, sameName } from "../lib/challenge";
import { coachMode, coachEvents } from "../lib/coach";
import { needOnline } from "../lib/consent";
import { esc, MODE_LABEL, num, pct, rankInfo, relativeTime, srChip } from "../lib/format";
import { historyNow } from "../lib/history";
import { keep, kept, keptEvents, type KeptChallenge } from "../lib/kept";
import { rankNumber } from "../lib/live";
import { store } from "../lib/store";
import type { Friend, Mapper, OtherScore, Play } from "../lib/types";
import { attachSegIndicator, openMenu, toast } from "../ui/controls";
import { cardDiffs, onlineCard, previewButton, wireCovers } from "../ui/cards";
import { icon } from "../ui/icons";
import { playPreview, previewEvents, stopPreview, syncPreviews } from "../ui/preview";
import { openSet } from "./actions";
import { plainMods, putChallenge } from "./challenge-friend";
import { clubHtml, copyClub, loadClub, makeClub, takeClub } from "./club";
import { openImport } from "./import";
import { t, tn } from "../lib/i18n";

type Tab = "friends" | "club" | "mappers";
/** what a friend's page shows */
type Part = "challenges" | "snipe" | "plays";
const RULESET = ["osu", "taiko", "fruits", "mania"] as const;
/** asked again only after this long */
const FRESH = 5 * 60_000;
/** friends and mappers at most: each is a few questions to osu! */
const MOST = 30;

const friends = new Map<string, { at: number; f: Friend }>();
const mappers = new Map<number, { at: number; m: Mapper }>();
/** when osu! was last asked about a challenge you sent */
const asked = new Map<string, number>();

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
  /** the friend whose page is open */
  private who: number | null = null;
  private part: Part = "challenges";
  private busy = false;
  private errors = new Map<string, string>();
  private offs: (() => void)[] = [];

  constructor() {
    this.el = document.createElement("section");
    this.el.className = "view friends-view";
    this.el.innerHTML = `
      <header class="view-head"><div class="view-head-text"><h1 class="view-title">${t("Friends")}</h1><div class="view-sub num"></div></div>
        <form class="view-tools fr-add"><label class="br-search">${icon("user")}<input name="who" type="text" maxlength="600" spellcheck="false" autocomplete="off" /></label><button class="btn btn-primary" type="submit">${icon("plus")}<span></span></button>
        <button class="icon-btn" type="button" data-act="again" data-tip="${t("Refresh")}" aria-label="${t("Refresh")}">${icon("refresh")}</button></form></header>
      <nav class="seg-tabs tr-tabs" aria-label="${t("Friends")}">
        <button type="button" data-tab="friends">${t("Friends")}</button><button type="button" data-tab="club">${t("Club")}</button><button type="button" data-tab="mappers">${t("Followed mappers")}</button>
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
    this.offs.push(() => previewEvents.delete(sync), keptEvents.on("kept", (k) => (k === "challenges" || k === "friends" || k === "club") && !this.el.hidden && this.render()), coachEvents.on("coach", () => !this.el.hidden && this.render()));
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
      if (!old(friends.get(k)?.at)) {
        await this.answers(p, force);
        continue;
      }
      try {
        friends.set(k, { at: Date.now(), f: await api.osuFriend(`#${p.id}`, mode) });
      } catch (e) {
        this.errors.set(k, asApiError(e).message);
      }
      this.render();
      await this.answers(p, force);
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

  /** Whether a friend has beaten what you sent them: osu! knows their best on each map. */
  private async answers(p: { id: number; name: string }, force: boolean): Promise<void> {
    for (const c of kept("challenges").filter((x) => x.sent && !x.done && x.friend === p.id && x.beatmap)) {
      const k = `${p.id}/${c.beatmap}/${c.at}`;
      if (!force && Date.now() - (asked.get(k) ?? 0) < FRESH) continue;
      asked.set(k, Date.now());
      const mode = store.snap?.maps.find((m) => m.onlineId === c.beatmap)?.mode ?? coachMode();
      const s = await api.osuUserScore(c.beatmap!, p.id, RULESET[mode] ?? "osu").catch(() => null);
      if (!s || !beats(c, { acc: s.acc, mods: s.mods, failed: !s.passed })) continue;
      keep("challenges", kept("challenges").map((x) => (x.at === c.at && x.beatmap === c.beatmap && x.friend === p.id ? { ...x, done: Date.now() } : x)));
      toast(t("{name} beat your challenge: {title}", { name: p.name, title: c.title }), { timeout: 7000 });
    }
  }

  private async add(): Promise<void> {
    const input = this.el.querySelector<HTMLInputElement>(".fr-add input")!;
    const text = input.value.trim();
    if (!text) return;
    const friend = this.friend;
    if (friend) {
      if (addChallenge(text, friend.id)) input.value = "";
      else toast(t("That isn't a challenge or a link to a difficulty."), { kind: "danger" });
      if (input.value) return;
      this.part = "challenges";
      return this.render();
    }
    if (addChallenge(text)) {
      input.value = "";
      const owner = ownerOf(kept("challenges")[0], kept("friends"));
      if (owner !== null) this.open(owner);
      return;
    }
    if (readMapLink(text)) return void toast(t("Open a friend first, then add the map there."));
    if (takeClub(text)) return void ((input.value = ""), this.render(), this.load(true));
    const maker = this.tab === "mappers";
    if ((maker ? kept("mappers") : kept("friends")).length >= MOST) return void toast(t("{n} is the most osu!mate follows at once.", { n: MOST }));
    if (!(await needOnline())) return;
    const btn = this.el.querySelector<HTMLButtonElement>(".fr-add [type=submit]")!;
    btn.disabled = true;
    try {
      if (maker) {
        const m = await api.osuMapper(readWho(text));
        mappers.set(m.id, { at: Date.now(), m });
        if (!kept("mappers").some((x) => x.id === m.id)) keep("mappers", [...kept("mappers"), { id: m.id, name: m.name, seen: Date.now() }]);
      } else {
        const f = await api.osuFriend(readWho(text), RULESET[coachMode()]);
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

  private get friend(): { id: number; name: string } | undefined {
    return this.tab === "friends" ? kept("friends").find((f) => f.id === this.who) : undefined;
  }

  private open(id: number | null): void {
    this.who = id;
    this.part = "challenges";
    this.tab = "friends";
    this.render();
    this.el.closest(".view-host, main")?.scrollTo?.({ top: 0 });
  }

  /** A friend's challenges, with where they are in the list of all of them. */
  private challengesOf(id: number | null): { c: KeptChallenge; i: number }[] {
    return kept("challenges").map((c, i) => ({ c, i })).filter(({ c }) => ownerOf(c, kept("friends")) === id);
  }

  private snipesOf(id: number, mode: number): Snipe[] {
    const f = friends.get(this.key(id))?.f;
    return f ? snipes([f], (b) => mine(b, mode)) : [];
  }

  private render(): void {
    const mode = coachMode();
    const friend = this.friend;
    this.el.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === this.tab));
    this.el.querySelector(".view-sub")!.textContent = this.busy ? t("Asking osu!…") : `${MODE_LABEL[mode]} · ${tn(kept("friends").length, "{n} friend", "{n} friends")}`;
    const input = this.el.querySelector<HTMLInputElement>(".fr-add input")!;
    input.placeholder = friend ? t("Challenge or map link for {name}", { name: friend.name }) : this.tab === "club" ? t("Paste a club code, or add a friend") : this.tab === "mappers" ? t("Mapper's osu! name") : t("Friend's name, profile or challenge link");
    input.setAttribute("aria-label", input.placeholder);
    this.el.querySelector(".fr-add [type=submit] span")!.textContent = this.tab === "mappers" ? t("Follow") : t("Add");
    const body = this.el.querySelector<HTMLElement>(".tr-body")!;
    body.innerHTML = friend ? this.page(friend, mode) : this.tab === "friends" ? this.people(mode) + this.strangers() : this.tab === "club" ? clubHtml() : this.makers();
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
      const todo = this.challengesOf(p.id).filter(({ c }) => !c.done).length;
      const close = this.snipesOf(p.id, mode).length;
      return `<article class="bt fr-card" data-friend="${p.id}"><div class="fr-top"><span class="fr-avatar">${f?.avatar ? `<img src="https://a.ppy.sh/${p.id}" alt="" />` : esc(p.name.slice(0, 1).toUpperCase())}${f?.online ? `<i data-tip="${t("Online")}"></i>` : ""}</span>
        <div><h2>${esc(p.name)}</h2><span class="num">${f ? [f.rank ? `#${num(f.rank)}` : "", f.pp ? `${num(Math.round(f.pp))}pp` : "", f.accuracy ? pct(f.accuracy, 1) : ""].filter(Boolean).join(" · ") || t("No rank in this ruleset") : esc(err ?? t("Loading…"))}</span></div>
        ${gap !== null ? `<b class="num fr-gap ${gap > 0 ? "down" : "up"}">${gap > 0 ? t("{n}pp ahead of you", { n: num(Math.round(gap)) }) : t("{n}pp behind you", { n: num(Math.round(-gap)) })}</b>` : ""}
        <button class="icon-btn" type="button" data-user="${p.id}" data-tip="${t("Open profile")}" aria-label="${t("Open profile")}">${icon("external")}</button>
        <button class="icon-btn" type="button" data-unfriend="${p.id}" data-tip="${t("Remove")}" aria-label="${t("Remove {name}", { name: esc(p.name) })}">${icon("x")}</button></div>
        <div class="fr-open"><button class="btn btn-sm" type="button" data-part="challenges">${icon("flag")}${t("Challenges")}<b class="num">${todo}</b></button><button class="btn btn-sm" type="button" data-part="snipe">${icon("arrow-up")}${t("Snipe list")}<b class="num">${f ? close : "…"}</b></button></div>
        ${f?.recent.length ? `<div class="fr-plays">${f.recent.slice(0, 3).map((s) => this.score(s)).join("")}</div>` : f ? `<div class="bt-hint">${t("Nothing played in the last 24 hours.")}</div>` : ""}</article>`;
    }).join("")}</div>`;
  }

  private score(s: OtherScore, end?: string, sub?: string): string {
    const g = rankInfo(s.passed ? rankNumber(s.rank) : -1);
    return `<button type="button" class="fr-play" data-beatmap="${s.beatmapId}" data-set="${s.setId}"><img src="https://assets.ppy.sh/beatmaps/${s.setId}/covers/list.jpg" alt="" loading="lazy" />
      <span><b>${esc(s.title)}</b><small>${srChip(s.sr)} ${esc(s.version)}${s.mods.length ? ` · ${esc(s.mods.join(""))}` : ""}</small></span>
      <span class="fr-end num"><b style="color:${g.color}">${g.label}</b><small>${end ?? `${pct(s.acc, 1)}${s.pp ? ` · ${num(Math.round(s.pp))}pp` : ""}`}</small><small>${sub ?? relativeTime(Date.parse(s.date))}</small></span></button>`;
  }

  /** A friend's own page. */
  private page(p: { id: number; name: string }, mode: number): string {
    const f = friends.get(this.key(p.id))?.f;
    const err = this.errors.get(this.key(p.id));
    const own = this.challengesOf(p.id);
    const close = this.snipesOf(p.id, mode);
    const part = (id: Part, name: string, n: number | string) => `<button type="button" data-part="${id}" class="${this.part === id ? "active" : ""}" aria-pressed="${this.part === id}">${name}<span class="section-count num">${n}</span></button>`;
    return `<div class="bt fr-page"><div class="fr-top"><button class="icon-btn" type="button" data-back aria-label="${t("All friends")}" data-tip="${t("All friends")}">${icon("chevron-left")}</button>
        <span class="fr-avatar">${f?.avatar ? `<img src="https://a.ppy.sh/${p.id}" alt="" />` : esc(p.name.slice(0, 1).toUpperCase())}${f?.online ? `<i data-tip="${t("Online")}"></i>` : ""}</span>
        <div><h2>${esc(p.name)}</h2><span class="num">${f ? [f.rank ? `#${num(f.rank)}` : "", f.pp ? `${num(Math.round(f.pp))}pp` : "", f.accuracy ? pct(f.accuracy, 1) : ""].filter(Boolean).join(" · ") || t("No rank in this ruleset") : esc(err ?? t("Loading…"))}</span></div>
        <button class="icon-btn" type="button" data-user="${p.id}" data-tip="${t("Open profile")}" aria-label="${t("Open profile")}">${icon("external")}</button></div>
      <div class="fr-parts" role="group" aria-label="${esc(p.name)}">${part("challenges", t("Challenges"), own.length)}${part("snipe", t("Snipe list"), f ? close.length : "…")}${part("plays", t("Latest plays"), f ? f.recent.length : "…")}</div></div>
      ${this.part === "challenges" ? this.challengeHtml(own, p.name) : this.part === "snipe" ? this.snipeHtml(p, close, !!f, err) : f?.recent.length ? `<div class="bt fr-plays wide">${f.recent.map((s) => this.score(s)).join("")}</div>` : this.empty(f ? t("Nothing played in the last 24 hours.") : esc(err ?? t("Loading…")), "")}`;
  }

  private snipeHtml(p: { id: number; name: string }, list: Snipe[], loaded: boolean, err?: string): string {
    if (!loaded) return this.empty(esc(err ?? t("Loading…")), "");
    if (!list.length) return this.empty(t("No close calls"), t("None of {name}'s top plays are just ahead of one of yours.", { name: esc(p.name) }));
    const added = new Set(this.challengesOf(p.id).map(({ c }) => c.beatmap));
    return `<p class="bt-hint tr-intro">${t("Maps you've both played where {name} is up to a quarter ahead in pp, closest first.", { name: esc(p.name) })}</p><div class="bt fr-plays wide">${list.map((s) => `<div class="fr-snipe">${this.score(s.score, t("{n}pp to go", { n: num(Math.ceil(s.gap)) }), t("{name}: {pp}pp, you: {you}pp", { name: esc(p.name), pp: num(Math.round(s.score.pp!)), you: num(Math.round(s.you!.pp!)) }))}<button class="icon-btn" type="button" data-target="${s.score.beatmapId}"${added.has(s.score.beatmapId) ? " disabled" : ""} data-tip="${t("Add to the challenges")}" aria-label="${t("Add to the challenges")}">${icon(added.has(s.score.beatmapId) ? "check" : "flag")}</button></div>`).join("")}</div>`;
  }

  private challengeHtml(list: { c: KeptChallenge; i: number }[], name: string): string {
    if (!list.length) return this.empty(t("No challenges with {name} yet", { name: esc(name) }), t("Paste a challenge or map link above. To send one yourself, right-click a difficulty you've passed and pick “Challenge a friend”."));
    const part = (title: string, rows: typeof list) => (rows.length ? `<section class="section"><h2 class="section-title">${title}</h2><div class="bt fr-plays wide">${rows.map((x) => this.challenge(x)).join("")}</div></section>` : "");
    return part(t("For you to beat"), list.filter(({ c }) => !c.sent)) + part(t("For {name} to beat", { name: esc(name) }), list.filter(({ c }) => c.sent));
  }

  private challenge({ c, i }: { c: KeptChallenge; i: number }, more = ""): string {
    return `<div class="fr-play" role="group"><span class="fr-flag">${icon(c.done ? "check" : "flag")}</span>
      <span><b>${esc(c.title)}</b><small>${c.acc > 0 ? t("{acc} or more", { acc: pct(c.acc) }) : t("Pass it")}${c.mods.length ? ` · ${esc(c.mods.join(""))}` : ""}${c.from && !c.sent ? ` · ${t("from {name}", { name: esc(c.from) })}` : ""}</small></span>
      <span class="fr-end">${c.done ? `<b class="up">${t("Beaten")}</b>` : `${c.sent ? `<small>${t("Not beaten yet")}</small>` : ""}${more}<button class="btn btn-sm" type="button" data-challenge="${i}">${t("Open the map")}</button>`}</span>
      <button class="icon-btn" type="button" data-unchallenge="${i}" aria-label="${t("Remove")}" data-tip="${t("Remove")}">${icon("x")}</button></div>`;
  }

  /** Challenges that belong to no friend here (yet): your own links, and other people's. */
  private strangers(): string {
    const all = this.challengesOf(null);
    const part = (title: string, rows: typeof all, more: (c: KeptChallenge, i: number) => string) => (rows.length ? `<section class="section"><h2 class="section-title">${title}</h2><div class="bt fr-plays wide">${rows.map((x) => this.challenge(x, more(x.c, x.i))).join("")}</div></section>` : "");
    return part(t("Your challenges, not given to anyone yet"), all.filter(({ c }) => isMe(c.from)), (_, i) => (kept("friends").length ? `<button class="btn btn-sm" type="button" data-give="${i}">${icon("user")}${t("Give to a friend")}</button>` : ""))
      + part(t("From people who aren't on your list"), all.filter(({ c }) => !isMe(c.from)), (c) => (c.from ? `<button class="btn btn-sm" type="button" data-befriend="${esc(c.from)}">${icon("plus")}${t("Add {name}", { name: esc(c.from) })}</button>` : ""));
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
    if (tab === this.tab && this.who !== null) return this.open(null);
    if (at("[data-back]")) return this.open(null);
    if (tab && tab !== this.tab) {
      // what's new in the mappers' sets has been seen once the tab is left
      if (this.tab === "mappers") keep("mappers", kept("mappers").map((m) => ({ ...m, seen: Date.now() })));
      this.tab = tab;
      this.who = null;
      this.render();
      return void this.load(false);
    }
    if (at('[data-act="again"]')) return void this.load(true);
    const club = at("[data-club]")?.dataset.club;
    if (club === "copy") return copyClub();
    if (club === "make") return makeClub().then(() => this.load(true));
    const give = at("[data-give]");
    if (give) {
      const c = kept("challenges")[+give.dataset.give!];
      return void openMenu(give, kept("friends").map((p) => ({ label: p.name, icon: "user" as const, action: () => {
        const { done: _done, ...rest } = c;
        keep("challenges", kept("challenges").map((x) => (x === c ? { ...rest, friend: p.id, sent: true, at: Date.now() } : x)));
        this.open(p.id);
      } })));
    }
    const befriend = at("[data-befriend]")?.dataset.befriend;
    if (befriend) {
      this.el.querySelector<HTMLInputElement>(".fr-add input")!.value = befriend;
      return this.add();
    }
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
    const friend = this.friend;
    id = drop("[data-target]", "target");
    if (id !== null && friend) {
      const s = friends.get(this.key(friend.id))?.f.best.find((x) => x.beatmapId === id);
      if (s) putChallenge({ from: friend.name, friend: friend.id, map: "", beatmap: id, title: `${s.title} [${s.version}]`, mods: plainMods(s.mods), acc: s.acc, at: Date.now() });
      return;
    }
    const play = at("[data-beatmap]");
    if (play) return openBeatmap(+play.dataset.beatmap!);
    const part = at("[data-part]")?.dataset.part as Part | undefined;
    const person = at("[data-friend]");
    if (person) this.open(+person.dataset.friend!);
    if (part) {
      this.part = part;
      this.render();
    }
  }
}

/** A difficulty by osu!'s id: its page in the library, else on osu!'s site. */
export function openBeatmap(id: number): void {
  const i = store.snap?.maps.findIndex((m) => m.onlineId === id) ?? -1;
  if (i >= 0) openSet(store.snap!.maps[i].set, i);
  else if (id) void openUrl(`https://osu.ppy.sh/beatmaps/${id}`);
}

/** Whether that's your own osu! name. */
const isMe = (name: string): boolean => sameName(name, historyNow()?.player?.name);

/** Takes a pasted challenge link in, or for a `friend` (osu! id) a link to any difficulty: their
 * score there is what to beat. False when it's neither. */
export function addChallenge(text: string, friend?: number): boolean {
  const c = readChallenge(text);
  const beatmap = c?.beatmap ?? (friend === undefined ? null : readMapLink(text));
  if (!beatmap) return false;
  const person = kept("friends").find((f) => f.id === friend);
  const m = store.snap?.maps.find((x) => x.onlineId === beatmap);
  const set = m && store.snap!.sets[m.set];
  const best = c ? undefined : friends.get(`${friend}/${m?.mode ?? coachMode()}`)?.f.best.find((s) => s.beatmapId === beatmap);
  const row: KeptChallenge = {
    from: c?.from || person?.name || "", ...(friend === undefined ? {} : { friend }), ...(friend !== undefined && c && isMe(c.from) ? { sent: true } : {}), map: m?.id ?? "", beatmap,
    title: set ? `${set.title} [${m.version}]` : best ? `${best.title} [${best.version}]` : t("Beatmap {n}", { n: beatmap }),
    mods: c?.mods ?? plainMods(best?.mods ?? []), acc: c?.acc ?? best?.acc ?? 0, at: Date.now(),
  };
  const added = putChallenge(row);
  const owner = person ?? kept("friends").find((f) => f.id === ownerOf(row, kept("friends")));
  if (!added) toast(t("You have that challenge already."));
  else toast(owner ? t("Challenge added for {name}", { name: owner.name }) : t("Challenge added. It's on the Friends page."), { kind: "success" });
  if (added && !set && !best) void nameIt(row);
  return true;
}

/** The map's name, for one that isn't in the library. */
async function nameIt(row: KeptChallenge): Promise<void> {
  const m = await api.osuBeatmap(row.beatmap!).catch(() => null);
  if (m) keep("challenges", kept("challenges").map((c) => (c.at === row.at && c.beatmap === row.beatmap ? { ...c, title: `${m.title} [${m.version}]` } : c)));
}

/** Marks the challenges your plays have answered since they came. */
export function settleChallenges(): void {
  const list = kept("challenges");
  const plays = historyNow()?.plays;
  if (!plays || !list.some((c) => !c.done && !c.sent)) return;
  let won = 0;
  const next = list.map((c) => {
    if (c.done || c.sent || isMe(c.from) || !plays.some((p) => (p.beatmapId === c.beatmap || (!!c.map && p.map === c.map)) && p.date >= c.at && beats(c, p))) return c;
    won++;
    return { ...c, done: Date.now() };
  });
  if (!won) return;
  keep("challenges", next);
  toast(tn(won, "You beat a challenge", "You beat {n} challenges"), { kind: "success" });
}
