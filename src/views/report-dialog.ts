/* report-dialog.ts: "Report a problem". The player says what happened, osu!mate adds what one needs to know
 * (lib/problem.ts), and all of it can be read and changed before it goes to GitHub or is copied. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauri } from "../lib/api";
import { coachMode } from "../lib/coach";
import { MODE_LABEL } from "../lib/format";
import { historyNow } from "../lib/history";
import { lang, t } from "../lib/i18n";
import { reportText } from "../lib/problem";
import { systemLines } from "../lib/report";
import { current } from "../lib/router";
import { store } from "../lib/store";
import { openDialog, toast } from "../ui/controls";

const ISSUES = "https://github.com/ApxjGod/osu-mate/issues/new";
/** GitHub refuses a longer address */
const LONGEST = 5500;

/** Names that are only the player's: their own, their channel's, those of their collections. */
function ownNames(): string[] {
  const collections = store.snap?.collections.map(({ name }) => name) ?? [];
  // short ones are ordinary words
  return [historyNow()?.player?.name, store.prefs.twitch?.channel, ...collections.filter((name) => name.length > 5)].filter((name) => name !== undefined);
}

async function facts(): Promise<string[]> {
  const { prefs, snap, settings } = store;
  const { userAgent } = navigator;
  const switches = [`theme ${prefs.theme}`, `language ${lang}`, `online ${settings?.online ? "on" : "off"}`, ...(prefs.compact ? ["compact"] : [])];
  return [
    ...(isTauri ? await systemLines() : []),
    `WebView: ${/Edg\/[\d.]+/.exec(userAgent)?.[0] ?? userAgent.slice(0, 120)}`,
    `Page: ${current().name}`,
    `Library: ${snap ? `${snap.sets.length} sets, ${snap.maps.length} difficulties` : "none"}`,
    `Ruleset: ${MODE_LABEL[coachMode()]}`,
    `Settings: ${switches.join(", ")}`,
  ];
}

export async function openReport(): Promise<void> {
  const added = reportText(await facts(), ownNames());
  const { body, panel, close } = openDialog({
    title: t("Report a problem"),
    name: "report",
    html: `
      <div class="dialog-msg">${t("Nothing is sent from here. Your name, folders and addresses are taken out; read it through, then post it on GitHub, where everyone can see it.")}</div>
      <label>${t("What happened, and what did you expect?")}<textarea rows="4" maxlength="2000"></textarea></label>
      <label>${t("What osu!mate adds")}<textarea name="facts" rows="9" spellcheck="false"></textarea></label>`,
    more: `<button class="btn report-copy" type="button">${t("Copy")}</button>`,
    no: t("Close"),
    yes: { label: t("Open on GitHub"), run: () => void post() },
  });
  const [said, about] = body.querySelectorAll("textarea");
  about.value = added;
  said.focus();

  const whole = (): string => `${said.value.trim()}\n\n---\n${about.value.trim()}`.trim();
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(whole());
      toast(t("Report copied"), { kind: "success" });
    } catch {
      toast(t("Couldn't access the clipboard"), { kind: "danger" });
    }
  };
  const link = (text: string): string => `${ISSUES}?${new URLSearchParams({ title: said.value.trim().split("\n")[0].slice(0, 80), body: text })}`;
  async function post(): Promise<void> {
    let address = link(whole());
    if (address.length > LONGEST) {
      await copy();
      address = link(t("(paste the report here)"));
    }
    await openUrl(address).then(close, (error) => toast(String(error), { kind: "danger" }));
  }
  panel.querySelector(".report-copy")!.addEventListener("click", () => void copy());
}
