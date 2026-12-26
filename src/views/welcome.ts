/* welcome.ts: the first thing anyone sees: where osu! is, and reading it for the first time. */
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { esc, num, pct, relativeTime } from "../lib/format";
import { t, tn } from "../lib/i18n";
import { goSection } from "../lib/router";
import { describeScan, isScanning, runScan } from "../lib/scan";
import { events, refreshStatus, store } from "../lib/store";
import { toast } from "../ui/controls";
import { icon } from "../ui/icons";

const MB = 1_048_576;

export class WelcomeView {
  readonly el = document.createElement("section");
  private problem = "";
  private readonly offs = [events.on("scan", () => this.drawScan()), events.on("status", () => this.draw())];

  constructor() {
    this.el.className = "view welcome";
    this.el.addEventListener("click", ({ target }) => {
      const { do: action } = (target as Element).closest<HTMLElement>("[data-do]")?.dataset ?? {};
      if (action === "read") void this.read();
      else if (action === "choose") void this.choose();
    });
    this.draw();
  }

  destroy(): void {
    for (const off of this.offs) off();
    this.el.remove();
  }

  private draw(): void {
    const { install: lazer, stable, defaultPath } = store.status ?? {};
    const old = stable?.install;
    const place = (name: string, path: string, about: string, found = true): string => `
      <div class="welcome-osu${found ? "" : " missing"}">${icon(found ? "check" : "search")}<div><b>${name}</b><code>${path}</code><p>${about}</p></div></div>`;
    const missing = defaultPath ? t("Not found in {path}", { path: esc(defaultPath) }) : t("Not found");
    const choose = lazer ? t("Use another folder") : t("Choose lazer's folder");
    const read = lazer ? t("Import library") : t("Import osu!stable");
    this.el.innerHTML = `
      <div class="welcome-card">
        <header>${icon("lanes-duo")}<h1>${t("Welcome to osu!mate")}</h1><p>${t("Everything you have in osu!, to search, sort and listen to.")}</p></header>
        ${lazer
          ? place("osu!lazer", esc(lazer.storage), t("Database {size} MB, last changed {when}", { size: num(Math.round(lazer.realmSize / MB)), when: relativeTime(lazer.realmModified) }))
          : place("osu!lazer", missing, t("Which folder does osu!lazer keep its files in? lazer opens it for you: Settings, Maintenance, “Open osu! folder”."), false)}
        ${old ? place("osu!stable", esc(old.path), t("Its maps are read as well, unless you turn that off in Settings. A map that's in both games is only here once.")) : ""}
        <p class="play-note warn" role="alert" hidden>${icon("alert")}<span></span></p>
        <div class="welcome-do">
          ${lazer || old ? `<button class="btn btn-primary btn-lg" type="button" data-do="read"><i></i><span data-idle="${read}">${read}</span></button>` : ""}
          <button class="btn ${lazer || old ? "btn-ghost" : "btn-primary btn-lg"}" type="button" data-do="choose">${choose}</button>
        </div>
        <small>${t("osu! stays as it is: this only reads what it has.")}</small>
      </div>`;
    this.drawScan();
    this.say(this.problem);
  }

  /** The button fills up while the library is read. */
  private drawScan(): void {
    const busy = isScanning();
    for (const button of this.el.querySelectorAll<HTMLButtonElement>("[data-do]")) button.disabled = busy;
    const button = this.el.querySelector<HTMLElement>("[data-do=read]");
    if (!button) return;
    const { label, fraction } = describeScan(store.scan);
    const text = button.querySelector("span")!;
    button.classList.toggle("busy", busy);
    button.style.setProperty("--done", busy ? `${fraction}` : "0");
    text.textContent = busy ? `${label} · ${pct(fraction, 0)}` : text.dataset.idle!;
  }

  private say(problem: string): void {
    this.problem = problem;
    const note = this.el.querySelector<HTMLElement>("[role=alert]")!;
    note.hidden = !problem;
    note.querySelector("span")!.textContent = problem;
  }

  private async read(): Promise<void> {
    this.say("");
    const result = await runScan();
    if (!result.ok) {
      this.drawScan();
      return this.say(result.error.message);
    }
    const counts = store.status?.counts;
    if (counts) toast(t("Imported {sets} and {maps}", { sets: tn(counts.sets, "{n} set", "{n} sets"), maps: tn(counts.maps, "{n} difficulty", "{n} difficulties") }), { kind: "success" });
    goSection({ name: "home" });
  }

  private async choose(): Promise<void> {
    const folder = await open({ directory: true, title: t("osu!lazer data folder"), defaultPath: store.status?.defaultPath ?? undefined });
    if (typeof folder !== "string") return;
    if (!(await api.inspectLazerPath(folder))) return this.say(t("osu!lazer isn't in that folder: there should be a client.realm and a folder called files."));
    this.problem = "";
    store.settings = await api.updateSettings({ lazerPath: folder });
    await refreshStatus();
  }
}
