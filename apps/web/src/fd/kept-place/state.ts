import { useState } from "react";

const kept = new Map<string, unknown>();

/** A value kept for this session under a key naming the list and what it is of. */
export const keptValue = <Value>(key: string, initial: Value) =>
  kept.has(key) ? (kept.get(key) as Value) : initial;
/** A new session, for tests. */
export const forgetKeptValues = () => kept.clear();
export const keepValue = (key: string, value: unknown) => void kept.set(key, value);

/**
 * `useState` whose value outlives the component. Another key reads that key's own value; without
 * a key the value lasts as long as the component.
 */
export function useKeptState<Value>(key: string | undefined, initial: Value) {
  const read = () => (key === undefined ? initial : keptValue(key, initial));
  const [state, setState] = useState(() => ({ key, value: read() }));
  const value = state.key === key ? state.value : read();
  const set = (next: Value) => {
    if (key !== undefined) keepValue(key, next);
    setState({ key, value: next });
  };
  return [value, set] as const;
}
