import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");

test("background refresh retains the complete snapshot and visible workspace", () => {
  const refresh = page.slice(page.indexOf("const refreshData = useCallback"), page.indexOf("async function writeWorkspace"));
  assert.ok(refresh.includes("publishSnapshot(snapshot)"));
  assert.ok(refresh.includes("setDataLoading(true)"));
  assert.ok(!refresh.includes("snapshotRef.current = null"));
  assert.ok(!refresh.includes("setDataReady(false)"));
  assert.ok(page.includes("{dataReady && <>"));
  assert.ok(!page.includes("{!canUseFinancialData ? ("));
  assert.ok(!page.includes("Memuat dan memeriksa seluruh data"));
  assert.ok(!page.includes("Laporan tersedia setelah pemeriksaan selesai."));
});

test("background loading still guards writes and reports and exposes compact status on desktop and mobile", () => {
  assert.ok(page.includes("dataReady && !dataLoading && !dataError && !reportNeedsRefresh"));
  assert.ok(page.includes("writeBusy.current || dataLoading || !base"));
  assert.equal(page.match(/Menyinkronkan data\.\.\./g)?.length, 2);
  assert.ok(page.includes("Data terakhir tetap ditampilkan."));
  assert.ok(page.includes("disabled={dataLoading} onClick={() => void refreshData()}"));
});