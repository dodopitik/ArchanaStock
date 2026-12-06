import { summarizeFinancialData } from "./financial-summary";

export type DbHat = {
  id: string;
  code: string;
  name: string;
  cost_price: number;
  stock_quantity?: number | null;
  status: "AVAILABLE" | "SOLD";
  sold_price: number | null;
  platform: string | null;
  bought_at: string;
  sold_at: string | null;
  image_url: string | null;
  inventory_hat_id?: string | null;
  created_at?: string | null;
};

export type DbExpense = {
  id: string;
  label: string;
  amount: number;
  type: "owner_draw" | "operational" | "owner_capital" | "savings_deposit" | "savings_withdraw";
  expense_date: string;
};

export type WorkspaceSnapshot = {
  hats: DbHat[];
  expenses: DbExpense[];
  revision?: string;
  snapshotAt: string;
  needsFullCheck?: boolean;
};

type RowChanges<T> = { insert?: T[]; update?: T[]; remove?: string[] };
export type WorkspaceChanges = { hats?: RowChanges<DbHat>; expenses?: RowChanges<DbExpense> };
export const REVISION_HEADER = "X-Workspace-Revision";

function changedRows<T extends { id: string }>(current: T[], changes?: RowChanges<T>) {
  if (!changes) return current;
  const { insert = [], update = [], remove = [] } = changes;
  const rows = new Map(current.map(row => [row.id, row]));
  for (const row of insert) {
    if (!row?.id || rows.has(row.id)) return null;
    rows.set(row.id, row);
  }
  for (const row of update) {
    if (!rows.has(row.id)) return null;
    rows.set(row.id, row);
  }
  for (const id of remove) {
    if (!rows.delete(id)) return null;
  }
  return Array.from(rows.values());
}

// The database increments the workspace revision once per affected row, in the
// write transaction. Any unexplained change requires a fresh complete snapshot.
export function applyConfirmedChanges(base: WorkspaceSnapshot, revision: string | null, changes: WorkspaceChanges) {
  const count = Object.values(changes).reduce((n, table) =>
    n + (table.insert?.length ?? 0) + (table.update?.length ?? 0) + (table.remove?.length ?? 0), 0);
  if (!count) return null;
  const legacy = base.revision === undefined && revision === null;
  if (!legacy && (!base.revision || !revision || !/^\d+$/.test(revision) ||
      BigInt(base.revision) + BigInt(count) !== BigInt(revision))) return null;
  const hats = changedRows(base.hats, changes.hats);
  const expenses = changedRows(base.expenses, changes.expenses);
  if (!hats || !expenses) return null;
  summarizeFinancialData(hats, expenses);
  return { hats, expenses, revision: revision ?? undefined, needsFullCheck: legacy,
    snapshotAt: legacy ? base.snapshotAt : new Date().toISOString() };
}
