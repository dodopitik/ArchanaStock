import { PRIVATE_DATA_HEADERS, readWorkspaceResponse } from "@/lib/workspace-data";
import { getWorkspace, jsonError, isOwner } from "@/lib/supabase-admin";
import { validDate } from "@/lib/hat-guards";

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
  const { error: authError, workspaceUserId, adminClient } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient) return jsonError(authError || "Unauthorized", 401);

  const body = await request.json();
  const label = String(body.label || "").trim();
  const amount = Number(body.amount || 0);
  const allowedTypes = ["owner_draw", "operational", "owner_capital", "savings_deposit", "savings_withdraw"];
  const type = allowedTypes.includes(body.type) ? body.type : "operational";
  const expenseDate = String(body.expense_date || new Date().toLocaleDateString("sv-SE"));

  if (!label) return jsonError("Keterangan pengeluaran wajib diisi.");
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2147483647) return jsonError("Jumlah pengeluaran harus bilangan rupiah bulat lebih dari 0.");
  if (!validDate(expenseDate)) return jsonError("Tanggal pengeluaran tidak valid.");

  const { data, error } = await adminClient
    .from("expenses")
    .insert({ user_id: workspaceUserId, label, amount, type, expense_date: expenseDate })
    .select("*")
    .single();

  if (error) return jsonError(error.message);

  return Response.json({ expense: data });
}

export async function DELETE(request: Request) {
  const { error: authError, workspaceUserId, adminClient, requester } = await getWorkspace(request);
  if (authError || !workspaceUserId || !adminClient) return jsonError(authError || "Unauthorized", 401);
  if (!isOwner(requester)) return jsonError("Hanya Owner yang bisa menghapus pengeluaran.", 403);

  const { id } = await request.json();
  if (!id) return jsonError("ID pengeluaran wajib dikirim.");

  const { error } = await adminClient.from("expenses").delete().eq("id", id).eq("user_id", workspaceUserId);
  if (error) return jsonError(error.message);

  return Response.json({ ok: true });
}
