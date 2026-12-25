/* delete-window.ts: asks before sets are deleted, with every one of them listed so that single ones
 * can still be kept. osu!lazer itself deletes them (src-tauri/src/lazer_import.rs), so it has to be
 * closed. Sets of osu!stable and lazer's protected ones are never touched. */
import { api, asApiError, thumbUrl } from "../lib/api";
import { careReport } from "../lib/care-data";
import { bytes, displayArtist, displayTitle, esc, num } from "../lib/format";
import { t, tn } from "../lib/i18n";
import { events, reloadLibrary, store } from "../lib/store";
import type { LazerImportStatus, SetRow } from "../lib/types";
import { wireCovers } from "../ui/cards";
import { closeAnimated, toast } from "../ui/controls";
import { coverFan } from "../ui/cover-fan";
import { icon } from "../ui/icons";
import { closeLazerHtml, wireCloseLazer } from "../ui/osu-launch";
import { vanish } from "../ui/vanish";
import { rows, Windowed } from "../ui/windowed";

const ROW = 56;
const SEEN_ROWS = 5.5;

export interface DeleteRequest {
  /** what they are, translated: "sets shown here" */
  what: string;
  /** places in the snapshot's sets */
  sets: number[];
  /** called once they're gone */
  deleted?: () => void;
}

let shown: DeleteWindow | null = null;

export function openDeleteWindow(request: DeleteRequest): void {
  const { snap } = store;
  if (!snap || shown?.busy) return;
  const asked = [...new Set(request.sets)].map((i) => snap.sets[i]).filter((set) => set?.maps.length);
  const others = asked.filter((set) => set.from === "stable").length;
  const locked = asked.filter((set) => set.from !== "stable" && set.protected).length;
  const sets = asked.filter((set) => set.from !== "stable" && !set.protected);
  if (!sets.length) return void toast(others ? t("These are osu!stable's sets. osu!mate only deletes from osu!lazer.") : t("There is nothing here to delete."));
  shown?.close();
  shown = new DeleteWindow(request, sets, others, locked);
}

class DeleteWindow {
  busy = false;
  private readonly el = document.createElement("div");
  private readonly list: Windowed;
  private readonly kept = new Set<string>();
  private readonly timer: number;
  private sizes = new Map<string, number>();
  private status: LazerImportStatus | null = null;
  private closed = false;

  constructor(private readonly request: DeleteRequest, private readonly sets: SetRow[], others: number, locked: number) {
    const { el } = this;
    const stays = [
      others && tn(others, "{n} set belongs to osu!stable and stays.", "{n} sets belong to osu!stable and stay."),
      locked && tn(locked, "{n} set is protected by osu!lazer and stays.", "{n} sets are protected by osu!lazer and stay."),
    ].filter(Boolean).join(" ");
    el.className = "modal-backdrop";
    el.innerHTML = `<div class="modal-panel del" role="alertdialog" aria-modal="true" aria-labelledby="del-title">
      <button class="icon-btn modal-close" type="button" data-do="close" aria-label="${t("Close")}">${icon("x")}</button>
      <header class="del-head">${coverFan(sets.flatMap((set) => set.maps[0]), 360)}<div><h2 id="del-title"></h2><p class="num"></p></div></header>
      <div class="del-list"><div class="del-body"></div></div>
      <p class="del-note">${t("They leave osu!lazer right away. Their files go the next time it starts, and your scores stay. A backup of its database is made first.")}${stays ? ` <b>${stays}</b>` : ""}</p>
      <div class="del-lazer" role="status"></div>
      <footer><button class="btn btn-ghost" type="button" data-do="close">${t("Cancel")}</button><button class="btn btn-danger" type="button" data-do="delete" disabled></button></footer></div>`;
    const scroller = this.part(".del-list");
    scroller.style.height = `${Math.min(SEEN_ROWS, sets.length) * ROW}px`;
    scroller.hidden = sets.length === 1;
    this.list = new Windowed({ scroller, body: this.part(".del-body"), margin: 200, key: (i) => sets[i].id, stamp: (i) => `${this.kept.has(sets[i].id)} ${this.sizes.get(sets[i].id)}`, draw: (i) => this.row(sets[i]) });
    wireCovers(el);
    wireCloseLazer(this.part(".del-lazer"), async () => {
      await this.ask();
      return this.status?.reason === "running";
    });
    el.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const row = target.closest<HTMLElement>(".del-row");
      const what = target === el ? "close" : target.closest<HTMLElement>("[data-do]")?.dataset.do;
      if (this.busy) return;
      if (row) this.keep(row.dataset.id!);
      else if (what === "close") this.close();
      else if (what === "delete") void this.delete();
    });
    document.addEventListener("keydown", this.key, true);
    document.body.append(el);
    this.draw();
    this.part<HTMLButtonElement>("footer [data-do=close]").focus();
    careReport().then((report) => {
      this.sizes = new Map(report.sets.map((set) => [set.id, set.size]));
      if (!this.busy && !this.closed) this.draw();
    }, () => {});
    void this.ask();
    // it's enough to close lazer: the button wakes up by itself
    this.timer = window.setInterval(() => !this.busy && void this.ask(), 2500);
  }

  private part<E extends HTMLElement = HTMLElement>(selector: string): E {
    return this.el.querySelector<E>(selector)!;
  }

  private readonly key = (e: KeyboardEvent): void => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (!this.busy) this.close();
  };

  private get going(): SetRow[] {
    return this.sets.filter((set) => !this.kept.has(set.id));
  }

  private keep(id: string): void {
    if (!this.kept.delete(id)) this.kept.add(id);
    this.draw();
  }

  private size(sets: SetRow[]): number {
    return sets.reduce((sum, set) => sum + (this.sizes.get(set.id) ?? 0), 0);
  }

  private row(set: SetRow): HTMLElement {
    const { unicode } = store.prefs;
    const kept = this.kept.has(set.id);
    const row = document.createElement("button");
    row.type = "button";
    row.className = `del-row${kept ? " kept" : ""}`;
    row.dataset.id = set.id;
    row.setAttribute("aria-pressed", String(!kept));
    const size = this.sizes.get(set.id);
    row.innerHTML = `<span class="t-art${set.bg ? "" : " img-missing"}">${set.bg ? `<img src="${thumbUrl(set.bg, 160)}" alt="" decoding="async">` : ""}</span>
      <span class="del-name"><b>${esc(displayTitle(set, unicode))}</b><span>${esc(displayArtist(set, unicode))} · ${esc(set.creator)}</span></span>
      <span class="num">${kept ? t("stays") : size ? bytes(size) : ""}</span><span class="del-tick">${icon("check")}</span>`;
    return row;
  }

  private draw(): void {
    const { going, sets } = this;
    this.list.show(rows(sets.length, ROW));
    const [one] = sets;
    const maps = going.reduce((sum, set) => sum + set.maps.length, 0);
    this.part("h2").textContent = sets.length === 1 ? t("Delete “{title}”?", { title: displayTitle(one, store.prefs.unicode) }) : t("Delete {n} {what}?", { n: num(going.length), what: this.request.what });
    const size = this.size(going);
    this.part(".del-head p").textContent = [tn(maps, "{n} difficulty", "{n} difficulties"), size && t("frees {size}", { size: bytes(size) })].filter(Boolean).join(" · ");
    const button = this.part<HTMLButtonElement>("[data-do=delete]");
    button.disabled = this.busy || !this.status?.ready || !going.length;
    button.innerHTML = this.busy ? t("Deleting…") : `${icon("trash")}${tn(going.length, "Delete {n} set", "Delete {n} sets")}`;
    for (const b of this.el.querySelectorAll<HTMLButtonElement>("[data-do=close]")) b.disabled = this.busy;
  }

  // ── osu!lazer ────────────────────────────────────────────────────────────

  private async ask(): Promise<void> {
    let trouble: string | null = null;
    try {
      this.status = await api.lazerImportStatus();
    } catch (e) {
      this.status = null;
      trouble = asApiError(e).message;
    }
    if (this.closed || this.busy) return;
    const { ready, reason, message, version } = this.status ?? { ready: false, reason: null, message: trouble, version: null };
    this.say(ready ? "" : reason === "running" ? "wait" : "bad",
      ready ? "" : reason === "running" ? t("Close osu!lazer first, it can't be open for this.")
        : reason === "untested" ? t("Your osu!lazer ({version}) is newer than what osu!mate was tested with, so deleting is off for now.", { version: version?.replace("-lazer", "") ?? "?" })
          : (message ?? t("osu!lazer can't be changed right now.")),
      reason === "running" ? closeLazerHtml() : "");
    this.draw();
  }

  /** A line above the buttons; none takes no room. */
  private say(kind: "" | "wait" | "bad", text = "", more = ""): void {
    const line = this.part(".del-lazer");
    const html = kind && `${icon("alert")}<span>${esc(text)}</span>${more}`;
    line.className = `del-lazer ${kind}`;
    // asked again and again: only what's different is drawn, so a button stays under the pointer
    if (line.dataset.html !== html) line.innerHTML = line.dataset.html = html;
  }

  private async delete(): Promise<void> {
    const { going } = this;
    if (this.busy || !this.status?.ready || !going.length) return;
    this.busy = true;
    this.draw();
    events.emit("importing", true);
    try {
      const { deleted, skipped } = await api.deleteSetsInLazer(going.map((set) => set.id));
      this.request.deleted?.();
      reloadLibrary().catch((e) => console.warn("[delete] reading the library again failed", e));
      await this.finish(deleted, skipped, this.size(going));
    } catch (e) {
      const { code, message } = asApiError(e);
      this.busy = false;
      this.draw();
      this.status = null;
      this.say("bad", code === "lazer-running" ? t("osu!lazer was opened in the meantime. Close it and try again.") : t("Nothing was deleted: {error}", { error: message }));
    } finally {
      events.emit("importing", false);
    }
  }

  private async finish(deleted: number, skipped: number, size: number): Promise<void> {
    const panel = this.part(".del");
    const seen = this.sets.length === 1 ? [this.part(".fan")] : [...this.el.querySelectorAll<HTMLElement>(".del-row:not(.kept)")].map((row) => row);
    await vanish(this.sets.length === 1 ? this.part(".del-head") : this.part(".del-list"), seen);
    clearInterval(this.timer);
    // same size, new words
    panel.style.height = `${panel.offsetHeight}px`;
    panel.classList.add("done");
    panel.innerHTML = `<div class="del-done"><span class="del-check">${icon("check")}</span><h2>${tn(deleted, "{n} set deleted", "{n} sets deleted")}</h2>
      <p>${size ? t("osu!lazer frees {size} the next time it starts.", { size: `<b class="num">${bytes(size)}</b>` }) : t("Their files go the next time osu!lazer starts.")}${skipped ? ` ${tn(skipped, "{n} was gone already.", "{n} were gone already.")}` : ""}</p>
      <button class="btn btn-primary" type="button" data-do="close">${t("Done")}</button></div>`;
    this.busy = false;
    this.part<HTMLButtonElement>(".btn-primary").focus();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    document.removeEventListener("keydown", this.key, true);
    closeAnimated(this.el, () => this.list.destroy());
    if (shown === this) shown = null;
  }
}
