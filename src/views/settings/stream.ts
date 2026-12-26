/* stream.ts: pages for OBS, OBS itself, and the chat. */
import { t } from "../../lib/i18n";
import { setPrefs, store } from "../../lib/store";
import { toast } from "../../ui/controls";
import { openHudEditor } from "../hud-editor";
import { cue, newSession } from "../stream/feed";
import { overlayEvents, overlayPort, startOverlay, stopOverlay, syncKeys } from "../stream/server";
import { mountTwitch } from "../twitch-settings";
import { obsRows } from "./obs";
import { button, copyButton, type Page, path, toggle } from "./rows";

const done = (message: string): void => void toast(message, { kind: "success", timeout: 1800 });

export function streamPage(page: Page): void {
  page.heading(t("Browser sources"));
  const title = t("Sources for OBS");
  const serve = toggle(title, !!overlayPort(), (on) => {
    setPrefs({ obs: { ...store.prefs.obs, serve: on } });
    return on ? startOverlay() : stopOverlay();
  });
  page.row(title, t("Pages for OBS's browser sources, from this PC only and while osu!mate runs. In OBS: Sources, +, Browser, the address below, 1920 × 1080."), serve);

  /** A page for OBS, with its address while they're on. */
  const source = (name: string, about: string, file: string, always: HTMLElement[], running: () => HTMLElement[] = () => []): (() => void) => {
    const row = page.row(name);
    return () => {
      const port = overlayPort();
      const address = `http://127.0.0.1:${port}/obs/${file}`;
      row.set({ about: port ? `${about}<br>${path(address)}` : about, controls: port ? [...running(), ...always, copyButton(address)] : always });
    };
  };
  const show = (what: "card" | "session") => (): void => {
    cue(what);
    done(t("Shown in OBS"));
  };
  const again = (): void => {
    newSession();
    done(t("A new session starts now"));
  };
  const sources = [
    source(t("Visualizer"), t("The visualizer as in osu!mate, answering the play, while a map runs. With ?bg=none at the end of the address the game shows through it, with ?idle=1 it stays on in song select and for osu!mate's player."), "stage", []),
    source(t("Live overlay"), t("Over the game: progress, combo, accuracy, pp, health, and what your tries before mean. Each part goes where your skin leaves room."), "hud", [button(t("Arrange"), () => openHudEditor(), { picture: "sliders" })]),
    source(t("Song card"), t("For a few seconds when a map starts: cover, title, mapper, stars, BPM, length, your best."), "card", [], () => [button(t("Show now"), show("card"), { kind: "ghost" })]),
    source(t("Session card"), t("For a break or the end: tries, passes, your best plays, the map that cost the most, every try on one line."), "session", [], () => [
      button(t("Show now"), show("session"), { kind: "ghost" }), button(t("New session"), again, { kind: "ghost" }),
    ]),
  ];
  const draw = (): void => {
    serve.checked = !!overlayPort();
    for (const one of sources) one();
  };
  page.until(overlayEvents.on("change", draw));
  draw();

  const keys = t("Keys for the live overlay");
  page.row(keys, t("The live overlay's key part shows the keys you play with. For that osu!mate reads the keyboard, but only the keys osu!lazer has you play with and only while osu! is the window in front. Nothing of it is kept."), toggle(keys, store.prefs.obs?.keys === true, (on) => {
    setPrefs({ obs: { ...store.prefs.obs, keys: on } });
    return syncKeys();
  }));

  page.heading(t("OBS itself"));
  obsRows(page);
  page.heading("Twitch");
  page.part("settings-part", mountTwitch);
}
