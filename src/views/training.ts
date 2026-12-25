/* training.ts — what to play, and for what: today's challenge with its streak, a session that fits
 * the time there is, maps that nearly went, ladders to climb, and the playful side (roulette, the
 * week's bingo card, a song quiz, achievements). What it all comes from is in lib/training and
 * lib/coach; this only shows it. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { asApiError, osuGameUrl } from "../lib/api";
import { ACHIEVEMENTS, bingoNow, coachEvents, coachNow, mapOfTry, refreshCoach, xpNow, type Coach } from "../lib/coach";
import { createCollection } from "../lib/collections";
import { date, duration, esc, fixed, MODE_LABEL, num, pct, stars } from "../lib/format";
import { mapIndexOf } from "../lib/history";
import { mean, versusUsual } from "../lib/insights";
import { keep, kept, keptEvents, toggleLater, type Course } from "../lib/kept";
import { cardDiffs, ghostCards, onlineCard } from "../ui/cards";
import { mineChip, sourceNote } from "../ui/mine-chip";
import { stopPreview } from "../ui/preview";
import { onlyMine, ownedMap, webMaps } from "../lib/web-maps";
import { isOn, isWeb, webRow, type WebMap } from "../lib/web-rows";
import { openImport } from "./import";
import { noteHtml } from "./note";
import { weekStart } from "../lib/sittings";
import { store } from "../lib/store";
import { chatState, twitchEvents } from "../lib/twitch";
import {
  almost, CONDITIONS, COURSE_ACC, courseDone, courseOf, hasTrait, pick, planOf, planTime, STEPS, streakOf, traitsOf,
  type Condition, type Plan, type Trait,
} from "../lib/training";
import type { MapRow } from "../lib/types";
import { attachSegIndicator, toast, uiConfirm } from "../ui/controls";
import { icon } from "../ui/icons";
import { mapCard, suggestCard, syncMapCards, wireMapCards } from "../ui/map-list";
import { openSet } from "./actions";
import { Quiz } from "./quiz";
import { lower, t, tn } from "../lib/i18n";

type Tab = "today" | "later" | "courses" | "fun";
const MINUTES = [20, 45, 90];

export const traitName = (x: Trait | "reading"): string =>
  ({
    fast: t("Fast maps"), slow: t("Slow maps"), long: t("Long maps"), short: t("Short maps"), highAr: t("High approach rate"),
    lowAr: t("Low approach rate"), small: t("Small circles"), dense: t("Dense maps"), hard: t("Hard maps"), reading: t("Reading"),
  })[x];

const conditionName = (c: Condition): string =>
  ({
    pass: t("Pass it"), hd: t("Pass it with Hidden"), hr: t("Pass it with Hard Rock"), dt: t("Pass it with Double Time"),
    acc95: t("Get 95% or more"), acc98: t("Get 98% or more"), miss5: t("Five misses at most"), nomiss: t("No misses"), combo: t("A combo of 300"),
  })[c];

const taskName = (id: string, n: number): string =>
  (({
    plays: () => t("{n} plays", { n }),
    maps: () => t("{n} different maps", { n }),
    hd: () => tn(n, "{n} Hidden pass", "{n} Hidden passes"),
    hr: () => tn(n, "{n} Hard Rock pass", "{n} Hard Rock passes"),
    dt: () => tn(n, "{n} Double Time pass", "{n} Double Time passes"),
    acc95: () => t("{n} maps at 95%", { n }),
    acc98: () => tn(n, "{n} map at 98%", "{n} maps at 98%"),
    nomiss: () => tn(n, "{n} map without a miss", "{n} maps without a miss"),
    miss5: () => t("{n} maps with five misses at most", { n }),
    combo: () => tn(n, "{n} combo of 300", "{n} combos of 300"),
    long: () => tn(n, "{n} map over four minutes", "{n} maps over four minutes"),
    short: () => t("{n} maps under 90 seconds", { n }),
    fast: () => t("{n} maps at 200 BPM or more", { n }),
    slow: () => t("{n} maps at 120 BPM or less", { n }),
    hard: () => tn(n, "{n} map at your peak", "{n} maps at your peak"),
    easy: () => t("{n} easy maps", { n }),
    days: () => t("Play on {n} days", { n }),
    gradeS: () => tn(n, "{n} S grade", "{n} S grades"),
    gradeA: () => t("{n} A grades", { n }),
    mappers: () => t("Maps by {n} mappers", { n }),
    night: () => t("A pass after midnight"),
    morning: () => t("A pass in the morning"),
  }) as Record<string, () => string>)[id]?.() ?? id;

const bar = (p: number): string => `<div class="bt-bar"><i style="width:${Math.round(Math.min(1, Math.max(0, p)) * 100)}%"></i></div>`;

export class TrainingView {
  readonly el: HTMLElement;
  private tab: Tab = "today";
  private minutes = 45;
  /** changes what the planner deals */
  private deal = 0;
  private plan: Plan | null = null;
  private condition: Condition = "pass";
  private quiz: Quiz | null = null;
  private stale = true;
  private offs: (() => void)[] = [];

  constructor() {
    this.el = document.createElement("section");
    this.el.className = "view training-view";
    this.el.innerHTML = `
      <header class="view-head"><div class="view-head-text"><h1 class="view-title">${t("Training")}</h1><div class="view-sub num"></div></div>
        <div class="tr-level"></div></header>
      <div class="tr-bar"><nav class="seg-tabs tr-tabs" aria-label="${t("Training")}">
        <button type="button" data-tab="today">${t("Today")}</button><button type="button" data-tab="later">${t("Play later")}</button><button type="button" data-tab="courses">${t("Courses")}</button><button type="button" data-tab="fun">${t("Fun")}</button>
      </nav>${mineChip()}</div>
      <div class="tr-body"></div>`;
    this.el.addEventListener("click", (e) => void this.click(e.target as Element));
    this.offs.push(wireMapCards(this.el), coachEvents.on("coach", () => this.changed()), twitchEvents.on("state", () => this.tab === "later" && this.changed()), keptEvents.on("kept", (k) => (k === "tally" ? this.head() : (k === "notes" || k === "requests") && this.changed())));
    this.syncTabs();
    attachSegIndicator(this.el.querySelector<HTMLElement>(".tr-tabs")!);
  }

  open(tab: Tab): void {
    this.tab = tab;
    this.syncTabs();
    this.stale = true;
  }

  shown(): void {
    // online features may have been turned on elsewhere
    const c = coachNow();
    if (c && c.source !== "mine" && webMaps(c.mode).source !== c.source) refreshCoach();
    if (this.stale) this.render();
  }
  hidden(): void {
    stopPreview();
    this.quiz?.stop();
  }
  destroy(): void {
    this.quiz?.stop();
    this.offs.forEach((off) => off());
  }

  private changed(): void {
    if (this.el.hidden) this.stale = true;
    else this.render();
  }

  private syncTabs(): void {
    this.el.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === this.tab));
  }

  private head(): void {
    const c = coachNow();
    const x = xpNow();
    this.el.querySelector(".view-sub")!.textContent = c?.level
      ? t("{mode}: you're comfortable around {stars}★, your peak is {peak}★", { mode: MODE_LABEL[c.mode], stars: stars(c.level.comfort), peak: stars(c.level.peak) })
      : t("From your plays, for you");
    this.el.querySelector(".tr-level")!.innerHTML = `
      <span class="tr-level-n num" data-tip="${esc(t("Every map you pass gives 10 XP per star."))}">${t("Level {n}", { n: num(x.level) })}</span>
      <div>${bar((x.xp - x.from) / (x.to - x.from))}<small class="num">${num(x.xp - x.from)} / ${num(x.to - x.from)} XP</small></div>`;
  }

  private render(): void {
    const c = coachNow();
    this.stale = false;
    this.head();
    const body = this.el.querySelector<HTMLElement>(".tr-body")!;
    if (!c) {
      this.stale = true;
      body.innerHTML = `<div class="bt-hint">${t("Reading your plays…")}</div>`;
      return;
    }
    if (this.tab === "later") {
      this.quiz?.stop();
      body.innerHTML = this.later();
    } else if (this.tab === "fun") {
      // a quiz going on isn't dealt away by a play coming in
      if (!this.quiz) this.quiz = new Quiz(() => webMaps(coachNow()?.mode ?? 0));
      body.innerHTML = this.fun(c);
      body.querySelector(".tr-quiz")!.replaceChildren(this.quiz.el);
    } else {
      this.quiz?.stop();
      body.innerHTML = !c.level
        ? `<div class="empty-state">${icon("radar")}<div class="empty-title">${t("A few more plays first")}</div><div class="empty-sub">${t("Pass at least five maps with 90% or more, then this page knows what to suggest.")}</div></div>`
        : this.tab === "today" ? this.today(c) : this.courses(c);
    }
    syncMapCards(body);
  }

  // ── today ─────────────────────────────────────────────────────────────

  private today(c: Coach): string {
    const streak = streakOf(kept("daily"), Date.now());
    const d = c.daily;
    const done = d && c.rows.some((r) => isOn(r, d.map.id) && !r.play.failed && r.play.acc >= d.acc && new Date(r.play.date).toDateString() === new Date().toDateString());
    const why = d?.trait ? t("Because {what} are where you lose the most accuracy.", { what: lower(traitName(d.trait)) }) : t("A map around your level.");
    const plan = this.planHtml(c);
    const near = almost(c.rows, c.tries, mapOfTry, c.mode).slice(0, 12);
    return `${sourceNote(c.source)}
      <div class="tr-grid">
        <article class="bt tr-daily">
          <div class="bt-head"><span class="label-caps">${t("Today's challenge")}</span><span class="tr-streak num${streak ? " on" : ""}">${tn(streak, "{n} day in a row", "{n} days in a row")}</span></div>
          ${d ? `<div class="tr-daily-row">${suggestCard(d.map, { end: duration(d.map.length) })}
            <div><h2>${t("Get {acc} or more", { acc: pct(d.acc, 1) })}</h2><p>${esc(why)}</p>
            ${done ? `<span class="tr-done">${icon("check")}${t("Done for today")}</span>` : playButton(d.map, "btn-primary")}</div></div>`
              : c.source === "loading" ? `<div class="tr-daily-row">${ghostCards(1)}<div class="bt-hint">${t("Loading osu!'s maps…")}</div></div>` : `<div class="bt-hint">${noneNear(c)}</div>`}
        </article>
        <article class="bt tr-focus">${this.focus(c)}</article>
      </div>
      <section class="section">
        <div class="tr-sec-head"><h2 class="section-title">${t("Plan a session")}</h2>
          <div class="seg-pill" role="group" aria-label="${t("How long")}">${MINUTES.map((m) => `<button type="button" data-min="${m}" class="${m === this.minutes ? "active" : ""}">${t("{n} min", { n: m })}</button>`).join("")}</div>
          <button class="icon-btn" type="button" data-act="deal" data-tip="${t("Other maps")}" aria-label="${t("Other maps")}">${icon("shuffle")}</button>
          ${plan.tools}
        </div>
        ${plan.html}
      </section>
      ${near.length ? `<section class="section"><h2 class="section-title">${t("Almost had it")}</h2>
        <div class="map-grid">${near.map((a) => mapCard(a.map, { end: a.why === "fail" ? t("died at {p}", { p: pct(a.value, 0) }) : tn(a.value, "{n} miss", "{n} misses") })).join("")}</div></section>` : ""}`;
  }

  private focus(c: Coach): string {
    const traits = traitsOf(c.rows, c.level!);
    const week = weekStart(Date.now());
    const f = kept("focus");
    const on = f && f.week === week && f.mode === c.mode ? f : null;
    const head = `<div class="bt-head"><span class="label-caps">${t("This week's focus")}</span>${on ? `<button class="bt-link" type="button" data-act="unfocus">${t("Change")}</button>` : ""}</div>`;
    if (on) {
      const diffs = versusUsual(c.rows);
      const now = diffs.filter((_, i) => c.rows[i].map && c.rows[i].play.date >= week && hasTrait(c.rows[i].map!, on.trait as Trait, c.level!));
      return `${head}<h2>${traitName(on.trait as Trait)}</h2>
        <div class="bt-stats three"><div><i>${t("Before")}</i><b class="num">${signed(on.before)}</b></div><div><i>${t("This week")}</i><b class="num${now.length && mean(now) > on.before ? " up" : ""}">${now.length ? signed(mean(now)) : "–"}</b></div><div><i>${t("Plays")}</i><b class="num">${num(now.length)}</b></div></div>
        <div class="bt-hint">${t("Accuracy compared with what you usually get at the same star rating.")}</div>`;
    }
    if (!traits.length) return `${head}<div class="bt-hint">${t("Not enough plays on library maps yet to compare.")}</div>`;
    return `${head}<div class="tr-traits">${traits.slice(0, 5).map((x) => `<button type="button" data-focus="${x.trait}"><span>${traitName(x.trait)}</span><b class="num ${x.diff < 0 ? "down" : "up"}">${signed(x.diff)}</b></button>`).join("")}</div>
      <div class="bt-hint">${t("Weakest first. Pick one to work on this week.")}</div>`;
  }

  private planHtml(c: Coach): { html: string; tools: string } {
    if (c.source === "loading") {
      this.plan = null;
      return { html: `<div class="map-grid">${ghostCards(8)}</div>`, tools: "" };
    }
    this.plan = planOf(c.maps, c.rows, c.level!, this.minutes, `${new Date().toDateString()}/${this.deal}`);
    const part = (name: string, maps: MapRow[]) => maps.length ? `<h3 class="tr-part">${name}<small class="num">${duration(planTime(maps))}</small></h3><div class="map-grid">${maps.map((m) => suggestCard(m, { end: duration(m.length) })).join("")}</div>` : "";
    const { warm, work, fun } = this.plan;
    const missing = missingSets([...warm, ...work, ...fun]).length;
    return {
      html: part(t("Warm up"), warm) + part(t("Work on it"), work) + part(t("Enjoy yourself"), fun) || `<div class="bt-hint">${noneNear(c)}</div>`,
      // a collection only holds maps that are here
      tools: missing
        ? `<button class="btn btn-sm" type="button" data-act="add-plan">${icon("download")}${tn(missing, "Add {n} missing set", "Add {n} missing sets")}</button>`
        : `<button class="btn btn-sm" type="button" data-act="keep-plan">${icon("collection")}${t("Save as a collection")}</button>`,
    };
  }

  // ── play later ────────────────────────────────────────────────────────

  private later(): string {
    const list = kept("later");
    const snap = store.snap!;
    const byOnline = new Map(snap.maps.flatMap((m) => (m.onlineId ? [[m.onlineId, m] as const] : [])));
    const cards = list.map((x) => {
      const m = snap.maps[mapIndexOf(x.map) ?? -1] ?? (x.beatmap ? byOnline.get(x.beatmap) : undefined);
      const off = `<span class="card-act"><button class="btn btn-sm" type="button" data-unlater="${x.beatmap ?? ""}" data-later-map="${esc(x.map)}">${icon("x")}${t("Remove")}</button>${m || !x.set ? "" : `<button class="btn btn-sm" type="button" data-get-set="${x.set}">${icon("plus")}${t("Add")}</button>`}</span>`;
      if (m) return mapCard(m, { over: off });
      return onlineCard({ set: x.set ?? 0, title: x.title, artist: `${x.artist} · ${x.version}`, badge: `<span class="img-badge card-badge num">${stars(x.sr)}★</span>`, diffs: cardDiffs([x.sr], t("Not in your library")), attrs: `data-web-map="${x.beatmap ?? ""}"`, over: off });
    });
    const notes = Object.entries(kept("notes")).sort((a, b) => b[1].at - a[1].at).flatMap(([id, n]) => {
      const i = mapIndexOf(id);
      return i === undefined ? [] : [`<div class="tr-note" data-note="${esc(id)}" role="button" tabindex="0"><b>${esc(`${snap.sets[snap.maps[i].set].title} [${snap.maps[i].version}]`)}</b>${noteHtml(n)}</div>`];
    });
    return `${this.requests()}${list.length
      ? `<div class="map-grid tr-later">${cards.join("")}</div>`
      : `<div class="empty-state">${icon("clock")}<div class="empty-title">${t("Nothing saved for later")}</div><div class="empty-sub">${t("Right-click a map in your library, Browse or PP maps and pick “Play later”.")}</div></div>`}
      ${notes.length ? `<section class="section"><h2 class="section-title">${t("Your notes")}<span class="section-count num">${notes.length}</span></h2><div class="bt tr-notes">${notes.join("")}</div></section>` : ""}`;
  }

  /** what the chat asked for, first come first served */
  private requests(): string {
    const list = kept("requests");
    const state = chatState();
    if (!list.length && state === "off") return "";
    const byOnline = new Map(store.snap!.maps.flatMap((m) => (m.onlineId ? [[m.onlineId, m] as const] : [])));
    const word = { off: "", connecting: t("Connecting to the chat…"), on: t("Listening to the chat"), lost: t("The chat is gone, trying again…") }[state];
    return `<section class="section"><div class="tr-sec-head"><h2 class="section-title">${t("Chat requests")}<span class="section-count num">${list.length}</span></h2><span class="tr-chat is-${state}">${word}</span>${list.length ? `<button class="btn btn-ghost btn-sm" type="button" data-act="no-requests">${t("Clear")}</button>` : ""}</div>
      ${list.length ? `<div class="map-grid">${list.map((x, i) => {
        const m = byOnline.get(x.beatmap ?? 0);
        const off = `<span class="card-act"><button class="btn btn-sm" type="button" data-unrequest="${i}">${icon("check")}${t("Done")}</button>${m || !x.set ? "" : `<button class="btn btn-sm" type="button" data-get-set="${x.set}">${icon("plus")}${t("Add")}</button>`}</span>`;
        const by = t("from {name}", { name: esc(x.from) });
        return m ? mapCard(m, { over: off, end: by }) : onlineCard({ set: x.set ?? 0, title: x.title, artist: `${x.artist} · ${x.version}`, badge: `<span class="img-badge card-badge num">${stars(x.sr)}★</span>`, diffs: cardDiffs([x.sr], by), attrs: `data-web-map="${x.beatmap ?? ""}"`, over: off });
      }).join("")}</div>` : `<div class="bt-hint">${t("Viewers ask for a map by posting its osu! link.")}</div>`}</section>`;
  }

  // ── courses ───────────────────────────────────────────────────────────

  private courses(c: Coach): string {
    const mine = kept("courses").filter((x) => x.mode === c.mode);
    const kinds: (Trait | "reading")[] = [...(c.mode === 0 || c.mode === 2 ? (["reading"] as const) : []), "fast", "long", "dense", ...(c.mode === 0 || c.mode === 2 ? (["highAr", "small"] as const) : [])];
    // osu!'s list doesn't say how many notes a map has, so dense ones can't be found in it
    const open = kinds.filter((k) => !mine.some((m) => m.trait === k) && !(k === "dense" && (c.source === "web" || c.source === "loading")));
    return `${sourceNote(c.source)}
      <p class="bt-hint tr-intro">${onlyMine() ? t("Eight maps from your library, each a bit harder than the last. {acc} unlocks the next one.", { acc: pct(COURSE_ACC, 0) }) : t("Eight maps, each a bit harder than the last. {acc} unlocks the next one.", { acc: pct(COURSE_ACC, 0) })}</p>
      ${mine.map((x) => this.course(c, x)).join("")}
      ${open.length ? `<section class="section"><h2 class="section-title">${t("Start a course")}</h2><div class="tr-kinds">${open.map((k) => `<button class="bt" type="button" data-course="${k}"><b>${traitName(k)}</b><span>${k === "reading" ? t("Easy maps whose approach rate rises a little at a time") : t("{n} maps around your level", { n: STEPS })}</span></button>`).join("")}</div></section>` : ""}`;
  }

  private course(c: Coach, x: Course): string {
    const n = courseDone(x.maps, c.rows, x.created);
    const rows = x.maps.map((id) => known(id, x.web?.[id]));
    const missing = missingSets(rows.filter((m): m is MapRow => !!m));
    return `<section class="section"><div class="tr-sec-head"><h2 class="section-title">${traitName(x.trait as Trait)}<span class="section-count num">${n} / ${x.maps.length}</span></h2>
      ${missing.length ? `<button class="btn btn-sm" type="button" data-get-sets="${missing.join()}">${icon("download")}${tn(missing.length, "Add {n} missing set", "Add {n} missing sets")}</button>` : ""}
      <button class="icon-btn" type="button" data-drop="${esc(x.id)}" data-tip="${t("Remove this course")}" aria-label="${t("Remove this course")}">${icon("trash")}</button></div>${bar(n / x.maps.length)}
      <div class="map-grid tr-course">${rows.map((m, i) => (m ? suggestCard(m, { cls: i < n ? "is-done" : i > n ? "is-locked" : "is-next", end: i < n ? t("Done") : i > n ? t("Locked") : x.trait === "reading" ? `AR ${fixed(m.ar, 1)}` : t("Next") }) : "")).join("")}</div></section>`;
  }

  // ── fun ───────────────────────────────────────────────────────────────

  private fun(c: Coach): string {
    const b = bingoNow(c);
    const lit = new Set(b.lines.flat());
    const got = kept("achieved");
    const spin = kept("roulette");
    const map = spin && spin.mode === c.mode ? known(spin.map, spin.web) : undefined;
    return `${sourceNote(c.source)}
      <div class="tr-grid">
        <article class="bt tr-roulette">
          <div class="bt-head"><span class="label-caps">${t("Map roulette")}</span></div>
          <div class="tr-chips">${CONDITIONS.map((x) => `<button class="chip-toggle${x === this.condition ? " active" : ""}" type="button" data-cond="${x}">${conditionName(x)}</button>`).join("")}</div>
          ${map ? `<div class="tr-daily-row">${suggestCard(map, { end: duration(map.length) })}<div><h2>${conditionName(spin!.condition as Condition)}</h2>${spin!.done ? `<span class="tr-done">${icon("check")}${t("Done")}</span>` : playButton(map)}</div></div>` : ""}
          <button class="btn btn-primary btn-sm" type="button" data-act="spin"${c.source === "loading" ? " disabled" : ""}>${icon("shuffle")}${t("Spin")}</button>
        </article>
        <article class="bt tr-quiz-tile"><div class="bt-head"><span class="label-caps">${t("Guess the song")}</span></div><div class="tr-quiz"></div></article>
      </div>
      <section class="section"><h2 class="section-title">${t("This week's bingo")}<span class="section-count num">${tn(b.lines.length, "{n} line", "{n} lines")}</span></h2>
        <div class="tr-bingo">${b.card.map((x, i) => {
          const done = b.have[i] >= x.n;
          return `<div class="${done ? "done" : ""}${lit.has(i) ? " line" : ""}"><span>${esc(taskName(x.id, x.n))}</span><small class="num">${done ? icon("check") : `${num(b.have[i])} / ${num(x.n)}`}</small></div>`;
        }).join("")}</div></section>
      <section class="section"><h2 class="section-title">${t("Achievements")}<span class="section-count num">${ACHIEVEMENTS.filter((a) => a.id in got).length} / ${ACHIEVEMENTS.length}</span></h2>
        <div class="tr-achieve">${ACHIEVEMENTS.map((a) => {
          const at = got[a.id];
          const now = Math.min(a.goal, a.now(c));
          return `<div class="bt${at ? " done" : ""}">${icon(at ? "star-fill" : "star")}<div><b>${esc(a.name())}</b><span>${esc(a.what())}</span>${at ? `<small>${esc(date(at))}</small>` : `${bar(now / a.goal)}<small class="num">${num(now)} / ${num(a.goal)}</small>`}</div></div>`;
        }).join("")}</div></section>`;
  }

  // ── events ────────────────────────────────────────────────────────────

  private async click(target: Element): Promise<void> {
    const at = (sel: string) => target.closest<HTMLElement>(sel);
    const c = coachNow();
    const tab = at("[data-tab]")?.dataset.tab as Tab | undefined;
    if (tab) {
      if (tab === this.tab) return;
      this.tab = tab;
      this.syncTabs();
      this.render();
      this.el.scrollTop = 0;
      return;
    }
    const gone = at("[data-unlater]");
    if (gone) return toggleLater({ beatmap: +gone.dataset.unlater! || undefined, map: gone.dataset.laterMap || undefined, title: "", artist: "", version: "", sr: 0, mode: 0 }), this.render();
    const asked = at("[data-unrequest]")?.dataset.unrequest;
    if (asked) return keep("requests", kept("requests").filter((_, i) => i !== +asked));
    if (at('[data-act="no-requests"]')) return keep("requests", []);
    const get = at("[data-get-set]")?.dataset.getSet;
    if (get) return void openImport(`https://osu.ppy.sh/beatmapsets/${get}`);
    const sets = at("[data-get-sets]")?.dataset.getSets;
    if (sets) return addSets(sets.split(",").map(Number));
    const web = at("[data-web-map]")?.dataset.webMap;
    if (web) return void openUrl(`https://osu.ppy.sh/beatmaps/${web}`);
    const note = mapIndexOf(at("[data-note]")?.dataset.note);
    if (note !== undefined) return openSet(store.snap!.maps[note].set, note);
    if (!c) return;
    const osu = at("[data-osu]");
    if (osu) {
      const i = mapIndexOf(osu.dataset.osu);
      if (i === undefined) return;
      const m = store.snap!.maps[i];
      const set = store.snap!.sets[m.set];
      if (!set.onlineId) return openSet(m.set, i);
      return void openUrl(osuGameUrl(set.onlineId, m.onlineId)).catch((e) => toast(asApiError(e).message, { kind: "danger" }));
    }
    const min = at("[data-min]");
    if (min) return (this.minutes = +min.dataset.min!), this.render();
    const focus = at("[data-focus]")?.dataset.focus;
    if (focus && c.level) {
      const line = traitsOf(c.rows, c.level).find((x) => x.trait === focus);
      keep("focus", { week: weekStart(Date.now()), mode: c.mode, trait: focus, before: line?.diff ?? 0 });
      return this.render();
    }
    const cond = at("[data-cond]");
    if (cond) return (this.condition = cond.dataset.cond as Condition), this.render();
    const kind = at("[data-course]")?.dataset.course as Trait | "reading" | undefined;
    if (kind && c.level) {
      const maps = courseOf(c.maps, c.level, kind, `${kind}${Date.now()}`);
      if (c.source === "loading") return void toast(t("Loading osu!'s maps…"));
      if (maps.length < 4) return void toast(c.source === "web" ? t("There aren't enough maps around your level for this course.") : t("Your library doesn't have enough maps for this course."));
      const web = Object.fromEntries(maps.flatMap((m) => (isWeb(m) ? [[m.id, m.web] as const] : [])));
      keep("courses", [{ id: crypto.randomUUID(), mode: c.mode, trait: kind, created: Date.now(), maps: maps.map((m) => m.id), web }, ...kept("courses")]);
      return this.render();
    }
    const drop = at("[data-drop]")?.dataset.drop;
    if (drop) {
      if (await uiConfirm(t("Your progress in it is lost."), { title: t("Remove this course?"), confirmLabel: t("Remove"), danger: true })) keep("courses", kept("courses").filter((x) => x.id !== drop));
      return this.render();
    }
    const act = at("[data-act]")?.dataset.act;
    if (act === "deal") return this.deal++, this.render();
    if (act === "unfocus") return keep("focus", null), this.render();
    if (act === "spin") return this.spin(c);
    if (act === "add-plan" && this.plan) return addSets(missingSets([...this.plan.warm, ...this.plan.work, ...this.plan.fun]));
    if (act === "keep-plan" && this.plan) {
      const idx = [...this.plan.warm, ...this.plan.work, ...this.plan.fun].flatMap((m) => indexOf(m) ?? []);
      if (idx.length) await createCollection(t("Session of {date}", { date: date(Date.now()) }), idx);
    }
  }

  private spin(c: Coach): void {
    const l = c.level;
    const map = pick(c.maps, l ? l.comfort - 1 : 0, l ? l.comfort + 0.3 : 99, 1, String(Math.random()))[0] ?? pick(c.maps, 0, 99, 1, String(Math.random()))[0];
    if (!map) return void toast(noneNear(c));
    keep("roulette", { map: map.id, ...(isWeb(map) ? { web: map.web } : {}), mode: c.mode, condition: this.condition, at: Date.now() });
    this.render();
    this.el.querySelector(".tr-roulette .map-card")?.classList.add("tr-spun");
  }
}

/** where a map is in the library, also one that was picked from osu!'s */
const indexOf = (m: MapRow): number | undefined => (isWeb(m) ? ownedMap(m.web.beatmap) : mapIndexOf(m.id));
/** a map that was kept by its id, wherever it's from */
const known = (id: string, web?: WebMap): MapRow | undefined => (web ? webRow(web) : store.snap!.maps[mapIndexOf(id) ?? -1]);
/** osu!'s ids of the sets that aren't here */
const missingSets = (maps: readonly MapRow[]): number[] => [...new Set(maps.flatMap((m) => (isWeb(m) && indexOf(m) === undefined ? [m.web.set] : [])))];
const addSets = (sets: readonly number[]): void => void openImport(sets.map((s) => `https://osu.ppy.sh/beatmapsets/${s}`).join("\n"));
const noneNear = (c: Coach): string => (c.source === "web" ? t("No map near your level was found.") : t("No map in your library is near your level."));

/** Into osu! with it, or into the library first. */
function playButton(m: MapRow, cls = ""): string {
  const i = indexOf(m);
  if (i === undefined && isWeb(m)) return `<button class="btn ${cls} btn-sm" type="button" data-get-set="${m.web.set}">${icon("download")}${t("Add to play it")}</button>`;
  return `<button class="btn ${cls} btn-sm" type="button" data-osu="${esc(i === undefined ? m.id : store.snap!.maps[i].id)}">${icon("play")}${t("Play in osu!")}</button>`;
}

const signed = (v: number): string => `${v >= 0 ? "+" : "−"}${pct(Math.abs(v), 1)}`;
