import { getWorkspace, jsonError, isOwner, parseStockQuantity, extractStoragePath, STORAGE_BUCKET } from "@/lib/supabase-admin";
import { randomUUID } from "node:crypto";
import { inventoryCode } from "@/lib/inventory-identity";
import { PRIVATE_DATA_HEADERS, readWorkspaceResponse } from "@/lib/workspace-data";
import { validDate, validRupiah, validateHatCorrection } from "@/lib/hat-guards";

type HatPayload = {
  code?: unknown;
  name?: unknown;
  cost_price?: unknown;
  stock_quantity?: unknown;
  status?: unknown;
  sold_price?: unknown;
  platform?: unknown;
  bought_at?: unknown;
  sold_at?: unknown;
  image_url?: unknown;
};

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

  const body = await request.json();
  const rows: HatPayload[] = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length) return jsonError("Tidak ada item yang dikirim.");

  if (rows.length > 250) return jsonError("Maksimal 250 produk per penyimpanan. Pisahkan daftar menjadi beberapa bagian.");
  if (rows.some((row) => row.status === "SOLD")) return jsonError("Catat penjualan melalui aksi SELL pada barang stok.");
  const safeRows = rows.map((row) => {
    const id = randomUUID();
    return {
      id,
      user_id: workspaceUserId,
      code: inventoryCode(id),
      name: String(row.name || "").trim(),
      cost_price: Number(row.cost_price || 0),
      stock_quantity: parseStockQuantity(row.stock_quantity),
      status: "AVAILABLE",
      sold_price: null,
      platform: "",
      bought_at: String(row.bought_at || new Date().toLocaleDateString("sv-SE")),
      sold_at: null,
      image_url: row.image_url ? String(row.image_url) : null,
    };
  });

  if (safeRows.some((row) => !row.name || !Number.isSafeInteger(row.cost_price) || row.cost_price <= 0 || row.cost_price > 2147483647)) {
    return jsonError("Kode, nama, dan harga modal wajib diisi.");
  }
  if (safeRows.some((row) => row.stock_quantity === null)) {
    return jsonError("Jumlah stok harus berupa bilangan bulat 0 atau lebih.");
  }
  if (safeRows.some((row) => !validDate(row.bought_at))) return jsonError("Tanggal pembelian tidak valid.");

  const { data, error } = await adminClient.from("hats").insert(safeRows).select("*");
  if (error) return jsonError(error.message);

  return Response.json({ hats: data || [] });
}

export async function PATCH(request: Request) {
  const { error: authError, workspaceUserId, adminClient, requester } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient) return jsonError(authError || "Unauthorized", 401);

  const body = await request.json();
  const id = String(body.id || "");
  const rawUpdates = body.updates || {};
  if (!id) return jsonError("ID topi wajib dikirim.");

  if (body.action === "SELL") {
    const soldPrice = Number(body.sale?.sold_price);
    const platform = String(body.sale?.platform || "").trim();
    const soldAt = String(body.sale?.sold_at || new Date().toLocaleDateString("sv-SE"));
    if (!validRupiah(soldPrice, 1)) return jsonError("Harga jual harus bilangan rupiah bulat lebih dari 0.");
    if (!validDate(soldAt)) return jsonError("Tanggal jual tidak valid.");

    const { data: inventoryHat, error: inventoryError } = await adminClient
      .from("hats")
      .select("*")
      .eq("id", id)
      .eq("user_id", workspaceUserId)
      .eq("status", "AVAILABLE")
      .single();
    if (inventoryError || !inventoryHat) return jsonError("Barang stok tidak ditemukan.", 404);

    const currentQuantity = Number(inventoryHat.stock_quantity || 0);
    if (currentQuantity < 1) return jsonError("Stok barang sudah habis.");

    const { data: sale, error: saleError } = await adminClient
      .from("hats")
      .insert({
        user_id: workspaceUserId,
        code: inventoryHat.code,
        name: inventoryHat.name,
        cost_price: inventoryHat.cost_price,
        stock_quantity: 0,
        status: "SOLD",
        sold_price: soldPrice,
        platform,
        bought_at: inventoryHat.bought_at,
        sold_at: soldAt,
        image_url: inventoryHat.image_url,
        inventory_hat_id: inventoryHat.id,
      })
      .select("*")
      .single();
    if (saleError || !sale) return jsonError(saleError?.message || "Gagal membuat laporan penjualan.");

    const { data: updatedInventory, error: updateError } = await adminClient
      .from("hats")
      .update({ stock_quantity: currentQuantity - 1 })
      .eq("id", id)
      .eq("user_id", workspaceUserId)
      .eq("stock_quantity", currentQuantity)
      .select("*")
      .maybeSingle();

    if (updateError || !updatedInventory) {
      await adminClient.from("hats").delete().eq("id", sale.id).eq("user_id", workspaceUserId);
      return jsonError(updateError?.message || "Stok berubah saat transaksi diproses. Silakan coba lagi.", 409);
    }

    return Response.json({ inventoryHat: updatedInventory, sale });
  }

  if (body.action === "RETURN") {
    if (!isOwner(requester)) return jsonError("Hanya Owner yang bisa menghapus laporan SOLD.", 403);

    const { data: sale, error: saleError } = await adminClient
      .from("hats")
      .select("*")
      .eq("id", id)
      .eq("user_id", workspaceUserId)
      .eq("status", "SOLD")
      .single();
    if (saleError || !sale) return jsonError("Laporan SOLD tidak ditemukan.", 404);

    if (!sale.inventory_hat_id) {
      const legacyQuantity = Math.max(0, Number(sale.stock_quantity || 0)) + 1;
      const { data: restoredHat, error: restoreError } = await adminClient
        .from("hats")
        .update({ status: "AVAILABLE", stock_quantity: legacyQuantity, sold_price: null, platform: "", sold_at: null })
        .eq("id", id)
        .eq("user_id", workspaceUserId)
        .select("*")
        .single();
      if (restoreError) return jsonError(restoreError.message);
      return Response.json({ inventoryHat: restoredHat, removedSaleId: null });
    }

    const { data: inventoryHat, error: inventoryError } = await adminClient
      .from("hats")
      .select("*")
      .eq("id", sale.inventory_hat_id)
      .eq("user_id", workspaceUserId)
      .eq("status", "AVAILABLE")
      .single();
    if (inventoryError || !inventoryHat) return jsonError("Barang asal transaksi tidak ditemukan.", 404);

    const currentQuantity = Number(inventoryHat.stock_quantity || 0);
    const { data: restoredInventory, error: restoreError } = await adminClient
      .from("hats")
      .update({ stock_quantity: currentQuantity + 1 })
      .eq("id", inventoryHat.id)
      .eq("user_id", workspaceUserId)
      .eq("stock_quantity", currentQuantity)
      .select("*")
      .maybeSingle();
    if (restoreError || !restoredInventory) return jsonError(restoreError?.message || "Stok berubah saat retur diproses. Silakan coba lagi.", 409);

    const { error: deleteError } = await adminClient.from("hats").delete().eq("id", sale.id).eq("user_id", workspaceUserId);
    if (deleteError) {
      await adminClient.from("hats").update({ stock_quantity: currentQuantity }).eq("id", inventoryHat.id).eq("user_id", workspaceUserId);
      return jsonError(deleteError.message);
    }

    return Response.json({ inventoryHat: restoredInventory, removedSaleId: sale.id });
  }

  const { data: target, error: targetError } = await adminClient.from("hats")
    .select("status").eq("id", id).eq("user_id", workspaceUserId).single();
  if (targetError || !target) return jsonError("Barang tidak ditemukan.", 404);
  const correctionError = validateHatCorrection(target.status, rawUpdates, isOwner(requester));
  if (correctionError) return jsonError(correctionError, target.status === "SOLD" && !isOwner(requester) ? 403 : 400);

  // Whitelist: hanya field yang boleh di-update dari client.
  const allowedFields = ["name", "cost_price", "stock_quantity", "sold_price", "platform", "sold_at", "image_url"];
  const updates: Record<string, unknown> = {};
  for (const key of allowedFields) {
    if (key in rawUpdates) {
      updates[key] = rawUpdates[key];
    }
  }

  if ("stock_quantity" in updates) {
    const stockQuantity = parseStockQuantity(updates.stock_quantity);
    if (stockQuantity === null) return jsonError("Jumlah stok harus berupa bilangan bulat 0 atau lebih.");
    updates.stock_quantity = stockQuantity;
  }

  if (Object.keys(updates).length === 0) return jsonError("Tidak ada field valid untuk di-update.");

  const { data, error } = await adminClient
    .from("hats")
    .update(updates)
    .eq("id", id)
    .eq("user_id", workspaceUserId)
    .eq("status", target.status)
    .select("*")
    .single();

  if (error) return jsonError(error.message);

  return Response.json({ hat: data });
}

export async function DELETE(request: Request) {
  const { error: authError, workspaceUserId, adminClient, requester } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient) return jsonError(authError || "Unauthorized", 401);
  if (!isOwner(requester)) return jsonError("Hanya Owner yang bisa menghapus barang stok.", 403);

  const { id } = await request.json();
  if (!id) return jsonError("ID topi wajib dikirim.");

  const { data: hat, error: lookupError } = await adminClient
    .from("hats")
    .select("image_url,status")
    .eq("id", id)
    .eq("user_id", workspaceUserId)
    .single();
  if (lookupError || !hat) return jsonError("Barang tidak ditemukan.", 404);
  if (hat.status === "SOLD") return jsonError("Penjualan tidak boleh dihapus lewat stok. Gunakan retur pada laporan.", 409);
  const history = await adminClient.from("hats").select("id", { count: "exact", head: true })
    .eq("user_id", workspaceUserId).eq("inventory_hat_id", id);
  if (history.error || history.count === null) return jsonError("Gagal memeriksa riwayat penjualan.", 503);
  if (history.count > 0) return jsonError("Barang memiliki riwayat penjualan. Ubah jumlah stok menjadi 0 jika sudah tidak tersedia.", 409);
  const { data: removed, error } = await adminClient.from("hats").delete().eq("id", id).eq("user_id", workspaceUserId)
    .eq("status", "AVAILABLE").select("id").maybeSingle();
  if (error) return jsonError(error.message);
  if (!removed) return jsonError("Data barang berubah. Muat ulang sebelum menghapus.", 409);

  const storagePath = extractStoragePath(hat?.image_url);
  if (storagePath) {
    const { count } = await adminClient
      .from("hats")
      .select("id", { count: "exact", head: true })
      .eq("user_id", workspaceUserId)
      .eq("image_url", hat!.image_url);

    if (count === 0) {
      await adminClient.storage.from(STORAGE_BUCKET).remove([storagePath]);
    }
  }

  return Response.json({ ok: true });
}
