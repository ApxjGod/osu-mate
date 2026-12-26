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
  page.row(title, t("OBS can show these pages as long as osu!mate is open, and nobody outside this PC can. Add a source of the type Browser there, with the address below and 1920 × 1080."), serve);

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
    source(t("Visualizer"), t("osu!mate's visualizer moves with your play while a map runs. Put ?bg=none behind the address to see the game through it, or ?idle=1 to keep it on in song select and for osu!mate's player."), "stage", []),
    source(t("Live overlay"), t("On top of the game: how far you are, combo, accuracy, pp, health, and how your earlier tries went. You choose where everything goes."), "hud", [button(t("Arrange"), () => openHudEditor(), { picture: "sliders" })]),
    source(t("Song card"), t("Shortly introduces each map: cover, title, mapper, stars, BPM, length and your best."), "card", [], () => [button(t("Show now"), show("card"), { kind: "ghost" })]),
    source(t("Session card"), t("Something to show in breaks and at the end: how many tries and passes, your best plays, the hardest map, and a line with all tries."), "session", [], () => [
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
  page.row(keys, t("Shows on stream which keys you press. osu!mate has to watch the keyboard for this: only the keys that are set in osu!lazer, only while osu! is in front, and without storing anything."), toggle(keys, store.prefs.obs?.keys === true, (on) => {
    setPrefs({ obs: { ...store.prefs.obs, keys: on } });
    return syncKeys();
  }));

  page.heading(t("OBS itself"));
  obsRows(page);
  page.heading("Twitch");
  page.part("settings-part", mountTwitch);
}
