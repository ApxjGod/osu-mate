/* problem.ts — what goes into a problem report: the versions, what's switched on, and the last errors,
 * without names, addresses, folders, ids or anything that opens an account. Nothing is sent: the
 * player reads it and takes it to GitHub. */
const KEEP = 30;
const errors: { at: number; text: string }[] = [];

/** Takes out what's private: the player's own names first, then what looks like it. */
export function clean(text: string, own: readonly string[] = []): string {
  let s = text;
  for (const o of [...own].sort((a, b) => b.length - a.length)) if (o.length >= 3) s = s.split(o).join("<you>");
  return s
    .replace(/https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\S+/gi, "<webhook>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/((?:[A-Za-z]:)?[\\/]+(?:Users|home)[\\/]+)[^\\/\s"'<>|:]+/gi, "$1<you>")
    .replace(/\b(?:Bearer\s+)?[A-Za-z0-9_-]{32,}(?:\.[A-Za-z0-9_-]+)*\b/g, "<id>")
    .replace(/(?<![A-Za-z]\/|[\d.])\d{1,3}(?:\.\d{1,3}){3}\b/g, "<ip>")
    .replace(/((?:token|secret|password|key|code)["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, "$1<removed>");
}

function note(what: unknown): void {
  const text = what instanceof Error ? `${what.message}\n${(what.stack ?? "").split("\n").slice(1, 4).join("\n")}` : typeof what === "string" ? what : (() => { try { return JSON.stringify(what); } catch { return String(what); } })();
  errors.push({ at: Date.now(), text: (text ?? "").slice(0, 600) });
  if (errors.length > KEEP) errors.shift();
}

/** Remembers the last errors of this run (in memory only). */
export function initReport(): void {
  window.addEventListener("error", (e) => note(e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => note(e.reason));
  for (const k of ["warn", "error"] as const) {
    const was = console[k].bind(console);
    console[k] = (...a: unknown[]) => {
      note(a.map((x) => (x instanceof Error ? x.message : typeof x === "string" ? x : (JSON.stringify(x) ?? String(x)))).join(" "));
      was(...a);
    };
  }
}

export function reportText(facts: [string, string][], own: readonly string[]): string {
  const lines = facts.map(([k, v]) => `- ${k}: ${v}`);
  const said = errors.slice(-12).map((e) => `[${new Date(e.at).toISOString().slice(11, 19)}] ${e.text}`);
  return clean(`${lines.join("\n")}\n\n${said.length ? `Last messages:\n\`\`\`\n${said.join("\n").replace(/```/g, "'''")}\n\`\`\`` : "No errors in this run."}`, own);
}
