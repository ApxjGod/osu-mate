/* insights.ts — the play history, read: when and with which mods you do best, what your misses and
 * hits have in common, what a play would do to your pp and rank, old top plays worth another go,
 * the library's forgotten and its moods, a year in numbers. The sums are in lib/insights. */
import { api, asApiError } from "../lib/api";
import { coachEvents, coachNow, mapOfTry, type Coach } from "../lib/coach";
import { needOnline } from "../lib/consent";
import { date, esc, fixed, MODE_LABEL, num, pct, stars } from "../lib/format";
import { historyNow, mapIndexOf } from "../lib/history";
import {
  agedTops, bestPp, gems, milestones, missesOf, modKey, modReport, moodScore, playsFor, totalAfter, when, yearOf, type Bucket, type Milestone, type Mood, type Row,
} from "../lib/insights";
import { CELLS, missReport, replayStats, type MissReport, type ReplayStats } from "../lib/replay-stats";
import { saveCard } from "../lib/share-card";
import { modesPlayed, monthlyOf, yearMonths, yearsPlayed } from "../lib/monthly";
import { spent } from "../lib/sittings";
import { store } from "../lib/store";
import type { MapRow } from "../lib/types";
import { player } from "../player";
import { attachSegIndicator, toast } from "../ui/controls";
import { icon } from "../ui/icons";
import { kindName } from "../ui/why-hard";
import { mapCard, syncMapCards, wireMapCards } from "../ui/map-list";
import { locale, t, tn } from "../lib/i18n";

type Tab = "plays" | "pp" | "library" | "year";
const RULESET = ["osu", "taiko", "fruits", "mania"] as const;

const dayName = (i: number): string => new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(2026, 0, 5 + i));
const monthName = (i: number): string => new Intl.DateTimeFormat(locale, { month: "short" }).format(new Date(2026, i, 1));
const signed = (v: number, digits = 1): string => `${v >= 0 ? "+" : "−"}${pct(Math.abs(v), digits)}`;

export class InsightsView {
  readonly el: HTMLElement;
  private tab: Tab = "plays";
  private year = new Date().getFullYear();
  private stale = true;
  private offs: (() => void)[] = [];
  /** worked out on request: they read charts and replays */
  private misses: MissReport | null = null;
  private hits: ReplayStats | null = null;
  private busy = "";
  private ask = { pp: "", rank: "" };
  private answer = "";

  constructor() {
    this.el = document.createElement("section");
    this.el.className = "view insights-view";
    this.el.innerHTML = `
      <header class="view-head"><div class="view-head-text"><h1 class="view-title">${t("Insights")}</h1><div class="view-sub num"></div></div></header>
      <nav class="seg-tabs tr-tabs" aria-label="${t("Insights")}">
        <button type="button" data-tab="plays">${t("Your plays")}</button><button type="button" data-tab="pp">pp</button><button type="button" data-tab="library">${t("Library")}</button><button type="button" data-tab="year">${t("Your year")}</button>
      </nav>
      <div class="tr-body"></div>`;
    this.el.addEventListener("click", (e) => void this.click(e.target as Element));
    this.el.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.calculate(e.target as HTMLFormElement);
    });
    this.offs.push(wireMapCards(this.el), coachEvents.on("coach", () => (this.el.hidden ? (this.stale = true) : this.render())));
    this.syncTabs();
    attachSegIndicator(this.el.querySelector<HTMLElement>(".tr-tabs")!);
  }

  shown(): void {
    if (this.stale) this.render();
  }
  destroy(): void {
    this.offs.forEach((off) => off());
  }

  private syncTabs(): void {
    this.el.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === this.tab));
  }

  private render(): void {
    const c = coachNow();
    this.stale = !c;
    const body = this.el.querySelector<HTMLElement>(".tr-body")!;
    if (!c) {
      body.innerHTML = `<div class="bt-hint">${t("Reading your plays…")}</div>`;
      return;
    }
    this.el.querySelector(".view-sub")!.textContent = `${MODE_LABEL[c.mode]} · ${tn(c.rows.length, "from {n} saved score", "from {n} saved scores")}`;
    body.innerHTML = this.tab === "plays" ? this.plays(c) : this.tab === "pp" ? this.pp(c) : this.tab === "library" ? this.library(c) : this.yearHtml(c);
    syncMapCards(body);
  }

  // ── plays ─────────────────────────────────────────────────────────────

  private bars(b: Bucket[], best: number | null, label: (i: number) => string): string {
    const top = Math.max(0.005, ...b.filter((x) => x.plays >= 3).map((x) => Math.abs(x.diff)));
    return `<div class="in-bars">${b.map((x, i) => {
      const few = x.plays < 3;
      const h = few ? 0 : Math.max(4, (Math.abs(x.diff) / top) * 50);
      return `<div class="${i === best ? "best" : ""}${few ? " few" : ""}" data-tip="${esc(few ? tn(x.plays, "{n} play", "{n} plays") : `${signed(x.diff)} · ${tn(x.plays, "{n} play", "{n} plays")}`)}"><span class="in-bar"><i class="${x.diff < 0 ? "down" : "up"}" style="height:${h}%"></i></span><small class="num">${esc(label(i))}</small></div>`;
    }).join("")}</div>`;
  }

  private plays(c: Coach): string {
    if (c.rows.length < 20) return `<div class="empty-state">${icon("trend")}<div class="empty-title">${t("Not enough plays yet")}</div><div class="empty-sub">${t("Come back after about twenty plays in this ruleset.")}</div></div>`;
    const w = when(c.rows);
    const mods = modReport(c.rows);
    const hour = (i: number) => `${String(i * 2).padStart(2, "0")}`;
    const weak = [...mods].filter((m) => m.plays >= 5 && m.pp > 0).sort((a, b) => a.pp - b.pp)[0];
    return `
      <div class="tr-grid">
        <article class="bt"><div class="bt-head"><span class="label-caps">${t("Best time of day")}</span></div>
          <h2>${w.bestHour === null ? t("Too early to say") : t("{from}:00 to {to}:00", { from: hour(w.bestHour), to: String((w.bestHour * 2 + 2) % 24).padStart(2, "0") })}</h2>${this.bars(w.hours, w.bestHour, hour)}</article>
        <article class="bt"><div class="bt-head"><span class="label-caps">${t("Best day")}</span></div>
          <h2>${w.bestDay === null ? t("Too early to say") : esc(new Intl.DateTimeFormat(locale, { weekday: "long" }).format(new Date(2026, 0, 5 + w.bestDay)))}</h2>${this.bars(w.days, w.bestDay, dayName)}</article>
      </div>
      <p class="bt-hint tr-intro">${t("Accuracy compared with what you usually get at the same star rating.")}</p>
      ${mods.length ? `<section class="section"><h2 class="section-title">${t("Your mods")}</h2>
        <div class="bt in-table num" role="table"><div role="row"><span>${t("Mods")}</span><span>${t("Passes")}</span><span>${t("Accuracy")}</span><span>${t("Stars")}</span><span>${t("Best pp")}</span><span>${t("In top 100")}</span></div>
        ${mods.map((m, i) => `<div role="row"><span><b>${esc(m.mods)}</b>${i === 0 && m.pp ? `<em class="up">${t("strongest")}</em>` : weak && m === weak && mods.length > 1 && i > 0 ? `<em class="down">${t("weakest")}</em>` : ""}</span><span>${num(m.plays)}</span><span>${pct(m.acc, 1)}</span><span>${stars(m.sr)}</span><span>${m.pp ? num(Math.round(m.pp)) : "–"}</span><span>${num(m.top)}</span></div>`).join("")}</div></section>` : ""}
      <section class="section"><h2 class="section-title">${t("Habits")}</h2><div class="tr-grid">${this.missHtml(c)}${this.hitHtml()}</div></section>
      ${this.firsts(c)}`;
  }

  private missHtml(c: Coach): string {
    const m = this.misses;
    const head = `<div class="bt-head"><span class="label-caps">${t("Where you miss")}</span></div>`;
    const have = c.tries.some((a) => a.mode === c.mode && a.missesAt.length);
    if (!have) return `<article class="bt">${head}<div class="bt-hint">${t("Turn on “Follow osu!” in Settings: then your fails and misses are remembered and this fills up.")}</div></article>`;
    if (!m) return `<article class="bt">${head}<div class="bt-hint">${t("Goes through your last tries and their charts.")}</div><button class="btn btn-sm" type="button" data-act="misses"${this.busy ? " disabled" : ""}>${this.busy === "misses" ? t("Working…") : t("Find patterns")}</button></article>`;
    const most = m.thirds.indexOf(Math.max(...m.thirds));
    const say: string[] = [];
    if (m.kinds[0] && m.kinds[0].share >= 0.3) say.push(t("Most of your misses are on {what}.", { what: kindName(m.kinds[0].kind) }));
    if (m.late && m.late.after > m.late.before * 1.25) say.push(t("After two minutes you miss {n} times as often.", { n: fixed(m.late.after / Math.max(0.01, m.late.before), 1) }));
    say.push([t("The start of a map costs you the most."), t("The middle of a map costs you the most."), t("The end of a map costs you the most.")][most]);
    return `<article class="bt">${head}<h2>${esc(say[0])}</h2>${say.slice(1).map((x) => `<p>${esc(x)}</p>`).join("")}
      <div class="in-shares">${m.kinds.map((k) => `<div><span>${esc(kindName(k.kind))}</span><div class="bt-bar"><i style="width:${Math.round(k.share * 100)}%"></i></div><b class="num">${pct(k.share, 0)}</b></div>`).join("")}</div>
      <div class="bt-hint num">${t("{misses} misses in {tries} tries", { misses: num(m.misses), tries: num(m.tries) })}</div></article>`;
  }

  private hitHtml(): string {
    const h = this.hits;
    const head = `<div class="bt-head"><span class="label-caps">${t("How you hit")}</span></div>`;
    if (!h) return `<article class="bt">${head}<div class="bt-hint">${t("Judges your last replays again to see your aim and timing.")}</div><button class="btn btn-sm" type="button" data-act="hits"${this.busy ? " disabled" : ""}>${this.busy === "hits" ? t("Working…") : t("Read my replays")}</button></article>`;
    if (!h.plays) return `<article class="bt">${head}<div class="bt-hint">${t("No replays on this computer that can be read. Passes in osu!lazer while osu!mate is open are kept.")}</div></article>`;
    const mean = h.offsets.reduce((a, b) => a + b, 0) / h.offsets.length;
    // every play on the same side: that's the setup, not the day
    const steady = Math.abs(mean) >= 4 && h.offsets.length >= 4 && h.offsets.filter((o) => Math.sign(o) === Math.sign(mean)).length >= h.offsets.length * 0.8;
    const timing = Math.abs(mean) < 1 ? t("Your timing is centred.") : mean > 0 ? t("You hit {ms} ms late on average.", { ms: fixed(mean, 1) }) : t("You hit {ms} ms early on average.", { ms: fixed(-mean, 1) });
    const dir = [Math.abs(h.aimX) > 0.05 ? (h.aimX > 0 ? t("right") : t("left")) : "", Math.abs(h.aimY) > 0.05 ? (h.aimY > 0 ? t("low") : t("high")) : ""].filter(Boolean);
    const top = h.aim ? Math.max(...h.aim) : 1;
    return `<article class="bt">${head}<div class="in-aim">
      ${h.aim ? `<svg viewBox="0 0 ${CELLS} ${CELLS}" role="img" aria-label="${t("Where you hit the circles")}"><circle cx="${CELLS / 2}" cy="${CELLS / 2}" r="${CELLS / 2 - 0.1}" />${h.aim.map((n, i) => (n ? `<rect x="${i % CELLS}" y="${Math.floor(i / CELLS)}" width="1" height="1" style="opacity:${(0.12 + 0.88 * Math.sqrt(n / top)).toFixed(2)}" />` : "")).join("")}<path d="M${CELLS / 2} ${CELLS / 2 - 1}v2M${CELLS / 2 - 1} ${CELLS / 2}h2" /></svg>` : ""}
      <div><h2>${timing}</h2>
        ${steady ? `<p>${t("It's the same in nearly every play, so an offset of {ms} ms in osu!lazer could help.", { ms: `${mean > 0 ? "−" : "+"}${Math.round(Math.abs(mean))}` })}</p>` : ""}
        ${h.aim ? `<p>${dir.length ? t("Your aim leans {where}.", { where: dir.join(", ") }) : t("Your aim is centred on the circles.")}</p>` : ""}
        <div class="bt-hint num">${t("{n} replays, unstable rate {ur}", { n: num(h.plays), ur: fixed(h.ur, 0) })}</div></div></div></article>`;
  }

  private firsts(c: Coach): string {
    const list = milestones(c.rows).reverse().slice(0, 24);
    if (!list.length) return "";
    const what = (m: Milestone) =>
      m.kind === "pp" ? t("First {n}pp play", { n: num(m.value) }) : m.kind === "stars" ? t("First {n}★ pass", { n: m.value }) : m.kind === "ss" ? t("First 100% score") : t("First {mods} pass without a miss", { mods: m.mods! });
    return `<section class="section"><h2 class="section-title">${t("Milestones")}</h2><ol class="in-line">${list
      .map((m) => `<li${m.row.map ? ` data-open-map="${esc(m.row.map.id)}" role="button" tabindex="0"` : ""}><time>${esc(date(m.row.play.date))}</time><b>${esc(what(m))}</b><span>${esc(`${m.row.title} [${m.row.version}]`)}</span></li>`)
      .join("")}</ol><p class="bt-hint">${t("As far back as the plays osu!mate knows. osu! only hands out your top plays and recent ones.")}</p></section>`;
  }

  // ── pp ────────────────────────────────────────────────────────────────

  private pp(c: Coach): string {
    const st = historyNow()?.stats[RULESET[c.mode]];
    if (!st?.pp) return `<div class="empty-state">${icon("trend")}<div class="empty-title">${t("No pp known yet")}</div><div class="empty-sub">${t("Log in with osu! and sync your scores on the Profile page.")}</div></div>`;
    const best = bestPp(c.rows);
    const aged = agedTops(c.rows, Date.now()).slice(0, 12);
    const floor = best[Math.min(best.length, 100) - 1]?.pp ?? 0;
    const usual = best.slice(0, 10).reduce((a, b) => a + b.pp, 0) / Math.max(1, Math.min(10, best.length));
    return `
      <div class="tr-grid">
        <article class="bt"><div class="bt-head"><span class="label-caps">${t("What if")}</span></div>
          <h2 class="num">${num(Math.round(st.pp))}pp${st.rank ? ` · #${num(st.rank)}` : ""}</h2>
          <form class="in-form" data-form="pp"><label>${t("A new play worth")}<input name="v" type="number" min="1" max="3000" step="1" required value="${esc(this.ask.pp) || Math.round(usual)}" /> pp</label><button class="btn btn-primary btn-sm" type="submit"${this.busy ? " disabled" : ""}>${t("Work it out")}</button></form>
          <form class="in-form" data-form="rank"><label>${t("Reach rank")}<input name="v" type="number" min="1" max="${st.rank ?? 9999999}" step="1" required value="${esc(this.ask.rank) || (st.rank ? Math.round(st.rank * 0.8) : "")}" /></label><button class="btn btn-sm" type="submit"${this.busy ? " disabled" : ""}>${t("Show the way")}</button></form>
          <div class="in-answer" role="status">${this.busy === "place" ? t("Asking osu!…") : this.answer}</div>
        </article>
        <article class="bt"><div class="bt-head"><span class="label-caps">${t("What counts for you")}</span></div>
          <div class="bt-stats three"><div><i>${t("Best play")}</i><b class="num">${num(Math.round(best[0]?.pp ?? 0))}</b></div><div><i>${t("Top 10 average")}</i><b class="num">${num(Math.round(usual))}</b></div><div><i>${best.length >= 100 ? t("To enter your top 100") : t("Lowest known")}</i><b class="num">${num(Math.ceil(floor))}</b></div></div>
          <div class="bt-hint">${t("Every play counts 95% of the one above it, so a new best play moves you the most.")}</div></article>
      </div>
      ${aged.length ? `<section class="section"><h2 class="section-title">${t("Old top plays you could beat now")}</h2><div class="map-grid">${aged.map((r) => this.rowCard(r, `${Math.round(r.play.pp!)}pp · ${missesOf(r.play) ? tn(missesOf(r.play), "{n} miss", "{n} misses") : pct(r.play.acc, 1)}`)).join("")}</div></section>` : ""}`;
  }

  /** a play's map as a card; ones that aren't in the library open on osu!'s site */
  private rowCard(r: Row, end: string): string {
    if (r.map) return mapCard(r.map, { end: esc(end), badge: `${stars(r.sr)}★${modKey(r.play) === "NM" ? "" : ` ${esc(modKey(r.play))}`}` });
    return `<div class="card map-card" data-web="${r.play.beatmapId ?? ""}" role="button" tabindex="0"><div class="card-art img-missing"><span class="img-badge card-badge num">${stars(r.sr)}★</span></div><div class="card-title">${esc(r.title)}</div><div class="card-sub">${esc(r.artist)} · ${esc(r.version)}</div><div class="card-diffs"><span></span><span class="card-range num">${esc(end)}</span></div></div>`;
  }

  private async calculate(form: HTMLFormElement): Promise<void> {
    const c = coachNow();
    if (!c || this.busy) return;
    const mode = RULESET[c.mode];
    const st = historyNow()?.stats[mode];
    const v = Number(new FormData(form).get("v"));
    if (!st?.pp || !Number.isFinite(v) || v <= 0) return;
    const best = bestPp(c.rows);
    const kind = form.dataset.form as "pp" | "rank";
    this.ask[kind] = String(v);
    if (!(await needOnline())) return;
    this.busy = "place";
    this.render();
    try {
      if (kind === "pp") {
        const total = totalAfter(best, st.pp, v);
        const gain = total - st.pp;
        const there = gain < 0.01 ? null : await api.osuPlace(mode, { pp: total });
        this.answer = gain < 0.01
          ? t("That wouldn't change your pp.")
          : `${t("{total}pp in total, {gain} more.", { total: `<b class="num">${num(Math.round(total))}</b>`, gain: `<b class="num up">${fixed(gain, 1)}</b>` })} ${there && st.rank && there.rank < st.rank ? t("That's about rank {rank}, {up} places up.", { rank: `<b class="num">#${num(there.rank)}</b>`, up: num(st.rank - there.rank) }) : there ? "" : t("osu! doesn't list players that far down, so there's no rank to show.")}`;
      } else {
        const there = await api.osuPlace(mode, { rank: v });
        if (!there) this.answer = t("osu! doesn't list players that far down, so there's no rank to show.");
        else if (there.pp <= st.pp) this.answer = t("You're already there.");
        else {
          const top = best[0]?.pp ?? 100;
          const ways = [0.9, 1, 1.1].map((f) => Math.round(top * f)).map((pp) => ({ pp, n: playsFor(best, st.pp!, pp, there.pp) })).filter((w) => w.n !== null);
          this.answer = `${t("Rank {rank} is at about {pp}pp, {more} more than you have.", { rank: `<b class="num">#${num(v)}</b>`, pp: `<b class="num">${num(Math.round(there.pp))}</b>`, more: num(Math.round(there.pp - st.pp)) })} ${ways.length ? `${t("Any of these gets you there:")}<ul>${ways.map((w) => `<li class="num">${tn(w.n!, "{n} new play of {pp}pp", "{n} new plays of {pp}pp", { pp: num(w.pp) })}</li>`).join("")}</ul>` : t("It takes plays well above your current best.")}`;
        }
      }
    } catch (e) {
      this.answer = esc(asApiError(e).message);
    }
    this.busy = "";
    this.render();
  }

  // ── library ───────────────────────────────────────────────────────────

  private library(c: Coach): string {
    const snap = store.snap!;
    const old = gems(c.rows.filter((r) => r.map), Date.now()).slice(0, 12);
    const months: { key: string; label: string; n: number }[] = [];
    const now = new Date();
    for (let i = 23; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({ key: `${d.getFullYear()}-${d.getMonth()}`, label: `${monthName(d.getMonth())} ${d.getFullYear()}`, n: 0 });
    }
    const at = new Map(months.map((m) => [m.key, m]));
    for (const s of snap.sets) {
      if (!s.added) continue;
      const d = new Date(s.added);
      const m = at.get(`${d.getFullYear()}-${d.getMonth()}`);
      if (m) m.n++;
    }
    // from the first month with anything in it, half a year at least
    const first = Math.max(0, Math.min(18, months.findIndex((m) => m.n)));
    months.splice(0, first);
    const top = Math.max(1, ...months.map((m) => m.n));
    const mood = (m: Mood, name: string, sub: string) => `<button class="bt" type="button" data-mood="${m}">${icon("play")}<b>${name}</b><span>${sub} · ${tn(this.moodSets(m).length, "{n} song", "{n} songs")}</span></button>`;
    return `
      <section class="section"><h2 class="section-title">${t("Music for a mood")}</h2><div class="tr-kinds in-moods">${mood("chill", t("Chill"), t("Slow and calm"))}${mood("hype", t("Hype"), t("Fast and loud"))}${mood("sad", t("Sad"), t("Ballads and tears"))}</div></section>
      <section class="section"><h2 class="section-title">${t("Added to your library")}</h2><div class="bt in-months">${months.map((m) => `<div data-tip="${esc(`${m.label}: ${tn(m.n, "{n} set", "{n} sets")}`)}"><i style="height:${m.n ? Math.max(3, (m.n / top) * 100) : 0}%"></i></div>`).join("")}</div><div class="in-months-axis num"><span>${esc(months[0].label)}</span><span>${esc(months.at(-1)!.label)}</span></div></section>
      <section class="section"><h2 class="section-title">${t("Forgotten gems")}</h2>${old.length ? `<p class="bt-hint tr-intro">${t("Good scores on maps you haven't played in over a year.")}</p><div class="map-grid">${old.map((r) => this.rowCard(r, `${pct(r.play.acc, 1)} · ${new Date(r.play.date).getFullYear()}`)).join("")}</div>` : `<div class="bt-hint">${t("Nothing forgotten: every map with a good score was played this year.")}</div>`}</section>`;
  }

  private moodSets(mood: Mood): number[] {
    const snap = store.snap!;
    return snap.sets
      .map((s, i) => ({ i, score: s.audio && s.maps.length ? moodScore(s, snap.maps[s.maps[0]].bpm, mood) : 0 }))
      .filter((x) => x.score >= 2)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.i);
  }

  // ── year ──────────────────────────────────────────────────────────────

  private yearHtml(c: Coach): string {
    const h = historyNow();
    const real = monthlyOf(h);
    const years = [...new Set([...c.rows.map((r) => new Date(r.play.date).getFullYear()), ...(real ? yearsPlayed(real) : [])])].sort((a, b) => b - a);
    if (!years.length) return `<div class="bt-hint">${t("No plays to look back on yet.")}</div>`;
    if (!years.includes(this.year)) this.year = years[0];
    const y = yearOf(c.rows, this.year);
    const months = real ? yearMonths(real, y.year) : y.months;
    const top = Math.max(1, ...months);
    const plays = months.reduce((a, b) => a + b, 0);
    const busiest = months.indexOf(Math.max(...months));
    const stat = (k: string, v: string) => `<div><i>${k}</i><b class="num">${v}</b></div>`;
    const saved = `${stat(t("Maps"), num(y.maps))}${stat(t("Time in maps"), spent(y.time))}${stat(t("Accuracy"), y.plays ? pct(y.acc) : "–")}`;
    return `
      <div class="tr-sec-head in-year-head"><div class="seg-pill" role="group" aria-label="${t("Year")}">${years.slice(0, 10).map((n) => `<button type="button" data-year="${n}" class="${n === this.year ? "active" : ""}">${n}</button>`).join("")}</div>
        <button class="btn btn-sm" type="button" data-act="share-year">${icon("download")}${t("Save as a picture")}</button></div>
      <article class="bt in-year"><div class="bt-stats">${stat(t("Plays"), num(plays))}${real ? (plays ? `${stat(t("Busiest month"), `${esc(monthName(busiest))} · ${num(months[busiest])}`)}${stat(t("Months played"), num(months.filter(Boolean).length))}` : "") : saved}</div>
        ${real && h && modesPlayed(h) > 1 ? `<div class="bt-hint">${t("osu! counts all game modes together.")}</div>` : ""}
        <div class="in-months tall">${months.map((n, i) => `<div data-tip="${esc(tn(n, "{n} play", "{n} plays"))}"><b class="num">${num(n)}</b><i style="--h:${n / top}"></i><small>${esc(monthName(i))}</small></div>`).join("")}</div>
        ${real ? `<div class="in-saved"><h3>${y.plays ? tn(y.plays, "From the {n} score osu!mate has of this year", "From the {n} scores osu!mate has of this year") : t("osu!mate has no scores of this year")}</h3>${y.plays ? `<div class="bt-stats">${saved}</div>` : ""}</div>` : ""}
        ${y.most ? `<p>${t("Most played: {map}, {n} times.", { map: `<b>${esc(`${y.most.row.title} [${y.most.row.version}]`)}</b>`, n: num(y.most.plays) })}${y.mapper ? ` ${t("Favourite mapper: {name}.", { name: `<b>${esc(y.mapper.name)}</b>` })}` : ""} ${real ? tn(y.days, "Scores from {n} day.", "Scores from {n} days.") : tn(y.days, "You played on {n} day.", "You played on {n} days.")}</p>` : ""}
        <div class="bt-hint">${real ? t("Plays per month are osu!'s own count, retries included. osu! doesn't hand out every old score, so the rest covers only the ones osu!mate has.") : t("From the plays osu!mate knows: osu!'s own count can be higher.")}</div></article>
      ${y.best.length ? `<section class="section"><h2 class="section-title">${t("Best plays of {year}", { year: y.year })}</h2><div class="map-grid">${y.best.map((r) => this.rowCard(r, `${num(Math.round(r.play.pp!))}pp · ${pct(r.play.acc, 1)}`)).join("")}</div></section>` : ""}`;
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
    if (!c) return;
    const year = at("[data-year]")?.dataset.year;
    if (year) return (this.year = +year), this.render();
    const web = at("[data-web]")?.dataset.web;
    if (web) return void (await import("@tauri-apps/plugin-opener")).openUrl(`https://osu.ppy.sh/beatmaps/${web}`);
    const line = at("[data-open-map]")?.dataset.openMap;
    if (line) {
      const i = mapIndexOf(line);
      if (i !== undefined) (await import("./actions")).openSet(store.snap!.maps[i].set, i);
      return;
    }
    const mood = at("[data-mood]")?.dataset.mood as Mood | undefined;
    if (mood) {
      const sets = this.moodSets(mood).slice(0, 200).sort(() => Math.random() - 0.5);
      if (!sets.length) return void toast(t("No song in your library fits this mood."));
      return player.playSet(sets[0], undefined, sets);
    }
    const act = at("[data-act]")?.dataset.act;
    if (act === "misses") {
      this.busy = act;
      this.render();
      this.misses = await missReport(c.tries.filter((a) => a.mode === c.mode), mapOfTry).catch(() => null);
    } else if (act === "hits") {
      this.busy = act;
      this.render();
      const plays = (await api.livePlays(0).catch(() => [])).filter((p) => p.mode === c.mode);
      const byId = (id: string): MapRow | undefined => store.snap?.maps[mapIndexOf(id) ?? -1];
      this.hits = await replayStats(plays, byId, () => {}).catch(() => null);
    } else if (act === "share-year") {
      const y = yearOf(c.rows, this.year);
      const real = monthlyOf(historyNow());
      const plays = real ? yearMonths(real, y.year).reduce((a, b) => a + b, 0) : y.plays;
      return void (await saveCard({
        title: t("{name}'s {year} in osu!", { name: historyNow()?.player?.name ?? store.snap?.user?.name ?? "", year: y.year }),
        sub: MODE_LABEL[c.mode],
        stats: [
          { label: t("Plays"), value: num(plays) },
          // the others are of the saved scores only: not beside osu!'s count
          ...(real
            ? [{ label: t("Months played"), value: num(yearMonths(real, y.year).filter(Boolean).length) }, { label: t("Saved scores"), value: num(y.plays) }]
            : [{ label: t("Maps"), value: num(y.maps) }, { label: t("Time in maps"), value: spent(y.time) }, { label: t("Accuracy"), value: pct(y.acc) }]),
        ],
        listTitle: t("Best plays"),
        rows: y.best.map((r) => ({ bg: r.map ? (r.map.bg ?? store.snap!.sets[r.map.set].bg) : undefined, title: r.title, sub: `${r.artist} · ${r.version} · ${modKey(r.play)}`, end: `${num(Math.round(r.play.pp!))}pp` })),
        file: `osu-${y.year}`,
      }));
    } else return;
    this.busy = "";
    this.render();
  }
}
