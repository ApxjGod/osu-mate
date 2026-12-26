/* play.ts: what osu!mate does while one plays osu!: with tosu, a heart rate monitor, Discord and Windows. */
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError, isLinux, isTauri } from "../../lib/api";
import { esc } from "../../lib/format";
import { heart, type HeartDevice } from "../../lib/heart";
import { t } from "../../lib/i18n";
import { store } from "../../lib/store";
import { follow } from "../../lib/tosu-follow";
import { icon } from "../../ui/icons";
import { button, failed, good, missing, type Page, path } from "./rows";

/** ms between looks at tosu and Discord, which come and go */
const LOOK = 3000;

export function playPage(page: Page): void {
  page.switch("scoreAuto", t("Show the score after a play"), t("After a pass in osu!lazer its score opens here: where you lost accuracy, your timing, the replay. If you're using osu!mate at that moment, it only asks."));
  const looks = [tosuRows(page)];
  heartRow(page);
  page.switch("breakReminder", t("Break reminder"), t("After an hour without a pause, a short message when your accuracy starts to drop."), { missing: true });
  page.switch("notifications", t("Windows notifications"), t("For finished downloads, reached goals and changes in your rank, while osu!mate isn't the window in front."));
  page.switch("tray", t("Keep running in the tray"), t("Closing the window leaves osu!mate next to the clock. Right-click the icon there to quit."));
  looks.push(discordRows(page));
  const timer = setInterval(() => looks.forEach((look) => void look()), LOOK);
  page.until(() => clearInterval(timer));
}

// ── tosu: it reads what osu! is doing ──

function tosuRows(page: Page): () => Promise<void> {
  page.switch("followOsu", t("Follow osu!"), t("If tosu (tosu.app) is open as well, osu!mate follows osu! without a sound: a map you start opens the visualizer, and a map you pass in osu!lazer opens its score."), { changed: () => void draw() });
  const tosu = page.row("tosu");
  const select = page.switch("followSelect", t("Song select on this screen"), t("The map you're looking at in osu! opens here as well: patterns, dan, your best, and its stars and pp with your mods. That only happens in the library, on Home and on map pages, so nothing else gets interrupted."));
  const start = page.switch("tosuAutostart", t("Start tosu with osu!"), t("If osu! is open without tosu, osu!mate starts tosu quietly."));

  const choose = async (): Promise<void> => {
    const file = await open({ title: t("Where is tosu?"), filters: isLinux ? [] : [{ name: "tosu", extensions: ["exe"] }] });
    if (typeof file === "string") store.settings = await api.setTosuPath(file);
    await draw();
  };
  const run = async (): Promise<void> => {
    await api.startTosu();
    setTimeout(() => void draw(), 1500);
  };
  const draw = async (): Promise<void> => {
    for (const row of [tosu, select, start]) row.show(store.prefs.followOsu);
    if (!store.prefs.followOsu) return;
    const status = isTauri ? await api.tosuStatus().catch(() => null) : { running: follow.connected, path: null };
    if (!status) return;
    const running = status.running || follow.connected;
    const where = status.path ? `<br>${path(esc(status.path))}` : "";
    const about = running
      ? `${good(t("Running"))}${follow.connected ? ` · ${t("osu!mate hears it")}` : ""}${where}`
      : status.path
        ? `${t("It's closed. The switch below lets it start along with osu!, or you start it here.")}${where}`
        : t("tosu isn't here yet. It's a free app for stream overlays that reads what osu! is doing. Download it at tosu.app, unzip it and show osu!mate the tosu.exe once.");
    const controls = [button(status.path ? t("Change") : t("Pick tosu.exe"), choose, { picture: "folder" })];
    if (!running) controls.unshift(status.path ? button(t("Start"), run, { picture: "play" }) : button(t("Get tosu"), () => openUrl("https://tosu.app"), { kind: "ghost", picture: "external" }));
    tosu.set({ about, controls });
  };
  page.until(follow.bus.on("status", () => void draw()));
  void draw();
  return draw;
}

// ── the pulse ──

/** How well it's heard, from dBm. */
const strength = (rssi: number): string => (rssi >= -60 ? t("strong") : rssi >= -75 ? t("good") : t("weak"));

function pulse(): string {
  if (heart.bpm !== null) return `${icon("heart-fill")}<b class="num">${heart.bpm}</b> bpm`;
  return heart.offSkin ? t("Not touching skin") : t("No pulse yet");
}

function heartRow(page: Page): void {
  const row = page.row(t("Heart rate monitor"));
  const below = document.createElement("div");
  row.text.append(below);
  /** what a search found; null: there was none, or one was chosen */
  let found: HeartDevice[] | null = null;
  let problem = "";
  let searching = false;

  const search = async (): Promise<void> => {
    searching = true;
    problem = "";
    draw();
    try {
      found = await api.heartScan();
    } catch (error) {
      found = null;
      problem = asApiError(error).message;
    }
    searching = false;
    draw();
  };
  const use = (device: HeartDevice): void => {
    found = null;
    void heart.use(device).catch(failed);
    draw();
  };
  const forget = async (): Promise<void> => {
    found = null;
    await heart.forget().catch(() => {});
    draw();
  };

  const about = (): string => {
    const { state, name: called, battery, message } = heart.status;
    const chosen = store.prefs.heart;
    const name = esc(called ?? chosen?.name ?? "");
    if (!chosen?.id) return t("A chest strap or a watch that sends your pulse over Bluetooth, for example from Polar, Garmin or Moofit. Each try at a map gets its pulse, which you see after the play, in History and, if you like, on stream.");
    if (state === "on") return [good(t("Connected")), name, `<span class="heart-now">${pulse()}</span>`, battery !== null && t("Battery {n} %", { n: battery })].filter(Boolean).join(" · ");
    if (state === "lost") return `${t("osu!mate is looking for {name}.", { name })}${message ? `<br>${path(esc(message))}` : ""}`;
    return t("Connecting to {name}…", { name });
  };
  const list = (): HTMLElement[] => {
    if (!problem && found?.length) {
      return found.map((device) => {
        const one = button(`${esc(device.name)}${device.rssi === null ? "" : ` <small>${strength(device.rssi)}</small>`}`, () => use(device), { picture: "heart" });
        one.classList.add("heart-device");
        return one;
      });
    }
    if (!problem && !found) return [];
    const note = document.createElement("p");
    note.innerHTML = problem ? missing(esc(problem)) : t("There's no monitor here. Wear it and turn it on, and close its app on your phone: most straps only talk to one at a time.");
    return [note];
  };
  const draw = (): void => {
    const chosen = !!store.prefs.heart?.id;
    row.set({
      about: about(),
      controls: [
        button(searching ? t("Searching…") : chosen ? t("Another device") : t("Search"), search, { picture: "search", off: searching }),
        ...(chosen ? [button(t("Remove"), forget, { kind: "ghost" })] : []),
      ],
    });
    below.className = "heart-found";
    below.replaceChildren(...list());
  };
  page.until(heart.bus.on("status", draw));
  page.until(heart.bus.on("reading", () => {
    const now = row.el.querySelector(".heart-now");
    if (now) now.innerHTML = pulse();
  }));
  draw();
}

// ── Discord ──

function discordRows(page: Page): () => Promise<void> {
  const about = t("Needs Discord desktop and tosu (tosu.app) running for osu! activity; Follow osu! can stay off. Shows your map with its cover, accuracy, combo, pp and timer as you play, plus chart patterns, dan and links. Without osu!, it shows osu!mate's music. Turn off osu!'s own Discord status to avoid duplicates.");
  const row = page.switch("discord", t("Discord status"), about, { changed: () => void draw() });
  const beat = page.switch("discordPulse", t("Pulse in Discord"), t("With a heart rate monitor connected, your status has your pulse in it, too."));
  const draw = async (): Promise<void> => {
    beat.show(store.prefs.discord);
    const status = !store.prefs.discord ? null : isTauri ? await api.discordStatus().catch(() => null) : { configured: true, connected: false };
    const now = !status ? "" : !status.configured ? t("Not in this build yet.") : status.connected ? good(t("Discord hears it")) : t("Discord is closed, or there's nothing to show at the moment.");
    row.set({ about: now ? `${about}<br>${now}` : about });
  };
  void draw();
  return draw;
}
