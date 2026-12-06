import { loadEnvConfig } from "@next/env";
import { createClient } from "@supabase/supabase-js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readCompleteWorkspace } from "../lib/workspace-data";
import { auditWorkspace, type AuditHat, type AuditExpense } from "../lib/data-audit";

async function main() {
  loadEnvConfig(process.cwd());
  const args = process.argv.slice(2);
  const workspaceId = args[args.indexOf("--owner-id") + 1];
  if (!args.includes("--owner-id") || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(workspaceId || "")) throw new Error("Gunakan --owner-id UUID_PEMILIK [--repair].");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Konfigurasi Supabase server belum tersedia.");
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  async function read() {
    const hats = await readCompleteWorkspace<AuditHat>(client, "hats", workspaceId);
    const expenses = await readCompleteWorkspace<AuditExpense>(client, "expenses", workspaceId, hats.snapshotAt, hats.revision);
    return { hats: hats.rows, expenses: expenses.rows, snapshotAt: hats.snapshotAt, revision: hats.revision };
  }
  const before = await read();
  const audit = auditWorkspace(before.hats, before.expenses, workspaceId);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const folder = resolve("backups");
  await mkdir(folder, { recursive: true });
  const planFile = resolve(folder, `audit-${workspaceId}-${stamp}.json`);
  const plan = JSON.stringify({ workspaceId, ...before, audit }, null, 2);
  await writeFile(planFile, plan, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ stage: "before", ok: audit.ok, counts: audit.counts, summary: audit.summary,
    issues: Object.fromEntries([...new Set(audit.issues.map((issue) => issue.code))].map((code) => [code, audit.issues.filter((issue) => issue.code === code).length])),
    repairRows: audit.repairs.length, backup: planFile, sha256: createHash("sha256").update(plan).digest("hex") }, null, 2));
  if (!args.includes("--repair")) { if (!audit.ok) process.exitCode = 2; return; }
  // Sequential compare-and-set. Any conflict stops; rerunning is safe and creates a new backup.
  const journal = resolve(folder, `repair-${workspaceId}-${stamp}.json`);
  const completed: string[] = [];
  await writeFile(journal, JSON.stringify({ planFile, completed }), { flag: "wx", mode: 0o600 });
  for (const repair of audit.repairs) {
    const original = before.hats.find((hat) => hat.id === repair.id)!;
    const result = await client.from("hats").update(repair.after)
      .eq("user_id", workspaceId).eq("id", repair.id).eq("code", repair.before.code)
      .eq("stock_quantity", repair.before.stock_quantity).eq("status", original.status)
      .select("*").maybeSingle();
    if (result.error || !result.data) throw new Error(`Perbaikan berhenti pada ${repair.id}: ${result.error?.message || "data telah berubah"}. Lihat ${journal}.`);
    assert.deepEqual(result.data, { ...original, ...repair.after }, "Perubahan di luar kode/stok legacy terdeteksi");
    completed.push(repair.id);
    await writeFile(journal, JSON.stringify({ planFile, completed }));
  }
  const after = await read();
  const checked = auditWorkspace(after.hats, after.expenses, workspaceId);
  assert.deepEqual(checked.summary, audit.summary, "Omzet/modal/laba/jumlah unit berubah; periksa transaksi lain selama audit.");
  assert.equal(after.hats.length, before.hats.length, "Jumlah baris berubah selama audit.");
  await writeFile(resolve(folder, `verified-${workspaceId}-${stamp}.json`), JSON.stringify({ workspaceId, ...after, audit: checked }, null, 2), { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ stage: "after", repaired: completed.length, ok: checked.ok, counts: checked.counts, summary: checked.summary, issues: checked.issues }, null, 2));
  if (!checked.ok) process.exitCode = 2;
}
main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "Audit gagal."); process.exitCode = 1; });
