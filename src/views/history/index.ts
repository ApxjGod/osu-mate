/* The history: what osu! says about the player, how much they played, and their plays: the last ones, a week, the best,
 * the maps played most, and their pulse. Plays are from osu!lazer on this computer and from the player's osu! account
 * (src-tauri/src/osu_scores.rs puts them together). */
import { api, asApiError } from "../../lib/api";
import { esc, num, relativeTime } from "../../lib/format";
import { goalEvents } from "../../lib/goals-store";
import { historyEvents, historyNow, isSyncing, loadHistory, syncHistory } from "../../lib/history";
import { t, tn } from "../../lib/i18n";
import { go, goSection } from "../../lib/router";
import { events, setPrefs, store } from "../../lib/store";
import { follow } from "../../lib/tosu-follow";
import type { History, OsuAccount, Play } from "../../lib/types";
import { attachSegIndicator, toast } from "../../ui/controls";
import { wireCovers } from "../../ui/cards";
import { icon } from "../../ui/icons";
import { addPlayed, openPlayed, type Played, playedMenu } from "../../ui/played-row";
import { loginWithOsu } from "../settings";
import { calendar, dayPeriod, monthPeriod, type Period, type Span, SPANS } from "./calendar";
import { type Drawn, empty, most, recent, top, wantedOf } from "./lists";
import { Pulse } from "./pulse";
import { monthOf, ofMode, playCount, summary } from "./summary";
import { Week } from "./week";

type Tab = "recent" | "week" | "top" | "most" | "heart";
const TABS = (): [Tab, string][] => [["recent", t("Recent")], ["week", t("Your week")], ["top", t("Top plays")], ["most", t("Most played")], ["heart", t("Heart rate")]];
const MODES: [number, string][] = [[-1, t("All")], [0, "osu!"], [1, "taiko"], [2, "catch"], [3, "mania"]];
/** where it's kept how the calendar was last */
const SPAN = "osumate-play-history";

export class HistoryView {
  readonly el = document.createElement("section");
  private account: OsuAccount | null = null;
  private error = "";
  private tab: Tab = "recent";
  private span = SPANS.find((span) => span === localStorage.getItem(SPAN)) ?? "all";
  /** the day or month whose plays are shown */
  private period: Period | null = null;
  private words = "";
  private passes = false;
  /** how many pages of a long list */
  private pages = 1;
  private rows: Played[] = [];
  private readonly week = new Week(() => this.redraw("week"));
  private readonly pulse = new Pulse(() => this.redraw("heart"));
  private readonly offs: (() => void)[];

  constructor() {
    const tabs = <T,>(data: string, all: [T, string][]): string => all.map(([value, label]) => `<button type="button" data-${data}="${value}">${label}</button>`).join("");
    this.el.className = "view hist-view";
    this.el.innerHTML = `
      <header class="view-head">
        <div class="view-head-text"><h1 class="view-title">${t("History")}</h1><div class="view-sub meta-line num"></div></div>
        <div class="view-tools"></div>
      </header>
      <div class="hist-bar"><div class="seg-pill" role="group" aria-label="${t("Ruleset")}">${tabs("mode", MODES)}</div></div>
      <div class="hist-body"></div>
      <section class="section hist-lists" hidden>
        <nav class="seg-tabs" aria-label="${t("Plays")}">${tabs("tab", TABS())}</nav>
        <div class="hist-find">
          <label class="br-search">${icon("search")}<input type="search" spellcheck="false" autocomplete="off" placeholder="${t("Search your plays")}" aria-label="${t("Search your plays")}"></label>
          <button class="chip-toggle" type="button" data-do="passes" aria-pressed="false">${t("Passes only")}</button>
          <button class="chip-toggle active" type="button" data-do="any-time" hidden></button>
        </div>
        <div class="hist-list"></div>
      </section>`;
    for (const bar of this.el.querySelectorAll<HTMLElement>(".seg-pill, .seg-tabs")) attachSegIndicator(bar);
    wireCovers(this.el);
    this.listen();
    this.offs = [
      historyEvents.on("history", () => void this.refresh()),
      historyEvents.on("sync", () => this.drawAccount()),
      goalEvents.on("goals", () => this.redraw("week")),
      events.on("prefs", (changed) => ("unicode" in changed || "mode" in changed) && this.draw()),
      follow.bus.on("attempt", (attempt) => {
        this.week.tried(attempt);
        this.redraw("week");
        if (attempt.heart) void this.pulse.load();
      }),
    ];
    void this.pulse.load();
    void this.refresh();
  }

  destroy(): void {
    for (const off of this.offs) off();
  }

  shown(): void {
    // how long ago osu! was asked
    this.drawAccount();
    this.week.tried();
    this.redraw("week");
    if (this.tab === "heart") void this.pulse.load();
  }

  private async refresh(): Promise<void> {
    const [account, error] = await Promise.all([api.osuAccount().catch(() => null), loadHistory().then(() => "", (failed: unknown) => asApiError(failed).message)]);
    this.account = account;
    this.error = error;
    this.draw();
  }

  // ── what's shown ──

  private part<T extends HTMLElement = HTMLElement>(selector: string): T {
    return this.el.querySelector<T>(selector)!;
  }
  private get plays(): Play[] {
    return historyNow()?.plays.filter(ofMode(store.prefs.mode)) ?? [];
  }

  private draw(): void {
    this.drawAccount();
    for (const button of this.el.querySelectorAll<HTMLElement>("[data-mode]")) button.classList.toggle("active", +button.dataset.mode! === store.prefs.mode);
    const history = historyNow();
    const body = this.part(".hist-body");
    this.part(".hist-lists").hidden = !history?.plays.length;
    this.part(".view-sub").innerHTML = history ? this.about(history) : "";
    if (!history) {
      body.innerHTML = this.error ? empty("alert", t("Couldn't read your plays"), esc(this.error)) : [96, 160, 280].map((height) => `<div class="skeleton" style="height:${height}px"></div>`).join("");
      return;
    }
    if (!history.plays.length) {
      body.innerHTML = empty("clock", t("No plays yet"), `${t("What you play in osu!lazer appears here when the library is updated the next time.")} ${this.account ? "" : t("With an osu! login, the scores from your other computers come here as well.")}`);
      return;
    }
    const { plays } = this;
    const ever = this.account && playCount(history, store.prefs.mode);
    body.innerHTML = `
      ${summary(history, plays, store.prefs.mode, this.account)}
      ${ever && ever > plays.length ? `<p class="hist-note">${t("Play counts are from your osu! profile. The lists below have the {n} scores osu! and this PC still know.", { n: num(plays.length) })}</p>` : ""}
      <div class="hist-calendar"></div>`;
    this.drawCalendar();
    this.drawList();
  }

  private about(history: History): string {
    const { plays } = this;
    const ever = (this.account && playCount(history, store.prefs.mode)) ?? plays.length;
    const words = [
      esc(history.player?.name), tn(ever, "{n} play", "{n} plays"),
      ever > plays.length && t("{n} score records available", { n: num(plays.length) }),
      plays.length && t("records since {date}", { date: monthOf(plays.at(-1)!.date) }),
    ];
    return words.filter(Boolean).map((text) => `<span>${text}</span>`).join("");
  }

  private drawAccount(): void {
    const at = historyNow()?.syncedAt;
    const busy = isSyncing();
    const state = busy ? t("Reading your scores from osu!…") : at ? t("Synced with osu! {when}", { when: relativeTime(at) }) : t("Not synced with osu! yet");
    this.part(".view-tools").innerHTML = this.account
      ? `<span class="hist-synced">${state}</span><button class="icon-btn${busy ? " busy" : ""}" type="button" data-do="sync" data-tip="${t("Sync with osu!")}" aria-label="${t("Sync with osu!")}"${busy ? " disabled" : ""}>${icon("refresh")}</button>`
      : `<button class="btn btn-sm" type="button" data-do="login">${icon("user")}<span>${t("Log in with osu!")}</span></button>`;
  }

  private drawCalendar(): void {
    const history = historyNow();
    const place = this.el.querySelector(".hist-calendar");
    if (!history || !place) return;
    place.innerHTML = calendar(history, this.plays, this.span, this.period);
    const choice = place.querySelector<HTMLElement>(".seg-pill");
    if (choice) attachSegIndicator(choice);
    // the newest is at the end
    const year = place.querySelector(".year-weeks");
    if (year) year.scrollLeft = year.scrollWidth;
  }

  private list(history: History): Drawn {
    const { plays, pages, account, words, passes, period } = this;
    const { mode } = store.prefs;
    switch (this.tab) {
      case "recent": return recent(wantedOf(plays, { words, passes, period }), pages);
      case "top": return top(plays, mode, !!account, pages);
      case "most": return most(history, plays, mode, !!account);
      case "week": return this.week.draw(history, plays, mode);
      case "heart": return this.pulse.draw(mode);
    }
  }
  private drawList(): void {
    const history = historyNow();
    if (!history?.plays.length) return;
    for (const button of this.el.querySelectorAll<HTMLElement>("[data-tab]")) button.classList.toggle("active", button.dataset.tab === this.tab);
    this.part(".hist-find").hidden = this.tab !== "recent";
    const period = this.part("[data-do=any-time]");
    period.hidden = !this.period;
    period.innerHTML = `${esc(this.period?.name)}${icon("x")}`;
    const { html, rows } = this.list(history);
    this.rows = rows;
    this.part(".hist-list").innerHTML = html;
  }
  private redraw(tab: Tab): void {
    if (this.tab === tab) this.drawList();
  }

  // ── what's done ──

  private show(tab: Tab): void {
    this.tab = tab;
    this.pages = 1;
    this.drawList();
    // it comes in, which it doesn't when only something in it changed
    const list = this.part(".hist-list");
    list.classList.remove("enter");
    void list.offsetWidth;
    list.classList.add("enter");
  }

  private pick(period: Period | null): void {
    this.period = period?.name === this.period?.name ? null : period;
    this.drawCalendar();
    this.show("recent");
  }

  private async sync(): Promise<void> {
    const result = await syncHistory();
    if (result.ok) {
      const { added } = result.summary;
      toast(added ? tn(added, "{n} score came in from osu!", "{n} scores came in from osu!") : t("Up to date with osu!"), { kind: "success" });
      return;
    }
    toast(t("Couldn't sync with osu!: {error}", { error: result.error.message }), { kind: "danger", timeout: 6000 });
    if (result.error.code === "osu-logged-out") void this.refresh();
  }

  private readonly actions: Record<string, (row?: Played) => void> = {
    sync: () => void this.sync(),
    login: () => {
      goSection({ name: "settings", section: "osu" });
      void loginWithOsu();
    },
    heart: () => goSection({ name: "settings", section: "play" }),
    more: () => {
      this.pages++;
      this.drawList();
    },
    passes: () => {
      this.passes = !this.passes;
      const button = this.part("[data-do=passes]");
      button.classList.toggle("active", this.passes);
      button.ariaPressed = String(this.passes);
      this.show("recent");
    },
    "any-time": () => this.pick(null),
    add: (row) => row && addPlayed(row),
  };

  private rowOf(target: EventTarget | null): { row?: Played; chart?: string } {
    const { row, chart } = (target as Element).closest<HTMLElement>("[data-row]")?.dataset ?? {};
    return { row: this.rows[Number(row ?? -1)], chart };
  }
  private open(target: EventTarget | null): void {
    const { row, chart } = this.rowOf(target);
    if (chart) go({ name: "tries", md5: chart });
    else if (row) openPlayed(row);
  }

  private listen(): void {
    this.el.addEventListener("click", ({ target }) => {
      const at = target as HTMLElement;
      const { mode, tab, span, month, day, do: action } = at.closest<HTMLElement>("[data-mode], [data-tab], [data-span], [data-month], [data-day], [data-do]")?.dataset ?? {};
      if (mode) setPrefs({ mode: +mode });
      else if (tab) this.show(tab as Tab);
      else if (span) {
        this.span = span as Span;
        localStorage.setItem(SPAN, span);
        this.drawCalendar();
        this.el.querySelector<HTMLElement>(`[data-span="${span}"]`)?.focus();
      } else if (month) this.pick(monthPeriod(...(month.split("-").map(Number) as [number, number])));
      else if (day) this.pick(dayPeriod(+day));
      else if (action) this.actions[action](this.rowOf(at).row);
      else if (!this.week.click(at)) this.open(at);
    });
    this.el.addEventListener("keydown", (event) => {
      if (!["Enter", " "].includes(event.key) || !(event.target as Element).matches("[data-row]")) return;
      event.preventDefault();
      this.open(event.target);
    });
    this.el.addEventListener("contextmenu", (event) => {
      const { row } = this.rowOf(event.target);
      if (!row) return;
      event.preventDefault();
      playedMenu(row, { x: event.clientX, y: event.clientY });
    });
    this.part<HTMLInputElement>("input").addEventListener("input", ({ target }) => {
      this.words = (target as HTMLInputElement).value;
      this.pages = 1;
      this.drawList();
    });
  }
}
