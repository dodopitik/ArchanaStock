import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

const owner = "11111111-1111-4111-8111-111111111111";
const staff = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";

test("PostgreSQL migration, identities, rollback, permissions, idempotency, returns and revisions", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, raw_app_meta_data jsonb not null default '{}');
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
  `);
  const schema = (await readFile("supabase/schema.sql", "utf8")).replace("create extension if not exists pgcrypto;", "");
  await db.exec(schema);
  for (const [id, metadata] of [[owner, {}], [staff, { created_by: owner, role: "Staff" }], [other, {}]] as const) {
    await db.query("insert into auth.users values ($1, $2)", [id, metadata]);
  }
  const stockId = randomUUID(), duplicateId = randomUUID(), legacyId = randomUUID();
  await db.query(`insert into public.hats(id,user_id,code,name,cost_price,stock_quantity,bought_at) values
    ($1,$3,'HT001','A',50000,2,'2026-12-01'),($2,$3,'HT001','B',60000,1,'2026-12-01')`, [stockId, duplicateId, owner]);
  await db.query(`insert into public.hats(id,user_id,code,name,cost_price,stock_quantity,status,sold_price,bought_at,sold_at)
    values ($1,$2,'legacy','Legacy',50000,1,'SOLD',100000,'2026-12-01','2026-12-05')`, [legacyId, owner]);
  const migration = await readFile("supabase/migrations/20261206_inventory_integrity.sql", "utf8");
  await db.exec(migration);
  await db.exec(migration); // Deploying it twice is safe.
  const quantity = async (id: string) => (await db.query<{ stock_quantity: number }>("select stock_quantity from public.hats where id=$1", [id])).rows[0]?.stock_quantity;
  assert.equal(await quantity(legacyId), 0);
  const codes = (await db.query<{ code: string }>("select code from public.hats")).rows.map((row) => row.code);
  assert.equal(new Set(codes).size, 3);
  await assert.rejects(db.query("update public.hats set code='duplicate' where id=$1", [stockId]));
  await assert.rejects(db.query("update public.hats set cost_price=-1 where id=$1", [stockId]));
  await assert.rejects(db.query("insert into public.expenses(user_id,label,amount,type) values ($1,'x',-1,'operational')", [owner]));
  const sell = async (id: string, key: string, price = 100000, actor = staff, workspace = owner, date = "2026-12-05") =>
    (await db.query<{ result: { sale: { id: string; code: string }; inventoryHat: { stock_quantity: number } } }>(
      "select public.archana_sell_hat($1,$2,$3,'Shopee',$4,$5,$6) as result", [workspace, id, price, date, key, actor])).rows[0].result;
  const requestId = randomUUID();
  const sold = await sell(stockId, requestId);
  assert.equal(sold.inventoryHat.stock_quantity, 1);
  assert.ok(!codes.includes(sold.sale.code));
  assert.deepEqual(await sell(stockId, requestId), sold);
  assert.equal(await quantity(stockId), 1);
  await assert.rejects(sell(stockId, requestId, 200000));
  await assert.rejects(sell(stockId, randomUUID(), 100000, staff, other));
  await assert.rejects(sell(stockId, randomUUID(), 100000, staff, owner, "2026-11-30"));
  assert.equal(await quantity(stockId), 1);

  // Force a failure after stock decrement, while inserting the sale: PostgreSQL must roll back both.
  await db.exec(`create function public.reject_test_sale() returns trigger language plpgsql as $$ begin
    if new.status='SOLD' then raise exception 'simulated insertion failure'; end if; return new; end $$;
    create trigger reject_test_sale before insert on public.hats for each row execute function public.reject_test_sale();`);
  await assert.rejects(sell(stockId, randomUUID()));
  assert.equal(await quantity(stockId), 1);
  await db.exec("drop trigger reject_test_sale on public.hats");
  const returnSale = async (id: string, key: string, actor = owner) => (await db.query<{ result: unknown }>(
    "select public.archana_return_hat($1,$2,$3,$4) as result", [owner, id, key, actor])).rows[0].result;
  await assert.rejects(returnSale(sold.sale.id, randomUUID(), staff));
  // A missing role must be false, not SQL NULL which would bypass an IF permission guard.
  await db.query("update auth.users set raw_app_meta_data=$1 where id=$2", [{ created_by: owner }, staff]);
  await assert.rejects(returnSale(sold.sale.id, randomUUID(), staff));
  await assert.rejects(db.query("select public.archana_check_actor(null, $1, false)", [staff]));
  await db.query("update auth.users set raw_app_meta_data=$1 where id=$2", [{ created_by: owner, role: "Staff" }, staff]);
  const returnId = randomUUID();
  await db.exec(`create function public.reject_test_return() returns trigger language plpgsql as $$ begin
    raise exception 'simulated return deletion failure'; end $$;
    create trigger reject_test_return before delete on public.hats for each row execute function public.reject_test_return();`);
  await assert.rejects(returnSale(sold.sale.id, returnId));
  assert.equal(await quantity(stockId), 1, "failed return must roll back the stock increment");
  await db.exec("drop trigger reject_test_return on public.hats");
  const returned = await returnSale(sold.sale.id, returnId);
  assert.deepEqual(await returnSale(sold.sale.id, returnId), returned);
  assert.equal(await quantity(stockId), 2);
  await assert.rejects(returnSale(sold.sale.id, randomUUID()));
  assert.equal(await quantity(stockId), 2);
  await returnSale(legacyId, randomUUID());
  assert.equal(await quantity(legacyId), 1, "legacy return restores exactly one unit");

  // Competing queued sales of the last unit: only one can succeed. PGlite is single-connection;
  // production multi-connection row locks are also explicitly present in the function definitions.
  const competing = await Promise.allSettled([sell(duplicateId, randomUUID()), sell(duplicateId, randomUUID())]);
  assert.equal(competing.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(await quantity(duplicateId), 0);
  await assert.rejects(db.query("select public.archana_delete_hat($1,$2,$3)", [owner, duplicateId, owner]));
  const revisionBefore = (await db.query<{ revision: string }>("select public.archana_workspace_revision($1) as revision", [owner])).rows[0].revision;
  await db.query("update public.hats set name='Correction' where id=$1", [stockId]);
  const revisionAfter = (await db.query<{ revision: string }>("select public.archana_workspace_revision($1) as revision", [owner])).rows[0].revision;
  assert.ok(BigInt(revisionAfter) > BigInt(revisionBefore));
  assert.ok((await db.query("select * from public.inventory_audit_log where actor_id is not null")).rows.length > 0);
  const expenseKey = randomUUID();
  const addExpense = async (key: string, actor = staff, type = "operational") => (await db.query<{ result: unknown }>(
    "select public.archana_add_expense($1,'Plastik',10000,$2,'2026-12-06',$3,$4) as result", [owner, type, key, actor])).rows[0].result;
  const expense = await addExpense(expenseKey);
  assert.deepEqual(await addExpense(expenseKey), expense);
  assert.equal((await db.query("select * from public.expenses")).rows.length, 1);
  await assert.rejects(addExpense(randomUUID(), staff, "owner_draw"));
  await assert.rejects(addExpense(randomUUID(), owner, "typo"));
  await addExpense(randomUUID(), owner, "owner_capital");
  await db.exec("set role authenticated");
  await assert.rejects(db.query("update public.hats set stock_quantity=999 where id=$1", [stockId]));
  await assert.rejects(db.query("select public.archana_return_hat($1,$2,$3,$4)", [owner, legacyId, randomUUID(), owner]));
  await db.exec("reset role");
});
