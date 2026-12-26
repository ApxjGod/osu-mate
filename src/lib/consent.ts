/* consent.ts: the internet is used only by those who agreed to it. It's asked when osu!mate is new, and again when
 * something needs it. Who's behind each online feature is said in the dialog, PRIVACY.md and TERMS.md. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError, isTauri } from "./api";
import { t } from "./i18n";
import { store } from "./store";
import { closeAnimated, toast } from "../ui/controls";
import { icon, type IconName } from "../ui/icons";

const DOCS = "https://github.com/ApxjGod/osu-mate/blob/main";

/** When osu!mate starts. */
export async function startConsent(): Promise<void> {
  if (isTauri && !store.settings?.termsAsked) await ask(true);
}
/** Whether the internet may be used; asks if that isn't known. */
export const needOnline = async (): Promise<boolean> => !!store.settings?.online || ask(false);

const terms = (): [IconName, string][] => [
  ["user", t("osu!mate opens osu!'s sign-in page. Its secure login service exchanges the authorization code; you enter your password only on osu!. Profile and score requests go directly to osu!.")],
  ["download", t("Beatmap searches and downloads use public community mirrors, song previews come from osu!. Their availability and terms are controlled by those services.")],
  ["eye", t("Skin browsing uses the public catalogs and pictures of osuskins.org, the Skinship Compendium and osuskins.net. Skins, or only the pieces for a preview, come from the file host linked there.")],
  ["drive", t("PP map data comes from osu! PP Calculator's public catalog. Your library, scores and collections stay on this PC; osu!mate does not provide cloud sync.")],
];

/** `first`: osu!mate just started, and a no is an answer that's kept. */
function ask(first: boolean): Promise<boolean> {
  const shade = document.createElement("div");
  shade.className = "modal-backdrop dialog-backdrop";
  shade.innerHTML = `
    <div class="modal-panel dialog consent" role="dialog" aria-modal="true" aria-labelledby="consent-title">
      <div class="dialog-title" id="consent-title">${t("Online features and downloads")}</div>
      <div class="dialog-msg">${t("osu!mate runs locally. Searching and downloading beatmaps, browsing skins and PP maps, and signing in with osu! use the internet and have a few terms:")}</div>
      <ul class="consent-terms">${terms().map(([name, words]) => `<li>${icon(name)}<span>${words}</span></li>`).join("")}</ul>
      <p class="consent-login" hidden>${t("You're logged in with osu!. Turning online features off logs you out of osu! on this PC.")}</p>
      <p class="consent-links">
        <button class="btn btn-ghost btn-sm" type="button" value="TERMS.md">${t("Terms")}</button>
        <button class="btn btn-ghost btn-sm" type="button" value="PRIVACY.md">${t("Privacy")}</button>
        <span>${t("Settings › About has a switch for this.")}</span>
      </p>
      <div class="dialog-actions">
        <button class="btn btn-ghost" type="button" value="no">${first ? t("Only local") : t("Not now")}</button>
        <button class="btn btn-primary" type="button" value="yes">${t("Accept")}</button>
      </div>
    </div>`;
  document.body.append(shade);
  const listening = new AbortController();
  const failed = (error: unknown): void => void toast(asApiError(error).message, { kind: "danger", timeout: 6000 });
  if (first) void api.osuAccount().then((account) => (shade.querySelector<HTMLElement>(".consent-login")!.hidden = !account), () => {});

  return new Promise((resolve) => {
    const answer = async (yes: boolean): Promise<void> => {
      if (listening.signal.aborted) return;
      listening.abort();
      let online = false;
      try {
        if (yes || first) store.settings = await api.setOnline(yes);
        online = yes;
      } catch (error) {
        failed(error);
      }
      closeAnimated(shade);
      resolve(online);
    };
    shade.addEventListener("click", ({ target }) => {
      const { value } = (target as Element).closest("button") ?? {};
      if (value === "yes" || value === "no") void answer(value === "yes");
      else if (value) openUrl(`${DOCS}/${value}`).catch(failed);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      void answer(false);
    }, { capture: true, signal: listening.signal });
    requestAnimationFrame(() => shade.querySelector<HTMLElement>('[value="yes"]')?.focus());
  });
}
