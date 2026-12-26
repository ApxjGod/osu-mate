/* What goes back and forth between the window and Rust. The names are those Rust writes. */
export type * from "./chart";
export type * from "./library";
export type * from "./plays";
export type * from "./settings";
export type * from "./web";

/** What Rust says when something went wrong. */
export interface ApiError {
  code: string;
  message: string;
}

/** Skins of osu!lazer: somebody's, or one of its own. */
export interface SkinList {
  skins: SkinEntry[];
  /** the one osu!lazer uses */
  selected: string | null;
  /** what files its own ones have */
  classic: string[];
  retro: string[];
  triangles: string[];
  argon: string[];
  argonPro: string[];
}
export interface SkinEntry {
  id: string;
  name: string;
  creator: string;
  kind: SkinKind;
  /** comes with osu!lazer */
  protected: boolean;
}
export type SkinKind = "legacy" | "classic" | "retro" | "triangles" | "argon" | "argon-pro";
