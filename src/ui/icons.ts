/* icons.ts: osu!mate's pictures. Each is drawn on 24 × 24 in the text's colour, from a few shapes in a
 * short notation, one after another with ";":
 *   M…          a line, as in an SVG path
 *   o x y r     a circle
 *   r x y w h c a box with round corners
 * "*" in front fills the shape, "~" fills it softly under its line, "-" draws it thinly. */

const DRAWN = {
  // where one goes
  home: "M3.5 11.5 12 4l8.5 7.5;M6 9.8V20h12V9.8;M12 20v-5",
  library: "r 3.5 8 12.5 12.5 3;M8 4.5h9.5a3 3 0 0 1 3 3V17;*o 9.7 14.2 2",
  collection: "r 3.5 11 17 9.5 3;M6 7.5h12;M8.5 4h7",
  compass: "o 12 12 8.7;*M15.8 8.2l-2.3 5.3-5.3 2.3 2.3-5.3z",
  trend: "M3.5 17.5l5.7-6 4 3.6 7-8.1;M15.5 7h4.7v4.7",
  clock: "o 12 12 8.7;M12 7v5.2l3.4 2",
  calendar: "r 3.8 5.5 16.4 15 3;M3.8 10.5h16.4;M8 3.2v4;M16 3.2v4",
  flag: "M5.5 21V3.8;M5.5 4.5c4.5-2 7.5 2 13 0v9.5c-5.5 2-8.5-2-13 0",
  metronome: "M9.5 3.5h5l4 17h-13z;M12 16l6-9.5;M6.6 16h10.8",
  drive: "r 3.5 13.5 17 7 2.5;M5 13.5 7.6 4.5h8.8l2.6 9;*o 16.8 17 1.2",
  radar: "-M12 3.2 20 9l-3 9.4H7L4 9z;~M12 7.4l4.4 2.8-1.2 5.6-4.6.4-2.9-6z",
  settings: "o 12 12 3.2;M12 3v2.6;M12 18.4V21;M3 12h2.6;M18.4 12H21;M5.6 5.6l1.9 1.9;M16.5 16.5l1.9 1.9;M5.6 18.4l1.9-1.9;M16.5 7.5l1.9-1.9",
  user: "o 12 8 4;M4.2 20.5c1-4 4-6 7.8-6s6.8 2 7.8 6",

  // what one does
  search: "o 10.7 10.7 6.7;M15.7 15.7l4.8 4.8",
  x: "M6 6l12 12;M18 6 6 18",
  check: "M4.8 12.8l4.7 4.7L19.2 7",
  plus: "M12 5v14;M5 12h14",
  minus: "M5 12h14",
  copy: "r 8.5 8.5 12 12 3;M5.5 15.5a2 2 0 0 1-2-2v-7a3 3 0 0 1 3-3h7a2 2 0 0 1 2 2",
  download: "M12 3.8v11.4;M7 10.5l5 5 5-5;M4.5 20.2h15",
  external: "M13.5 4H20v6.5;M20 4l-9 9;M17.5 14v3.5a3 3 0 0 1-3 3h-8a3 3 0 0 1-3-3v-8a3 3 0 0 1 3-3H10",
  link: "M9.5 14.5l5-5;M11 7l1.8-1.8a4.2 4.2 0 0 1 6 6L17 13;M13 17l-1.8 1.8a4.2 4.2 0 0 1-6-6L7 11",
  refresh: "M20 12a8 8 0 1 1-2.6-5.9L20 8.5;M20 3.8v4.7h-4.7",
  trash: "M4 6.8h16;M9 6.8V4h6v2.8;M6 6.8l1 13.7h10l1-13.7;M12 11v5.5",
  folder: "M3.5 17.5v-11a2 2 0 0 1 2-2h4l2.3 2.7h6.7a2 2 0 0 1 2 2v8.3a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
  sliders: "M4 7.5h7;M17 7.5h3;o 14 7.5 2.7;M4 16.5h3;M13 16.5h7;o 10 16.5 2.7",
  sort: "M7.5 4.5v15l-3.5-3.7;M16.5 19.5v-15L20 8.2",
  more: "*o 5.5 12 1.6;*o 12 12 1.6;*o 18.5 12 1.6",
  "more-vert": "*o 12 5.5 1.6;*o 12 12 1.6;*o 12 18.5 1.6",
  grid: "r 4 4 6.8 6.8 2;r 13.2 4 6.8 6.8 2;r 4 13.2 6.8 6.8 2;r 13.2 13.2 6.8 6.8 2",
  rows: "M4 6h16;M4 12h16;M4 18h10",
  sidebar: "r 3.5 4.5 17 15 3;M9.5 4.5v15",
  eye: "M2.5 12c2.6-4.4 5.8-6.6 9.5-6.6s6.9 2.2 9.5 6.6c-2.6 4.4-5.8 6.6-9.5 6.6S5.1 16.4 2.5 12z;*o 12 12 2.6",
  "eye-off": "M6.5 6.8C5 7.9 3.7 9.7 2.5 12c2.6 4.4 5.8 6.6 9.5 6.6 1.9 0 3.7-.6 5.3-1.8;M10.5 5.5c4.4-.5 8 1.6 11 6.5l-1.8 2.7;M4 4l16 16",
  fullscreen: "M4 9.5V4h5.5;M14.5 4H20v5.5;M20 14.5V20h-5.5;M9.5 20H4v-5.5",
  "fullscreen-exit": "M9.5 4v5.5H4;M20 9.5h-5.5V4;M14.5 20v-5.5H20;M4 14.5h5.5V20",

  // directions
  "arrow-left": "M20 12H4.5;M10.5 5.8 4.3 12l6.2 6.2",
  "arrow-right": "M4 12h15.5;M13.5 5.8l6.2 6.2-6.2 6.2",
  "arrow-up": "M12 20V4.5;M5.8 10.5 12 4.3l6.2 6.2",
  "arrow-down": "M12 4v15.5;M5.8 13.5l6.2 6.2 6.2-6.2",
  "chevron-up": "M6.5 14.8 12 9.3l5.5 5.5",
  "chevron-down": "M6.5 9.3l5.5 5.5 5.5-5.5",
  "chevron-left": "M14.8 6.5 9.3 12l5.5 5.5",
  "chevron-right": "M9.3 6.5l5.5 5.5-5.5 5.5",

  // what things are
  similar: "~r 3.5 9.5 11 11 3;M9 6.5a3 3 0 0 1 3-3h5.5a3 3 0 0 1 3 3V12a3 3 0 0 1-3 3",
  music: "o 6.8 17.6 2.8;o 17 15.4 2.8;M9.6 17.6V6.4l10.2-2.2v11.2",
  star: "M12 3.6l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6-4.4-4.2 6-.8z",
  "star-fill": "*M12 3.6l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6-4.4-4.2 6-.8z",
  heart: "M12 20C6.5 16 3.5 12.7 3.5 9.2A4.6 4.6 0 0 1 12 6.9a4.6 4.6 0 0 1 8.5 2.3c0 3.5-3 6.8-8.5 10.8z",
  "heart-fill": "*M12 20C6.5 16 3.5 12.7 3.5 9.2A4.6 4.6 0 0 1 12 6.9a4.6 4.6 0 0 1 8.5 2.3c0 3.5-3 6.8-8.5 10.8z",
  tag: "M3.8 12.5V5.8a2 2 0 0 1 2-2h6.7l8 8a2 2 0 0 1 0 2.8l-5.9 5.9a2 2 0 0 1-2.8 0z;*o 8.3 8.3 1.4",
  info: "o 12 12 8.7;M12 11.2v5.3;*o 12 7.7 1.2",
  alert: "M12 3.8 21.2 20H2.8z;M12 10v4.4;*o 12 17.2 1.1",
  sun: "~o 12 12 4.2;M12 2.8v2;M12 19.2v2;M2.8 12h2;M19.2 12h2;M5.5 5.5l1.4 1.4;M17.1 17.1l1.4 1.4;M5.5 18.5l1.4-1.4;M17.1 6.9l1.4-1.4",
  moon: "~M20.2 14.6A8.6 8.6 0 1 1 9.4 3.8a7 7 0 0 0 10.8 10.8z",

  // the music
  play: "*M7.5 4.8v14.4L19.5 12z",
  pause: "*r 6 4.8 4 14.4 1.4;*r 14 4.8 4 14.4 1.4",
  "skip-back": "*M18.5 5.8v12.4L8.6 12z;M5.6 5.6v12.8",
  "skip-forward": "*M5.5 5.8v12.4l9.9-6.2z;M18.4 5.6v12.8",
  shuffle: "M3.5 7H7c5 0 5 10 10 10h3.5;M3.5 17H7c1.7 0 2.8-1.1 3.7-2.6;M13.3 9.6C14.2 8.1 15.3 7 17 7h3.5;M17.7 4.2 20.5 7l-2.8 2.8;M17.7 14.2l2.8 2.8-2.8 2.8",
  repeat: "M4 11.5V10a3 3 0 0 1 3-3h12.5;M16.7 4.2 19.5 7l-2.8 2.8;M20 12.5V14a3 3 0 0 1-3 3H4.5;M7.3 14.2 4.5 17l2.8 2.8",
  "repeat-one": "M4 11.5V10a3 3 0 0 1 3-3h12.5;M16.7 4.2 19.5 7l-2.8 2.8;M20 12.5V14a3 3 0 0 1-3 3H4.5;M7.3 14.2 4.5 17l2.8 2.8;-M11 10.7l1.5-1v4.8",
  volume: "~M3.8 9.5h3.7L12.5 5.2v13.6l-5-4.3H3.8z;M15.8 9a4.4 4.4 0 0 1 0 6;M18.5 6.3a8.2 8.2 0 0 1 0 11.4",
  "volume-low": "~M3.8 9.5h3.7L12.5 5.2v13.6l-5-4.3H3.8z;M15.8 9a4.4 4.4 0 0 1 0 6",
  "volume-off": "~M3.8 9.5h3.7L12.5 5.2v13.6l-5-4.3H3.8z;M16 9.5l5 5;M21 9.5l-5 5",

  // the four games: a circle to click, a drum, a fruit, keys
  "mode-0": "o 12 12 8.7;*o 12 12 3.4",
  "mode-1": "o 12 12 8.7;o 12 12 4.6;M12 7.4v9.2",
  "mode-2": "~o 12 13.8 6.7;M12 7.1C12 4.8 13.4 3.4 15.8 3.2",
  "mode-3": "r 3.5 3.5 17 17 4;M8 7.5v4.5;M12 10v4.5;M16 12.5V17",

  // the window's own buttons
  "win-min": "-M6.5 12h11",
  "win-max": "-r 6.5 6.5 11 11 2",
  "win-restore": "-r 6.5 9 8.5 8.5 2;-M9.5 6.5h5a3 3 0 0 1 3 3v5",
  "win-close": "-M7 7l10 10;-M17 7 7 17",

  // large ones, with nothing around them
  "lanes-duo": "~r 3 3 18 18 5;*r 6 13 2.7 2 1;*r 9.2 10.2 2.7 2 1;*r 12.4 7.4 2.7 2 1;*r 15.6 5.5 2.7 6 1.2;-M6 17.8h12.3",
  "search-duo": "~o 10.7 10.7 6.7;M15.7 15.7l4.8 4.8",
  "collection-duo": "~r 3.5 11 17 9.5 3;M6 7.5h12;M8.5 4h7",
} as const;

export type IconName = keyof typeof DRAWN;

const LINE = 'fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width=';
const LOOKS: Record<string, string> = {
  "": `${LINE}"1.9"`,
  "-": `${LINE}"1.2"`,
  "*": 'fill="currentColor" stroke="currentColor" stroke-linejoin="round" stroke-width="1"',
  "~": 'fill="currentColor" fill-opacity=".2" stroke="currentColor" stroke-linejoin="round" stroke-width="1.9"',
};

function shape(notation: string): string {
  const [, look, what] = /^([*~-]?)(.+)$/.exec(notation)!;
  const [kind, ...n] = what.split(" ");
  const form = kind === "o" ? `circle cx="${n[0]}" cy="${n[1]}" r="${n[2]}"`
    : kind === "r" ? `rect x="${n[0]}" y="${n[1]}" width="${n[2]}" height="${n[3]}" rx="${n[4]}"`
    : `path d="${what}"`;
  return `<${form} ${LOOKS[look]}/>`;
}

/** Puts all of them into the page once; `icon` only points at them. */
export function injectIconSprite(): void {
  const id = "icons";
  if (document.getElementById(id)) return;
  const all = Object.entries(DRAWN).map(([name, drawn]) => `<symbol id="i-${name}" viewBox="0 0 24 24">${drawn.split(";").map(shape).join("")}</symbol>`);
  document.body.insertAdjacentHTML("afterbegin", `<svg id="${id}" width="0" height="0" style="position:absolute" aria-hidden="true">${all.join("")}</svg>`);
}

export const icon = (name: IconName, more = ""): string => `<svg class="${`ic ${more}`.trim()}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
