// Consent for osu!mate's online features. The app keeps its library, scores and settings locally.
// Login uses osu!mate's OAuth Worker; osu! profile and score requests go directly to osu!. Map,
// PP and skin browsing use public sources. osu!mate's own service only handles OAuth.
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError, isTauri } from "./api";
import { t } from "./i18n";
import { store } from "./store";
import { closeAnimated, toast } from "../ui/controls";

const PRIVACY = "https://github.com/ApxjGod/osu-mate/blob/main/PRIVACY.md";
const TERMS = "https://github.com/ApxjGod/osu-mate/blob/main/TERMS.md";

export async function startConsent(): Promise<void> {
  if (!isTauri || store.settings?.termsAsked) return;
  await askTerms(false);
}

export async function needOnline(): Promise<boolean> {
  if (store.settings?.online) return true;
  return askTerms(true);
}

function askTerms(later: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const bd = document.createElement("div");
    bd.className = "modal-backdrop dialog-backdrop";
    bd.innerHTML = `
      <div class="modal-panel dialog consent" role="dialog" aria-modal="true" aria-labelledby="consent-title">
        <div class="dialog-title" id="consent-title">${t("Online features and downloads")}</div>
        <div class="dialog-msg">${t("osu!mate runs locally. Searching and downloading beatmaps, browsing skins and PP maps, and signing in with osu! use the internet and have a few terms:")}</div>
        <ul class="consent-terms">
          <li>${t("osu!mate opens osu!'s sign-in page. Its secure login service exchanges the authorization code; you enter your password only on osu!. Profile and score requests go directly to osu!.")}</li>
          <li>${t("Beatmap searches and downloads use public community mirrors, song previews come from osu!. Their availability and terms are controlled by those services.")}</li>
          <li>${t("Skin browsing uses osuskins.org's public catalog and preview images. Skins download from the file host linked there.")}</li>
          <li>${t("PP map data comes from osu! PP Calculator's public catalog. Your library, scores and collections stay on this PC; osu!mate does not provide cloud sync.")}</li>
        </ul>
        <div class="consent-login" hidden>${t("You're logged in with osu!. Turning online features off logs you out of osu! on this PC.")}</div>
        <div class="consent-links">
          <button class="btn btn-ghost btn-sm" type="button" data-act="terms">${t("Terms")}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-act="privacy">${t("Privacy")}</button>
          <span>${t("You can change this later in Settings › About.")}</span>
        </div>
        <div class="dialog-actions">
          <button class="btn btn-ghost" type="button" data-act="no">${later ? t("Not now") : t("Only local")}</button>
          <button class="btn btn-primary" type="button" data-act="yes">${t("Accept")}</button>
        </div>
      </div>`;
    document.body.appendChild(bd);
    if (!later) {
      void api.osuAccount().then((a) => (bd.querySelector<HTMLElement>(".consent-login")!.hidden = !a)).catch(() => {});
    }
    let done = false;
    const finish = async (accept: boolean) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      let on = false;
      try {
        if (accept || !later) store.settings = await api.setOnline(accept);
        on = accept;
      } catch (e) {
        toast(asApiError(e).message, { kind: "danger", timeout: 6000 });
      }
      closeAnimated(bd);
      resolve(on);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      void finish(false);
    };
    document.addEventListener("keydown", onKey, true);
    const open = (url: string) => void openUrl(url).catch((e) => toast(asApiError(e).message, { kind: "danger" }));
    bd.querySelector('[data-act="terms"]')!.addEventListener("click", () => open(TERMS));
    bd.querySelector('[data-act="privacy"]')!.addEventListener("click", () => open(PRIVACY));
    bd.querySelector('[data-act="no"]')!.addEventListener("click", () => void finish(false));
    bd.querySelector('[data-act="yes"]')!.addEventListener("click", () => void finish(true));
    setTimeout(() => bd.querySelector<HTMLButtonElement>('[data-act="yes"]')!.focus(), 30);
  });
}
