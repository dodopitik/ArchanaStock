export const validUUID = (value: unknown): value is string => typeof value === "string" && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);

export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const value = await request.json();
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

/** Business dates are always Jakarta dates, including on UTC hosting servers. */
export function businessDate(now = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function databaseError(error: { code?: string; message: string }) {
  if (error.code === "PGRST202") return Response.json({ error: "Pengaman database belum terpasang. Jalankan migrasi 20261206_inventory_integrity.sql sebelum memproses transaksi." }, { status: 503 });
  const status = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : ["23505", "23514", "23503", "40001", "40P01"].includes(error.code || "") ? 409 : 503;
  return Response.json({ error: error.message }, { status });
}
