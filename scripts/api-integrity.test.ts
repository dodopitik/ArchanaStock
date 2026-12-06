import assert from "node:assert/strict";
import test from "node:test";
import { fetchCompleteData } from "../lib/complete-data";
import { inventoryCode } from "../lib/inventory-identity";

test("API, Supabase SDK, and browser collector preserve complete scoped data and reject unsafe mutations", async (t) => {
  // Entire test is isolated from production: all requests, including auth, are mocked.
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://database.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-public-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  const hatsApi = await import("../app/api/hats/route");
  const expensesApi = await import("../app/api/expenses/route");
  const owner = "11111111-1111-4111-8111-111111111111";
  const rows = Array.from({ length: 1_271 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    user_id: owner, code: `OLD${i}`, name: `Topi ${i}`, status: i % 2 ? "SOLD" : "AVAILABLE",
    cost_price: 50_000, sold_price: i % 2 ? 100_000 : null, stock_quantity: i % 2 ? 0 : 1,
    created_at: "2026-01-01T00:00:00.000Z", image_url: null,
  }));
  let staff = false, failPage = false, mutationCount = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname === "app.invalid") {
      return url.pathname.includes("expenses") ? expensesApi.GET(request) : hatsApi.GET(request);
    }
    assert.equal(url.hostname, "database.invalid", "test must never contact a live database");
    if (url.pathname === "/auth/v1/user") return Response.json({
      id: staff ? "22222222-2222-4222-8222-222222222222" : owner,
      app_metadata: staff ? { created_by: owner, role: "Staff" } : { role: "Owner" },
    });
    assert.ok(url.pathname.startsWith("/rest/v1/"));
    if (url.pathname === "/rest/v1/rpc/archana_workspace_revision") return Response.json("1");
    if (url.pathname === "/rest/v1/rpc/archana_delete_hat") return Response.json({ code: "23514", message: "Gunakan retur." }, { status: 409 });
    if (request.method === "POST") {
      mutationCount++;
      return Response.json(await request.json());
    }
    if (["PATCH", "DELETE"].includes(request.method)) {
      mutationCount++;
      throw new Error("Rejected requests must not mutate any row");
    }
    assert.equal(url.searchParams.get("user_id"), `eq.${owner}`);
    let selected = rows;
    const idFilter = url.searchParams.get("id");
    if (idFilter?.startsWith("eq.")) selected = selected.filter((r) => r.id === idFilter.slice(3));
    if (url.searchParams.has("inventory_hat_id")) selected = [];
    if (url.searchParams.has("created_at")) assert.ok(url.searchParams.get("created_at")?.startsWith("lte."));
    if (request.method === "HEAD") return new Response(null, { headers: { "Content-Range": `*/${selected.length}` } });
    if (request.headers.get("accept")?.includes("vnd.pgrst.object")) return Response.json(selected[0]);
    if (idFilter?.startsWith("gt.")) {
      if (failPage) return Response.json({ message: "Simulated page failure" }, { status: 400 });
      selected = selected.filter((r) => r.id > idFilter.slice(3));
    }
    const page = selected.slice(0, 71);
    return Response.json(page, { headers: { "Content-Range": `0-${page.length - 1}/${selected.length}` } });
  });

  assert.equal((await hatsApi.GET(new Request("https://app.invalid/api/hats"))).status, 401);
  const first = await hatsApi.GET(new Request("https://app.invalid/api/hats?paged=1", { headers: { Authorization: "Bearer test-token" } }));
  assert.match(first.headers.get("cache-control") || "", /no-store/);
  assert.equal((await first.json()).hats.length, 71);
  for (const table of ["hats", "expenses"]) {
    const response = await (table === "hats" ? hatsApi : expensesApi).GET(new Request(`https://app.invalid/api/${table}`, {
      headers: { Authorization: "Bearer test-token" },
    }));
    assert.equal(response.status, 200);
    const legacy = await response.json();
    assert.equal(legacy[table].length, rows.length, "older tabs must never silently receive just the first page");
    assert.equal(legacy.complete, true);
    assert.equal(legacy.pagination.nextCursor, null);
  }
  for (const table of ["hats", "expenses"]) {
    const result = await fetchCompleteData<{ id: string }>(`https://app.invalid/api/${table}`, table, "test-token");
    assert.equal(result.total, rows.length);
    assert.deepEqual(result.rows, rows);
  }
  failPage = true;
  await assert.rejects(fetchCompleteData("https://app.invalid/api/hats", "hats", "test-token"));
  assert.equal((await hatsApi.GET(new Request("https://app.invalid/api/hats", {
    headers: { Authorization: "Bearer test-token" },
  }))).status, 503, "older clients also fail closed when a page cannot be loaded");
  failPage = false;

  const request = (method: string, body: unknown) => new Request("https://app.invalid/api/hats", {
    method, headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await hatsApi.DELETE(request("DELETE", { id: rows[1].id }))).status, 409);
  staff = true;
  assert.equal((await hatsApi.DELETE(request("DELETE", { id: rows[0].id }))).status, 403);
  assert.equal((await expensesApi.DELETE(request("DELETE", { id: rows[0].id }))).status, 403);
  const bypass = await hatsApi.PATCH(request("PATCH", { id: rows[1].id, updates: { status: "SOLD", sold_price: 1 } }));
  assert.ok(bypass.status >= 400);
  assert.equal((await hatsApi.PATCH(request("PATCH", { id: rows[1].id, updates: { sold_price: 1 } }))).status, 403);
  assert.equal(mutationCount, 0);

  staff = false;
  const supplied = { code: "HT0001", name: "Produk baru", cost_price: 50_000, stock_quantity: 1, bought_at: "2026-12-05" };
  const created = await Promise.all(Array.from({ length: 5 }, async () => {
    const response = await hatsApi.POST(request("POST", { rows: [supplied] }));
    assert.equal(response.status, 200);
    return (await response.json()).hats[0];
  }));
  assert.equal(new Set(created.map((r) => r.code)).size, 5);
  assert.ok(created.every((r) => r.code !== supplied.code && r.code === inventoryCode(r.id)));
  assert.equal((await hatsApi.POST(request("POST", { rows: [{ ...supplied, status: "SOLD" }] }))).status, 400);
  assert.equal((await hatsApi.POST(request("POST", { rows: Array(251).fill(supplied) }))).status, 400);
  assert.equal(mutationCount, 5);
});
