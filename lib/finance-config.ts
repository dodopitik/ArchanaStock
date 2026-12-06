import { validDate } from "./hat-guards";
import { businessDate } from "./api-input";

export type FinanceConfig = { persenPutarModal: number; persenOwner: number; persenTabungan: number };
export type FinanceConfigEntry = FinanceConfig & { berlakuMulai: string };
export const DEFAULT_FINANCE_CONFIG: FinanceConfig = { persenPutarModal: 70, persenOwner: 20, persenTabungan: 10 };

export function validFinanceConfig(value: unknown): value is FinanceConfigEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as FinanceConfigEntry;
  const percentages = [entry.persenPutarModal, entry.persenOwner, entry.persenTabungan];
  return validDate(entry.berlakuMulai) && percentages.every((part) => Number.isInteger(part) && part >= 0 && part <= 100) && percentages.reduce((a, b) => a + b, 0) === 100;
}

/** Later entry wins when the owner saves more than one configuration on the same date. */
export function getConfigForDate(date: string | null, history: FinanceConfigEntry[]): FinanceConfig {
  if (!date) return DEFAULT_FINANCE_CONFIG;
  let match: FinanceConfigEntry | undefined;
  for (const entry of history) if (validFinanceConfig(entry) && entry.berlakuMulai <= date && (!match || entry.berlakuMulai >= match.berlakuMulai)) match = entry;
  return match || DEFAULT_FINANCE_CONFIG;
}
export function getCurrentConfig(history: FinanceConfigEntry[], date = businessDate()): FinanceConfig {
  return getConfigForDate(date, history);
}
