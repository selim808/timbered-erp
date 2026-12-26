-- Production v0.3: batch -> line -> item -> part, one phase list, a quality check after every phase, outside jobs.
-- Runs after 06. Replaces the EMPTY production tables; it stops if any of them holds a record.
-- No prices or stock values yet, on purpose. Live tables get new columns only: public.phases, public.phase_groups.
do $$ declare n bigint; begin
  if to_regclass('production.batches') is not null then
    select (select count(*) from production.batches)+(select count(*) from production.batch_lines)+(select count(*) from production.stage_moves)
         + (select count(*) from production.allocations)+(select count(*) from production.shipments)+(select count(*) from production.issues)
         + (select count(*) from production.material_moves)+(select count(*) from production.photos)+(select count(*) from production.orders)
         + (select count(*) from engineering.products)+(select count(*) from engineering.product_stages) into n;
    if n > 0 then raise exception 'The production tables hold % records. Nothing was changed.', n; end if;
  end if; end $$;
drop schema if exists production cascade;
drop table if exists engineering.product_stages, engineering.stages;
drop trigger if exists zz_log on engineering.product_parts; drop trigger if exists zz_log_truncate on engineering.product_parts;
create schema production;
create function production.importing() returns boolean language sql stable as
$$ select coalesce(current_setting('app.importing', true),'') = 'on' $$;
create schema planning;
create schema purchasing;
create schema inventory;

-- ───────────── one phase list for the whole company (live table, new columns only) ─────────────
alter table public.phase_groups add column if not exists responsible_id bigint references human_resources.employees;
alter table public.phases
  add column if not exists code text unique,                       -- short fixed name the rules use; the shown name can change freely
  add column if not exists is_optional boolean not null default false,
  add column if not exists needs_check boolean not null default false,
  add column if not exists weight_pct numeric(5,2) not null default 0;
update public.phases p set code = v.code, is_optional = v.opt, needs_check = v.chk, weight_pct = v.w
from (values ('Modeling','design',true,false,0),('Cutting & Shaping','cutting',false,true,15),('CNC','cnc',true,true,10),('Assemble','assembly',false,true,25),
  ('Sand-Fillet','sanding',true,true,0),('Veneering','veneering',true,true,10),('Paint','painting',false,true,20),('Upholstery','upholstery',true,true,5),
  ('Shooting','shooting',true,false,0),('QC & Packing','packing',false,true,15),('Shipping to WH','shipping',false,false,0),
  ('Re-work','rework',true,false,0),('Scrap','scrap',true,false,0)) v(name,code,opt,chk,w) where p.name = v.name;
do $$ begin if (select count(*) from public.phases where code is not null) <> 13 then raise exception 'The phase list has changed; nothing was saved.'; end if; end $$;

create function production.pos(phase text) returns int language sql stable as
$$ select case when p.code in ('rework','scrap') then null else g.sort_order*1000 + p.sort_order end from public.phases p join public.phase_groups g on g.id = p.phase_group_id where p.code = phase $$;

-- ───────────── engineering ─────────────
alter table engineering.product_parts add column part_no int check (part_no > 0);    -- the number on the drawing: L1-3/2
create unique index on engineering.product_parts (product_id, part_no);
create table engineering.product_phases (
  product_id text not null references engineering.products, phase_code text not null references public.phases(code), primary key (product_id, phase_code));
create table engineering.drawings (
  id bigint generated always as identity primary key,
  product_id text references engineering.products,
  order_item_id bigint,                                            -- a custom item, sales.order_items.line_item_id
  version int not null default 1 check (version > 0),
  url text, sent_on date, approved_on date, note text,
  check (product_id is not null or order_item_id is not null));

-- ───────────── planning: batch -> line ─────────────
create table planning.batches (
  id text primary key check (id ~ '^B-[0-9]{4}-[0-9]{2,}$'),
  status text not null default 'draft' check (status in ('draft','released','closed','cancelled')),
  planned_start date, planned_finish date,
  material_source text check (material_source in ('cutting_centre','own_material','mixed')),
  released_at timestamptz, closed_at timestamptz, notes text,
  created_at timestamptz not null default now(), created_by bigint references human_resources.employees,
  check (planned_finish >= planned_start), check (closed_at >= released_at));
create table planning.batch_lines (
  id bigint generated always as identity primary key,
  batch_id text not null references planning.batches,
  line_no int not null check (line_no > 0),
  product_id text references engineering.products,
  variant_id bigint references engineering.product_variants,
  spec text, qty int not null check (qty >= 0),
  source text not null default 'orders' check (source in ('orders','min_stock','forecast','mixed')),
  priority text not null default 'normal' check (priority in ('normal','high','extreme')),
  required_by date, notes text, removed_at timestamptz, removed_note text,
  unique (batch_id, line_no), check (removed_at is not null or product_id is not null));
create index on planning.batch_lines (product_id);

-- ───────────── production: item -> part ─────────────
create table production.batch_items (                              -- one row = one piece
  id bigint generated always as identity primary key,
  batch_line_id bigint not null references planning.batch_lines,
  item_no int not null check (item_no > 0),                        -- L1-3
  qr_code text not null unique default 'T'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
  order_item_id bigint,                                            -- its order line in sales.order_items; checked by a rule, never blocks the Shopify sync
  order_ref text,                                                  -- order number, only while the exact order line is not known
  is_locked boolean not null default false,                        -- custom items stay with their order
  required_by date,
  phase_code text not null default 'cutting' references public.phases(code),
  status text not null default 'waiting' check (status in ('waiting','ongoing','check','hold','done','scrapped')),
  printed_at timestamptz, voided_at timestamptz,                   -- voided = the line was made smaller
  unique (batch_line_id, item_no),
  check (order_item_id is null or order_ref is null),
  check (not is_locked or order_item_id is not null or order_ref is not null));
create index on production.batch_items (order_item_id) where order_item_id is not null;
create index on production.batch_items (phase_code, status);
create table production.batch_item_parts (                         -- only for pieces whose parts are followed one by one
  id bigint generated always as identity primary key,
  batch_item_id bigint not null references production.batch_items,
  product_part_id text not null references engineering.product_parts,
  phase_code text not null default 'cutting' references public.phases(code),
  status text not null default 'waiting' check (status in ('waiting','ongoing','check','hold','done','scrapped')),
  unique (batch_item_id, product_part_id));
create table production.phase_moves (                              -- the log: never edited or deleted
  id bigint generated always as identity primary key,
  batch_line_id bigint not null references planning.batch_lines,
  batch_item_id bigint references production.batch_items,          -- empty only for records copied from the sheets, which counted by line
  part_id bigint references production.batch_item_parts,
  phase_code text not null references public.phases(code),
  movement text not null check (movement in ('started','done','hold','resumed','rework','scrap')),
  qty int not null check (qty <> 0),
  moved_at timestamptz not null, recorded_at timestamptz not null default now(),
  recorded_by bigint references human_resources.employees,
  defect_cause_id smallint references engineering.defect_causes,
  notes text, request_id text unique,
  check (part_id is null or batch_item_id is not null));
create index on production.phase_moves (batch_line_id, phase_code);
create index on production.phase_moves (batch_item_id) where batch_item_id is not null;
create index on production.phase_moves (moved_at);
create table production.quality_checks (
  id bigint generated always as identity primary key,
  batch_line_id bigint not null references planning.batch_lines,
  batch_item_id bigint references production.batch_items,
  part_id bigint references production.batch_item_parts,
  phase_code text not null references public.phases(code),
  qty int not null default 1 check (qty > 0),
  result text not null check (result in ('pass','rework','scrap')),
  defect_cause_id smallint references engineering.defect_causes,
  checked_by bigint references human_resources.employees,
  checked_at timestamptz not null default now(), notes text);
create index on production.quality_checks (batch_line_id, phase_code);
create index on production.quality_checks (batch_item_id);
create table production.move_workers (
  move_id bigint not null references production.phase_moves, person_id bigint not null references human_resources.employees, primary key (move_id, person_id));
create table production.worker_phases (
  person_id bigint not null references human_resources.employees, phase_code text not null references public.phases(code), primary key (person_id, phase_code));
create table production.line_phases (                              -- only when one line needs a different route from its product
  batch_line_id bigint not null references planning.batch_lines, phase_code text not null references public.phases(code), primary key (batch_line_id, phase_code));
create table production.work_assignments (
  id bigint generated always as identity primary key,
  batch_line_id bigint not null references planning.batch_lines, phase_code text not null references public.phases(code),
  person_id bigint not null references human_resources.employees, qty int not null check (qty > 0),
  status text not null default 'open' check (status in ('open','done','cancelled')),
  assigned_on date not null default current_date, assigned_by bigint references human_resources.employees, note text);
create table production.issues (
  id bigint generated always as identity primary key,
  batch_line_id bigint references planning.batch_lines, batch_item_id bigint references production.batch_items,
  kind text not null check (kind in ('blocker','note','action','request')), body text not null,
  status text not null default 'open' check (status in ('open','resolved')),
  created_at timestamptz not null default now(), created_by bigint references human_resources.employees,
  assigned_to bigint references human_resources.employees, resolved_at timestamptz, resolved_by bigint references human_resources.employees, auto_ref text);
create index on production.issues (batch_line_id) where status = 'open';

create table planning.allocation_moves (                           -- every time a piece gets, changes or loses its order
  id bigint generated always as identity primary key,
  batch_line_id bigint not null references planning.batch_lines,
  batch_item_id bigint references production.batch_items,          -- empty for old cancelled records from the sheets
  qty int not null default 1 check (qty > 0),
  from_order_item bigint, from_ref text, to_order_item bigint, to_ref text,
  reason text, moved_at timestamptz not null default now(), moved_by bigint references human_resources.employees);
create index on planning.allocation_moves (batch_item_id);

-- ───────────── outside workshops: any phase, any mix ─────────────
create table purchasing.suppliers (
  id bigint generated always as identity primary key, name text not null unique, phone text,
  kind text not null default 'workshop' check (kind in ('workshop','supplier','both')), is_active boolean not null default true, notes text);
create table purchasing.supplier_phases (
  supplier_id bigint not null references purchasing.suppliers, phase_code text not null references public.phases(code), primary key (supplier_id, phase_code));
create table production.outside_jobs (
  id text primary key check (id ~ '^OJ-[0-9]{4}-[0-9]{2,}$'),      -- OJ-2612-01
  supplier_id bigint not null references purchasing.suppliers,
  sent_as text not null check (sent_as in ('cut_list','items','parts')),
  material_by text not null check (material_by in ('timbered','workshop')),
  status text not null default 'draft' check (status in ('draft','sent','back','cancelled')),
  sent_on date, due_on date, back_on date, notes text, created_by bigint references human_resources.employees,
  check (status = 'draft' or status = 'cancelled' or sent_on is not null), check (due_on >= sent_on), check (back_on >= sent_on));
create table production.outside_job_lines (                        -- one row per batch line and phase, so one job can cover several phases
  id bigint generated always as identity primary key,
  job_id text not null references production.outside_jobs,
  batch_line_id bigint not null references planning.batch_lines,
  phase_code text not null references public.phases(code),
  product_part_id text references engineering.product_parts,       -- only when single parts are sent
  qty int not null check (qty > 0),
  returned_qty int not null default 0 check (returned_qty >= 0),
  rejected_qty int not null default 0 check (rejected_qty >= 0),
  check (returned_qty <= qty), check (rejected_qty <= returned_qty));
create index on production.outside_job_lines (batch_line_id);

-- ───────────── inventory: places, trucks, materials ─────────────
create table inventory.locations (
  id text primary key, name text not null unique, kind text not null check (kind in ('workshop','warehouse','outside')),
  supplier_id bigint references purchasing.suppliers, is_active boolean not null default true);
insert into inventory.locations(id,name,kind) values ('workshop','Workshop','workshop'),('cairo','Cairo warehouse','warehouse'),('tanta','Tanta warehouse','warehouse');
create table inventory.shipments (
  id text primary key, from_location text not null default 'workshop' references inventory.locations, to_location text not null default 'cairo' references inventory.locations,
  driver text, shipped_on date, status text not null default 'sent' check (status in ('draft','sent','received','cancelled')), received_on date, notes text,
  check (from_location <> to_location));
create table inventory.shipment_lines (
  id bigint generated always as identity primary key, shipment_id text not null references inventory.shipments,
  batch_line_id bigint not null references planning.batch_lines, qty int not null check (qty > 0),
  received_qty int check (received_qty >= 0), notes text);
create index on inventory.shipment_lines (batch_line_id);
alter table production.batch_items add column shipment_line_id bigint references inventory.shipment_lines;
create table inventory.stock_moves (                               -- raw material for now; stock = the sum
  id bigint generated always as identity primary key, material_id text not null references engineering.materials,
  location_id text not null default 'workshop' references inventory.locations,
  kind text not null check (kind in ('purchase','issue','return','adjust','sent_out','sent_back')), qty numeric(14,4) not null check (qty <> 0),
  unit_cost numeric(14,4) check (unit_cost >= 0), batch_id text references planning.batches, outside_job_id text references production.outside_jobs,
  supplier text, moved_on date not null default current_date, recorded_by bigint references human_resources.employees, notes text, legacy_ref text unique);
create table core_settings.files (
  id bigint generated always as identity primary key, table_name text not null, row_id text not null, url text not null, note text,
  added_at timestamptz not null default now(), added_by bigint references human_resources.employees);
create index on core_settings.files (table_name, row_id);

-- ───────────── progress ─────────────
create view production.v_line_progress with (security_invoker = true) as
with m as (select batch_line_id, phase_code, sum(qty) filter (where movement='done') done, sum(qty) filter (where movement='rework') rework, max(moved_at) last_move
           from production.phase_moves where part_id is null group by 1,2)
, d as (select l.*, coalesce(sum(m.done) filter (where m.phase_code='cutting'),0) cutting, coalesce(sum(m.done) filter (where m.phase_code='assembly'),0) assembly,
    coalesce(sum(m.done) filter (where m.phase_code='veneering'),0) veneering, coalesce(sum(m.done) filter (where m.phase_code='painting'),0) painting,
    coalesce(sum(m.done) filter (where m.phase_code='packing'),0) packing, coalesce(sum(m.rework),0) reworked, max(m.last_move) last_move
  from planning.batch_lines l left join m on m.batch_line_id = l.id where l.removed_at is null group by l.id)
, x as (select d.*, coalesce((select count(*) from production.batch_items i where i.batch_line_id = d.id and i.status = 'scrapped'),0) scrapped from d)
, p1 as (select x.*, least(qty, packing) p_pack from x)
, p2 as (select p1.*, least(qty, greatest(painting, p_pack)) p_paint from p1)
, p3 as (select p2.*, least(qty, greatest(assembly, veneering, p_paint)) p_asm from p2)
, p4 as (select p3.*, least(qty, greatest(cutting, p_asm)) p_cut from p3)
, s as (select sl.batch_line_id, sum(sl.qty) shipped from inventory.shipment_lines sl join inventory.shipments h on h.id = sl.shipment_id and h.status <> 'cancelled' group by 1)
select p4.id batch_line_id, batch_id, line_no, product_id, spec, qty, priority, required_by, qty - p_cut not_started, p_cut - p_asm parts, p_asm - p_paint raw,
  p_paint - p_pack finished, p_pack packed, coalesce(s.shipped,0) shipped, p_pack - coalesce(s.shipped,0) ready_to_ship, reworked, scrapped, last_move
from p4 left join s on s.batch_line_id = p4.id;

create view production.v_items with (security_invoker = true) as
select i.id, l.batch_id||' · L'||l.line_no||'-'||i.item_no item, i.qr_code, l.product_id, p.name product, l.spec, coalesce(o.order_number::text, i.order_ref) order_no, i.order_item_id,
  i.is_locked, ph.name phase, i.phase_code, i.status, coalesce(i.required_by, l.required_by) required_by, l.priority, l.id batch_line_id, i.shipment_line_id
from production.batch_items i join planning.batch_lines l on l.id = i.batch_line_id left join engineering.products p on p.id = l.product_id join public.phases ph on ph.code = i.phase_code
left join sales.order_items oi on oi.line_item_id = i.order_item_id left join sales.orders o on o.id = oi.sales_order_id
where i.voided_at is null and l.removed_at is null;
create view production.v_free_items with (security_invoker = true) as
select * from production.v_items where order_item_id is null and order_no is null and status <> 'scrapped';
create view production.v_lost_order_links with (security_invoker = true) as          -- the order line vanished from Sales: needs a person
select i.id, i.order_item_id from production.batch_items i left join sales.order_items oi on oi.line_item_id = i.order_item_id where i.order_item_id is not null and oi.line_item_id is null;
create view production.v_outside_now with (security_invoker = true) as
select j.id job, s.name workshop, j.sent_as, j.material_by, j.due_on, j.due_on < current_date late, l.batch_id, l.line_no, l.product_id, x.phase_code, x.qty - x.returned_qty still_out
from production.outside_jobs j join purchasing.suppliers s on s.id = j.supplier_id join production.outside_job_lines x on x.job_id = j.id join planning.batch_lines l on l.id = x.batch_line_id
where j.status = 'sent' and x.returned_qty < x.qty;
create view production.v_worker_output with (security_invoker = true) as
select w.person_id, m.phase_code, (m.moved_at at time zone 'Africa/Cairo')::date as day, sum(m.qty) units
from production.move_workers w join production.phase_moves m on m.id = w.move_id and m.movement='done' group by 1,2,3;
create view inventory.v_material_stock with (security_invoker = true) as
select m.id material_id, v.location_id, m.description, m.uom, coalesce(sum(v.qty),0) on_hand from engineering.materials m left join inventory.stock_moves v on v.material_id = m.id group by 1,2,3,4;

-- ───────────── rules ─────────────
create function production.make_items(line bigint) returns int language plpgsql as $$      -- one row per piece, for every unit on the line
declare q int; have int; made int;
begin
  select qty into q from planning.batch_lines where id = line and removed_at is null for update;
  if q is null then raise exception 'Batch line not found.'; end if;
  select count(*) into have from production.batch_items where batch_line_id = line and voided_at is null;
  insert into production.batch_items(batch_line_id, item_no, phase_code)
  select line, (select coalesce(max(item_no),0) from production.batch_items where batch_line_id = line) + g, production.first_phase(line) from generate_series(1, q - have) g;
  get diagnostics made = row_count; return made;
end $$;
create function production.route(line bigint) returns table(code text, pos int) language sql stable as $$      -- the phases this line goes through, in order
  with own as (select phase_code from production.line_phases where batch_line_id = line),
       prod as (select r.phase_code from engineering.product_phases r join planning.batch_lines l on l.product_id = r.product_id where l.id = line),
       pick as (select phase_code from own union all select phase_code from prod where not exists (select 1 from own)
                union all select p.code from public.phases p where not p.is_optional and p.code is not null and not exists (select 1 from own) and not exists (select 1 from prod))
  select distinct c, production.pos(c) from (select phase_code c from pick union select 'packing' union select 'shipping') z where c <> 'design' and production.pos(c) is not null order by 2 $$;
create function production.first_phase(line bigint) returns text language sql stable as $$ select code from production.route(line) order by pos limit 1 $$;
create function production.next_phase(line bigint, phase text) returns text language sql stable as
$$ select code from production.route(line) where pos > production.pos(phase) order by pos limit 1 $$;

create function production.line_changed() returns trigger language plpgsql as $$
declare drop_n int; free_n int;
begin
  if production.importing() then return null; end if;
  if new.removed_at is not null then
    if old.removed_at is null and exists (select 1 from production.batch_items where batch_line_id = new.id and voided_at is null and shipment_line_id is not null) then raise exception 'Shipped lines cannot be removed.'; end if;
    if old.removed_at is null and exists (select 1 from production.batch_items where batch_line_id = new.id and voided_at is null and (order_item_id is not null or order_ref is not null)) then raise exception 'Some pieces belong to orders; move those orders first.'; end if;
    return null;
  end if;
  if tg_op = 'INSERT' or new.qty > old.qty then perform production.make_items(new.id);
  elsif new.qty < old.qty then
    drop_n := old.qty - new.qty;
    with c as (select id from production.batch_items i where batch_line_id = new.id and voided_at is null and order_item_id is null and order_ref is null and status = 'waiting'
                and not exists (select 1 from production.phase_moves m where m.batch_item_id = i.id) order by item_no desc limit drop_n)
    update production.batch_items i set voided_at = now() from c where c.id = i.id;
    get diagnostics free_n = row_count;
    if free_n < drop_n then raise exception 'Only % pieces are free and not started; the quantity cannot go down by %.', free_n, drop_n; end if;
  end if;
  return null;
end $$;
create trigger batch_lines_items after insert or update of qty, removed_at on planning.batch_lines for each row execute function production.line_changed();

create function production.check_item() returns trigger language plpgsql as $$      -- who a piece is for
declare q int; used int; old_o text; new_o text;
begin
  if tg_op = 'UPDATE' and new.batch_line_id <> old.batch_line_id then raise exception 'A piece never changes its batch line.'; end if;
  old_o := case when tg_op = 'UPDATE' then coalesce(old.order_item_id::text, old.order_ref) end; new_o := coalesce(new.order_item_id::text, new.order_ref);
  if new_o is not distinct from old_o or production.importing() then return new; end if;
  if tg_op = 'UPDATE' and old.is_locked and new.is_locked then raise exception 'This is a custom piece; it stays with its order.'; end if;
  if new_o is not null and (new.status = 'scrapped' or new.voided_at is not null) then raise exception 'This piece is no longer available.'; end if;
  if new.order_item_id is not null and coalesce(current_setting('app.shifting', true),'') <> 'on' then
    select coalesce(current_quantity, quantity) into q from sales.order_items where line_item_id = new.order_item_id for update;
    if q is null then raise exception 'This order item does not exist.'; end if;
    select count(*) into used from production.batch_items where order_item_id = new.order_item_id and id <> new.id and voided_at is null and status <> 'scrapped';
    if used >= q then raise exception 'This order item already has all its % pieces.', q; end if;
  end if;
  return new;
end $$;
create trigger batch_items_check before insert or update on production.batch_items for each row execute function production.check_item();
create function production.log_allocation() returns trigger language plpgsql as $$
begin
  if production.importing() then return null; end if;
  if tg_op = 'INSERT' then
    if coalesce(new.order_item_id::text, new.order_ref) is not null then
      insert into planning.allocation_moves(batch_line_id,batch_item_id,to_order_item,to_ref,reason,moved_by) values(new.batch_line_id,new.id,new.order_item_id,new.order_ref,nullif(current_setting('app.reason',true),''),core_settings.actor()); end if;
  elsif coalesce(new.order_item_id::text, new.order_ref) is distinct from coalesce(old.order_item_id::text, old.order_ref) then
    insert into planning.allocation_moves(batch_line_id,batch_item_id,from_order_item,from_ref,to_order_item,to_ref,reason,moved_by)
    values(new.batch_line_id,new.id,old.order_item_id,old.order_ref,new.order_item_id,new.order_ref,nullif(current_setting('app.reason',true),''),core_settings.actor());
  end if; return null;
end $$;
create trigger batch_items_allocation after insert or update on production.batch_items for each row execute function production.log_allocation();

create function planning.allocate(item bigint, order_item bigint, why text default null) returns void language plpgsql as $$      -- order_item empty = back to stock
begin
  perform set_config('app.reason', coalesce(why,''), true);
  update production.batch_items set order_item_id = order_item, order_ref = null where id = item and voided_at is null;
  if not found then raise exception 'Piece not found.'; end if;
  perform set_config('app.reason', '', true);
end $$;
create function planning.allocate_oldest(order_item bigint) returns bigint language plpgsql as $$      -- the most advanced free piece of that product
declare it bigint;
begin
  select i.id into it from production.batch_items i join planning.batch_lines l on l.id = i.batch_line_id join sales.order_items oi on oi.line_item_id = order_item and oi.timbered_product_id = l.product_id
  where i.order_item_id is null and i.order_ref is null and i.voided_at is null and l.removed_at is null and i.status not in ('scrapped','hold') and coalesce(l.spec,'') = ''
  order by production.pos(i.phase_code) desc, array_position(array['done','check','ongoing','waiting'], i.status), i.id limit 1 for update of i skip locked;
  if it is not null then perform planning.allocate(it, order_item, 'Nearest free piece'); end if;
  return it;
end $$;
create function planning.shift_back(silent_item bigint, taker_item bigint, why text) returns int language plpgsql as $$
-- The taker's order gets the ready piece; the silent order and everyone between them move one piece back.
declare ids bigint[]; ords bigint[]; refs text[]; n int; pid text; sp text; a record; b record;
begin
  if coalesce(why,'') = '' then raise exception 'Write the reason.'; end if;
  select l.product_id, coalesce(l.spec,'') sp, production.pos(i.phase_code) pos into a from production.batch_items i join planning.batch_lines l on l.id = i.batch_line_id where i.id = silent_item;
  select l.product_id, coalesce(l.spec,'') sp, production.pos(i.phase_code) pos into b from production.batch_items i join planning.batch_lines l on l.id = i.batch_line_id where i.id = taker_item;
  if silent_item = taker_item or a.product_id is distinct from b.product_id or a.sp <> b.sp then raise exception 'Both pieces must be the same product.'; end if;
  perform 1 from production.batch_items where id in (silent_item, taker_item) and (is_locked or voided_at is not null or status = 'scrapped' or (order_item_id is null and order_ref is null));
  if found then raise exception 'Custom or free pieces cannot be shifted.'; end if;
  perform 1 from production.batch_items i join planning.batch_lines l on l.id = i.batch_line_id where l.product_id = a.product_id for update of i;
  with r as (select i.id, i.order_item_id, i.order_ref, row_number() over (order by production.pos(i.phase_code) desc, array_position(array['done','check','ongoing','waiting','hold'], i.status), i.id) k
    from production.batch_items i join planning.batch_lines l on l.id = i.batch_line_id
    where l.product_id = a.product_id and coalesce(l.spec,'') = a.sp and l.removed_at is null and i.voided_at is null and not i.is_locked and i.status <> 'scrapped' and (i.order_item_id is not null or i.order_ref is not null))
  select array_agg(id order by k), array_agg(order_item_id order by k), array_agg(order_ref order by k) into ids, ords, refs from r
    where k between (select k from r where id = silent_item) and (select k from r where id = taker_item);
  n := cardinality(ids); if n is null then raise exception 'The taker must be behind the silent order.'; end if;
  perform set_config('app.reason', why, true), set_config('app.shifting', 'on', true);
  update production.batch_items i set order_item_id = ords[case when k = 1 then n else k - 1 end], order_ref = refs[case when k = 1 then n else k - 1 end]
    from generate_series(1, n) k where i.id = ids[k];
  perform set_config('app.reason', '', true), set_config('app.shifting', '', true);
  return n;
end $$;

create function production.check_move() returns trigger language plpgsql as $$
declare l record; i record; total int;
begin
  if production.importing() then return new; end if;
  select * into l from planning.batch_lines where id = new.batch_line_id for update;
  if l.removed_at is not null then raise exception 'This batch line was removed.'; end if;
  if (select status from planning.batches where id = l.batch_id) in ('draft','cancelled') then raise exception 'Release the batch first.'; end if;
  if new.batch_item_id is null then raise exception 'Record moves on pieces.'; end if;
  if abs(new.qty) <> 1 then raise exception 'One row is one piece.'; end if;
  if new.movement in ('rework','scrap','hold') and new.qty > 0 and new.defect_cause_id is null and coalesce(new.notes,'') = '' then raise exception 'Write the reason.'; end if;
  select * into i from production.batch_items where id = new.batch_item_id for update;
  if i.batch_line_id <> new.batch_line_id then raise exception 'This piece belongs to another batch line.'; end if;
  if i.voided_at is not null or i.status = 'scrapped' then raise exception 'This piece is no longer available.'; end if;
  if new.movement in ('started','done') and new.part_id is null then
    if i.status = 'hold' and new.qty > 0 then raise exception 'This piece is on hold.'; end if;
    select coalesce(sum(qty),0) + new.qty into total from production.phase_moves
      where batch_item_id = new.batch_item_id and part_id is null and phase_code = new.phase_code and movement = new.movement
        and id > coalesce((select max(id) from production.phase_moves where batch_item_id = new.batch_item_id and movement = 'rework' and part_id is null and production.pos(phase_code) <= production.pos(new.phase_code)),0);      -- sent back: this phase starts again
    if total > 1 then raise exception 'This piece was already recorded as % at %.', new.movement, new.phase_code; end if;
    if total < 0 then raise exception 'This piece was not recorded at %.', new.phase_code; end if;
  end if;
  return new;
end $$;
create trigger phase_moves_check before insert on production.phase_moves for each row execute function production.check_move();
create function production.no_change() returns trigger language plpgsql as
$$ begin raise exception 'The movement log is never edited or deleted. Record a correction instead.'; end $$;
create trigger phase_moves_locked before update or delete on production.phase_moves for each row execute function production.no_change();
create trigger quality_checks_locked before update or delete on production.quality_checks for each row execute function production.no_change();
create trigger allocation_moves_locked before update or delete on planning.allocation_moves for each row execute function production.no_change();

create function production.apply_move() returns trigger language plpgsql as $$      -- keeps the piece's phase and status in step with the log
declare st text; ph text := new.phase_code; chk boolean; nx text;
begin
  if production.importing() then return null; end if;
  select needs_check into chk from public.phases where code = new.phase_code;
  if new.qty < 0 then st := case new.movement when 'done' then 'ongoing' else 'waiting' end;
  elsif new.movement = 'started' then st := 'ongoing';
  elsif new.movement = 'hold' then st := 'hold';
  elsif new.movement = 'resumed' then st := case when exists (select 1 from production.phase_moves m where m.batch_item_id = new.batch_item_id and m.part_id is not distinct from new.part_id and m.phase_code = new.phase_code and m.movement = 'started') then 'ongoing' else 'waiting' end;
  elsif new.movement = 'rework' then st := 'waiting';
  elsif new.movement = 'scrap' then st := 'scrapped'; ph := 'scrap';
  elsif chk then st := 'check';
  else nx := production.next_phase(new.batch_line_id, new.phase_code); ph := coalesce(nx, new.phase_code); st := case when nx is null then 'done' else 'waiting' end; end if;
  if new.part_id is not null then update production.batch_item_parts set phase_code = ph, status = st where id = new.part_id;
  else
    if st = 'scrapped' then perform set_config('app.reason','Scrapped',true); end if;
    update production.batch_items set phase_code = ph, status = st, is_locked = is_locked and st <> 'scrapped',
      order_item_id = case when st = 'scrapped' then null else order_item_id end, order_ref = case when st = 'scrapped' then null else order_ref end where id = new.batch_item_id;
    if st = 'scrapped' then perform set_config('app.reason','',true); end if;
  end if;
  return null;
end $$;
create trigger phase_moves_apply after insert on production.phase_moves for each row execute function production.apply_move();

create function production.move_item(item bigint, phase text, what text default 'done', why text default null, cause smallint default null, workers bigint[] default null, tap text default null) returns bigint language plpgsql as $$
declare m bigint; ln bigint;
begin
  select batch_line_id into ln from production.batch_items where id = item; if ln is null then raise exception 'Piece not found.'; end if;
  insert into production.phase_moves(batch_line_id,batch_item_id,phase_code,movement,qty,moved_at,recorded_by,defect_cause_id,notes,request_id) values(ln,item,phase,what,1,now(),core_settings.actor(),cause,why,tap) returning id into m;
  insert into production.move_workers select m, w from unnest(workers) w; return m;
end $$;
create function production.move_line(line bigint, phase text, n int, what text default 'done', why text default null, workers bigint[] default null) returns int language plpgsql as $$
-- One tap for many pieces: takes the pieces that are nearest to this phase, orders first.
declare it bigint; c int := 0;
begin
  perform 1 from planning.batch_lines where id = line for update;
  for it in select i.id from production.batch_items i where i.batch_line_id = line and i.voided_at is null and i.status not in ('scrapped','hold','done') and production.pos(i.phase_code) <= production.pos(phase)
      and not (i.phase_code = phase and i.status = 'check')
      and (what <> 'started' or not (i.phase_code = phase and i.status = 'ongoing'))
    order by production.pos(i.phase_code) desc, i.status = 'ongoing' desc, (i.order_item_id is null and i.order_ref is null), i.item_no limit n loop
    perform production.move_item(it, phase, what, why, null, workers); c := c + 1; end loop;
  if c < n then raise exception 'Only % pieces can be recorded at %.', c, phase; end if;
  return c;
end $$;
create function production.take_back(item bigint, phase text, what text default 'done') returns void language plpgsql as $$      -- undo a wrong tap; both rows stay in the log
begin
  if exists (select 1 from production.batch_items where id = item and shipment_line_id is not null) then raise exception 'This piece was already shipped.'; end if;
  insert into production.phase_moves(batch_line_id,batch_item_id,phase_code,movement,qty,moved_at,recorded_by,notes) select batch_line_id,id,phase,what,-1,now(),core_settings.actor(),'Taken back' from production.batch_items where id = item;
end $$;
create function production.check_quality(item bigint, phase text, res text, cause smallint default null, note text default null) returns bigint language plpgsql as $$
declare i record; q bigint; nx text;
begin
  select * into i from production.batch_items where id = item for update; if i.id is null then raise exception 'Piece not found.'; end if;
  if res <> 'pass' and cause is null then raise exception 'Choose the defect cause.'; end if;
  if not exists (select 1 from production.phase_moves where batch_item_id = item and phase_code = phase and movement = 'done') then raise exception 'This piece has not finished % yet.', phase; end if;
  if i.shipment_line_id is not null then raise exception 'This piece was already shipped.'; end if;
  insert into production.quality_checks(batch_line_id,batch_item_id,phase_code,result,defect_cause_id,checked_by,notes) values(i.batch_line_id,item,phase,res,cause,core_settings.actor(),note) returning id into q;
  if res = 'pass' then
    if i.phase_code = phase and i.status = 'check' then nx := production.next_phase(i.batch_line_id, phase);
      update production.batch_items set phase_code = coalesce(nx, phase), status = case when nx is null then 'done' else 'waiting' end where id = item; end if;
  elsif res = 'rework' then
    insert into production.phase_moves(batch_line_id,batch_item_id,phase_code,movement,qty,moved_at,recorded_by,notes)      -- everything done from this phase on has to be done again
    select i.batch_line_id, item, m.phase_code, 'done', -1, now(), core_settings.actor(), 'Rework' from production.phase_moves m
      where m.batch_item_id = item and m.part_id is null and m.movement = 'done' and production.pos(m.phase_code) >= production.pos(phase) group by m.phase_code having sum(m.qty) > 0;
    perform production.move_item(item, phase, 'rework', note, cause);
  else perform production.move_item(item, phase, 'scrap', note, cause); end if;
  return q;
end $$;
create function production.scan(label text, phase text, what text default 'done') returns bigint language plpgsql as $$
declare it bigint;
begin
  select id into it from production.batch_items where qr_code = upper(trim(label)) and voided_at is null;
  if it is null then raise exception 'Unknown label.'; end if;
  return production.move_item(it, phase, what);
end $$;
create function production.follow_parts(item bigint) returns int language plpgsql as $$      -- start following the parts of one piece: L1-3/1, L1-3/2 …
declare n int;
begin
  insert into production.batch_item_parts(batch_item_id, product_part_id, phase_code) select i.id, p.id, i.phase_code from production.batch_items i join planning.batch_lines l on l.id = i.batch_line_id
    join engineering.product_parts p on p.product_id = l.product_id where i.id = item on conflict do nothing;
  get diagnostics n = row_count; if n = 0 and not exists (select 1 from production.batch_item_parts where batch_item_id = item) then raise exception 'This product has no parts list yet.'; end if; return n;
end $$;
create view production.v_unchecked with (security_invoker = true) as      -- finished a phase, moved on, and nobody checked it
select m.batch_item_id, m.phase_code, max(m.moved_at) done_at from production.phase_moves m join public.phases p on p.code = m.phase_code and p.needs_check
where m.batch_item_id is not null and m.part_id is null and m.movement = 'done'
  group by 1,2 having sum(m.qty) > 0
  and not exists (select 1 from production.quality_checks q where q.batch_item_id = m.batch_item_id and q.phase_code = m.phase_code and q.part_id is null and q.result = 'pass' and q.checked_at >= max(m.moved_at) filter (where m.qty > 0));

create function inventory.check_shipment() returns trigger language plpgsql as $$      -- only packed pieces leave; orders first
declare n int;
begin
  if production.importing() then return new; end if;
  perform 1 from planning.batch_lines where id = new.batch_line_id for update;
  with c as (select id from production.batch_items where batch_line_id = new.batch_line_id and voided_at is null and shipment_line_id is null and phase_code = 'shipping' and status in ('waiting','ongoing')
             order by (order_item_id is null and order_ref is null), item_no limit new.qty)
  update production.batch_items i set shipment_line_id = new.id, status = 'done' from c where c.id = i.id;
  get diagnostics n = row_count;
  if n < new.qty then raise exception 'Only % packed and checked pieces are ready to ship.', n; end if;
  return new;
end $$;
create trigger shipment_lines_check after insert on inventory.shipment_lines for each row execute function inventory.check_shipment();
create function inventory.shipment_line_locked() returns trigger language plpgsql as $$
begin if production.importing() then return coalesce(new, old); end if;
  if tg_op = 'DELETE' or new.qty <> old.qty or new.batch_line_id <> old.batch_line_id then raise exception 'Cancel the shipment and make a new one.'; end if;
  return new; end $$;
create trigger shipment_lines_locked before update or delete on inventory.shipment_lines for each row execute function inventory.shipment_line_locked();
create function inventory.shipment_cancelled() returns trigger language plpgsql as $$
begin
  if old.status = 'cancelled' and new.status <> 'cancelled' then raise exception 'A cancelled shipment stays cancelled.'; end if;
  if new.status = 'cancelled' and old.status = 'received' then raise exception 'This shipment was already received.'; end if;
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    update production.batch_items set shipment_line_id = null, status = 'waiting' where shipment_line_id in (select id from inventory.shipment_lines where shipment_id = new.id); end if;
  return null; end $$;
create trigger shipments_cancelled after update of status on inventory.shipments for each row execute function inventory.shipment_cancelled();
create function production.batch_status() returns trigger language plpgsql as $$
begin
  if production.importing() then return new; end if;
  if new.status = 'released' and new.released_at is null then new.released_at := now(); end if;
  if new.status = 'closed' and new.closed_at is null then new.closed_at := now(); end if;
  return new; end $$;
create trigger batches_dates before insert or update on planning.batches for each row execute function production.batch_status();

-- ───────────── access and change log ─────────────
do $$ declare r record; a text; begin
  for r in select schemaname s, tablename t from pg_tables where schemaname in ('core_settings','engineering','planning','purchasing','production','inventory') loop execute format('alter table %I.%I enable row level security', r.s, r.t); end loop;
  foreach a in array array['anon','authenticated'] loop
    execute format('revoke all on schema core_settings, engineering, planning, purchasing, production, inventory from %I', a);
    execute format('revoke all on all tables in schema core_settings, engineering, planning, purchasing, production, inventory from %I', a);
    execute format('revoke all on all functions in schema core_settings, engineering, planning, purchasing, production, inventory from public, %I', a);
  end loop; end $$;
select core_settings.log_all_tables();
