/* twitch-settings.ts — Settings, "Stream & OBS": map requests from a Twitch chat (lib/twitch). */
import { needOnline } from "../lib/consent";
import { esc } from "../lib/format";
import { setPrefs, store } from "../lib/store";
import { chatState, twitchEvents } from "../lib/twitch";
import { channelOf } from "../lib/twitch-chat";
import { t } from "../lib/i18n";

export function mountTwitch(el: HTMLElement): () => void {
  const now = () => store.prefs.twitch ?? { on: false, channel: "", min: 0, max: 0, minutes: 0 };
  const word = () => {
    const p = now();
    if (p.channel && !channelOf(p.channel)) return t("That isn't a channel's name.");
    return { off: p.channel ? t("Off") : t("Type your channel's name."), connecting: t("Connecting to the chat…"), on: t("Listening to the chat"), lost: t("The chat is gone, trying again…") }[chatState()];
  };
  const draw = () => {
    const p = now();
    el.innerHTML = `<div class="setting-row"><div class="setting-text"><div class="setting-title">${t("Map requests from chat")}</div><div class="setting-desc">${t("Viewers post an osu! link; maps within your limits go to Training, Play later. osu!mate only reads your public chat, without a Twitch login, and never writes in it. Twitch sees this PC's address.")}</div></div><input type="checkbox" role="switch" data-t="on" aria-label="${t("Map requests from chat")}" ${p.on ? "checked" : ""} /></div>
      ${p.on ? `<div class="in-form twitch-form"><label>${t("Channel")}<input data-t="channel" type="text" maxlength="60" autocomplete="off" spellcheck="false" value="${esc(p.channel)}" /></label><label>${t("Stars from")}<input data-t="min" type="number" min="0" max="15" step="0.1" value="${p.min}" /></label><label>${t("Stars to (0: any)")}<input data-t="max" type="number" min="0" max="15" step="0.1" value="${p.max}" /></label><label>${t("Longest, minutes (0: any)")}<input data-t="minutes" type="number" min="0" max="60" value="${p.minutes}" /></label><span class="tr-chat is-${chatState()}">${word()}</span></div>` : ""}`;
  };
  const say = () => {
    const s = el.querySelector(".tr-chat");
    if (!s) return;
    s.className = `tr-chat is-${chatState()}`;
    s.textContent = word();
  };
  el.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    const what = input.dataset.t;
    if (what === "on")
      void (async () => {
        const on = input.checked && (!!store.settings?.online || (await needOnline()));
        setPrefs({ twitch: { ...now(), on } });
        draw();
      })();
    else if (what) {
      setPrefs({ twitch: { ...now(), [what]: what === "channel" ? input.value.trim() : Math.min(60, Math.max(0, +input.value || 0)) } });
      say();
    }
  });
  draw();
  return twitchEvents.on("state", say);
}
