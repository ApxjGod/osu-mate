/* account.ts: who's logged in to osu!. The login goes on when the settings are closed: it waits for the browser. */
import { api, asApiError } from "../../lib/api";
import { needOnline } from "../../lib/consent";
import { Emitter } from "../../lib/emitter";
import { esc, MODE_LABEL, num } from "../../lib/format";
import { syncHistory } from "../../lib/history";
import { t } from "../../lib/i18n";
import { store } from "../../lib/store";
import type { OsuAccount } from "../../lib/types";
import { toast } from "../../ui/controls";
import { button, failed, type Page } from "./rows";

const MODES = ["osu", "taiko", "fruits", "mania"];

let account: OsuAccount | null = null;
/** what's stored was looked at */
let known = false;
let waiting = false;
export const accountEvents = new Emitter<{ change: void }>();

function changed(next: { account?: OsuAccount | null; waiting?: boolean }): void {
  if (next.account !== undefined) {
    account = next.account;
    known = true;
  }
  waiting = next.waiting ?? waiting;
  accountEvents.emit("change", undefined);
}
export const loggedIn = (): boolean => !!account;
/** osu! was logged out of, together with everything else online. */
export const forgetAccount = (): void => changed({ account: null });

/** Logs in through the browser and gets the scores. That's something online, so it may have to ask first. */
export async function loginWithOsu(): Promise<void> {
  if (waiting || !(store.settings?.online || (await needOnline()))) return;
  changed({ waiting: true });
  try {
    changed({ account: await api.osuLogin() });
    toast(t("Logged in as {name}", { name: account!.username }), { kind: "success" });
    void syncHistory().then((result) => {
      if (!result.ok) toast(t("Couldn't read your scores from osu!: {error}", { error: result.error.message }), { kind: "danger", timeout: 6000 });
    });
  } catch (error) {
    if (asApiError(error).code !== "login-cancelled") failed(error);
  } finally {
    changed({ waiting: false });
  }
}

/** What's stored at once, then what osu! says now. */
async function load(): Promise<void> {
  try {
    changed({ account: await api.osuAccount() });
    if (account && !waiting) changed({ account: await api.osuRefreshAccount() });
  } catch (error) {
    console.warn("[osu!]", asApiError(error).message);
    changed({ account });
  }
}

function numbers({ rank, country, countryRank, pp, mode }: OsuAccount): string {
  const words = [
    rank ? `#${num(rank)}` : t("No rank"),
    countryRank && country && `#${num(countryRank)} ${country}`,
    pp && `${num(Math.round(pp))}pp`,
    mode && MODE_LABEL[MODES.indexOf(mode)],
  ].filter(Boolean);
  return `<span class="meta-line num">${words.map((word) => `<span>${esc(`${word}`)}</span>`).join("")}</span>`;
}

export function accountPage(page: Page): void {
  const row = page.row(t("osu! account"));
  const face = document.createElement("span");
  face.className = "account-avatar";

  const draw = (): void => {
    face.remove();
    if (waiting) {
      row.set({
        title: t("osu! account"),
        about: t("Finish logging in on the page that opened in your browser. osu!mate picks it up from there."),
        controls: [button(t("Cancel"), () => api.osuLoginCancel(), { kind: "ghost" })],
      });
    } else if (account) {
      face.textContent = account.username[0].toUpperCase();
      if (account.avatar) {
        const picture = Object.assign(new Image(), { src: account.avatar, alt: "" });
        picture.addEventListener("error", () => picture.remove());
        face.append(picture);
      }
      row.el.prepend(face);
      const logout = async (): Promise<void> => {
        await api.osuLogout().catch(failed);
        changed({ account: null });
      };
      row.set({ title: esc(account.username), about: numbers(account), controls: [button(t("Log out"), logout, { kind: "ghost" })] });
    } else {
      row.set({
        title: t("osu! account"),
        about: t("Press Log in and approve osu!mate on osu!'s own sign-in page. Your password is entered only on osu!."),
        controls: [button(t("Log in with osu!"), loginWithOsu, { kind: "primary", off: !known })],
      });
    }
  };
  page.until(accountEvents.on("change", draw));
  draw();
  void load();
}
