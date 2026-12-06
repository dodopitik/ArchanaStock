import { loadEnvConfig } from "@next/env";
import { createClient } from "@supabase/supabase-js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { createHash } from "node:crypto";
import { readCompleteWorkspace } from "../lib/workspace-data";
import { summarizeFinancialData } from "../lib/financial-summary";

type Hat = { id: string; status: string; cost_price: number; sold_price: number | null; stock_quantity: number };
type Expense = { id: string; amount: number; type: string };

async function main() {
  loadEnvConfig(process.cwd());
  const args = process.argv.slice(2);
  const workspaceIndex = args.indexOf("--owner-id");
  const workspaceId = workspaceIndex >= 0 ? args[workspaceIndex + 1] : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId || "")) {
    throw new Error("Gunakan --owner-id UUID_PEMILIK. Tambahkan --verify-only untuk pemeriksaan tanpa membuat file.");
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Konfigurasi Supabase server belum tersedia.");
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const hats = await readCompleteWorkspace<Hat>(client, "hats", workspaceId);
  const expenses = await readCompleteWorkspace<Expense>(client, "expenses", workspaceId, hats.snapshotAt, hats.revision);
  const summary = summarizeFinancialData(hats.rows, expenses.rows);
  // Independent status counts detect accidentally missing SOLD or AVAILABLE records.
  const counts = await Promise.all(["SOLD", "AVAILABLE"].map((status) => client.from("hats")
    .select("id", { count: "exact", head: true }).eq("user_id", workspaceId)
    .lte("created_at", hats.snapshotAt).eq("status", status)));
  if (counts.some((r) => r.error || r.count === null) || counts[0].count !== summary.soldCount ||
      counts[0].count! + counts[1].count! !== hats.total) throw new Error("Jumlah database berubah saat diperiksa. Jalankan ulang.");
  const backup = {
    format: "archana-stock-backup", version: 1, exportedAt: new Date().toISOString(),
    snapshotAt: hats.snapshotAt, revision: hats.revision, workspaceId, complete: true,
    counts: { hats: hats.total, expenses: expenses.total }, summary,
    hats: hats.rows, expenses: expenses.rows,
  };
  console.log(JSON.stringify({ complete: true, snapshotAt: hats.snapshotAt, counts: backup.counts, summary }, null, 2));
  if (args.includes("--verify-only")) return;
  const outputIndex = args.indexOf("--output");
  const file = resolve(outputIndex >= 0 ? args[outputIndex + 1] :
    `backups/archana-stock-${workspaceId}-${backup.exportedAt.replace(/[:.]/g, "-")}.json`);
  const contents = JSON.stringify(backup, null, 2);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, contents, { flag: "wx", mode: 0o600 });
  console.log(`Cadangan lengkap: ${file}`);
  console.log(`SHA256: ${createHash("sha256").update(contents).digest("hex")}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Pemeriksaan data gagal.");
  process.exitCode = 1;
});
