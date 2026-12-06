import type { SupabaseClient } from "@supabase/supabase-js";

/** Read-only prerequisite for releasing the RPC-based server. Never creates test transactions. */
export async function checkReleaseReadiness(client: Pick<SupabaseClient, "rpc">) {
  const version = await client.rpc("archana_audit_version");
  if (version.error?.code === "PGRST202") {
    throw new Error("Rilis ditahan: migrasi 20261206_inventory_integrity.sql belum terpasang. Jangan rilis server baru sebelum migrasi berhasil.");
  }
  if (version.error) throw new Error("Rilis ditahan: versi pengaman database tidak dapat diperiksa.");
  if (version.data !== 1) throw new Error("Rilis ditahan: versi pengaman database tidak sesuai dengan aplikasi ini.");
  const revision = await client.rpc("archana_workspace_revision", { p_workspace_id: "00000000-0000-0000-0000-000000000000" });
  if (revision.error || typeof revision.data !== "string" || !/^\d+$/.test(revision.data)) {
    throw new Error("Rilis ditahan: fungsi revisi atau izin service role belum siap.");
  }
  return { ready: true as const, databaseVersion: version.data };
}
