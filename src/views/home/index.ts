/* Home: where the player left off, how they're doing, and rows of sets to go on with. Which of it there is, and in
 * what order, is theirs to say (edit.ts). */
import { api, onLivePlay } from "../../lib/api";
import { collectionEvents } from "../../lib/collections";
import { coachEvents } from "../../lib/coach";
import { openCompanionWindow } from "../../lib/companion-feed";
import { esc, relativeTime } from "../../lib/format";
import { goalEvents } from "../../lib/goals-store";
import { historyEvents } from "../../lib/history";
import { t, tn } from "../../lib/i18n";
import { go, router } from "../../lib/router";
import { events, setPrefs, store } from "../../lib/store";
import { follow } from "../../lib/tosu-follow";
import { webEvents } from "../../lib/web-maps";
import { player } from "../../player";
import { gridOf } from "../../ui/cards";
import { icon } from "../../ui/icons";
import { syncMapCards, wireMapCards } from "../../ui/map-list";
import { stopPreview } from "../../ui/preview";
import { openSet, setMenu } from "../actions";
import { editHome, homeLayout, rowName } from "./edit";
import type { HomeRow } from "./rows";
import { collectionsHtml, Picks, Played, setCard, shelfHtml, type ShelfName } from "./shelves";
import { goals, hero, type Lately, level, session, sessionPicture } from "./tiles";

const WEEK = 7 * 86_400_000;
type Tile = "hero" | "session" | "goals" | "level" | "collections";

/** From which hour on it's said. */
const GREETINGS = (): [number, string][] => [[23, `${t("Still up")}`], [18, t("Good evening")], [14, t("Good afternoon")], [11, t("Hello")], [5, t("Good morning")], [0, t("Still up")]];
function greeting(): string {
  const hour = new Date().getHours();
  const [from, words] = GREETINGS().find(([begins]) => hour >= begins)!;
  return [words, store.snap?.user?.name].filter(Boolean).join(", ") + (from === 23 || !from ? "?" : "");
}

export class HomeView {
  readonly el = document.createElement("section");
  private readonly picks = new Picks();
  private played = new Played();
  private lately: Lately = { plays: [], tries: [] };
  /** the sets of a shelf, which play one after another */
  private shelves = new Map<string, number[]>();
  private said = "";
  /** something changed while another page was open */
  private old = false;
  private readonly offs: (() => void)[];
  private readonly sizes = new ResizeObserver(() => this.fit());

  constructor() {
    this.el.className = "view home-view";
    this.draw();
    this.listen();
    this.sizes.observe(this.el);
    const playing = () => this.showPlaying();
    this.offs = [
      wireMapCards(this.el),
      router.on("change", ({ name }) => name !== "home" && stopPreview()),
      webEvents.on("rows", () => this.drawPicks()),
      events.on("library", () => this.changed()),
      events.on("prefs", (prefs) => {
        if ("unicode" in prefs || "mode" in prefs) this.changed();
        else if ("onlyMine" in prefs) this.drawPicks();
        if ("companion" in prefs) this.tile("session");
      }),
      collectionEvents.on("collections", () => this.tile("collections")),
      goalEvents.on("goals", () => this.tile("goals")),
      historyEvents.on("history", () => {
        this.tile("goals");
        this.tile("level");
      }),
      coachEvents.on("coach", () => this.tile("level")),
      player.bus.on("track", playing),
      player.bus.on("state", playing),
      follow.bus.on("attempt", (attempt) => {
        this.lately.tries.unshift(attempt);
        this.tile("session");
      }),
    ];
    void onLivePlay(() => void this.readLately()).then((off) => this.offs.push(off));
    void this.readLately();
  }

  destroy(): void {
    for (const off of this.offs) off();
    this.sizes.disconnect();
    this.el.remove();
  }

  shown(): void {
    if (this.old || greeting() !== this.said) return this.draw();
    // how long ago things were
    this.tile("hero");
    this.tile("session");
    this.fit();
    this.showPlaying();
  }

  private changed(): void {
    this.old = true;
    if (!this.el.hidden) this.draw();
  }

  private async readLately(): Promise<void> {
    const since = Date.now() - WEEK;
    const [plays, tries] = await Promise.all([api.livePlays(since).catch(() => []), api.attemptsSince(since).catch(() => [])]);
    this.lately = { plays, tries };
    this.tile("hero");
    this.tile("session");
  }

  // ── what's shown ──

  private draw(): void {
    const { snap } = store;
    if (!snap) return;
    this.old = false;
    this.said = greeting();
    this.played = new Played();
    this.shelves.clear();
    const about = [
      tn(snap.sets.filter(({ maps }) => maps.length).length, "{n} beatmap set", "{n} beatmap sets"), tn(snap.maps.length, "{n} difficulty", "{n} difficulties"),
      snap.scannedAt && t("updated {when}", { when: relativeTime(snap.scannedAt) }),
    ];
    const edit = t("Edit Home");
    const rows = homeLayout().filter(({ on }) => on).map(({ row }) => this.row(row));
    const why = store.prefs.mode < 0 ? t("Your library is empty.") : t("There are no sets for the mode that's picked in the library.");
    this.el.innerHTML = `
      <header class="view-head">
        <div class="view-head-text"><h1 class="view-title">${esc(this.said)}</h1><div class="view-sub meta-line num">${about.filter(Boolean).map((words) => `<span>${words}</span>`).join("")}</div></div>
        <button class="icon-btn" type="button" data-do="edit" data-tip="${edit}" aria-label="${edit}">${icon("sliders")}</button>
      </header>
      ${this.played.sets.length ? rows.join("") : `<div class="empty-state">${icon("collection-duo")}<div class="empty-title">${t("Nothing to show yet")}</div><div class="empty-sub">${why}</div></div>`}`;
    for (const tile of Object.keys(this.tiles) as Tile[]) this.tile(tile);
    this.fit();
    this.showPlaying();
  }

  private row(row: HomeRow): string {
    if (row === "tiles") return `<article class="bt hero" data-tile="hero"></article><div class="home-tiles">${["session", "goals", "level"].map((tile) => `<article class="bt" data-tile="${tile}"></article>`).join("")}</div>`;
    if (row === "collections") return `<section class="section" data-tile="collections"></section>`;
    return shelfHtml(row, rowName(row), row === "picks" ? this.picks.html(this.played.sets) : this.cards(row));
  }
  private cards(name: ShelfName): string {
    const { sets, about } = this.played.shelf(name);
    this.shelves.set(name, sets);
    return sets.map((set) => setCard(set, about?.(set))).join("");
  }

  private readonly tiles: Record<Tile, () => string> = {
    hero: () => hero(this.lately.plays, this.played), session: () => session(this.lately), goals, level, collections: collectionsHtml,
  };
  private tile(name: Tile): void {
    const place = this.el.querySelector<HTMLElement>(`[data-tile="${name}"]`);
    const html = place && store.snap && this.tiles[name]().trim();
    // the cover would come in once more
    if (!html || place.dataset.was === html) return;
    place.innerHTML = html;
    if (name === "hero") {
      place.dataset.was = html;
      this.showPlaying();
    }
  }

  private drawPicks(): void {
    const track = this.el.querySelector<HTMLElement>("[data-shelf=picks] .shelf-track");
    if (!track) return;
    track.innerHTML = this.picks.html(this.played.sets);
    syncMapCards(track);
    this.edges(track);
    this.showPlaying();
  }

  /** The cards are as wide as the library's; where a shelf goes on it fades out. */
  private fit(): void {
    const width = this.el.querySelector(".view-head")?.clientWidth;
    if (!width) return;
    this.el.style.setProperty("--card-w", `${gridOf(width).cardW}px`);
    for (const track of this.el.querySelectorAll<HTMLElement>(".shelf-track")) this.edges(track);
  }
  private edges(track: HTMLElement): void {
    const { scrollLeft, scrollWidth, clientWidth } = track;
    const more = [scrollLeft > 2, scrollLeft < scrollWidth - clientWidth - 2];
    track.classList.toggle("more-left", more[0]);
    track.classList.toggle("more-right", more[1]);
    track.parentElement!.querySelectorAll<HTMLButtonElement>("[data-by]").forEach((arrow, i) => (arrow.disabled = !more[i]));
  }

  private showPlaying(): void {
    const set = String(player.now?.set);
    for (const one of this.el.querySelectorAll<HTMLElement>(".on-shelf[data-set], [data-listen]")) {
      const on = (one.dataset.set ?? one.dataset.listen) === set;
      one.classList.toggle("playing", on);
      one.classList.toggle("paused", on && !player.playing);
    }
  }

  // ── what's done ──

  private readonly actions: Record<string, () => void> = {
    edit: () => editHome(() => this.draw()),
    picture: () => void sessionPicture(this.lately),
    companion: () => {
      const open = !store.prefs.companion;
      setPrefs({ companion: open });
      (open ? openCompanionWindow() : api.closeCompanion()).catch(() => {});
    },
    shuffle: () => {
      this.picks.forget();
      this.drawPicks();
      this.el.querySelector("[data-shelf=picks] .shelf-track")!.scrollLeft = 0;
    },
  };

  private play(set: number, shelf?: string): void {
    if (player.now?.set === set) player.toggle();
    else player.playSet(set, undefined, shelf === "picks" ? this.picks.sets(this.played.sets) : this.shelves.get(shelf ?? ""));
  }

  private listen(): void {
    this.el.addEventListener("click", ({ target }) => {
      const at = target as Element;
      const { by, do: action, score, listen, open, collection, go: page, set } = at.closest<HTMLElement>("[data-by], [data-do], [data-score], [data-listen], [data-open], [data-collection], [data-go], .on-shelf[data-set]")?.dataset ?? {};
      const shelf = at.closest<HTMLElement>("[data-shelf]");
      if (by) {
        const track = shelf!.querySelector(".shelf-track")!;
        track.scrollBy({ left: +by * track.clientWidth * 0.85, behavior: "smooth" });
      } else if (action) this.actions[action]?.();
      else if (score) go({ name: "score", id: score });
      else if (listen) this.play(+listen);
      else if (open) openSet(+open);
      else if (collection) go({ name: "collection", id: collection });
      else if (page) go({ name: page as "skills" | "history" | "profile" });
      else if (set && at.closest(".card-play")) this.play(+set, shelf?.dataset.shelf);
      else if (set) openSet(+set);
    });
    this.el.addEventListener("contextmenu", (event) => {
      const set = (event.target as Element).closest<HTMLElement>(".on-shelf[data-set], .hero-text")?.dataset.set;
      if (!set) return;
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY }, +set, undefined, { onSearch: (text) => events.emit("search", text) });
    });
    this.el.addEventListener("keydown", (event) => {
      const card = event.target as HTMLElement;
      if (!["Enter", " "].includes(event.key) || !card.matches(".on-shelf[data-set], [data-collection]")) return;
      event.preventDefault();
      card.click();
    });
    // it doesn't bubble
    this.el.addEventListener("scroll", ({ target }) => (target as Element).matches?.(".shelf-track") && this.edges(target as HTMLElement), true);
  }
}
