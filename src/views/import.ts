/* import.ts: the "Add beatmaps" window. Sets come from pasted links, osu!Collector collections or
 * what the player has played; once they're on their way it shows them arriving. The importing itself
 * goes on without it (lib/importing.ts). */
import { api, asApiError, onPlayedProgress } from "../lib/api";
import { needOnline } from "../lib/consent";
import { bytes, esc, num, pct } from "../lib/format";
import { fromRust, t, tn } from "../lib/i18n";
import {
  chooseImportTarget, currentBatch, forgetBatch, importBatch, importEvents, importTarget, isImporting, isOver, setLink, Speed,
  stableAllowed, stopImport, timeLeft, waitingSets, wasCancelled, type Batch, type From, type Incoming, type Into, type Place,
} from "../lib/importing";
import { readCollectorIds, readLinks } from "../lib/links";
import { events, reloadLibrary, store } from "../lib/store";
import type { LazerImportStatus, OsuAccount, PlayedFound, PlayedSet } from "../lib/types";
import { wireCovers } from "../ui/cards";
import { attachSegIndicator, closeAnimated, toast } from "../ui/controls";
import { icon, type IconName } from "../ui/icons";
import { closeLazerHtml, wireCloseLazer } from "../ui/osu-launch";
import { rows, Windowed } from "../ui/windowed";

type Source = "links" | "played";
type Shown = "all" | "left" | "done" | "skipped" | "error";

const ROW = 56;
/** cards of those on their way */
const CARDS = 6;
/** ms between two looks at an import that moves all the time */
const PACE = 120;

// What stays when the window is closed.
let draft = "";
let source: Source = "links";
/** `read`: plays read so far */
let played: { state: "new" | "finding" | "found" | "error"; read: number; found?: PlayedFound; error?: string } = { state: "new", read: 0 };
/** which of the played sets to add */
const wish = { top: false, plays: 1, without: new Set<number>() };
let repairing = false;
/** how fast the batch loads */
let speed = new Speed();
let open: AddWindow | null = null;

/** Opens the window, with links in its field if there are some. */
export function openImport(links = ""): void {
  if (links.trim() && !isImporting()) {
    forgetBatch();
    source = "links";
    draft = [draft.trim(), links.trim()].filter(Boolean).join("\n");
  }
  open ??= new AddWindow();
  open.draw(true);
}

/** Downloads sets into collections (views/shared-collection.ts). */
export function runCollections(sets: number[], into: Into[]): void {
  if (isImporting()) return void toast(t("Wait for the import that's running first."));
  void importBatch(sets.map((id) => ({ link: setLink(id), set: id })), "collector", into);
  openImport();
}

let loading: Batch | null = null;
importEvents.on("batch", (batch) => {
  if (batch && batch !== loading) [loading, speed] = [batch, new Speed()];
  if (batch?.state === "over" && batch.summary) {
    if (batch.from === "links" || batch.from === "collector") draft = "";
    // what's in now isn't missing any more
    const here = new Set(batch.sets.filter((set) => set.stage === "done" || (set.stage === "skipped" && !wasCancelled(set))).map((set) => set.set));
    if (played.found) played.found = { ...played.found, missing: played.found.missing.filter(({ id }) => !here.has(id)) };
  }
  open?.draw(true);
});
importEvents.on("moved", (i) => {
  const set = currentBatch()?.sets[i];
  if (set?.stage === "downloading") speed.add(i, set.done);
  open?.moved();
});

async function findPlayed(): Promise<void> {
  if (played.state === "finding") return;
  played = { state: "finding", read: 0 };
  wish.without.clear();
  open?.draw();
  const off = await onPlayedProgress((read) => {
    played.read = read;
    open?.draw();
  });
  try {
    const found = await api.findPlayedSets();
    played = { state: "found", read: found.read, found };
  } catch (e) {
    played = { state: "error", read: 0, error: asApiError(e).message };
  }
  off();
  open?.draw();
}

/** Played sets that are missing where the next ones go, and fit the wish. */
function missing(): PlayedSet[] {
  const stable = importTarget() === "stable";
  return (played.found?.missing ?? []).filter((set) => !(stable && set.inStable) && (!wish.top || set.top) && (wish.plays <= 1 || set.plays >= wish.plays));
}

// ── words ──────────────────────────────────────────────────────────────────────

const cover = (id: number): string => `https://assets.ppy.sh/beatmaps/${id}/covers/list.jpg`;
const art = (id?: number): string => `<span class="t-art${id ? "" : " img-missing"}">${id ? `<img src="${cover(id)}" alt="" decoding="async" loading="lazy">` : ""}</span>`;
const nameOf = (set: Incoming): string => set.title ?? (set.set ? t("Beatmap set {id}", { id: set.set }) : set.link.replace(/^https?:\/\/(www\.)?osu\.ppy\.sh/i, ""));
const plain = (version: string): string => version.replace(/-lazer$/, "");

function wait(seconds: number): string {
  if (seconds < 60) return t("{n} s", { n: Math.ceil(seconds) });
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? t("{n} min", { n: minutes }) : t("{h} h {m} min", { h: Math.floor(minutes / 60), m: minutes % 60 });
}

function stateOf(set: Incoming, to: Place): string {
  const { stage, done, total, message } = set;
  const stable = to === "stable";
  if (stage === "waiting") return t("Waiting");
  if (stage === "resolving") return t("Finding its set");
  if (stage === "downloading") return total ? t("{done} of {total}", { done: bytes(done), total: bytes(total) }) : done ? bytes(done) : t("Downloading");
  if (stage === "held") return total > 2 ? t("Mirrors are busy, again in {time}", { time: wait(total) }) : t("Waiting for a free mirror");
  if (message) return fromRust(message);
  if (stage === "ready") return stable ? t("Downloaded") : t("Downloaded, goes in next");
  if (stage === "importing") return stable ? t("Into osu!stable's Songs folder") : t("Importing into osu!lazer");
  if (stage === "done") return stable ? t("In the Songs folder, osu!stable imports it when it starts") : t("Imported");
  return stage === "skipped" ? t("Skipped") : t("Failed");
}

const SHOWN: Record<Shown, { name: string; has: (set: Incoming) => boolean }> = {
  all: { name: t("All"), has: () => true },
  left: { name: t("Still to come"), has: (set) => !isOver(set) },
  done: { name: t("Added"), has: ({ stage }) => stage === "done" },
  skipped: { name: t("Skipped"), has: ({ stage }) => stage === "skipped" },
  error: { name: t("Failed"), has: ({ stage }) => stage === "error" },
};
const MARKS: Partial<Record<Incoming["stage"], IconName>> = { done: "check", error: "alert", skipped: "minus", ready: "download", held: "clock" };
/** which of those on their way get a card first */
const FIRST: Incoming["stage"][] = ["downloading", "importing", "held", "resolving", "ready"];

class AddWindow {
  private readonly el = document.createElement("div");
  private readonly timer: number;
  private readonly playedList: Windowed;
  private readonly setList: Windowed;
  private readonly offs: (() => void)[];
  private status: LazerImportStatus | null = null;
  /** undefined: not known yet */
  private account: OsuAccount | null | undefined;
  private reading = false;
  private wishes: PlayedSet[] = [];
  private shown: Shown = "all";
  /** places in the batch of the sets in the list */
  private listed: number[] = [];
  private readonly cards = new Map<number, HTMLElement>();
  private pace = 0;

  constructor() {
    const { el } = this;
    el.className = "modal-backdrop";
    el.innerHTML = `<div class="modal-panel add" role="dialog" aria-modal="true" aria-labelledby="add-title">
      <button class="icon-btn modal-close" type="button" data-do="close" aria-label="${t("Close")}">${icon("x")}</button>
      <header class="add-head"><h2 id="add-title">${t("Add beatmaps")}</h2>
        <div class="seg-pill add-to" aria-label="${t("Where the beatmaps go")}"><button type="button" data-to="lazer">osu!lazer</button><button type="button" data-to="stable">osu!stable</button></div></header>
      <div class="add-game" role="status"></div>
      <section class="add-pick">
        <div class="add-from" role="tablist" aria-label="${t("Where the beatmaps come from")}">
          <button type="button" role="tab" data-from="links">${icon("link")}<b>${t("Links")}</b><span>${t("Sets, difficulties, whole osu!Collector collections")}</span></button>
          <button type="button" role="tab" data-from="played">${icon("user")}<b>${t("Maps you've played")}</b><span>${t("Everything you've played on osu! and don't have here")}</span></button></div>
        <div class="add-links"><textarea spellcheck="false" autocomplete="off" aria-label="${t("osu! links")}" placeholder="osu.ppy.sh/beatmapsets/…&#10;osu.ppy.sh/b/…&#10;osucollector.com/collections/…"></textarea><p class="add-read num"></p></div>
        <div class="add-played"><div class="add-say"></div>
          <div class="add-found"><p class="add-sum"><b class="num"></b><span></span></p>
            <div class="add-wish"><button type="button" data-top>${icon("star")}${t("My top plays")}</button><span>${t("Played at least")}</span>${[1, 3, 10, 25].map((n) => `<button type="button" class="num" data-plays="${n}">${t("{n}×", { n })}</button>`).join("")}<button type="button" data-do="find">${icon("refresh")}${t("Check again")}</button></div>
            <div class="add-list add-wishes"><div></div></div></div></div>
      </section>
      <section class="add-way">
        <div class="add-gauge"><div class="add-ring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="53"/><circle class="good" cx="60" cy="60" r="53" pathLength="1"/><circle class="bad" cx="60" cy="60" r="53" pathLength="1"/></svg><b class="num"></b></div>
          <div class="add-far"><h3 class="num"></h3><p class="num"></p></div><dl class="add-figures num"></dl></div>
        <div class="add-cards"></div>
        <div class="add-shown" role="tablist" aria-label="${t("Sets")}">${Object.entries(SHOWN).map(([key, { name }]) => `<button type="button" role="tab" data-shown="${key}">${name} <b class="num"></b></button>`).join("")}</div>
        <div class="add-list add-sets"><div></div></div>
      </section>
      <footer><p class="add-note"></p><button class="btn btn-ghost" type="button" data-do="close"></button><button class="btn" type="button" data-do="stop"></button><button class="btn" type="button" data-do="more">${t("Add more")}</button><button class="btn btn-primary" type="button" data-do="go"></button></footer></div>`;
    this.playedList = new Windowed({
      scroller: this.part(".add-wishes"), body: this.part(".add-wishes > div"), margin: 200,
      key: (i) => String(this.wishes[i].id),
      stamp: (i) => String(wish.without.has(this.wishes[i].id)),
      draw: (i) => this.wishRow(this.wishes[i]),
    });
    this.setList = new Windowed({
      scroller: this.part(".add-sets"), body: this.part(".add-sets > div"), margin: 200,
      key: (i) => String(this.listed[i]),
      // not how many bytes there are: that's on its card
      stamp: (i) => { const set = this.set(this.listed[i]); return `${set.stage} ${set.set} ${set.title} ${set.message}`; },
      draw: (i) => this.setRow(this.set(this.listed[i])),
    });
    wireCovers(el);
    wireCloseLazer(this.part(".add-game"), async () => {
      await this.ask();
      return this.status?.reason === "running";
    });
    el.addEventListener("click", (e) => this.click(e.target as HTMLElement));
    this.field.addEventListener("input", () => {
      draft = this.field.value;
      if (currentBatch()?.error) forgetBatch();
      this.draw();
    });
    document.addEventListener("keydown", this.key, true);
    document.body.append(el);
    attachSegIndicator(this.part(".add-to"));
    this.offs = [importEvents.on("target", () => this.draw()), events.on("status", () => this.draw())];
    // it's enough to close lazer: the button wakes up by itself
    this.timer = window.setInterval(() => !isImporting() && void this.ask(), 2500);
    void this.ask();
    void api.osuAccount().catch(() => null).then((account) => {
      this.account = account;
      this.draw();
    });
    setTimeout(() => (this.batch || source === "played" ? this.part("[data-do=go]") : this.field).focus(), 40);
  }

  close(): void {
    clearInterval(this.timer);
    clearTimeout(this.pace);
    for (const off of this.offs) off();
    this.playedList.destroy();
    this.setList.destroy();
    document.removeEventListener("keydown", this.key, true);
    closeAnimated(this.el);
    if (open === this) open = null;
  }

  private part<E extends HTMLElement = HTMLElement>(selector: string): E {
    return this.el.querySelector<E>(selector)!;
  }

  private get field(): HTMLTextAreaElement {
    return this.part<HTMLTextAreaElement>("textarea");
  }

  /** The batch that's shown; one that never began isn't. */
  private get batch(): Batch | null {
    const batch = currentBatch();
    return batch?.sets.length ? batch : null;
  }

  private set(i: number): Incoming {
    return this.batch!.sets[i];
  }

  private readonly key = (e: KeyboardEvent): void => {
    // a question on top of the window is asked first
    if (document.querySelector(".dialog-backdrop:not(.closing)")) return;
    if (e.key === "Escape") this.close();
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) this.go();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  private click(target: HTMLElement): void {
    if (target === this.el) return this.close();
    const button = target.closest("button");
    if (!button) return;
    const { do: what, to, from, plays, shown, id, top } = button.dataset;
    if (what === "close") return this.close();
    if (what === "stop") return void stopImport();
    if (what === "go") return this.go();
    if (what === "find") return void findPlayed();
    if (what === "repair") return void this.repair();
    if (what === "more") {
      forgetBatch();
      return this.field.focus();
    }
    if (to) return void (isImporting() || chooseImportTarget(to as Place));
    if (shown) this.shown = shown as Shown;
    if (from) {
      source = from as Source;
      if (currentBatch()?.error) forgetBatch();
    }
    if (top !== undefined) wish.top = !wish.top;
    if (plays) wish.plays = Number(plays);
    if (id && !wish.without.delete(Number(id))) wish.without.add(Number(id));
    this.draw(!id);
    if (from === "links") this.field.focus();
  }

  // ── osu!lazer ────────────────────────────────────────────────────────────

  private async ask(): Promise<void> {
    try {
      this.status = await api.lazerImportStatus();
    } catch (e) {
      this.status = { ready: false, reason: null, message: asApiError(e).message, version: null, tested: false, running: false, testedVersions: [], unfinished: 0 };
    }
    if (open === this) this.draw();
  }

  private get ready(): boolean {
    return importTarget() === "stable" || !!this.status?.ready || !!this.status?.handoff;
  }

  /** Finishes sets that an older osu!mate left without their details. */
  private async repair(): Promise<void> {
    if (repairing || isImporting() || !this.status?.ready) return;
    repairing = true;
    this.draw();
    try {
      const { finished, failed } = await api.repairLazerSets();
      if (finished) {
        toast(tn(finished, "{n} set in osu!lazer got its details", "{n} sets in osu!lazer got their details"), { kind: "success", timeout: 4200 });
        await reloadLibrary().catch((e) => console.warn("[import] reading the library again failed", e));
      }
      if (failed) toast(tn(failed, "{n} set couldn't be finished; osu!lazer does it on its next start", "{n} sets couldn't be finished; osu!lazer does them on its next start"), { timeout: 6000 });
      if (!finished && !failed) toast(t("Nothing to finish: osu!lazer has every set's details"));
    } catch (e) {
      toast(t("Couldn't finish the sets: {error}", { error: asApiError(e).message }), { kind: "danger", timeout: 6000 });
    }
    repairing = false;
    await this.ask();
  }

  private drawGame(): void {
    const { status } = this;
    const say = (kind: string, text: string, more = "", tip = ""): void => {
      const line = this.part(".add-game");
      const html = `${icon(kind === "good" ? "check" : kind === "" ? "clock" : "alert")}<span>${text}</span>${more}`;
      line.className = `add-game ${kind}`;
      line.dataset.tip = tip;
      // asked again and again: only what's different is drawn, so a button stays under the pointer
      if (line.dataset.html !== html) line.innerHTML = line.dataset.html = html;
    };
    if ((this.batch?.to ?? importTarget()) === "stable") return say("good", t("Into osu!stable's Songs folder. osu!stable imports them when it starts."), "", store.status?.stable?.install?.songs ?? "");
    if (!status) return say("", t("Checking osu!lazer…"));
    if (status.unfinished && !isImporting() && (status.ready || repairing)) {
      return say("wait", repairing ? t("Working out star ratings, BPM, length and ranked status…") : tn(status.unfinished, "{n} set an older osu!mate imported has no details in osu!lazer yet.", "{n} sets an older osu!mate imported have no details in osu!lazer yet."),
        `<button class="btn btn-sm" type="button" data-do="repair"${repairing ? " disabled" : ""}>${repairing ? t("Finishing…") : t("Finish them")}</button>`);
    }
    if (status.handoff) return say("good", t("osu!lazer is open: it adds each set itself, as soon as it's downloaded."));
    if (status.ready) return say("good", t("osu!lazer {version} is closed and ready.", { version: esc(plain(status.version ?? "")) }));
    const tested = status.testedVersions.map(plain).join(", ");
    say(status.reason === "running" ? "wait" : "bad", esc(status.message ?? t("Importing isn't possible right now.")), status.reason === "running" ? closeLazerHtml() : "",
      status.reason === "untested" && tested ? t("Tested: {versions}", { versions: tested }) : "");
  }

  // ── drawing ──────────────────────────────────────────────────────────────

  /** Something about a set is new; there's a lot of that, so it's looked at now and then. */
  moved(): void {
    this.pace ||= window.setTimeout(() => {
      this.pace = 0;
      this.drawWay();
    }, PACE);
  }

  /** `anew`: another list, from its top */
  draw(anew = false): void {
    const { batch, field } = this;
    this.part(".add-pick").hidden = !!batch;
    this.part(".add-way").hidden = !batch;
    this.part(".add-to").hidden = !stableAllowed() || !!batch;
    const to = importTarget();
    for (const b of this.el.querySelectorAll<HTMLElement>("[data-to]")) b.classList.toggle("active", b.dataset.to === to);
    this.drawGame();
    if (batch) this.drawWay(anew);
    else {
      this.cards.clear();
      this.part(".add-cards").replaceChildren();
      for (const b of this.el.querySelectorAll<HTMLElement>("[data-from]")) {
        b.classList.toggle("active", b.dataset.from === source);
        b.setAttribute("aria-selected", String(b.dataset.from === source));
      }
      this.part(".add-links").hidden = source !== "links";
      this.part(".add-played").hidden = source !== "played";
      if (field.value !== draft) field.value = draft;
      if (source === "links") this.drawLinks();
      else this.drawPlayed(anew);
    }
    this.drawFoot();
  }

  private drawLinks(): void {
    const { links, unknown } = readLinks(draft);
    const collections = readCollectorIds(draft).length;
    const chip = (kind: IconName, text: string, cls = ""): string => `<span class="${cls}">${icon(kind)}${text}</span>`;
    const html = [
      links.length && chip("check", tn(links.length, "{n} link", "{n} links")),
      collections && chip("collection", tn(collections, "{n} collection", "{n} collections")),
      unknown.length && chip("alert", tn(unknown.length, "{n} line isn't an osu! link", "{n} lines aren't an osu! link"), "bad"),
    ].filter(Boolean).join("") || t("Any text with links in it will do. Set IDs too.");
    const line = this.part(".add-read");
    if (line.dataset.html !== html) line.innerHTML = line.dataset.html = html;
  }

  private drawPlayed(anew: boolean): void {
    const { state, read, found, error } = played;
    const here = state === "found" && !!found && !!this.account;
    this.part(".add-found").hidden = !here;
    const say = this.part(".add-say");
    say.hidden = here;
    say.classList.toggle("busy", state === "finding");
    say.classList.toggle("bad", state === "error");
    if (!here || !found) {
      const [picture, text]: [IconName, string] = this.account === undefined ? ["user", t("Checking your osu! login…")]
        : this.account === null ? ["user", t("Log in to osu! in Settings first, so osu!mate can see what you've played.")]
          : state === "finding" ? ["refresh", read ? t("Reading your plays from osu!: {n} so far", { n: num(read) }) : t("Reading your plays from osu!")]
            : state === "error" ? ["alert", error ?? t("Couldn't read your plays.")]
              : ["compass", t("osu!mate goes through your play counts, your top plays and the scores in Performance, and lists every set you don't have.")];
      const html = `${icon(picture)}<p>${esc(text)}</p>`;
      if (say.dataset.html !== html) say.innerHTML = say.dataset.html = html;
      return;
    }
    this.wishes = missing();
    this.part("[data-top]").classList.toggle("active", wish.top);
    for (const b of this.el.querySelectorAll<HTMLElement>("[data-plays]")) b.classList.toggle("active", Number(b.dataset.plays) === wish.plays);
    this.part(".add-sum b").textContent = num(this.wished().length);
    this.part(".add-sum span").textContent = tn(found.played, "to add, of the {n} set you've played", "to add, of the {n} sets you've played");
    this.playedList.show(rows(this.wishes.length, ROW), { glide: anew, top: anew ? 0 : undefined });
  }

  private wished(): PlayedSet[] {
    return missing().filter(({ id }) => !wish.without.has(id));
  }

  private wishRow({ id, title, artist, creator, plays, top }: PlayedSet): HTMLElement {
    const row = document.createElement("button");
    const on = !wish.without.has(id);
    row.type = "button";
    row.className = `add-row${on ? "" : " out"}`;
    row.dataset.id = String(id);
    row.setAttribute("aria-pressed", String(on));
    row.innerHTML = `${art(id)}<span class="add-name"><b>${esc(title || t("Beatmap set {id}", { id }))}</b><span>${esc([artist, creator].filter(Boolean).join(" · "))}</span></span>
      <span class="num add-plays">${top ? icon("star") : ""}${plays ? tn(plays, "{n} play", "{n} plays") : top ? t("Top play") : t("Played")}</span><span class="add-tick">${icon("check")}</span>`;
    return row;
  }

  private setRow(set: Incoming): HTMLElement {
    const row = document.createElement("div");
    row.className = "add-row";
    row.dataset.stage = set.stage;
    const mark = MARKS[set.stage];
    const state = set.stage === "downloading" ? t("Downloading") : set.stage === "held" ? t("Waiting for a free mirror") : stateOf(set, this.batch!.to);
    row.innerHTML = `${art(set.set)}<span class="add-name"><b>${esc(nameOf(set))}</b><span>${esc(state)}</span></span><span class="add-mark">${mark ? icon(mark) : ""}</span>`;
    // a long reason doesn't fit
    if (set.stage === "error") row.dataset.tip = state;
    return row;
  }

  private drawWay(anew = false): void {
    const { batch } = this;
    if (!batch) return;
    const { sets, to, state } = batch;
    const running = state !== "over";
    const all = sets.length;
    const count = Object.fromEntries(Object.entries(SHOWN).map(([key, { has }]) => [key, sets.filter(has).length])) as Record<Shown, number>;
    // what was left out when it was stopped isn't done
    const over = all - count.left - sets.filter(wasCancelled).length;

    this.part(".add-way").classList.toggle("over", !running);
    const ring = this.part(".add-ring");
    ring.style.setProperty("--good", String((over - count.error) / all));
    ring.style.setProperty("--bad", String(count.error / all));
    this.part(".add-ring b").textContent = pct(over / all, 0);
    this.part(".add-far h3").textContent = running ? t("{done} of {total}", { done: num(over), total: num(all) })
      : count.done ? (to === "stable" ? tn(count.done, "{n} set put into osu!stable", "{n} sets put into osu!stable") : tn(count.done, "{n} set added", "{n} sets added"))
        : count.error ? tn(count.error, "{n} set failed", "{n} sets failed") : t("Nothing new");
    const left = running ? timeLeft(over, all, (Date.now() - batch.began) / 1000) : null;
    const held = sets.filter(({ stage }) => stage === "held").length;
    this.part(".add-far p").textContent = !running ? "" : state === "stopping" ? t("Stopping after the sets going in right now…")
      : left ? t("about {time} left", { time: wait(left) }) : held ? tn(held, "{n} waits for a free mirror", "{n} wait for a free mirror") : t("On their way");
    const rate = running ? speed.now() : 0;
    const figures: [string, string][] = [];
    if (rate) figures.push([t("Speed"), t("{size}/s", { size: bytes(rate) })]);
    if (running && waitingSets()) figures.push([t("After these"), num(waitingSets())]);
    this.part(".add-figures").innerHTML = figures.map(([name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join("");

    this.drawCards(running);

    for (const b of this.el.querySelectorAll<HTMLElement>("[data-shown]")) {
      const key = b.dataset.shown as Shown;
      if (this.shown === key && !count[key]) this.shown = "all";
      b.hidden = !count[key];
      b.querySelector("b")!.textContent = num(count[key]);
    }
    for (const b of this.el.querySelectorAll<HTMLElement>("[data-shown]")) {
      b.classList.toggle("active", b.dataset.shown === this.shown);
      b.setAttribute("aria-selected", String(b.dataset.shown === this.shown));
    }
    const { has } = SHOWN[this.shown];
    this.listed = sets.flatMap((set, i) => (has(set) ? [i] : []));
    this.setList.show(rows(this.listed.length, ROW), { glide: anew || this.shown !== "all", top: anew ? 0 : undefined });
  }

  /** The sets that are on their way right now, each filling up as it comes in. */
  private drawCards(running: boolean): void {
    const { batch, cards } = this;
    const box = this.part(".add-cards");
    box.hidden = !running;
    if (!running) {
      cards.clear();
      box.replaceChildren();
      return;
    }
    const { sets, to } = batch!;
    const now = FIRST.flatMap((stage) => sets.flatMap((set, i) => (set.stage === stage ? [i] : []))).slice(0, CARDS);
    for (const [i, card] of cards) {
      if (now.includes(i)) continue;
      cards.delete(i);
      card.remove();
    }
    for (const i of now) {
      const set = sets[i];
      let card = cards.get(i);
      if (!card) {
        card = document.createElement("div");
        card.className = "add-card";
        cards.set(i, card);
        box.append(card);
      }
      const from = `${set.set} ${set.title}`;
      if (card.dataset.from !== from) {
        card.dataset.from = from;
        card.innerHTML = `${art(set.set)}<b>${esc(nameOf(set))}</b><span class="num"></span>`;
      }
      card.dataset.stage = set.stage;
      card.style.setProperty("--in", String(set.stage === "downloading" ? (set.total ? Math.min(1, set.done / set.total) : 0) : set.stage === "ready" || set.stage === "importing" ? 1 : 0));
      card.querySelector(":scope > .num")!.textContent = stateOf(set, to);
    }
  }

  private drawFoot(): void {
    const { batch } = this;
    const running = isImporting();
    const note = this.part(".add-note");
    const trouble = currentBatch()?.error ?? currentBatch()?.summary?.stopped;
    note.classList.toggle("bad", !!trouble);
    note.textContent = trouble ? fromRust(trouble) : running ? t("You can close this, it goes on.") : batch?.summary?.cancelled ? t("Stopped.") : !batch ? t("They come from osu! download mirrors.") : "";
    this.part("footer [data-do=close]").textContent = running ? t("Hide") : t("Close");
    const stop = this.part<HTMLButtonElement>("[data-do=stop]");
    stop.hidden = !running;
    stop.disabled = currentBatch()?.state === "stopping";
    stop.textContent = stop.disabled ? t("Stopping…") : t("Stop");
    this.part("[data-do=more]").hidden = running || !batch;

    const go = this.part<HTMLButtonElement>("[data-do=go]");
    const say = (text: string, can: boolean): void => {
      go.hidden = false;
      go.textContent = text;
      go.disabled = !can || repairing;
    };
    if (batch) {
      const again = this.failed().length;
      say(tn(again, "Try {n} again", "Try {n} again"), this.ready);
      go.hidden = running || !again;
    } else if (this.reading) say(t("Loading collection…"), false);
    else if (source === "links") {
      const collections = readCollectorIds(draft).length;
      say(collections ? t("Import collection") : t("Import"), this.ready && (collections > 0 || readLinks(draft).links.length > 0));
    } else if (played.state === "found") {
      const n = this.wished().length;
      say(tn(n, "Add {n} set", "Add {n} sets"), this.ready && n > 0);
    } else say(played.state === "finding" ? t("Finding…") : t("Find played maps"), played.state !== "finding" && !!this.account);
  }

  // ── adding ───────────────────────────────────────────────────────────────

  private failed(): Incoming[] {
    return this.batch?.sets.filter(({ stage }) => stage === "error") ?? [];
  }

  private go(): void {
    if (this.part<HTMLButtonElement>("[data-do=go]").disabled || isImporting()) return;
    const add = (sets: Pick<Incoming, "link" | "set" | "title">[], from: From): void => {
      this.shown = "all";
      if (sets.length) void importBatch(sets.map(({ link, set, title }) => ({ link, set, title })), from);
    };
    if (this.batch) return add(this.failed(), this.batch.from);
    if (source === "links") return void this.addLinks(add);
    if (played.state !== "found") return void findPlayed();
    add(this.wished().map(({ id, artist, title }) => ({ link: setLink(id), set: id, title: `${artist} - ${title}` })), "played");
  }

  private async addLinks(add: (sets: { link: string; set?: number }[], from: From) => void): Promise<void> {
    const links = readLinks(draft).links.map((link) => ({ link }));
    const ids = readCollectorIds(draft);
    if (!ids.length) return add(links, "links");
    if (this.reading || !(await needOnline())) return;
    this.reading = true;
    this.drawFoot();
    try {
      const collections = await Promise.all(ids.map((id) => api.getCollectorCollection(id)));
      const sets = [...new Set(collections.flatMap(({ setIds }) => setIds))].map((id) => ({ link: setLink(id), set: id }));
      if (sets.length + links.length) void importBatch([...links, ...sets], "collector", collections);
      else toast(t("This collection has no beatmap sets to import."), { kind: "danger" });
    } catch (e) {
      toast(t("Couldn't read the osu!Collector collection: {error}", { error: asApiError(e).message }), { kind: "danger", timeout: 6000 });
    }
    this.reading = false;
    if (open === this) this.drawFoot();
  }
}
