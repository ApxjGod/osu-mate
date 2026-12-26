/* i18n.test.ts: every text there is has a German one, and there are no others. The texts are found in the source:
 * those of the windows between t( and tn(, those of Rust where it makes an error or says how an import went. */
import { describe, expect, it } from "vitest";
import { de, rust } from "../locales/de";

/** A plain string, as both languages write it. */
const TEXT = String.raw`"((?:\\.|[^"\\])*)"`;
const regex = (source: string): RegExp => new RegExp(source, "g");
const spoken = (raw: string): string => JSON.parse(`"${raw}"`) as string;
/** The names of what's filled in. */
const gaps = (text: string): string => (text.match(/\{\w+\}/g) ?? []).sort().join(" ");

describe("the windows", () => {
  const files = Object.entries(import.meta.glob<string>(["../**/*.ts", "!../**/*.test.ts", "!../locales/**", "!./i18n.ts"], { query: "?raw", import: "default", eager: true }));
  const CALL = String.raw`(?<![\w.$])`;
  const used = new Map<string, string>();
  const unclear: string[] = [];
  for (const [file, source] of files) {
    for (const [, text] of source.matchAll(regex(CALL + String.raw`t\(\s*` + TEXT))) used.set(spoken(text), file);
    for (const [, one, many] of source.matchAll(regex(CALL + String.raw`tn\([^,]+,\s*${TEXT},\s*${TEXT}`))) used.set(`${spoken(one)}|${spoken(many)}`, file);
    const other = regex(CALL + String.raw`(?:t\(\s*(?!")|tn\((?![^,]+,\s*${TEXT},\s*"))`);
    for (const { index } of source.matchAll(other)) unclear.push(`${file}:${source.slice(0, index).split("\n").length}`);
  }

  it("say only what can be found", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(unclear).toEqual([]);
  });
  it("say nothing that isn't there in German", () => {
    expect([...used].filter(([text]) => !(text in de)).map(([text, file]) => `${file}: ${text}`)).toEqual([]);
  });
  it("say everything that's there in German", () => {
    expect(Object.keys(de).filter((text) => !used.has(text))).toEqual([]);
  });
  it("say it with the same gaps, for one and for many", () => {
    const shape = (text: string, forms: number): string[] => (forms > 1 ? text.split("|") : [text]).map((form) => (form.trim() ? gaps(form) : "empty"));
    const wrong = Object.entries(de).filter(([english, german]) => {
      const forms = english.split("|").length;
      return shape(english, forms).join("|") !== shape(german, forms).join("|");
    });
    expect(wrong).toEqual([]);
  });
});

describe("Rust", () => {
  const TESTS = /#\[cfg\(test\)\]\s*mod (?:tests|real) \{/;
  const files = Object.entries(import.meta.glob<string>("../../src-tauri/src/**/*.rs", { query: "?raw", import: "default", eager: true }))
    .map(([file, source]): [string, string] => [file, source.split(TESTS)[0]]);
  /** Whatever's filled in, `{}`, `{name}` or `{name:?}`, it's a gap. */
  const plain = (text: string): string => text.replace(/\{[^{}\n"]*\}/g, "{}");
  const FORMAT = String.raw`\s*(?:format!\(\s*)?`;
  const SAID = [String.raw`Error::known\(\s*"[a-z-]+",`, String.raw`Some\(`, String.raw`unwrap_or_else\(\|\|`, String.raw`importer_error\([^,]+,[^,]+,`].map((before) => regex(before + FORMAT + TEXT));
  const said = new Map<string, string>();
  for (const [file, source] of files) for (const way of SAID) for (const [, text] of source.matchAll(way)) if (/[A-Z]/.test(text) && text.includes(" ")) said.set(text, file);

  it("says nothing that isn't there in German", () => {
    expect([files.length > 20, said.size > 40]).toEqual([true, true]);
    const known = new Set(Object.keys({ ...de, ...rust }).map(plain));
    expect([...said].filter(([text]) => !known.has(plain(text))).map(([text, file]) => `${file}: ${text}`)).toEqual([]);
  });
  it("says everything that's there in German", () => {
    const all = files.map(([, source]) => plain(source)).join("\n");
    expect(Object.keys(rust).filter((text) => !all.includes(`"${plain(text)}`))).toEqual([]);
  });
  it("says it with the same gaps", () => {
    expect(Object.entries(rust).filter(([english, german]) => !german.trim() || gaps(english) !== gaps(german))).toEqual([]);
  });
});
