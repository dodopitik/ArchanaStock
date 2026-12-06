export type Pagination = {
  snapshotAt: string;
  total: number;
  nextCursor: string | null;
  revision?: string;
};

export type DataPage<T> = { rows: T[]; pagination: Pagination };

export class IncompleteDataError extends Error {
  constructor(message = "Data berubah atau belum lengkap. Muat ulang sebelum membuat laporan.") {
    super(message);
    this.name = "IncompleteDataError";
  }
}

/** Never treat a short page as the end: the database can impose a smaller limit. */
export async function collectCompleteData<T extends { id: string }>(
  fetchPage: (cursor: string | null, snapshotAt?: string, revision?: string) => Promise<DataPage<T>>,
  verifyCount: (snapshotAt: string, revision?: string) => Promise<number>,
  snapshotAt?: string,
  expectedRevision?: string,
) {
  const rows: T[] = [];
  const ids = new Set<string>();
  let cursor: string | null = null;
  let expected: number | undefined;
  let snapshot = snapshotAt;
  let revision = expectedRevision;

  do {
    const page = await fetchPage(cursor, snapshot, revision);
    const meta = page.pagination;
    if (!meta || !Number.isSafeInteger(meta.total) || meta.total < 0 ||
        !Number.isFinite(Date.parse(meta.snapshotAt)) ||
        (snapshot && snapshot !== meta.snapshotAt) ||
        (expected !== undefined && expected !== meta.total) ||
        ((revision !== undefined || expected !== undefined) && revision !== meta.revision) ||
        (meta.revision !== undefined && !/^\d+$/.test(meta.revision)) || !Array.isArray(page.rows)) {
      throw new IncompleteDataError();
    }
    snapshot = meta.snapshotAt;
    expected = meta.total;
    revision = meta.revision;
    let previousId: string | null = cursor;
    for (const row of page.rows) {
      if (!row || typeof row.id !== "string" || !row.id || ids.has(row.id) ||
          (previousId !== null && row.id <= previousId)) throw new IncompleteDataError();
      ids.add(row.id);
      rows.push(row);
      previousId = row.id;
    }
    if (rows.length > expected ||
        (meta.nextCursor !== null && (!page.rows.length || meta.nextCursor !== previousId))) {
      throw new IncompleteDataError();
    }
    cursor = meta.nextCursor;
  } while (cursor !== null);

  if (!snapshot || rows.length !== expected || await verifyCount(snapshot, revision) !== expected) {
    throw new IncompleteDataError();
  }
  return { rows, total: expected, snapshotAt: snapshot, revision, complete: true as const };
}

function collectionReader<T extends { id: string }>(
  endpoint: string,
  key: string,
  token: string,
  signal?: AbortSignal,
) {
  async function read(params: URLSearchParams) {
    const response = await fetch(`${endpoint}?${params}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Gagal memuat data dari server.");
    return result;
  }
  async function page(cursor: string | null, snapshot?: string, version?: string): Promise<DataPage<T>> {
    const params = new URLSearchParams({ paged: "1" });
    if (cursor) params.set("after", cursor);
    if (snapshot) params.set("snapshot", snapshot);
    if (version !== undefined) params.set("revision", version);
    const result = await read(params);
    return { rows: result[key], pagination: result.pagination };
  }
  async function count(snapshot: string, version?: string): Promise<number> {
    const params = new URLSearchParams({ snapshot, countOnly: "1" });
    if (version !== undefined) params.set("revision", version);
    const result = await read(params);
    if (result.snapshotAt !== snapshot || result.revision !== version) throw new IncompleteDataError();
    return result.total;
  }
  return { page, count };
}

export function fetchCompleteData<T extends { id: string }>(
  endpoint: string, key: string, token: string, signal?: AbortSignal, snapshotAt?: string, revision?: string,
) {
  const reader = collectionReader<T>(endpoint, key, token, signal);
  return collectCompleteData(reader.page, reader.count, snapshotAt, revision);
}

export async function fetchWorkspaceSnapshot<H extends { id: string }, E extends { id: string }>(token: string, signal?: AbortSignal) {
  const hats = collectionReader<H>("/api/hats", "hats", token, signal);
  const first = await hats.page(null);
  if (!first.pagination) throw new IncompleteDataError();
  const { snapshotAt, revision } = first.pagination;
  // The first page anchors both collections. Their remaining pages and final
  // counts can now travel independently while checking the same server snapshot.
  const [stock, expenses] = await Promise.all([
    collectCompleteData((cursor, snapshot, version) => cursor ? hats.page(cursor, snapshot, version) : Promise.resolve(first), hats.count),
    fetchCompleteData<E>("/api/expenses", "expenses", token, signal, snapshotAt, revision),
  ]);
  if (stock.revision !== expenses.revision || stock.snapshotAt !== expenses.snapshotAt) throw new IncompleteDataError();
  return { hats: stock.rows, expenses: expenses.rows, snapshotAt, revision };
}
