import { getWorkspace, jsonError, isOwner, parseStockQuantity, extractStoragePath, STORAGE_BUCKET } from "@/lib/supabase-admin";
import { randomUUID } from "node:crypto";
import { inventoryCode } from "@/lib/inventory-identity";
import { confirmedWrite, PRIVATE_DATA_HEADERS, readWorkspaceResponse } from "@/lib/workspace-data";
import { validDate, validRupiah, validateHatCorrection } from "@/lib/hat-guards";
import { businessDate, databaseError, readJsonObject, validUUID } from "@/lib/api-input";

export async function GET(request: Request) {
  const { error: authError, workspaceUserId, adminClient } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient) return jsonError(authError || "Unauthorized", 401);
  try {
    const result = await readWorkspaceResponse(adminClient, "hats", workspaceUserId, new URL(request.url).searchParams);
    return Response.json(result, { headers: PRIVATE_DATA_HEADERS });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Gagal memuat stok lengkap.", 503);
  }
}

export async function POST(request: Request) {
  const { error: authError, workspaceUserId, adminClient } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient) return jsonError(authError || "Unauthorized", 401);
  const body = await readJsonObject(request);
  if (!body || !Array.isArray(body.rows) || !body.rows.length) return jsonError("Kirim objek JSON dengan daftar produk.");
  if (body.rows.length > 250) return jsonError("Maksimal 250 produk per penyimpanan.");
  const safeRows = [];
  for (const row of body.rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return jsonError("Data produk tidak valid.");
    if (row.status && row.status !== "AVAILABLE") return jsonError("Catat penjualan melalui aksi SELL pada barang stok.");
    if (typeof row.name !== "string" || !row.name.trim() || !validRupiah(row.cost_price, 1)) return jsonError("Nama dan harga modal rupiah bulat lebih dari 0 wajib diisi.");
    const stock_quantity = parseStockQuantity(row.stock_quantity);
    if (stock_quantity === null) return jsonError("Jumlah stok harus berupa bilangan bulat 0 atau lebih.");
    const bought_at = row.bought_at ?? businessDate();
    if (!validDate(bought_at)) return jsonError("Tanggal pembelian tidak valid.");
    if (row.image_url != null && typeof row.image_url !== "string") return jsonError("URL foto tidak valid.");
    const id = randomUUID();
    safeRows.push({ id, user_id: workspaceUserId, code: inventoryCode(id), name: row.name.trim(), cost_price: row.cost_price,
      stock_quantity, status: "AVAILABLE", sold_price: null, platform: "", bought_at, sold_at: null, image_url: row.image_url || null });
  }
  const { data, error } = await adminClient.from("hats").insert(safeRows).select("*");
  if (error) return databaseError(error);
  return confirmedWrite(request, adminClient, workspaceUserId, { hats: data || [] });
}

export async function PATCH(request: Request) {
  const { error: authError, workspaceUserId, adminClient, requester } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient || !requester) return jsonError(authError || "Unauthorized", 401);
  const body = await readJsonObject(request);
  if (!body || !validUUID(body.id)) return jsonError("ID topi tidak valid.");
  const id = body.id;
  if (body.action === "SELL" || body.action === "RETURN") {
    if (body.action === "RETURN" && !isOwner(requester)) return jsonError("Hanya Owner yang bisa melakukan retur.", 403);
    if (!validUUID(body.request_id)) return jsonError("ID transaksi wajib dikirim. Muat ulang aplikasi sebelum bertransaksi.");
    if (body.action === "SELL") {
      const sale = body.sale as Record<string, unknown> | undefined;
      if (!sale || !validRupiah(sale.sold_price, 1)) return jsonError("Harga jual harus bilangan rupiah bulat lebih dari 0.");
      if (!validDate(sale.sold_at)) return jsonError("Tanggal jual tidak valid.");
      if (typeof sale.platform !== "string") return jsonError("Platform tidak valid.");
      const { data, error } = await adminClient.rpc("archana_sell_hat", {
        p_workspace_id: workspaceUserId, p_inventory_id: id, p_sold_price: sale.sold_price,
        p_platform: sale.platform.trim(), p_sold_at: sale.sold_at, p_request_id: body.request_id, p_actor_id: requester.id,
      });
      if (error) return databaseError(error);
      return confirmedWrite(request, adminClient, workspaceUserId, data);
    }
    const { data, error } = await adminClient.rpc("archana_return_hat", {
      p_workspace_id: workspaceUserId, p_sale_id: id, p_request_id: body.request_id, p_actor_id: requester.id,
    });
    if (error) return databaseError(error);
    return confirmedWrite(request, adminClient, workspaceUserId, data);
  }
  if (body.action !== undefined) return jsonError("Aksi tidak dikenal.");
  if (!body.updates || typeof body.updates !== "object" || Array.isArray(body.updates)) return jsonError("Koreksi barang tidak valid.");
  const rawUpdates = body.updates as Record<string, unknown>;
  const { data: target, error: targetError } = await adminClient.from("hats")
    .select("*").eq("id", id).eq("user_id", workspaceUserId).single();
  if (targetError || !target) return jsonError("Barang tidak ditemukan.", 404);
  const correctionError = validateHatCorrection(target.status, rawUpdates, isOwner(requester), target.bought_at);
  if (correctionError) return jsonError(correctionError, target.status === "SOLD" && !isOwner(requester) ? 403 : 400);
  const allowedFields = ["name", "cost_price", "stock_quantity", "sold_price", "platform", "sold_at", "image_url"];
  const updates: Record<string, unknown> = {};
  for (const key of allowedFields) if (key in rawUpdates) updates[key] = typeof rawUpdates[key] === "string" ? rawUpdates[key].trim() : rawUpdates[key];
  if ("stock_quantity" in updates) {
    const stock = parseStockQuantity(updates.stock_quantity);
    if (stock === null) return jsonError("Jumlah stok harus berupa bilangan bulat 0 atau lebih.");
    if (!Number.isInteger(body.expected_stock_quantity) || body.expected_stock_quantity !== target.stock_quantity) return jsonError("Stok berubah sejak form dibuka. Muat ulang sebelum mengoreksi stok.", 409);
    updates.stock_quantity = stock;
  }
  if (!Object.keys(updates).length) return jsonError("Tidak ada field valid untuk di-update.");
  const { data, error } = await adminClient.from("hats").update(updates).eq("id", id).eq("user_id", workspaceUserId)
    .eq("status", target.status).eq("stock_quantity", target.stock_quantity).select("*").maybeSingle();
  if (error) return databaseError(error);
  if (!data) return jsonError("Data berubah saat koreksi. Muat ulang dan coba lagi.", 409);
  return confirmedWrite(request, adminClient, workspaceUserId, { hat: data });
}

export async function DELETE(request: Request) {
  const { error: authError, workspaceUserId, adminClient, requester } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient || !requester) return jsonError(authError || "Unauthorized", 401);
  if (!isOwner(requester)) return jsonError("Hanya Owner yang bisa menghapus barang stok.", 403);
  const body = await readJsonObject(request);
  if (!body || !validUUID(body.id)) return jsonError("ID topi tidak valid.");
  const { data, error } = await adminClient.rpc("archana_delete_hat", { p_workspace_id: workspaceUserId, p_hat_id: body.id, p_actor_id: requester.id });
  if (error) return databaseError(error);
  const hat = data?.hat;
  const storagePath = extractStoragePath(hat?.image_url);
  if (storagePath?.startsWith(`${workspaceUserId}/`)) {
    const { count, error: lookupError } = await adminClient.from("hats").select("id", { count: "exact", head: true })
      .eq("user_id", workspaceUserId).eq("image_url", hat.image_url);
    if (!lookupError && count === 0) await adminClient.storage.from(STORAGE_BUCKET).remove([storagePath]);
  }
  return confirmedWrite(request, adminClient, workspaceUserId, { ok: true });
}
