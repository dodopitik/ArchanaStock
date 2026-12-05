export type Pagination = {
  snapshotAt: string;
  total: number;
  nextCursor: string | null;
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
  fetchPage: (cursor: string | null, snapshotAt?: string) => Promise<DataPage<T>>,
  verifyCount: (snapshotAt: string) => Promise<number>,
  snapshotAt?: string,
) {
  const rows: T[] = [];
  const ids = new Set<string>();
  let cursor: string | null = null;
  let expected: number | undefined;
  let snapshot = snapshotAt;

  do {
    const page = await fetchPage(cursor, snapshot);
    const meta = page.pagination;
    if (!meta || !Number.isSafeInteger(meta.total) || meta.total < 0 ||
        !Number.isFinite(Date.parse(meta.snapshotAt)) ||
        (snapshot && snapshot !== meta.snapshotAt) ||
        (expected !== undefined && expected !== meta.total) || !Array.isArray(page.rows)) {
      throw new IncompleteDataError();
    }
    snapshot = meta.snapshotAt;
    expected = meta.total;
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

  if (!snapshot || rows.length !== expected || await verifyCount(snapshot) !== expected) {
    throw new IncompleteDataError();
  }
  return { rows, total: expected, snapshotAt: snapshot, complete: true as const };
}

export async function fetchCompleteData<T extends { id: string }>(
  endpoint: string,
  key: string,
  token: string,
  signal?: AbortSignal,
  snapshotAt?: string,
) {
  async function read(params: URLSearchParams) {
    const response = await fetch(`${endpoint}?${params}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Gagal memuat data dari server.");
    return result;
  }
  return collectCompleteData<T>(async (cursor, snapshot) => {
    const params = new URLSearchParams({ paged: "1" });
    if (cursor) params.set("after", cursor);
    if (snapshot) params.set("snapshot", snapshot);
    const result = await read(params);
    return { rows: result[key], pagination: result.pagination };
  }, async (snapshot) => {
    const result = await read(new URLSearchParams({ snapshot, countOnly: "1" }));
    return result.total;
  }, snapshotAt);
}
