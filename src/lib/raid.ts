import type { RaidArray } from "./types";

/** Kernel states in which an array does not serve its data normally. */
const BROKEN_STATES = ["inactive", "broken", "clear", "degraded", "faulty"];

/**
 * What is wrong with an array, or null while it is fine. A resting array goes
 * through many healthy states, so only the known bad ones count, plus a
 * missing disk whatever the state says.
 */
export function raidFault(array: RaidArray): string | null {
  const missing = array.degraded ?? 0;
  if (missing > 1) return `le faltan ${missing} discos`;
  if (missing === 1) return "le falta un disco";
  const state = (array.state ?? "").trim().toLowerCase();
  return BROKEN_STATES.includes(state) ? `no funciona (${state})` : null;
}
