/* care.ts: Library care. Up top one picks what to look at (all sets, those never played, copies,
 * broken ones), then a part of that, like videos or a ruleset; what's left is a list, or a map in
 * which each cover is as large as its set is on disk. Picked sets go to the delete window. */
import { asApiError, onCareProgress, thumbUrl } from "../lib/api";
import {
  careItems, damaged, doubles, inLook, OTHERS, shareOf, split, totalSize, treemap,
  type CareItem, type Double, type Look, type Part, type SplitBy,
} from "../lib/care";
import { careReport } from "../lib/care-data";
import { bytes, displayArtist, displayTitle, esc, MODE_LABEL, num, pct, relativeTime, statusLabel } from "../lib/format";
import { t, tn } from "../lib/i18n";
import { events, store } from "../lib/store";
import type { Broken, CareReport, SetRow } from "../lib/types";
import { wireCovers } from "../ui/cards";
import { attachSegIndicator, createSelect, type SelectHandle } from "../ui/controls";
import { icon, type IconName } from "../ui/icons";
import { rows, Windowed } from "../ui/windowed";
import { openSet } from "./actions";
import { openDeleteWindow } from "./delete-window";

const LOOKS: { look: Look; name: string; icon: IconName }[] = [
  { look: "all", name: t("Everything"), icon: "drive" },
  { look: "unplayed", name: t("Never played"), icon: "eye-off" },
  { look: "old", name: t("Not played in a year"), icon: "clock" },
  { look: "twice", name: t("Duplicates"), icon: "copy" },
  { look: "broken", name: t("Broken files"), icon: "alert" },
];
const KINDS = [t("Songs"), t("Videos"), t("Images"), t("Hitsounds"), t("Other")];
const KIND_TIPS = [t("The audio the difficulties play"), t("Background videos"), t("Backgrounds and storyboard images"), t("Hitsounds and storyboard sounds"), t("Charts, storyboard scripts and anything else")];
const DOUBLES: Record<Double["kind"], [title: string, why: (shared: number) => string]> = {
  "stable-copy": [t("In osu!stable and osu!lazer"), () => t("Every difficulty of the osu!stable copy is in osu!lazer too.")],
  "same-set": [t("The same beatmap set more than once"), () => t("One set on osu!, newest first.")],
  shared: [t("Difficulties in common"), (n) => tn(n, "{n} difficulty is in more than one of these sets, like a pack and a set.", "{n} difficulties are in more than one of these sets, like a pack and a set.")],
  reupload: [t("Most likely a re-upload"), () => t("The same title by the same mapper, with the same song file.")],
};
type Sort = "size" | "played" | "added" | "title";
const SORTS: { value: Sort; label: string }[] = [
  { value: "size", label: t("Size") },
  { value: "played", label: t("Longest not played") },
  { value: "added", label: t("Longest in the library") },
  { value: "title", label: t("Title") },
];

const ROW = 58;
const BROKEN_LINE = 21;
const GROUP = 70;
/** tiles on the map; beyond this they'd be too small to see */
const TILES = 100;

/** A line of the list. */
type Line = { item: CareItem; broken?: Broken[]; newest?: boolean } | { group: Double };

const titleOf = (item: CareItem): string => (item.set === null ? item.row.title : displayTitle(item.row as SetRow, store.prefs.unicode));
const artistOf = (item: CareItem): string => (item.set === null ? item.row.artist : displayArtist(item.row as SetRow, store.prefs.unicode));
const partName = (by: SplitBy, key: number): string =>
  by === "kind" ? KINDS[key] : by === "ruleset" ? (MODE_LABEL[key] ?? t("Mixed")) : key === OTHERS ? t("Other statuses") : statusLabel(key);
const share = (part: number, whole: number): string => (part && part / whole < 0.005 ? `<${pct(0.01, 0)}` : pct(part / (whole || 1), 0));

export class CareView {
  readonly el = document.createElement("section");
  private readonly list: Windowed;
  private readonly sorter: SelectHandle<Sort>;
  private readonly offs: (() => void)[];
  private readonly resized: ResizeObserver;
  private busy = false;
  private report: CareReport | null = null;
  private items = new Map<string, CareItem>();
  private groups: Double[] = [];
  private broken: [CareItem, Broken[]][] = [];
  private look: Look = "all";
  private by: SplitBy = "kind";
  private part: number | null = null;
  private parts: Part[] = [];
  private sort: Sort = "size";
  private map = false;
  private lines: Line[] = [];
  /** ids of the sets to delete */
  private readonly picked = new Set<string>();

  constructor() {
    const { el } = this;
    el.className = "view care";
    el.innerHTML = `
      <header class="view-head care-head"><div class="view-head-text"><h1 class="view-title">${t("Library care")}</h1><div class="view-sub care-sum meta-line num"></div></div>
        <button class="btn btn-ghost btn-sm" type="button" data-do="again">${icon("refresh")}<span>${t("Measure again")}</span></button></header>
      <div class="care-wait"><div class="care-ring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54"/><circle cx="60" cy="60" r="54" pathLength="1"/></svg>${icon("drive")}</div><p class="num" role="status"></p></div>
      <div class="care-all" hidden>
        <div class="care-looks" role="tablist" aria-label="${t("Sets")}">${LOOKS.map(({ look, name, icon: picture }, i) => `<button type="button" role="tab" data-look="${look}" style="--i:${i}">${icon(picture)}<span>${name}</span><b class="num"></b><small class="num"></small></button>`).join("")}</div>
        <section class="care-space"><div class="care-space-head"><span class="label-caps">${t("Where it goes")}</span>
          <div class="seg-pill care-by" role="tablist" aria-label="${t("Split by")}"><button type="button" data-by="kind">${t("Files")}</button><button type="button" data-by="ruleset">${t("Ruleset")}</button><button type="button" data-by="status">${t("Status")}</button></div></div>
          <div class="care-bar" aria-hidden="true"></div><div class="care-parts"></div></section>
        <div class="care-tools"><p class="care-note"></p><button class="btn btn-ghost btn-sm" type="button" data-do="all"></button><span class="care-sort"></span>
          <div class="seg-pill care-as"><button type="button" data-as="list" aria-label="${t("List")}" data-tip="${t("List")}">${icon("rows")}</button><button type="button" data-as="map" aria-label="${t("Map")}" data-tip="${t("Map: the larger, the more space it takes")}">${icon("grid")}</button></div></div>
        <div class="care-list"></div><div class="care-map" hidden></div>
        <div class="care-bin" inert><span class="care-bin-n num"></span><span class="care-bin-text num"></span><button class="btn btn-ghost btn-sm" type="button" data-do="none">${t("Clear")}</button><button class="btn btn-danger btn-sm" type="button" data-do="delete">${icon("trash")}<span>${t("Delete in osu!lazer")}</span></button></div>
      </div>`;
    this.sorter = createSelect(SORTS, this.sort, (sort) => {
      this.sort = sort;
      this.show();
    }, { prefix: t("Sort") });
    this.find(".care-sort").replaceWith(this.sorter.el);
    this.list = new Windowed({
      scroller: el,
      body: this.find(".care-list"),
      key: (i) => { const line = this.lines[i]; return "item" in line ? `s${line.item.id}` : `g${line.group.sets[0]}`; },
      stamp: (i) => { const line = this.lines[i]; return "item" in line ? `${this.picked.has(line.item.id)} ${this.sizeIn(line.item)} ${store.prefs.unicode}` : String(line.group.spare.every((item) => this.picked.has(item.id))); },
      draw: (i) => this.draw(this.lines[i]),
    });
    wireCovers(el);
    attachSegIndicator(this.find(".care-by"));
    attachSegIndicator(this.find(".care-as"));
    el.addEventListener("click", (e) => this.click(e.target as HTMLElement));
    this.resized = new ResizeObserver(() => this.map && this.drawMap());
    this.resized.observe(this.find(".care-map"));
    this.offs = [events.on("library", () => void this.measure(false)), events.on("prefs", (changed) => "unicode" in changed && this.show())];
    void this.measure(false);
  }

  destroy(): void {
    for (const off of this.offs) off();
    this.resized.disconnect();
    this.list.destroy();
    this.el.remove();
  }

  private find<E extends HTMLElement = HTMLElement>(selector: string): E {
    return this.el.querySelector<E>(selector)!;
  }

  // ── measuring ────────────────────────────────────────────────────────────

  private async measure(anew: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const [wait, text, again] = [this.find(".care-wait"), this.find(".care-wait p"), this.find<HTMLButtonElement>("[data-do=again]")];
    again.disabled = true;
    wait.classList.remove("bad");
    // a library that's shown already stays while it's looked at again
    wait.hidden = this.report !== null;
    this.el.classList.toggle("measuring", this.report !== null);
    text.textContent = t("Measuring the library");
    wait.style.setProperty("--done", "0");
    const off = await onCareProgress(({ done, total }) => {
      if (!total) return;
      wait.style.setProperty("--done", String(done / total));
      text.textContent = t("Measuring files · {done} of {total}", { done: num(done), total: num(total) });
    });
    try {
      this.report = await careReport(anew);
      this.read(this.report);
    } catch (e) {
      this.report = null;
      wait.hidden = false;
      wait.classList.add("bad");
      text.innerHTML = `<b>${t("Couldn't measure the library")}</b>${esc(asApiError(e).message)}`;
    }
    off();
    this.busy = again.disabled = false;
    this.el.classList.remove("measuring");
    this.find(".care-all").hidden = !this.report || !this.items.size;
  }

  private read(report: CareReport): void {
    const wait = this.find(".care-wait");
    if (store.snap) this.items = careItems(report, store.snap);
    this.groups = doubles(report, this.items);
    this.broken = damaged(report, this.items);
    for (const id of this.picked) if (this.items.get(id)?.set == null) this.picked.delete(id);
    const { size } = this.items;
    const sum = [size && tn(size, "{n} set", "{n} sets"), report.lazerSize && t("{size} in osu!lazer", { size: bytes(report.lazerSize) }), report.stableSize && t("{size} in osu!stable", { size: bytes(report.stableSize) })];
    this.find(".care-sum").innerHTML = sum.filter(Boolean).map((text) => `<span>${text}</span>`).join("");
    wait.hidden = size > 0;
    if (!size) return void (this.find(".care-wait p").innerHTML = `<b>${t("Nothing to measure yet")}</b>${t("Library care looks at your sets once the library has been read.")}`);
    this.find(".care-all").hidden = false;
    this.show();
    this.drawLooks(report);
  }

  // ── what's shown ─────────────────────────────────────────────────────────

  /** The sets of a look, whatever part of it is picked. */
  private in(look: Look): CareItem[] {
    if (look === "twice") return this.groups.flatMap((group) => group.items);
    if (look === "broken") return this.broken.map(([item]) => item);
    return [...this.items.values()].filter((item) => inLook(item, look));
  }

  private sizeIn(item: CareItem): number {
    return shareOf(item, this.by, this.part, this.parts);
  }

  private show(): void {
    if (!this.items.size) return;
    const all = this.in(this.look);
    this.parts = split(all, this.by);
    if (!this.parts.some((part) => part.key === this.part)) this.part = null;
    const inPart = (item: CareItem): boolean => this.part === null || this.sizeIn(item) > 0;
    if (this.look === "twice") {
      this.lines = this.groups.filter((group) => group.items.some(inPart)).flatMap((group) => [{ group }, ...group.items.map((item, i) => ({ item, newest: i === 0 && ["same-set", "reupload"].includes(group.kind) }))]);
    } else if (this.look === "broken") {
      this.lines = this.broken.filter(([item]) => inPart(item)).map(([item, broken]) => ({ item, broken }));
    } else {
      const names = new Map(all.map((item) => [item, titleOf(item)]));
      const order: Record<Sort, (a: CareItem, b: CareItem) => number> = {
        size: () => 0,
        played: (a, b) => a.played - b.played,
        added: (a, b) => (a.added || Infinity) - (b.added || Infinity),
        title: (a, b) => names.get(a)!.localeCompare(names.get(b)!),
      };
      this.lines = all.filter(inPart).sort((a, b) => order[this.sort](a, b) || this.sizeIn(b) - this.sizeIn(a)).map((item) => ({ item }));
    }

    for (const [name, value] of [["look", this.look], ["by", this.by], ["as", this.map ? "map" : "list"]]) {
      for (const button of this.el.querySelectorAll<HTMLElement>(`button[data-${name}]`)) {
        const on = button.dataset[name] === value;
        button.classList.toggle("active", on);
        if (name === "look") button.setAttribute("aria-selected", String(on));
      }
    }
    this.sorter.el.hidden = this.map || this.look === "twice" || this.look === "broken";
    this.drawParts();
    this.find(".care-note").textContent = this.note();
    const [list, map] = [this.find(".care-list"), this.find(".care-map")];
    list.hidden = this.map || !this.lines.length;
    map.hidden = !this.map || !this.lines.length;
    if (this.map) this.drawMap();
    else this.drawList(true);
    this.drawPicks();
  }

  private get sets(): CareItem[] {
    return this.lines.flatMap((line) => ("item" in line ? line.item : []));
  }

  private note(): string {
    const { sets: shown } = this;
    const size = bytes(shown.reduce((sum, item) => sum + this.sizeIn(item), 0));
    if (!shown.length) {
      return { all: "", unplayed: t("You've played every set in your library."), old: t("Nothing here."), twice: t("No duplicates: every set in your library is there once."), broken: t("Every song and background is there, and is what it says.") }[this.look];
    }
    const count = tn(new Set(shown).size, "{n} set", "{n} sets");
    if (this.look === "twice") {
      const spare = this.groups.reduce((sum, group) => sum + totalSize(group.spare), 0);
      const text = t("{sets} in {groups}", { sets: count, groups: tn(this.lines.length - shown.length, "{n} group", "{n} groups") });
      return spare ? `${text}, ${t("up to {size} could go", { size: bytes(spare) })}` : text;
    }
    const part = this.part === null ? "" : ` · ${partName(this.by, this.part)}`;
    return `${count}${part} · ${size}`;
  }

  // ── drawing ──────────────────────────────────────────────────────────────

  private drawLooks({ lazerSize, stableSize }: CareReport): void {
    const mute = this.broken.filter(([, broken]) => broken[0].what === "song").length;
    for (const { look } of LOOKS) {
      const sets = this.in(look);
      const size = look === "all" ? lazerSize + stableSize : look === "twice" ? this.groups.reduce((sum, group) => sum + totalSize(group.spare), 0) : totalSize(sets);
      const card = this.find(`[data-look=${look}]`);
      card.querySelector("b")!.textContent = look === "broken" ? num(sets.length) : bytes(size);
      card.querySelector("small")!.textContent = look === "broken" ? (mute ? tn(mute, "{n} without sound", "{n} without sound") : tn(sets.length, "set", "sets")) : look === "twice" ? tn(this.groups.length, "{n} group", "{n} groups") : tn(sets.length, "{n} set", "{n} sets");
      card.classList.toggle("none", !sets.length);
    }
  }

  /** The bar and what's under it. They keep their elements, so sizes glide from one look to the next. */
  private drawParts(): void {
    const [bar, legend] = [this.find(".care-bar"), this.find(".care-parts")];
    const whole = this.parts.reduce((sum, part) => sum + part.size, 0);
    if (bar.dataset.by !== this.by) {
      bar.replaceChildren();
      legend.replaceChildren();
      bar.dataset.by = this.by;
    }
    const old = new Map([...bar.children, ...legend.children].map((el) => [`${el.tagName}${(el as HTMLElement).dataset.part}`, el as HTMLElement]));
    const keep = (host: HTMLElement, tag: string, key: number): HTMLElement => {
      const id = `${tag.toUpperCase()}${key}`;
      let el = old.get(id);
      old.delete(id);
      if (!el) {
        el = document.createElement(tag);
        el.dataset.part = String(key);
        if (this.by === "kind") el.dataset.tip = tag === "button" ? KIND_TIPS[key] : KINDS[key];
        if (tag === "button") el.innerHTML = `<i></i><span>${esc(partName(this.by, key))}</span><b class="num"></b><small class="num"></small>`;
      }
      host.append(el);
      return el;
    };
    this.parts.forEach(({ key, size, count }, i) => {
      const colour = this.by === "status" ? i : key;
      const piece = keep(bar, "i", key);
      const button = keep(legend, "button", key) as HTMLButtonElement;
      button.type = "button";
      for (const el of [piece, button]) {
        el.style.setProperty("--colour", `var(--care-${colour})`);
        el.classList.toggle("off", this.part !== null && this.part !== key);
      }
      piece.style.flexGrow = String(size / whole);
      button.setAttribute("aria-pressed", String(this.part === key));
      button.querySelector("b")!.textContent = bytes(size);
      button.querySelector("small")!.textContent = `${share(size, whole)} · ${tn(count, "{n} set", "{n} sets")}`;
    });
    for (const el of old.values()) el.remove();
  }

  private drawList(glide = false): void {
    const heights = this.lines.map((line) => ("group" in line ? GROUP : ROW + (line.broken?.length ?? 0) * BROKEN_LINE));
    const top = Math.min(this.el.scrollTop, this.find(".care-looks").offsetTop);
    this.list.show(rows(this.lines.length, (i) => heights[i]), glide ? { top, glide: true } : {});
  }

  private draw(line: Line): HTMLElement {
    const el = document.createElement("div");
    if ("group" in line) {
      const { kind, shared, spare } = line.group;
      const [title, why] = DOUBLES[kind];
      const lazers = spare.filter((item) => !item.stable && item.set !== null);
      el.className = "care-group";
      el.innerHTML = `<div><b>${title}</b><span>${why(shared)}</span></div>${spare.length ? `<span class="num">${kind === "stable-copy" ? t("osu!stable's copy") : t("all but the newest")}: ${bytes(totalSize(spare))}</span>` : ""}
        ${lazers.length && !lazers.every((item) => this.picked.has(item.id)) ? `<button class="btn btn-ghost btn-sm" type="button" data-spare="${esc(line.group.sets[0])}">${lazers.length > 1 ? t("Pick the older ones") : t("Pick the older one")}</button>` : ""}`;
      return el;
    }
    const { item, broken = [], newest } = line;
    const { row } = item;
    const folder = item.stable && "folder" in row && row.folder ? `Songs/${row.folder}` : "";
    const facts = [item.set === null ? "" : item.ruleset === 4 ? t("Mixed") : MODE_LABEL[item.ruleset], tn(item.maps, "{n} difficulty", "{n} difficulties"), artistOf(item), item.stable ? "osu!stable" : "", folder];
    const when = item.played > 1 ? t("played {when}", { when: relativeTime(item.played) }) : item.played ? t("played") : item.added ? t("added {when}", { when: relativeTime(item.added) }) : "";
    const picked = this.picked.has(item.id);
    el.className = `care-row${picked ? " picked" : ""}`;
    el.innerHTML = `${this.tick(item)}<span class="t-art${row.bg ? "" : " img-missing"}">${row.bg ? `<img src="${thumbUrl(row.bg, 160)}" alt="" loading="lazy" decoding="async">` : ""}</span>
      <div class="care-name">${item.set === null ? `<b>${esc(titleOf(item))}</b>` : `<button type="button" data-open="${item.set}">${esc(titleOf(item))}</button>`}
        <span>${newest ? `<em>${t("Newest")}</em> · ` : ""}${facts.filter(Boolean).map(esc).join(" · ")}</span>${broken.map((one) => `<p>${trouble(one, item)}</p>`).join("")}</div>
      <span class="care-when">${when}</span><b class="care-size num">${bytes(this.sizeIn(item))}</b>`;
    return el;
  }

  /** What picks a set; stable's can't be, since osu!mate leaves stable's files alone. */
  private tick(item: CareItem): string {
    if (item.stable || item.set === null) return `<span></span>`;
    const picked = this.picked.has(item.id);
    return `<button class="care-tick" type="button" data-pick="${esc(item.id)}" aria-pressed="${picked}" aria-label="${t("Pick to delete")}">${icon("check")}</button>`;
  }

  private drawMap(): void {
    const map = this.find(".care-map");
    const { clientWidth: width } = map;
    if (!width || !this.lines.length) return;
    const height = Math.max(360, Math.min(this.el.clientHeight - 190, width));
    map.style.height = `${height}px`;
    const sets = [...new Set(this.sets)].sort((a, b) => this.sizeIn(b) - this.sizeIn(a));
    const seen = sets.slice(0, TILES);
    const tiles = treemap(seen.map((item) => this.sizeIn(item)), width, height);
    const old = new Map([...map.children].map((el) => [(el as HTMLElement).dataset.id, el as HTMLElement]));
    tiles.forEach(({ x, y, w, h }, i) => {
      const item = seen[i];
      let el = old.get(item.id);
      old.delete(item.id);
      if (!el) {
        el = document.createElement("div");
        el.className = "care-tile";
        el.dataset.id = item.id;
        el.style.setProperty("--i", String(Math.min(i, 40)));
        el.innerHTML = `${item.row.bg ? `<img src="${thumbUrl(item.row.bg, 360)}" alt="" loading="lazy" decoding="async">` : ""}${item.set === null ? "" : `<button type="button" data-open="${item.set}" aria-label="${esc(titleOf(item))}"></button>`}<span><b></b><small class="num"></small></span>${this.tick(item)}`;
        map.append(el);
      }
      el.style.cssText += `;left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
      el.classList.toggle("small", w < 96 || h < 64);
      el.classList.toggle("tiny", w < 34 || h < 34);
      el.dataset.tip = `${artistOf(item)} - ${titleOf(item)} · ${bytes(this.sizeIn(item))}`;
      el.querySelector("b")!.textContent = titleOf(item);
      el.querySelector("small")!.textContent = bytes(this.sizeIn(item));
    });
    for (const el of old.values()) el.remove();
    this.drawPicks();
  }

  // ── picking ──────────────────────────────────────────────────────────────

  private drawPicks(): void {
    const items = [...this.picked].flatMap((id) => this.items.get(id) ?? []);
    const bin = this.find(".care-bin");
    bin.classList.toggle("on", items.length > 0);
    bin.inert = !items.length;
    // it leaves with what it said
    if (items.length) {
      this.find(".care-bin-n").textContent = num(items.length);
      this.find(".care-bin-text").textContent = `${tn(items.length, "set picked", "sets picked")} · ${bytes(totalSize(items))}`;
    }
    for (const tile of this.el.querySelectorAll<HTMLElement>(".care-tile")) {
      const picked = this.picked.has(tile.dataset.id!);
      tile.classList.toggle("picked", picked);
      tile.querySelector(".care-tick")?.setAttribute("aria-pressed", String(picked));
    }
    const all = this.find("[data-do=all]");
    const { pickable } = this;
    all.hidden = pickable.length < 2 || this.look === "twice";
    all.textContent = pickable.every((item) => this.picked.has(item.id)) ? t("Unpick all") : t("Pick all {n}", { n: num(pickable.length) });
  }

  private get pickable(): CareItem[] {
    return this.sets.filter((item) => !item.stable && item.set !== null);
  }

  private pick(items: CareItem[], on: boolean): void {
    for (const { id } of items) {
      if (on) this.picked.add(id);
      else this.picked.delete(id);
    }
    if (!this.map) this.drawList();
    this.drawPicks();
  }

  private click(target: HTMLElement): void {
    const button = target.closest<HTMLElement>("button, .care-bar > i");
    if (!button) return;
    const { look, by, part, as, open, pick, spare, do: what } = button.dataset;
    if (look) [this.look, this.part] = [look as Look, null];
    else if (by) [this.by, this.part] = [by as SplitBy, null];
    else if (part) this.part = this.part === +part ? null : +part;
    else if (as) this.map = as === "map";
    if (look || by || part || as) return this.show();

    if (open) openSet(+open);
    else if (pick) this.pick([this.items.get(pick)!], !this.picked.has(pick));
    else if (spare) this.pick(this.groups.find((group) => group.sets[0] === spare)!.spare.filter((item) => !item.stable && item.set !== null), true);
    else if (what === "again") void this.measure(true);
    else if (what === "all") this.pick(this.pickable, !this.pickable.every((item) => this.picked.has(item.id)));
    else if (what === "none") this.pick([...this.items.values()], false);
    else if (what === "delete") {
      const sets = [...this.picked].flatMap((id) => this.items.get(id)?.set ?? []);
      openDeleteWindow({ what: t("picked sets"), sets, deleted: () => this.pick([...this.items.values()], false) });
    }
  }
}

/** What's wrong with a set's file, in a line. */
function trouble({ what, how, name: file, count }: Broken, { stable, maps }: CareItem): string {
  const name = `<b>${esc(file ?? "")}</b>`;
  const text = what === "files" ? tn(count, "{n} file is missing from osu!lazer's files", "{n} files are missing from osu!lazer's files")
    : how === "broken" ? (what === "song" ? t("Song {name} isn't audio", { name }) : t("Background {name} isn't an image", { name }))
    : what === "song" ? (stable ? t("Song {name} isn't in the folder", { name }) : t("Song {name} isn't in the set", { name }))
    : stable ? t("Background {name} isn't in the folder", { name }) : t("Background {name} isn't in the set", { name });
  const where = what === "files" || maps < 2 ? "" : ` · ${count === maps ? t("every difficulty") : t("{n} of {total} difficulties", { n: num(count), total: num(maps) })}`;
  return `<em>${how === "missing" ? t("Missing") : t("Broken")}</em> ${text}${where}`;
}
