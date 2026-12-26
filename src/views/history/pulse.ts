/* pulse.ts: the player's pulse over all tries it was measured in. */
import { api } from "../../lib/api";
import { esc, MODE_LABEL } from "../../lib/format";
import { type HeartTotals, type HeartTry, totals } from "../../lib/heart-stats";
import { mapIndexOf, playWhen } from "../../lib/history";
import { locale, t, tn } from "../../lib/i18n";
import { store } from "../../lib/store";
import { lookOf, playedRow } from "../../ui/played-row";
import { type Drawn, empty } from "./lists";
import { figure, figures, ofMode } from "./summary";

const MAPS = 50;
const DAYS = 30;
const dayName = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
const nameOf = (day: string): string => dayName.format(new Date(`${day}T12:00`));
const whole = (value: number | null): string => (value === null ? "–" : String(Math.round(value)));

export class Pulse {
  private tries: HeartTry[] | null = null;
  /** which map a chart is, by its MD5; undefined if it isn't in the library */
  private readonly maps = new Map<string, string | undefined>();

  constructor(private readonly again: () => void) {}

  async load(): Promise<void> {
    this.tries = await api.heartTries().catch((): HeartTry[] => []);
    this.again();
  }

  private async find(charts: (string | undefined)[]): Promise<void> {
    const unknown = [...new Set(charts)].filter((md5) => md5 !== undefined && !this.maps.has(md5)) as string[];
    if (!unknown.length) return;
    await Promise.all(unknown.map(async (md5) => this.maps.set(md5, (await api.mapByMd5(md5).catch(() => null)) ?? undefined)));
    this.again();
  }

  draw(mode: number): Drawn {
    if (!this.tries) return { rows: [], html: `<div class="skeleton" style="height:220px"></div>` };
    const sum = totals(this.tries.filter(ofMode(mode)));
    if (!sum) {
      const title = this.tries.length ? t("No pulse in {mode} yet", { mode: MODE_LABEL[mode as 0] }) : t("No pulse yet");
      const text = t("You can connect a heart rate monitor in Settings, While you play. With it on, every try is here with your average, highest and lowest pulse, and the one in the map's fastest part.");
      return { rows: [], html: empty("heart", title, text, store.prefs.heart?.id ? "" : `<button class="btn btn-primary btn-sm" type="button" data-do="heart">${t("Connect one")}</button>`) };
    }
    const maps = sum.maps.slice(0, MAPS);
    void this.find([...maps.map(({ md5 }) => md5), sum.max?.md5, sum.min?.md5]);
    const rows = maps.map(({ md5, mode: own }) => ({ map: this.maps.get(md5), mode: own }));
    const cell = (value: string, tip: string): string => `<span class="played-beat num" data-tip="${tip}">${value}</span>`;
    const html = maps.map(({ md5, tries, avg, max, fast, hrv, last }, i) => playedRow(rows[i], i, { kind: "pulse", data: `data-chart="${md5}"`, after: `
      <span class="played-count num">${tn(tries, "<b>{n}</b> try", "<b>{n}</b> tries")}</span>
      ${cell(whole(avg), t("Average"))}${cell(`<b>${max}</b>`, t("Highest"))}${cell(whole(fast), t("In the fastest part"))}${cell(whole(hrv), t("HRV in these tries, in ms. The lower, the more tense you were."))}
      <span class="played-when">${playWhen(last)}</span>` }));
    return {
      rows,
      html: `
        ${this.figures(sum)}${byDays(sum)}
        <div class="pulse-head label-caps"><h3>${t("By difficulty")}</h3><span>${t("Average")}</span><span>${t("Highest")}</span><span>${t("Fastest part")}</span><span>HRV</span></div>
        ${html.join("")}`,
    };
  }

  private figures({ tries, avg, max, min, fast, hrv, passAvg, restAvg, passHrv, restHrv }: HeartTotals): string {
    const bpm = (value: number): string => `${Math.round(value)}<small>bpm</small>`;
    const extreme = (name: string, one: HeartTotals["max"]): string => {
      if (!one) return figure(name, "–");
      const map = this.maps.get(one.md5);
      const title = mapIndexOf(map) === undefined ? "" : esc(lookOf({ map, mode: -1 }).title);
      return figure(name, bpm(one.bpm), [title, playWhen(one.started)].filter(Boolean).join(" · "));
    };
    const both = (pass: number | null, rest: number | null) => (pass === null || rest === null ? null : { a: Math.round(pass), b: Math.round(rest) });
    const [beats, spacing] = [both(passAvg, restAvg), both(passHrv, restHrv)];
    const about = t("How regular your heartbeat is, as RMSSD. Being tense lowers it: if it's higher when you pass, staying calm helps you.");
    return figures([
      figure(t("Average pulse"), bpm(avg), tn(tries, "over {n} try", "over {n} tries")),
      extreme(t("Highest"), max),
      extreme(t("Lowest"), min),
      figure(t("In the fastest parts"), fast === null ? "–" : bpm(fast), beats ? t("passes {a}, the rest {b} on average", beats) : t("on average")),
      figure(`<span class="hr-tip" data-tip="${about}">HRV</span>`, hrv === null ? "–" : `${Math.round(hrv)}<small>ms</small>`,
        hrv === null ? t("only with a strap that sends the time between beats") : spacing ? t("passes {a}, the rest {b}", spacing) : t("how evenly your heart beats")),
    ]);
  }
}

/** Each day from its average to its highest. */
function byDays({ days }: HeartTotals): string {
  const shown = days.slice(-DAYS);
  if (shown.length < 2) return "";
  const low = Math.max(30, Math.min(...shown.map(({ avg }) => avg)) - 15);
  const high = Math.max(low + 20, ...shown.map(({ max }) => max));
  const place = (bpm: number): string => (((bpm - low) / (high - low)) * 100).toFixed(1);
  const bar = ({ day, avg, max, hrv, tries }: HeartTotals["days"][number]): string => {
    const tip = [nameOf(day), t("average {a}, highest {b}", { a: Math.round(avg), b: max }), hrv === null ? "" : `HRV ${Math.round(hrv)} ms`, tn(tries, "{n} try", "{n} tries")].filter(Boolean).join(" · ");
    return `<div data-tip="${esc(tip)}"><i style="height:${place(avg)}%"></i><b style="bottom:${place(max)}%"></b></div>`;
  };
  return `
    <h3 class="label-caps hist-title">${t("By day")}</h3>
    <div class="panel pulse-days"><div>${shown.map(bar).join("")}</div><p class="num"><span>${esc(nameOf(shown[0].day))}</span><span>${esc(nameOf(shown.at(-1)!.day))}</span></p></div>`;
}
