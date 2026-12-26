/* problem.ts: the text of a problem report, with the last errors of this run. Everything that says who somebody is
 * or lets one into an account is taken out of it. It's never sent: the player reads it and posts it. */

/** what was said lately, the newest last; only for as long as osu!mate runs */
const heard: string[] = [];
const REMEMBERED = 30;
const TOLD = 12;

/** What's private by its looks, and what's put there. The order matters: an id can be a part of an address. */
const PRIVATE: readonly [RegExp, string][] = [
  [/https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\S+/gi, "<webhook>"],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>"],
  // the folder after Users or home
  [/((?:[a-z]:)?[\\/]+(?:users|home)[\\/]+)[^\\/\s"'<>|:]+/gi, "$1<you>"],
  // tokens are long and have no spaces
  [/\b(?:Bearer\s+)?[\w-]{32,}(?:\.[\w-]+)*\b/g, "<id>"],
  // but not a version, such as Edg/140.0.3485.54
  [/(?<![a-z]\/|[\d.])\d{1,3}(?:\.\d{1,3}){3}\b/gi, "<ip>"],
  [/((?:token|secret|password|key|code)["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, "$1<removed>"],
];

/** `own`: the player's names. The longest go first, as one can be in another. */
export function clean(text: string, own: readonly string[] = []): string {
  const names = own.filter((name) => name.length > 2).sort((a, b) => b.length - a.length);
  const nameless = names.reduce((left, name) => left.replaceAll(name, "<you>"), text);
  return PRIVATE.reduce((left, [looks, instead]) => left.replace(looks, instead), nameless);
}

function words(thing: unknown): string {
  if (typeof thing === "string") return thing;
  if (thing instanceof Error) return [thing.message, ...(thing.stack ?? "").split("\n").slice(1, 4)].join("\n");
  try {
    return JSON.stringify(thing) ?? String(thing);
  } catch {
    return String(thing);
  }
}
function hear(...things: unknown[]): void {
  const time = new Date().toISOString().slice(11, 19);
  heard.push(`[${time}] ${things.map(words).join(" ").slice(0, 600)}`);
  heard.splice(0, heard.length - REMEMBERED);
}

/** From now on errors and warnings are remembered. */
export function initReport(): void {
  addEventListener("error", ({ error, message }) => hear(error ?? message));
  addEventListener("unhandledrejection", ({ reason }) => hear(reason));
  for (const level of ["warn", "error"] as const) {
    const say = console[level].bind(console);
    console[level] = (...things: unknown[]) => {
      hear(...things);
      say(...things);
    };
  }
}

/** `facts` as "name: value". */
export function reportText(facts: readonly string[], own: readonly string[]): string {
  // it's put between these marks itself
  const last = heard.slice(-TOLD).join("\n").replaceAll("```", "'''");
  const said = last ? `Last messages:\n\`\`\`\n${last}\n\`\`\`` : "No errors in this run.";
  return clean(`${facts.map((fact) => `- ${fact}`).join("\n")}\n\n${said}`, own);
}
