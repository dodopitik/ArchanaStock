import { confirmedWrite, PRIVATE_DATA_HEADERS, readWorkspaceResponse } from "@/lib/workspace-data";
import { getWorkspace, jsonError, isOwner } from "@/lib/supabase-admin";
import { validDate, validRupiah } from "@/lib/hat-guards";
import { readJsonObject, businessDate, validUUID, databaseError } from "@/lib/api-input";

export async function GET(request: Request) {
  const { error: authError, workspaceUserId, adminClient } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient) return jsonError(authError || "Unauthorized", 401);

  try {
    const result = await readWorkspaceResponse(adminClient, "expenses", workspaceUserId, new URL(request.url).searchParams);
    return Response.json(result, { headers: PRIVATE_DATA_HEADERS });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Gagal memuat pengeluaran lengkap.", 503);
  }
}

export async function POST(request: Request) {
  const { error: authError, workspaceUserId, adminClient, requester } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient) return jsonError(authError || "Unauthorized", 401);

  const body = await readJsonObject(request);
  if (!body) return jsonError("Kirim objek JSON yang valid.");
  const label = typeof body.label === "string" ? body.label.trim() : "";
  const amount = body.amount;
  const allowedTypes = ["owner_draw", "operational", "owner_capital", "savings_deposit", "savings_withdraw"];
  const type = body.type === undefined ? "operational" : body.type;
  if (typeof type !== "string" || !allowedTypes.includes(type)) return jsonError("Jenis transaksi tidak valid.");
  if (type !== "operational" && !isOwner(requester)) return jsonError("Hanya Owner yang bisa mencatat tarikan, talangan, dan transfer tabungan.", 403);
  const expenseDate = body.expense_date ?? businessDate();

  if (!label) return jsonError("Keterangan pengeluaran wajib diisi.");
  if (!validRupiah(amount, 1)) return jsonError("Jumlah pengeluaran harus bilangan rupiah bulat lebih dari 0.");
  if (!validDate(expenseDate)) return jsonError("Tanggal pengeluaran tidak valid.");
  if (!validUUID(body.request_id)) return jsonError("ID transaksi wajib dikirim. Muat ulang aplikasi.");

  const { data, error } = await adminClient.rpc("archana_add_expense", {
    p_workspace_id: workspaceUserId, p_label: label, p_amount: amount, p_type: type,
    p_expense_date: expenseDate, p_request_id: body.request_id, p_actor_id: requester!.id,
  });

  if (error) return databaseError(error);

  return confirmedWrite(request, adminClient, workspaceUserId, data);
}

export async function DELETE(request: Request) {
  const { error: authError, workspaceUserId, adminClient, requester } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient) return jsonError(authError || "Unauthorized", 401);
  if (!isOwner(requester)) return jsonError("Hanya Owner yang bisa menghapus pengeluaran.", 403);

  const body = await readJsonObject(request);
  if (!body || !validUUID(body.id)) return jsonError("ID pengeluaran tidak valid.");
  const id = body.id;

  const { data, error } = await adminClient.from("expenses").delete().eq("id", id).eq("user_id", workspaceUserId).select("id").maybeSingle();
  if (error) return jsonError(error.message);
  // A second delete is a successful no-op, but cannot certify a one-row change.
  if (!data) return Response.json({ ok: true }, { headers: PRIVATE_DATA_HEADERS });
  return confirmedWrite(request, adminClient, workspaceUserId, { ok: true });
}
