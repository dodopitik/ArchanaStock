import type { SupabaseClient } from "@supabase/supabase-js";
import { collectCompleteData, IncompleteDataError, type Pagination } from "./complete-data";
import { REVISION_HEADER } from "./workspace-snapshot";

export const DATA_PAGE_SIZE = 250;
export const PRIVATE_DATA_HEADERS = { "Cache-Control": "private, no-store, max-age=0" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Table = "hats" | "expenses";
type DataRow = { id: string; [key: string]: unknown };
type WorkspacePage = { pagination: Pagination } & Partial<Record<Table, DataRow[]>>;
type WorkspaceCount = { total: number; snapshotAt: string; revision?: string };

export async function workspaceRevision(client: SupabaseClient, workspaceId: string) {
  const result = await client.rpc("archana_workspace_revision", { p_workspace_id: workspaceId });
  // Read-only compatibility while migration is pending. Mutations never fall back to non-atomic writes.
  if (result.error?.code === "PGRST202") return undefined;
  if (result.error || typeof result.data !== "string" || !/^\d+$/.test(result.data)) throw new IncompleteDataError("Gagal memeriksa revisi database.");
  return result.data;
}

export async function confirmedWrite(request: Request, client: SupabaseClient, workspaceId: string, result: unknown) {
  const headers = new Headers(PRIVATE_DATA_HEADERS);
  if (request.headers.has(REVISION_HEADER)) {
    // A failed verification must never turn an already committed write into a failed save.
    const revision = await workspaceRevision(client, workspaceId).catch(() => undefined);
    if (revision !== undefined) headers.set(REVISION_HEADER, revision);
  }
  return Response.json(result, { headers });
}

export async function readWorkspacePage(
  client: SupabaseClient, table: Table, workspaceId: string, params: URLSearchParams,
): Promise<WorkspacePage | WorkspaceCount> {
  const after = params.get("after");
  const revision = await workspaceRevision(client, workspaceId);
  const snapshotAt = params.get("snapshot") || new Date().toISOString();
  if (params.has("revision") && params.get("revision") !== revision) throw new IncompleteDataError();
  const checkRevision = async () => {
    if (await workspaceRevision(client, workspaceId) !== revision) throw new IncompleteDataError();
  };
  if (!Number.isFinite(Date.parse(snapshotAt)) || (after && !UUID.test(after))) {
    throw new Error("Parameter halaman data tidak valid.");
  }
  const baseCount = () => client.from(table).select("id", { count: "exact", head: true })
    .eq("user_id", workspaceId).lte("created_at", snapshotAt);
  if (params.get("countOnly") === "1") {
    const { count, error } = await baseCount();
    if (error) throw new Error(error.message);
    if (count === null) throw new IncompleteDataError();
    await checkRevision();
    return { total: count, snapshotAt, revision };
  }
  let query = client.from(table).select("*", { count: "exact" })
    .eq("user_id", workspaceId).lte("created_at", snapshotAt)
    .order("id", { ascending: true }).limit(DATA_PAGE_SIZE);
  if (after) query = query.gt("id", after);
  const [page, fullCount] = await Promise.all([query, after ? baseCount() : null]);
  if (page.error) throw new Error(page.error.message);
  if (page.count === null || !page.data || (page.count > 0 && !page.data.length)) {
    throw new IncompleteDataError();
  }
  const totalResult = fullCount ?? page;
  if (totalResult.error) throw new Error(totalResult.error.message);
  if (totalResult.count === null) throw new IncompleteDataError();
  await checkRevision();
  return {
    [table]: page.data,
    pagination: {
      snapshotAt, total: totalResult.count, revision,
      nextCursor: page.data.length < page.count ? String(page.data.at(-1)!.id) : null,
    },
  };
}

/** Also used by the backup/verification CLI; no unpaginated reads. */
export async function readCompleteWorkspace<T extends { id: string }>(
  client: SupabaseClient, table: Table, workspaceId: string, snapshotAt?: string, revision?: string,
) {
  return collectCompleteData<T>(async (cursor, snapshot, version) => {
    const params = new URLSearchParams();
    if (cursor) params.set("after", cursor);
    if (snapshot) params.set("snapshot", snapshot);
    if (version !== undefined) params.set("revision", version);
    const result = await readWorkspacePage(client, table, workspaceId, params);
    if (!("pagination" in result)) throw new IncompleteDataError();
    return { rows: result[table] as T[], pagination: result.pagination };
  }, async (snapshot, version) => {
    const params = new URLSearchParams({ snapshot, countOnly: "1" });
    if (version !== undefined) params.set("revision", version);
    const result = await readWorkspacePage(client, table, workspaceId,
      params);
    if (!("total" in result)) throw new IncompleteDataError();
    return result.total;
  }, snapshotAt, revision);
}

/** Existing tabs expect GET without parameters to contain the entire collection. */
export async function readWorkspaceResponse(
  client: SupabaseClient, table: Table, workspaceId: string, params: URLSearchParams,
) {
  if (params.get("paged") === "1" || params.has("after") || params.get("countOnly") === "1") {
    return readWorkspacePage(client, table, workspaceId, params);
  }
  const result = await readCompleteWorkspace<DataRow>(client, table, workspaceId, params.get("snapshot") || undefined);
  const orderField = table === "hats" ? "created_at" : "expense_date";
  result.rows.sort((a, b) => String(b[orderField] || "").localeCompare(String(a[orderField] || "")) || b.id.localeCompare(a.id));
  const response = {
    [table]: result.rows, complete: true,
    pagination: { total: result.total, snapshotAt: result.snapshotAt, revision: result.revision, nextCursor: null },
  };
  // Ask old clients to reload before reaching the hosting response-size limit.
  // Never "solve" an oversized response by returning only some records.
  if (new TextEncoder().encode(JSON.stringify(response)).byteLength > 3_500_000) {
    throw new Error("Aplikasi sudah diperbarui. Muat ulang halaman untuk memuat seluruh data secara bertahap.");
  }
  return response;
}
