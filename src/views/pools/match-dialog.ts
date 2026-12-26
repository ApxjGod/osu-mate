/* match-dialog.ts: the dialog for a new match or for changing one. */
import { asApiError } from "../../lib/api";
import { esc } from "../../lib/format";
import { t } from "../../lib/i18n";
import { createMatch, type Match, setMatchRoom, type Side, updateMatch } from "../../lib/matches";
import { attachSegIndicator, openDialog } from "../../ui/controls";
import { icon } from "../../ui/icons";

export const roomLink = (id: number | undefined): string => (id ? `https://osu.ppy.sh/community/matches/${id}` : "");

const NUMBERS = {
  bestOf: { least: 1, most: 21, step: 2 },
  warmups: { least: 0, most: 10, step: 1 },
};
type Counted = keyof typeof NUMBERS;

/** As a date field wants it, in the player's own time. */
const local = (at: number): string => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** The match's id once it's made or saved, null if it was left. */
export function openMatchDialog(pool: string, match?: Match): Promise<string | null> {
  const values = { bestOf: match?.bestOf ?? 7, warmups: match?.warmups ?? 0 };
  let firstPick: Side | "" = match?.firstPick ?? "";
  let id = match?.id ?? null;

  return new Promise((resolve) => {
    let saved = false;
    const side = (name: Side, label: string): string => `
      <label class="match-side ${name}"><span class="label-caps">${label}</span><input class="dialog-input" name="${name}" type="text" spellcheck="false" autocomplete="off" maxlength="100" placeholder="${t("Player or team")}" value="${esc(match?.[name])}"></label>`;
    const stepper = (what: Counted, note: string): string => `
      <span class="stepper" data-count="${what}"><button class="icon-btn sm" type="button" data-by="-1" aria-label="${t("Fewer")}">${icon("minus")}</button><b class="num"></b><button class="icon-btn sm" type="button" data-by="1" aria-label="${t("More")}">${icon("plus")}</button><small>${note}</small></span>`;
    const { body, yes, close } = openDialog({
      title: match ? t("Change the match") : t("New match"), name: "match-dialog",
      yes: { label: match ? t("Save") : t("Make"), run: () => void save() },
      // it can be made already, with only its link being wrong
      closed: () => resolve(saved || !match ? id : null),
      html: `
        <div class="match-sides">${side("red", t("Red"))}<i>vs</i>${side("blue", t("Blue"))}</div>
        <div class="match-fields">
          <span>${t("When")}</span><input class="dialog-input" name="at" type="datetime-local" value="${match?.at ? local(match.at) : ""}" aria-label="${t("When")}">
          <span>${t("Best of")}</span>${stepper("bestOf", "")}
          <span>${t("Warm-ups")}</span>${stepper("warmups", t("maps at the beginning that don't count"))}
          <span>${t("First pick")}</span>
          <div class="seg-pill" role="group" aria-label="${t("First pick")}"><button type="button" data-first="">${t("Not known yet")}</button><button type="button" data-first="red">${t("Red")}</button><button type="button" data-first="blue">${t("Blue")}</button></div>
          <span>${t("Room at osu!")}</span><input class="dialog-input" name="room" type="text" spellcheck="false" autocomplete="off" placeholder="${t("The multiplayer room's link, once it's open")}" value="${roomLink(match?.mpId)}" aria-label="${t("Room at osu!")}">
        </div>
        <p class="match-wrong" role="alert" hidden></p>`,
    });
    const field = (name: string): HTMLInputElement => body.querySelector(`[name=${name}]`)!;
    const wrong = body.querySelector<HTMLElement>(".match-wrong")!;

    const draw = (): void => {
      for (const what of ["bestOf", "warmups"] as const) {
        const row = body.querySelector(`[data-count=${what}]`)!;
        const { least, most } = NUMBERS[what];
        row.querySelector("b")!.textContent = `${values[what]}`;
        const [fewer, more] = row.querySelectorAll("button");
        fewer.disabled = values[what] <= least;
        more.disabled = values[what] >= most;
      }
      body.querySelector("[data-count=bestOf] small")!.textContent = t("{n} points win it", { n: Math.floor(values.bestOf / 2) + 1 });
      for (const button of body.querySelectorAll<HTMLElement>("[data-first]")) button.classList.toggle("active", button.dataset.first === firstPick);
    };

    const save = async (): Promise<void> => {
      yes!.disabled = true;
      wrong.hidden = true;
      const given = { red: field("red").value, blue: field("blue").value, at: new Date(field("at").value).getTime() || 0, ...values, firstPick };
      const done = id ? (await updateMatch(id, given)) !== undefined : !!(id = await createMatch(pool, given) ?? null);
      yes!.disabled = false;
      if (!done) return;
      const room = field("room").value.trim();
      try {
        if (room !== roomLink(match?.mpId)) await setMatchRoom(id!, room);
      } catch (error) {
        wrong.textContent = asApiError(error).message;
        wrong.hidden = false;
        return field("room").focus();
      }
      saved = true;
      close();
    };

    body.addEventListener("click", ({ target }) => {
      const button = (target as Element).closest<HTMLElement>("[data-by], [data-first]");
      if (!button) return;
      const { by, first } = button.dataset;
      if (by) {
        const what = button.closest<HTMLElement>("[data-count]")!.dataset.count as Counted;
        values[what] += Number(by) * NUMBERS[what].step;
      } else firstPick = first as Side | "";
      draw();
    });
    draw();
    attachSegIndicator(body.querySelector(".seg-pill")!);
    setTimeout(() => field("red").focus(), 30);
  });
}
