-- Final tables for the production module, in the agreed department folders.
create schema core_settings;
create schema human_resources;
create schema engineering;

-- Department codes: the app menu, reports and permissions read these.
create table core_settings.departments (
  code         int primary key,
  name         text not null unique,
  folder_name  text not null unique
);
insert into core_settings.departments values
(1000,'Core and Settings','core_settings'),(1500,'Human Resources','human_resources'),(2000,'Engineering','engineering'),
(3000,'Sales','sales'),(3500,'Marketing','marketing'),(4000,'Planning','planning'),(4500,'Purchasing','purchasing'),
(5000,'Production','production'),(6000,'Inventory','inventory'),(7000,'Logistics','logistics'),
(8000,'After-Sales Service','after_sales_service'),(9000,'Finance','finance');

-- 2000 Engineering: everything that describes a product. Links follow the tables by themselves.
alter table production.products set schema engineering;
alter table production.product_specs set schema engineering;
alter table production.stages set schema engineering;
alter table production.product_stages set schema engineering;
alter table production.materials set schema engineering;
alter table production.material_prices set schema engineering;
alter table production.defect_causes set schema engineering;
alter table production.cut_list_parts set schema engineering;
alter table engineering.cut_list_parts rename to product_parts;
alter table engineering.products
  add column name_ar text,
  add column kind text not null default 'product' check (kind in ('product','accessory','set','custom')),
  add column make_or_buy text not null default 'make' check (make_or_buy in ('make','buy')),
  add column status text not null default 'active' check (status in ('idea','active','discontinued')),
  add column length_cm numeric(8,2) check (length_cm > 0),
  add column width_cm numeric(8,2) check (width_cm > 0),
  add column height_cm numeric(8,2) check (height_cm > 0),
  add column weight_kg numeric(8,2) check (weight_kg > 0),
  add column boxes_per_unit smallint not null default 1 check (boxes_per_unit > 0),
  add column shopify_product_id bigint unique;
create table engineering.product_variants (
  id                  bigint generated always as identity primary key,
  product_id          text not null references engineering.products,
  name                text not null,
  sku                 text unique,
  size                text,
  colour              text,
  finish              text,
  has_own_cut_list    boolean not null default false,
  shopify_variant_id  bigint unique,
  is_active           boolean not null default true,
  unique (product_id, name)
);
create or replace function production.check_move() returns trigger language plpgsql as $$
declare l record; total int;
begin
  if production.importing() then return new; end if;
  select * into l from production.batch_lines where id = new.batch_line_id for update;
  if l.removed_at is not null then raise exception 'This batch line was removed.'; end if;
  if not (select is_active from engineering.stages where code = new.stage_code) then
    raise exception 'Stage % is no longer used.', new.stage_code; end if;
  if new.movement = 'rework' and new.qty > 0 and new.defect_cause_id is null then
    raise exception 'Rework needs a defect cause.'; end if;
  if new.movement = 'done' then
    select coalesce(sum(qty),0) + new.qty into total from production.stage_moves
      where batch_line_id = new.batch_line_id and stage_code = new.stage_code and movement = 'done';
    if new.qty > 0 and total > l.qty then raise exception 'Only % units on this line; % would be done at %.', l.qty, total, new.stage_code; end if;
    if total < 0 then raise exception 'Cannot take back more units than were done.'; end if;
  end if;
  return new;
end $$;

-- Stages may be skipped, but never silently: units that went past a stage with no record of it.
create view production.v_skipped_stages with (security_invoker = true) as
with passed as (
  select p.batch_line_id, p.batch_id, p.line_no, p.product_id, s.stage_code, s.units
  from production.v_line_progress p cross join lateral (values
    ('cutting', p.qty - p.not_started), ('assembly', p.raw + p.finished + p.packed), ('painting', p.finished + p.packed)) s(stage_code, units))
select a.*, a.units - coalesce(d.done, 0) as not_recorded
from passed a left join (select batch_line_id, stage_code, sum(qty) as done from production.stage_moves where movement = 'done' group by 1, 2) d
  using (batch_line_id, stage_code)
where a.units > coalesce(d.done, 0);

-- 1. HR: the one list of employees. Links from production follow the table by themselves.
alter table production.people set schema human_resources;
alter table human_resources.people rename to employees;
alter table human_resources.employees
  add column phone text,
  add column job_title text,
  add column name_ar text,
  add column department_code int references core_settings.departments,
  add column section text,
  add column old_no text unique,
  add column merged_into bigint references human_resources.employees,   -- a second spelling of the same person points to the real record
  add column hired_on date,
  add column left_on date,
  add column login_id uuid unique,
  add check (left_on is null or hired_on is null or left_on >= hired_on);
alter table human_resources.employees drop constraint if exists people_name_key;   -- two people may share a name; the number tells them apart
-- Employee numbers: department, then the person (50-401). A move gives a new number; an old one is never reused.
create table human_resources.employee_numbers (
  number       text primary key check (number ~ '^[0-9]{2}-[0-9]{3}$'),
  employee_id  bigint not null references human_resources.employees,
  valid_from   date not null default current_date,
  valid_to     date check (valid_to >= valid_from)
);
create unique index one_current_number on human_resources.employee_numbers (employee_id) where valid_to is null;
create view human_resources.v_employees with (security_invoker = true) as
select n.number as employee_no, e.id, e.name, e.name_ar, e.job_title, d.name as department, e.section, e.old_no, e.is_active
from human_resources.employees e join human_resources.employee_numbers n on n.employee_id = e.id and n.valid_to is null
left join core_settings.departments d on d.code = e.department_code
where e.merged_into is null;
-- Pay is apart, so seeing employees never means seeing salaries. A raise is a new row.
create table human_resources.pay_rates (
  id           bigint generated always as identity primary key,
  employee_id  bigint not null references human_resources.employees,
  pay_system   text not null check (pay_system in ('monthly','daily','per_piece','salary_plus_trips')),
  amount       numeric(12,2) not null check (amount >= 0),
  valid_from   date not null,
  unique (employee_id, valid_from)
);

-- 2. Change log for EVERY table: who, when, what, before and after.
-- strict tables (human_resources, engineering, production): a change with no employee is refused, except a marked data load, which is logged as 'import'.
-- soft tables (sales, finance, public: the live app writes them): always logged, never blocked. With no employee, the
-- log shows the login and program that made the change.
create table core_settings.change_log (
  id           bigint generated always as identity primary key,
  changed_at   timestamptz not null default clock_timestamp(),
  employee_id  bigint references human_resources.employees,
  source       text not null check (source in ('employee','import','system')),
  db_user      text not null,
  program      text,
  action       text not null check (action in ('INSERT','UPDATE','DELETE','TRUNCATE')),
  table_name   text not null,
  row_id       text,
  before       jsonb,
  after        jsonb,
  check ((source = 'employee') = (employee_id is not null))
);
create index on core_settings.change_log (table_name, row_id);
create index on core_settings.change_log (employee_id, changed_at);
create index on core_settings.change_log (changed_at);
create function core_settings.actor() returns bigint language sql stable as
$$ select nullif(current_setting('app.employee_id', true),'')::bigint $$;
-- Secrets are never copied. Large raw store copies are kept as a fingerprint, enough to show that they changed.
create function core_settings.safe_row(tbl text, r jsonb) returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(key, case
      when tbl = 'public.sync_secrets' and key = 'value' then to_jsonb('hidden:'||left(md5(value::text),8))
      when tbl in ('sales.orders','sales.wc_raw','public.sheet_raw') and key in ('raw','body','cells') and value <> 'null'::jsonb then to_jsonb('md5:'||md5(value::text))
      else value end), '{}'::jsonb) from jsonb_each(r) $$;
-- tg_argv: 0 = strict | soft, then the primary key columns
create function core_settings.log_change() returns trigger language plpgsql security definer set search_path = '' as $$
declare o jsonb; n jsonb; rid text; who bigint; src text; tbl text := tg_table_schema||'.'||tg_table_name; must_know boolean := tg_argv[0] = 'strict';
begin
  begin select id into who from human_resources.employees where id = core_settings.actor(); exception when others then who := null; end;
  src := case when who is not null then 'employee' when production.importing() then 'import' else 'system' end;
  if must_know and src = 'system' then raise exception 'Who is making this change? No employee is set, so nothing was saved.'; end if;
  begin
    if tg_op = 'TRUNCATE' then
      insert into core_settings.change_log(employee_id, source, db_user, program, action, table_name)
      values (who, src, coalesce(nullif(current_setting('role', true),'none'), session_user), current_setting('application_name', true), tg_op, tbl);
      return null;
    end if;
    if tg_op <> 'INSERT' then o := core_settings.safe_row(tbl, to_jsonb(old)); end if;
    if tg_op <> 'DELETE' then n := core_settings.safe_row(tbl, to_jsonb(new)); end if;
    select string_agg(coalesce(n, o)->>k, '/' order by i) into rid from unnest(tg_argv[1:]) with ordinality x(k, i);
    if tg_op = 'UPDATE' then      -- keep only the columns that changed; a new sync time alone is not a change
      select jsonb_object_agg(e.key, e.value), jsonb_object_agg(e.key, n->e.key) into o, n
        from jsonb_each(o) e where e.value is distinct from n->e.key and e.key not in ('synced_at','updated_at','fetched_at','loaded_at');
      if o is null then return null; end if;
    end if;
    insert into core_settings.change_log(employee_id, source, db_user, program, action, table_name, row_id, before, after)
    values (who, src, coalesce(nullif(current_setting('role', true),'none'), session_user), current_setting('application_name', true), tg_op, tbl, rid, o, n);
  exception when others then
    if must_know then raise; end if;
    raise warning 'change log: % on % was not logged: %', tg_op, tbl, sqlerrm;   -- never stop the live app
  end;
  return null;
end $$;
create function core_settings.log_locked() returns trigger language plpgsql as
$$ begin raise exception 'The change log is never edited or deleted.'; end $$;
create trigger change_log_locked before update or delete on core_settings.change_log for each row execute function core_settings.log_locked();
create trigger change_log_no_truncate before truncate on core_settings.change_log for each statement execute function core_settings.log_locked();
-- Switches the log on for every table that lacks it. Run again after adding a table.
create function core_settings.log_all_tables() returns int language plpgsql as $$
declare r record; c int := 0; mode text;
begin
  for r in select n.nspname s, t.relname t, (select string_agg(quote_literal(a.attname), ',' order by array_position(i.indkey::int2[], a.attnum))
             from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indrelid = t.oid and i.indisprimary) pk
           from pg_class t join pg_namespace n on n.oid = t.relnamespace
           where t.relkind = 'r' and n.nspname in ('core_settings','human_resources','engineering','sales','marketing','planning','purchasing','production','inventory','logistics','after_sales_service','finance','public')
             and t.oid <> 'core_settings.change_log'::regclass and not exists (select 1 from pg_trigger g where g.tgrelid = t.oid and g.tgname = 'zz_log') loop
    mode := case when r.s in ('sales','finance','public') then 'soft' else 'strict' end;
    execute format('create trigger zz_log after insert or update or delete on %I.%I for each row execute function core_settings.log_change(%L%s)', r.s, r.t, mode, coalesce(','||r.pk,''));
    execute format('create trigger zz_log_truncate after truncate on %I.%I for each statement execute function core_settings.log_change(%L)', r.s, r.t, mode);
    c := c + 1;
  end loop;
  return c;
end $$;

-- 3. QR: one row per physical piece; the label holds only the code.
create table production.units (
  id             bigint generated always as identity primary key,
  batch_line_id  bigint not null references production.batch_lines,
  unit_no        int not null check (unit_no > 0),
  code           text not null unique default 'T'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
  printed_at     timestamptz,
  voided_at      timestamptz,
  unique (batch_line_id, unit_no)
);
alter table production.stage_moves add column unit_id bigint references production.units;
create index on production.stage_moves (unit_id) where unit_id is not null;
create function production.make_units(line bigint) returns int language plpgsql as $$
declare q int; made int;
begin
  select qty into q from production.batch_lines where id = line and removed_at is null for update;
  if q is null then raise exception 'Batch line not found.'; end if;
  insert into production.units(batch_line_id, unit_no) select line, g from generate_series(1,q) g on conflict (batch_line_id, unit_no) do nothing;
  get diagnostics made = row_count; return made;
end $$;
create function production.check_unit() returns trigger language plpgsql as $$
declare u record; net int;
begin
  if new.unit_id is null or production.importing() then return new; end if;
  select * into u from production.units where id = new.unit_id for update;
  if u.batch_line_id <> new.batch_line_id then raise exception 'This label belongs to another batch line.'; end if;
  if u.voided_at is not null then raise exception 'This label was cancelled.'; end if;
  if abs(new.qty) <> 1 then raise exception 'One label is one piece.'; end if;
  if new.movement <> 'rework' then
    select coalesce(sum(qty),0) + new.qty into net from production.stage_moves
      where unit_id = new.unit_id and stage_code = new.stage_code and movement = new.movement;
    if net > 1 then raise exception 'This piece was already scanned % at %.', new.movement, new.stage_code; end if;
    if net < 0 then raise exception 'This piece was not scanned at %.', new.stage_code; end if;
  end if;
  return new;
end $$;
create trigger stage_moves_unit before insert on production.stage_moves for each row execute function production.check_unit();
create function production.scan(label text, stage text, what text default 'done') returns bigint language plpgsql as $$
declare u record; m bigint;
begin
  select * into u from production.units where code = upper(trim(label));
  if u.id is null then raise exception 'Unknown label.'; end if;
  insert into production.stage_moves(batch_line_id, stage_code, movement, qty, moved_at, recorded_by, unit_id)
  values (u.batch_line_id, stage, what, 1, now(), core_settings.actor(), u.id) returning id into m;
  return m;
end $$;

-- Close everything new to the browser roles, then log every table.
do $$ declare r record; a text; begin
  for r in select schemaname s, tablename t from pg_tables where schemaname in ('core_settings','human_resources','engineering','production') loop
    execute format('alter table %I.%I enable row level security', r.s, r.t);
  end loop;
  foreach a in array array['anon','authenticated'] loop
    execute format('revoke all on schema core_settings, human_resources, engineering, production from %I', a);
    execute format('revoke all on all tables in schema core_settings, human_resources, engineering, production from %I', a);
    execute format('revoke all on all functions in schema core_settings, human_resources, engineering, production from public, %I', a);
  end loop;
end $$;
select core_settings.log_all_tables();
