import assert from "node:assert/strict";
import test from "node:test";

test("API mutations validate input, bind RPC scope/actor, reject stale stock and prevent Admin promotion", async (t) => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://database.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-public-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  const hats = await import("../app/api/hats/route");
  const expenses = await import("../app/api/expenses/route");
  const users = await import("../app/api/users/route");
  const { parseStockQuantity } = await import("../lib/supabase-admin");
  const owner = "11111111-1111-4111-8111-111111111111", staff = "22222222-2222-4222-8222-222222222222";
  const product = "33333333-3333-4333-8333-333333333333", key = "44444444-4444-4444-8444-444444444444";
  let role = "Staff", missingMigration = false, revisionUnavailable = false;
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init), url = new URL(request.url);
    assert.equal(url.hostname, "database.invalid");
    if (url.pathname === "/auth/v1/user") return Response.json({ id: role === "Owner" ? owner : staff,
      app_metadata: role === "Owner" ? {} : { created_by: owner, role } });
    if (url.pathname.startsWith("/auth/v1/admin/users/")) {
      assert.equal(request.method, "GET", "privilege escalation must never change Auth");
      const id = url.pathname.split("/").at(-1);
      return Response.json({ id, app_metadata: id === owner ? {} : { created_by: owner, role: "Admin" } });
    }
    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      if (url.pathname.endsWith("/archana_workspace_revision")) {
        assert.deepEqual(await request.json(), { p_workspace_id: owner });
        return revisionUnavailable ? Response.json({ message: "unavailable" }, { status: 400 }) : Response.json("42");
      }
      if (missingMigration) return Response.json({ code: "PGRST202", message: "not found" }, { status: 404 });
      const name = url.pathname.split("/").at(-1)!, body = await request.json();
      calls.push({ name, body });
      assert.equal(body.p_workspace_id, owner);
      assert.equal(body.p_actor_id, role === "Owner" ? owner : staff);
      if (name === "archana_sell_hat") return Response.json({ inventoryHat: { stock_quantity: 1 }, sale: { id: key } });
      if (name === "archana_return_hat") return Response.json({ inventoryHat: { stock_quantity: 2 }, removedSaleId: product });
      if (name === "archana_add_expense") return Response.json({ expense: { id: key, amount: body.p_amount } });
      throw new Error(`Unexpected RPC ${name}`);
    }
    assert.equal(request.method, "GET", "rejected correction must not write to a table");
    assert.equal(url.searchParams.get("user_id"), `eq.${owner}`);
    return Response.json({ id: product, status: "AVAILABLE", stock_quantity: 2, bought_at: "2026-12-01" });
  });
  const request = (method: string, body: unknown) => new Request("https://app.invalid/api/hats", {
    method, headers: { Authorization: "Bearer test", "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  for (const invalid of [null, [], { rows: [null] }, { rows: [{ name: "A", cost_price: true }] }]) {
    assert.equal((await hats.POST(request("POST", invalid))).status, 400);
  }
  assert.equal((await hats.POST(new Request("https://app.invalid/api/hats", { method: "POST", headers: { Authorization: "Bearer test" }, body: "{" }))).status, 400);
  const sale = { sold_price: 100000, platform: "Shopee", sold_at: "2026-12-06" };
  assert.equal((await hats.PATCH(request("PATCH", { id: product, action: "SELL", sale }))).status, 400);
  assert.equal((await hats.PATCH(request("PATCH", { id: product, action: "SELL", sale: { ...sale, sold_price: true }, request_id: key }))).status, 400);
  assert.equal((await hats.PATCH(request("PATCH", { id: product, action: "SELL", sale, request_id: key }))).status, 200);
  assert.equal(calls.at(-1)?.name, "archana_sell_hat");
  assert.equal(calls.at(-1)?.body.p_request_id, key);
  for (const unavailable of [false, true]) {
    revisionUnavailable = unavailable;
    const write = request("PATCH", { id: product, action: "SELL", sale, request_id: key });
    write.headers.set("X-Workspace-Revision", "include");
    const receipt = await hats.PATCH(write);
    assert.equal(receipt.status, 200, "verification failure cannot uncommit a successful write");
    assert.equal(receipt.headers.get("X-Workspace-Revision"), unavailable ? null : "42");
    assert.equal((await receipt.json()).sale.id, key);
  }
  assert.equal((await hats.PATCH(request("PATCH", { id: product, action: "RETURN", request_id: key }))).status, 403);
  assert.equal((await hats.PATCH(request("PATCH", { id: product, updates: { stock_quantity: 9 }, expected_stock_quantity: 1 }))).status, 409);
  const expense = { label: "Plastik", amount: 10000, type: "operational", expense_date: "2026-12-06", request_id: key };
  assert.equal((await expenses.POST(request("POST", { ...expense, type: "typo" }))).status, 400);
  assert.equal((await expenses.POST(request("POST", { ...expense, amount: true }))).status, 400);
  assert.equal((await expenses.POST(request("POST", { ...expense, type: "owner_draw" }))).status, 403);
  assert.equal((await expenses.POST(request("POST", expense))).status, 200);
  role = "Owner";
  assert.equal((await hats.PATCH(request("PATCH", { id: product, action: "RETURN", request_id: key }))).status, 200);
  missingMigration = true;
  assert.equal((await hats.PATCH(request("PATCH", { id: product, action: "SELL", sale, request_id: key }))).status, 503);
  assert.equal((await expenses.POST(request("POST", expense))).status, 503);
  missingMigration = false;
  role = "Admin";
  assert.equal((await users.POST(request("POST", { name: "Escalation", username: "test", password: "password", role: "Owner" }))).status, 403);
  assert.equal((await users.PATCH(request("PATCH", { id: owner, name: "Owner", role: "Staff" }))).status, 403);
  assert.equal((await users.PATCH(request("PATCH", { id: staff, name: "Admin", role: "Owner" }))).status, 403);
  for (const value of [true, false, [], {}, "1e3", "0x10", 1.5, -1]) assert.equal(parseStockQuantity(value), null);
  assert.equal(parseStockQuantity("0"), 0);
});
