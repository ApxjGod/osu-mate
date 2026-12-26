/* obs.ts: osu!mate's connection to OBS (views/stream/obs.ts): scenes that follow osu!, and clips of what went well. */
import { esc } from "../../lib/format";
import { t } from "../../lib/i18n";
import { OSU_SCENES } from "../../lib/obs-rules";
import { setPrefs, store } from "../../lib/store";
import type { ObsPrefs } from "../../lib/types";
import { createSelect, toast } from "../../ui/controls";
import { obs, obsEvents, obsScenes, replayBufferOn, setObsPassword, testClip } from "../stream/obs";
import { button, good, missing, type Page, toggle } from "./rows";

const PORT = 4455;
const SCENES = { select: t("Song select"), play: t("Playing"), results: t("Results"), closed: t("osu! closed") };
type Clip = Exclude<keyof ObsPrefs["clips"], "on">;
/** when a clip is kept, then what's done with it */
const CLIPS: [Clip, string][] = [
  ["fc", t("Full combo")], ["best", t("New best")], ["close", t("Close pass")], ["rename", t("Named after the map")], ["marker", t("Chapter marker")],
];

const prefs = (): ObsPrefs => store.prefs.obs;
const change = (patch: Partial<ObsPrefs>): void => setPrefs({ obs: { ...prefs(), ...patch } });

function connection(): string {
  const { state } = obs;
  if (state.kind === "on") return good(state.version ? t("Connected to OBS {v}.", { v: esc(state.version) }) : t("Connected to OBS."));
  if (state.kind === "connecting") return t("Looking for OBS…");
  if (state.kind === "password") return missing(t("The password for OBS is missing or wrong."));
  if (state.kind === "away") return missing(t("OBS doesn't answer on port {port}. It has to be open, with the websocket server enabled under Tools, WebSocket Server Settings.", { port: prefs().port || PORT }));
  return t("Lets osu!mate change scenes and save clips. It needs OBS 28 or later, with its websocket server.");
}

/** The port and the password. The password only goes in: it's kept sealed, and never shown again. */
function login(): HTMLFormElement {
  const form = document.createElement("form");
  form.className = "obs-login";
  form.autocomplete = "off";
  form.innerHTML = `<input type="number" min="1" max="65535" required aria-label="${t("Port")}"><input type="password" autocomplete="off" placeholder="${t("Password")}" aria-label="${t("Password")}"><button class="btn btn-sm" type="submit">${t("Save")}</button>`;
  const [port, password] = form.querySelectorAll("input");
  port.value = `${prefs().port || PORT}`;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    change({ port: port.valueAsNumber });
    void setObsPassword(password.value).then(
      () => toast(password.value ? t("Saved. osu!mate asks OBS again.") : t("The password is gone. osu!mate tries OBS once more."), { kind: "success", timeout: 2200 }),
      (error) => toast(String(error), { kind: "danger" }),
    );
  });
  return form;
}

export function obsRows(page: Page): void {
  const names = { connect: t("Connect to OBS"), scenes: t("Scenes follow osu!"), clips: t("Clips of the good moments") };
  const part = (what: "scenes" | "clips"): HTMLInputElement =>
    toggle(names[what], !!prefs()[what]?.on, (on) => {
      change({ [what]: { ...prefs()[what], on } });
      draw();
    });
  const link = page.row(names.connect, "", toggle(names.connect, prefs().connect, (on) => {
    change({ connect: on });
    draw();
  }));
  const access = page.row(t("Port and password"), t("You find both in OBS under Tools, WebSocket Server Settings. osu!mate stores the password encrypted, only here."), login());

  const [follows, keeps] = [part("scenes"), part("clips")];
  page.row(names.scenes, t("While osu!mate follows osu!, OBS changes to the scene you picked for each screen of the game. If you change to any other scene yourself, it's left alone."), follows);
  const pick = document.createElement("div");
  pick.className = "setting-row obs-scenes";
  page.el.append(pick);

  const aboutClips = t("Saves OBS's replay buffer shortly after something special: a full combo, your new best, or a pass that nearly wasn't one (less than 10 % health, or after 3 fails).");
  const clips = page.row(names.clips, aboutClips, keeps);
  const kinds = document.createElement("div");
  kinds.className = "setting-row obs-clips";
  page.el.append(kinds);
  for (const [key, name] of CLIPS) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip-toggle";
    chip.textContent = name;
    const mark = (): void => {
      chip.classList.toggle("active", !!prefs().clips[key]);
      chip.setAttribute("aria-pressed", `${!!prefs().clips[key]}`);
    };
    chip.addEventListener("click", () => {
      change({ clips: { ...prefs().clips, [key]: !prefs().clips[key] } });
      mark();
    });
    mark();
    kinds.append(chip);
  }
  kinds.append(button(t("Test clip"), () => testClip(), { picture: "play" }));

  const drawScenes = (): void => {
    const there = obsScenes();
    pick.replaceChildren(...OSU_SCENES.map((state) => {
      const chosen = prefs().scenes?.[state] ?? "";
      // one that's gone from OBS is still what was chosen
      const names = chosen && !there.includes(chosen) ? [chosen, ...there] : there;
      const label = document.createElement("label");
      label.className = "obs-scene";
      label.innerHTML = `<span>${SCENES[state]}</span>`;
      const options = [{ value: "", label: t("Don't switch") }, ...names.map((name) => ({ value: name, label: name }))];
      label.append(createSelect(options, chosen, (scene) => change({ scenes: { ...prefs().scenes, [state]: scene } })).el);
      return label;
    }));
  };
  const draw = (): void => {
    const on = obs.state.kind === "on";
    link.set({ about: connection() });
    access.show(prefs().connect);
    for (const input of [follows, keeps]) input.disabled = !on;
    pick.hidden = !(on && prefs().scenes?.on);
    kinds.hidden = !(on && prefs().clips?.on);
    clips.set({ about: !kinds.hidden && !replayBufferOn() ? `${aboutClips} ${missing(t("The replay buffer is off in OBS."))}` : aboutClips });
    if (!pick.hidden) drawScenes();
  };
  page.until(obs.bus.on("state", draw));
  page.until(obsEvents.on("scenes", draw));
  page.until(obsEvents.on("replay", draw));
  draw();
}
