-- Apply after schema.sql. All changes are one transaction; invalid legacy data aborts the migration.
begin;
lock table public.hats, public.expenses in share row exclusive mode;

create table if not exists public.inventory_audit_log (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,
  table_name text not null,
  row_id uuid not null,
  operation text not null,
  old_data jsonb,
  new_data jsonb,
  actor_id uuid,
  recorded_at timestamptz not null default now()
);
create table if not exists public.workspace_revisions (
  workspace_id uuid primary key,
  revision bigint not null default 0
);
create table if not exists public.inventory_operations (
  workspace_id uuid not null,
  request_id uuid not null,
  payload jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, request_id)
);
alter table public.inventory_audit_log enable row level security;
alter table public.workspace_revisions enable row level security;
alter table public.inventory_operations enable row level security;
revoke all on public.inventory_audit_log, public.workspace_revisions, public.inventory_operations from anon, authenticated;
grant select, insert on public.inventory_audit_log to service_role;
grant usage, select on sequence public.inventory_audit_log_id_seq to service_role;
grant select, insert, update on public.workspace_revisions to service_role;
grant select, insert on public.inventory_operations to service_role;

create or replace function public.archana_record_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_row jsonb; v_old jsonb; v_new jsonb; v_actor uuid;
begin
  if tg_op <> 'INSERT' then v_old := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then v_new := to_jsonb(new); end if;
  v_row := coalesce(v_new, v_old);
  v_actor := nullif(current_setting('archana.actor_id', true), '')::uuid;
  insert into public.inventory_audit_log(workspace_id, table_name, row_id, operation, old_data, new_data, actor_id)
  values ((v_row->>'user_id')::uuid, tg_table_name, (v_row->>'id')::uuid, tg_op, v_old, v_new, v_actor);
  insert into public.workspace_revisions(workspace_id, revision) values ((v_row->>'user_id')::uuid, 1)
    on conflict (workspace_id) do update set revision = public.workspace_revisions.revision + 1;
  return coalesce(new, old);
end $$;
drop trigger if exists hats_audit_change on public.hats;
create trigger hats_audit_change after insert or update or delete on public.hats for each row execute function public.archana_record_change();
drop trigger if exists expenses_audit_change on public.expenses;
create trigger expenses_audit_change after insert or update or delete on public.expenses for each row execute function public.archana_record_change();

-- Save the old values in the audit log; keep primary keys and relationships intact.
-- Only duplicate/blank codes are renamed, including sale rows sharing a stock code.
drop trigger if exists hats_guard_identity on public.hats;
with duplicates as (
  select user_id, lower(btrim(code)) as code from public.hats
  group by user_id, lower(btrim(code)) having count(*) > 1
)
update public.hats h set code = 'HT-' || upper(replace(h.id::text, '-', ''))
where btrim(h.code) = '' or exists (
  select 1 from duplicates d where d.user_id = h.user_id and d.code = lower(btrim(h.code))
);
-- The old app stored a legacy one-unit sale with stock_quantity=1. Do not guess larger quantities.
update public.hats set stock_quantity = 0
where status = 'SOLD' and inventory_hat_id is null and stock_quantity = 1;

create unique index if not exists hats_workspace_code_unique on public.hats(user_id, lower(btrim(code)));
create index if not exists hats_workspace_page_idx on public.hats(user_id, id);
create index if not exists hats_inventory_source_idx on public.hats(inventory_hat_id);
create index if not exists expenses_workspace_page_idx on public.expenses(user_id, id);
create index if not exists inventory_audit_workspace_idx on public.inventory_audit_log(workspace_id, id);

alter table public.hats drop constraint if exists hats_inventory_hat_id_fkey;
alter table public.hats add constraint hats_inventory_hat_id_fkey foreign key (inventory_hat_id) references public.hats(id) on delete restrict;
alter table public.hats drop constraint if exists hats_valid_values;
alter table public.hats add constraint hats_valid_values check (
  btrim(code) <> '' and btrim(name) <> '' and cost_price > 0
  and isfinite(bought_at)
  and ((status = 'AVAILABLE' and sold_price is null and sold_at is null and inventory_hat_id is null)
    or (status = 'SOLD' and stock_quantity = 0 and sold_price is not null and sold_price > 0
        and sold_at is not null and isfinite(sold_at) and sold_at >= bought_at))
  and (inventory_hat_id is null or inventory_hat_id <> id)
);
alter table public.expenses drop constraint if exists expenses_valid_values;
alter table public.expenses add constraint expenses_valid_values check (btrim(label) <> '' and amount > 0 and isfinite(expense_date));

create or replace function public.archana_guard_hat() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.code := 'HT-' || upper(replace(new.id::text, '-', ''));
  elsif new.id <> old.id or new.user_id <> old.user_id or new.code <> old.code or new.inventory_hat_id is distinct from old.inventory_hat_id then
    raise exception 'Identitas barang dan hubungan stok asal tidak boleh diubah.' using errcode = '23514';
  end if;
  if new.inventory_hat_id is not null and not exists (
    select 1 from public.hats h where h.id = new.inventory_hat_id and h.user_id = new.user_id and h.status = 'AVAILABLE'
  ) then
    raise exception 'Stok asal penjualan tidak valid.' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger hats_guard_identity before insert or update on public.hats for each row execute function public.archana_guard_hat();

-- Browser writes must go through the authenticated application API, never bypass its business rules.
drop policy if exists "Users can insert own hats" on public.hats;
drop policy if exists "Users can update own hats" on public.hats;
drop policy if exists "Users can delete own hats" on public.hats;
drop policy if exists "Users can insert own expenses" on public.expenses;
drop policy if exists "Users can delete own expenses" on public.expenses;
revoke insert, update, delete on public.hats, public.expenses from anon, authenticated;

create or replace function public.archana_check_actor(p_workspace_id uuid, p_actor_id uuid, p_owner_required boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare v_meta jsonb; v_workspace uuid; v_owner boolean;
begin
  if p_workspace_id is null or p_actor_id is null or p_owner_required is null then
    raise exception 'Workspace dan identitas pengguna wajib valid.' using errcode = '42501';
  end if;
  select raw_app_meta_data into v_meta from auth.users where id = p_actor_id;
  if not found or coalesce(v_meta->>'status', 'ACTIVE') = 'INACTIVE' then
    raise exception 'Sesi tidak diizinkan.' using errcode = '42501';
  end if;
  v_workspace := coalesce(nullif(v_meta->>'created_by', '')::uuid, p_actor_id);
  v_owner := v_workspace = p_actor_id or coalesce(v_meta->>'role', '') = 'Owner';
  if v_workspace <> p_workspace_id or (p_owner_required and not v_owner) then
    raise exception 'Akses workspace atau Owner diperlukan.' using errcode = '42501';
  end if;
  perform set_config('archana.actor_id', p_actor_id::text, true);
end $$;

create or replace function public.archana_sell_hat(
  p_workspace_id uuid, p_inventory_id uuid, p_sold_price integer, p_platform text,
  p_sold_at date, p_request_id uuid, p_actor_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_stock public.hats; v_sale public.hats; v_result jsonb; v_payload jsonb; v_previous public.inventory_operations;
begin
  perform public.archana_check_actor(p_workspace_id, p_actor_id);
  if p_request_id is null or p_sold_price is null or p_sold_price <= 0 or p_sold_at is null or not isfinite(p_sold_at) then
    raise exception 'Harga, tanggal, dan ID transaksi wajib valid.' using errcode = '23514';
  end if;
  v_payload := jsonb_build_object('action', 'SELL', 'id', p_inventory_id, 'price', p_sold_price, 'platform', coalesce(btrim(p_platform), ''), 'date', p_sold_at, 'actor', p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || p_request_id::text, 0));
  select * into v_previous from public.inventory_operations where workspace_id = p_workspace_id and request_id = p_request_id;
  if found then
    if v_previous.payload <> v_payload then raise exception 'ID transaksi sudah dipakai untuk permintaan berbeda.' using errcode = '23505'; end if;
    return v_previous.result;
  end if;
  select * into v_stock from public.hats where id = p_inventory_id and user_id = p_workspace_id and status = 'AVAILABLE' for update;
  if not found then raise exception 'Barang stok tidak ditemukan.' using errcode = 'P0002'; end if;
  if v_stock.stock_quantity < 1 then raise exception 'Stok barang sudah habis.' using errcode = '23514'; end if;
  if p_sold_at < v_stock.bought_at then raise exception 'Tanggal jual mendahului tanggal beli.' using errcode = '23514'; end if;
  update public.hats set stock_quantity = stock_quantity - 1 where id = v_stock.id returning * into v_stock;
  insert into public.hats(user_id, code, name, cost_price, stock_quantity, status, sold_price, platform, bought_at, sold_at, image_url, inventory_hat_id)
    values (p_workspace_id, '', v_stock.name, v_stock.cost_price, 0, 'SOLD', p_sold_price, coalesce(btrim(p_platform), ''), v_stock.bought_at, p_sold_at, v_stock.image_url, v_stock.id)
    returning * into v_sale;
  v_result := jsonb_build_object('inventoryHat', to_jsonb(v_stock), 'sale', to_jsonb(v_sale));
  insert into public.inventory_operations(workspace_id, request_id, payload, result) values (p_workspace_id, p_request_id, v_payload, v_result);
  return v_result;
end $$;

create or replace function public.archana_return_hat(p_workspace_id uuid, p_sale_id uuid, p_request_id uuid, p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_sale public.hats; v_stock public.hats; v_payload jsonb; v_result jsonb; v_previous public.inventory_operations;
begin
  perform public.archana_check_actor(p_workspace_id, p_actor_id, true);
  if p_request_id is null then raise exception 'ID transaksi wajib dikirim.' using errcode = '23514'; end if;
  v_payload := jsonb_build_object('action', 'RETURN', 'id', p_sale_id, 'actor', p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || p_request_id::text, 0));
  select * into v_previous from public.inventory_operations where workspace_id = p_workspace_id and request_id = p_request_id;
  if found then
    if v_previous.payload <> v_payload then raise exception 'ID transaksi sudah dipakai.' using errcode = '23505'; end if;
    return v_previous.result;
  end if;
  select * into v_sale from public.hats where id = p_sale_id and user_id = p_workspace_id and status = 'SOLD';
  if not found then raise exception 'Penjualan sudah diretur atau tidak ditemukan.' using errcode = 'P0002'; end if;
  -- Always lock stock before sale, matching SELL's lock order.
  if v_sale.inventory_hat_id is not null then
    select * into v_stock from public.hats where id = v_sale.inventory_hat_id and user_id = p_workspace_id and status = 'AVAILABLE' for update;
    if not found then raise exception 'Stok asal tidak ditemukan.' using errcode = 'P0002'; end if;
  end if;
  select * into v_sale from public.hats where id = p_sale_id and user_id = p_workspace_id and status = 'SOLD' for update;
  if not found then raise exception 'Penjualan sudah diretur.' using errcode = 'P0002'; end if;
  if v_sale.inventory_hat_id is null then
    update public.hats set status = 'AVAILABLE', stock_quantity = 1, sold_price = null, sold_at = null, platform = '' where id = p_sale_id returning * into v_stock;
    v_result := jsonb_build_object('inventoryHat', to_jsonb(v_stock), 'removedSaleId', null);
  else
    update public.hats set stock_quantity = stock_quantity + 1 where id = v_stock.id returning * into v_stock;
    delete from public.hats where id = p_sale_id;
    v_result := jsonb_build_object('inventoryHat', to_jsonb(v_stock), 'removedSaleId', p_sale_id);
  end if;
  insert into public.inventory_operations(workspace_id, request_id, payload, result) values (p_workspace_id, p_request_id, v_payload, v_result);
  return v_result;
end $$;

create or replace function public.archana_delete_hat(p_workspace_id uuid, p_hat_id uuid, p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_stock public.hats;
begin
  perform public.archana_check_actor(p_workspace_id, p_actor_id, true);
  select * into v_stock from public.hats where id = p_hat_id and user_id = p_workspace_id for update;
  if not found then raise exception 'Barang tidak ditemukan.' using errcode = 'P0002'; end if;
  if v_stock.status <> 'AVAILABLE' or exists (select 1 from public.hats where inventory_hat_id = p_hat_id) then
    raise exception 'Barang SOLD atau memiliki riwayat penjualan. Gunakan retur atau koreksi stok.' using errcode = '23514';
  end if;
  delete from public.hats where id = p_hat_id;
  return jsonb_build_object('hat', to_jsonb(v_stock));
end $$;

create or replace function public.archana_add_expense(
  p_workspace_id uuid, p_label text, p_amount integer, p_type text, p_expense_date date, p_request_id uuid, p_actor_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_expense public.expenses; v_payload jsonb; v_result jsonb; v_previous public.inventory_operations;
begin
  perform public.archana_check_actor(p_workspace_id, p_actor_id, p_type <> 'operational');
  if p_request_id is null or p_amount is null or p_amount <= 0 or p_label is null or btrim(p_label) = ''
      or p_type is null or p_expense_date is null then
    raise exception 'Data transaksi keuangan tidak valid.' using errcode = '23514';
  end if;
  v_payload := jsonb_build_object('action', 'ADD_EXPENSE', 'label', btrim(p_label), 'amount', p_amount, 'type', p_type, 'date', p_expense_date, 'actor', p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || p_request_id::text, 0));
  select * into v_previous from public.inventory_operations where workspace_id = p_workspace_id and request_id = p_request_id;
  if found then
    if v_previous.payload <> v_payload then raise exception 'ID transaksi sudah dipakai.' using errcode = '23505'; end if;
    return v_previous.result;
  end if;
  insert into public.expenses(user_id, label, amount, type, expense_date)
    values (p_workspace_id, btrim(p_label), p_amount, p_type, p_expense_date) returning * into v_expense;
  v_result := jsonb_build_object('expense', to_jsonb(v_expense));
  insert into public.inventory_operations(workspace_id, request_id, payload, result) values (p_workspace_id, p_request_id, v_payload, v_result);
  return v_result;
end $$;

create or replace function public.archana_workspace_revision(p_workspace_id uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select revision from public.workspace_revisions where workspace_id = p_workspace_id), 0)::text
$$;
create or replace function public.archana_audit_version() returns integer language sql immutable as $$ select 1 $$;

-- PostgreSQL grants function execution to PUBLIC by default. Restrict every privileged function explicitly.
revoke all on function public.archana_record_change(), public.archana_guard_hat(), public.archana_check_actor(uuid, uuid, boolean),
  public.archana_sell_hat(uuid, uuid, integer, text, date, uuid, uuid), public.archana_return_hat(uuid, uuid, uuid, uuid),
  public.archana_delete_hat(uuid, uuid, uuid), public.archana_add_expense(uuid, text, integer, text, date, uuid, uuid), public.archana_workspace_revision(uuid), public.archana_audit_version() from public, anon, authenticated;
grant execute on function public.archana_sell_hat(uuid, uuid, integer, text, date, uuid, uuid), public.archana_return_hat(uuid, uuid, uuid, uuid),
  public.archana_delete_hat(uuid, uuid, uuid), public.archana_add_expense(uuid, text, integer, text, date, uuid, uuid), public.archana_workspace_revision(uuid), public.archana_audit_version() to service_role;

notify pgrst, 'reload schema';
commit;
