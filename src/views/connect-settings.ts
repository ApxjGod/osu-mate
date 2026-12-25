/* connect-settings.ts — Settings, "Phone and Discord": the page for a phone in the same network, and
 * the Discord channel new top plays go to. */
import { api, asApiError } from "../lib/api";
import { needOnline } from "../lib/consent";
import { esc } from "../lib/format";
import { historyNow } from "../lib/history";
import { feedPhone, postOf } from "../lib/reach";
import { setPrefs, store } from "../lib/store";
import { toast } from "../ui/controls";
import { icon } from "../ui/icons";
import { t } from "../lib/i18n";

export function mountConnect(el: HTMLElement): void {
  let phone: { url: string; qr: string } | null = null;
  const hook = () => store.prefs.webhook ?? { on: false, url: "", top: 100 };
  const row = (title: string, desc: string, control: string) => `<div class="setting-row"><div class="setting-text"><div class="setting-title">${title}</div><div class="setting-desc">${desc}</div></div>${control}</div>`;
  const draw = () => {
    const h = hook();
    el.innerHTML = `
      ${row(t("On your phone"), t("Your session, today's challenge and your play-later list on a phone in the same Wi-Fi. Nothing can be changed from there. It's off again when osu!mate closes, and the address is a new one each time. Windows may ask whether to let osu!mate through its firewall."), `<input type="checkbox" role="switch" data-c="phone" aria-label="${t("On your phone")}" ${phone ? "checked" : ""} />`)}
      ${phone ? `<div class="connect-phone"><div class="connect-qr">${phone.qr.replace(/^<\?xml[^>]*\?>/, "")}</div><div><p>${t("Point your phone's camera at the code, or type the address:")}</p><div class="ov-url"><code>${esc(phone.url)}</code><button class="icon-btn sm" type="button" data-c="copy" aria-label="${t("Copy")}" data-tip="${t("Copy")}">${icon("copy")}</button></div><p>${t("Anyone in your network who has this address can see the page.")}</p></div></div>` : ""}
      ${row(t("Top plays to Discord"), t("Posts each new top play to a channel of yours. In Discord: the channel's settings, Integrations, Webhooks, New Webhook, Copy Webhook URL. Whoever has that address can post there, so keep it to yourself."), `<input type="checkbox" role="switch" data-c="hook" aria-label="${t("Top plays to Discord")}" ${h.on ? "checked" : ""} />`)}
      ${h.on ? `<div class="in-form connect-hook"><label>${t("Webhook URL")}<input data-c="url" type="password" autocomplete="off" spellcheck="false" value="${esc(h.url)}" placeholder="https://discord.com/api/webhooks/…" /></label><label>${t("Down to place")}<input data-c="top" type="number" min="1" max="100" value="${h.top}" /></label><button class="btn btn-sm" type="button" data-c="test"${h.url ? "" : " disabled"}>${t("Post your best play as a test")}</button></div>` : ""}`;
  };
  el.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    const what = input.dataset.c;
    if (what === "phone") {
      input.disabled = true;
      void api.phonePage(input.checked).then((p) => {
        phone = p;
        feedPhone(!!p);
      }, (err) => toast(asApiError(err).message, { kind: "danger", timeout: 6000 })).then(draw);
    } else if (what === "hook") {
      void (async () => {
        const on = input.checked && (!!store.settings?.online || (await needOnline()));
        setPrefs({ webhook: { ...hook(), on } });
        draw();
      })();
    } else if (what === "url") {
      setPrefs({ webhook: { ...hook(), url: input.value.trim() } });
      el.querySelector<HTMLButtonElement>('[data-c="test"]')!.disabled = !input.value.trim();
    } else if (what === "top") setPrefs({ webhook: { ...hook(), top: Math.min(100, Math.max(1, Math.round(+input.value) || 100)) } });
  });
  el.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button[data-c]");
    if (b?.dataset.c === "copy" && phone) void navigator.clipboard.writeText(phone.url).then(() => toast(t("Link copied"), { kind: "success", timeout: 2000 }));
    if (b?.dataset.c !== "test") return;
    const best = historyNow()?.plays.filter((p) => p.top !== undefined && p.pp).sort((a, c) => c.pp! - a.pp!)[0];
    if (!best) return void toast(t("osu!mate needs your top plays for this. Log in with osu! and sync your scores."));
    b.disabled = true;
    void api.discordPost(hook().url, postOf(best)).then(() => toast(t("Posted to Discord"), { kind: "success" }), (err) => toast(asApiError(err).message, { kind: "danger", timeout: 6000 })).then(() => (b.disabled = false));
  });
  draw();
  void api.phonePage().then((p) => {
    phone = p;
    draw();
  }).catch(() => {});
}
