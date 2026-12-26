/* bridge.ts: how the window and Rust talk. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { fromRust } from "../i18n";
import type { ApiError } from "../types";

export const call = invoke;

/** For large answers, which come as bytes: that's a lot faster than letting Tauri take them apart. */
export async function read<T>(command: string, values?: Record<string, unknown>): Promise<T> {
  const answer = await invoke<ArrayBuffer | T>(command, values);
  return answer instanceof ArrayBuffer ? (JSON.parse(new TextDecoder().decode(answer)) as T) : answer;
}

/** Something Rust tells by itself: calls `heard` each time, until what's returned is called. */
export const hears = <T>(name: string) => (heard: (value: T) => void): Promise<() => void> => listen<T>(name, ({ payload }) => heard(payload));

/** Whatever went wrong, in the shape and language it can be shown in. */
export function asApiError(error: unknown): ApiError {
  const { code = "unknown", message } = (error ?? {}) as Partial<Record<keyof ApiError, unknown>>;
  return message === undefined ? { code: "unknown", message: `${error}` } : { code: `${code}`, message: fromRust(`${message}`) };
}
