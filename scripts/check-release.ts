import { loadEnvConfig } from "@next/env";
import { createClient } from "@supabase/supabase-js";
import { checkReleaseReadiness } from "../lib/release-readiness";

async function main() {
  loadEnvConfig(process.cwd());
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Rilis ditahan: konfigurasi Supabase server belum tersedia.");
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  console.log(JSON.stringify(await checkReleaseReadiness(client)));
}
main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "Pemeriksaan rilis gagal."); process.exitCode = 1; });
