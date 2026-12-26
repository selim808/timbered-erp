-- Views (everything calculated) and rules (what the database refuses).

-- Units through each stage, with the same rule the production app uses today:
-- a unit recorded at a later stage has passed the earlier ones, and nothing counts above the line's quantity.
create view production.v_line_progress as
with d as (
  select l.id, l.batch_id, l.line_no, l.product_id, l.spec, l.qty, l.priority, l.required_by,
    coalesce(sum(m.qty) filter (where m.movement='done' and m.stage_code='cutting'),0)    as cutting,
    coalesce(sum(m.qty) filter (where m.movement='done' and m.stage_code='assembly'),0)   as assembly,
    coalesce(sum(m.qty) filter (where m.movement='done' and m.stage_code='veneering'),0)  as veneering,
    coalesce(sum(m.qty) filter (where m.movement='done' and m.stage_code='painting'),0)   as painting,
    coalesce(sum(m.qty) filter (where m.movement='done' and m.stage_code='upholstery'),0) as upholstery,
    coalesce(sum(m.qty) filter (where m.movement='done' and m.stage_code='qc'),0)         as qc,
    coalesce(sum(m.qty) filter (where m.movement='done' and m.stage_code='packing'),0)    as packing,
    coalesce(sum(m.qty) filter (where m.movement='rework'),0) as reworked,
    max(m.moved_at) as last_move
  from production.batch_lines l left join production.stage_moves m on m.batch_line_id = l.id
  where l.removed_at is null
  group by l.id
), p1 as (select d.*, least(qty, packing) as p_pack, least(qty, greatest(qc, packing)) as p_qc from d)
, p2 as (select p1.*, least(qty, greatest(painting, p_qc)) as p_paint from p1)
, p3 as (select p2.*, least(qty, greatest(veneering, p_paint)) as p_ven from p2)
, p4 as (select p3.*, least(qty, greatest(assembly, p_ven)) as p_asm from p3)
, p5 as (select p4.*, least(qty, greatest(cutting, p_asm)) as p_cut from p4)
, s as (select sl.batch_line_id, sum(sl.qty) as shipped from production.shipment_lines sl
        join production.shipments h on h.id = sl.shipment_id and h.status <> 'cancelled' group by 1)
select p5.id as batch_line_id, batch_id, line_no, product_id, spec, qty, priority, required_by,
  qty - p_cut          as not_started,
  p_cut - p_asm        as parts,
  p_asm - p_paint      as raw,
  p_paint - p_pack     as finished,
  p_pack               as packed,
  coalesce(s.shipped,0)          as shipped,
  p_pack - coalesce(s.shipped,0) as ready_to_ship,
  reworked, last_move
from p5 left join s on s.batch_line_id = p5.id;

-- Where each order's units are.
create view production.v_order_lines as
select a.order_no, a.id as allocation_id, a.qty as allocated, p.*
from production.allocations a join production.v_line_progress p on p.batch_line_id = a.batch_line_id
where a.status = 'active' and a.order_no is not null;

-- Units with no order and no stock allocation.
create view production.v_unallocated as
select p.batch_line_id, p.batch_id, p.line_no, p.product_id, p.qty,
       p.qty - coalesce(sum(a.qty) filter (where a.status='active'),0) as unallocated
from production.v_line_progress p left join production.allocations a on a.batch_line_id = p.batch_line_id
group by 1,2,3,4,5
having p.qty > coalesce(sum(a.qty) filter (where a.status='active'),0);

create view production.v_material_stock as
select m.id as material_id, m.description, m.uom, coalesce(sum(v.qty),0) as on_hand
from production.materials m left join production.material_moves v on v.material_id = m.id group by 1,2,3;

create view production.v_worker_output as
select w.person_id, m.stage_code, (m.moved_at at time zone 'Africa/Cairo')::date as day, sum(m.qty) as units
from production.move_workers w join production.stage_moves m on m.id = w.move_id and m.movement='done'
group by 1,2,3;

-- ───────────── rules ─────────────
-- Imports of old history set app.importing = on, because the old sheets already break some of these rules.
create function production.importing() returns boolean language sql stable as
$$ select coalesce(current_setting('app.importing', true),'') = 'on' $$;

create function production.check_move() returns trigger language plpgsql as $$
declare l record; total int;
begin
  if production.importing() then return new; end if;
  select * into l from production.batch_lines where id = new.batch_line_id for update;
  if l.removed_at is not null then raise exception 'This batch line was removed.'; end if;
  if not (select is_active from production.stages where code = new.stage_code) then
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
create trigger stage_moves_check before insert on production.stage_moves for each row execute function production.check_move();

create function production.no_change() returns trigger language plpgsql as
$$ begin raise exception 'The movement log is never edited or deleted. Record a correction instead.'; end $$;
create trigger stage_moves_locked before update or delete on production.stage_moves for each row execute function production.no_change();

create function production.check_allocation() returns trigger language plpgsql as $$
declare cap int; used int;
begin
  if production.importing() or new.status <> 'active' then return new; end if;
  select qty into cap from production.batch_lines where id = new.batch_line_id for update;
  select coalesce(sum(qty),0) into used from production.allocations
    where batch_line_id = new.batch_line_id and status = 'active' and id is distinct from new.id;
  if used + new.qty > cap then raise exception 'Only % of % units are free on this line.', cap - used, cap; end if;
  return new;
end $$;
create trigger allocations_check before insert or update on production.allocations for each row execute function production.check_allocation();

create function production.check_shipment() returns trigger language plpgsql as $$
declare ready int;
begin
  if production.importing() then return new; end if;
  perform 1 from production.batch_lines where id = new.batch_line_id for update;
  select ready_to_ship into ready from production.v_line_progress where batch_line_id = new.batch_line_id;
  if new.qty > coalesce(ready,0) then raise exception 'Only % packed units are ready to ship.', coalesce(ready,0); end if;
  return new;
end $$;
create trigger shipment_lines_check before insert on production.shipment_lines for each row execute function production.check_shipment();

create function production.check_line_qty() returns trigger language plpgsql as $$
declare used int; sent int;
begin
  if production.importing() then return new; end if;
  select coalesce(sum(qty),0) into used from production.allocations where batch_line_id = new.id and status = 'active';
  select coalesce(sum(s.qty),0) into sent from production.shipment_lines s join production.shipments h on h.id = s.shipment_id
    where s.batch_line_id = new.id and h.status <> 'cancelled';
  if new.qty < used then raise exception '% units are allocated; free them before lowering the quantity.', used; end if;
  if new.qty < sent then raise exception '% units were already shipped.', sent; end if;
  if new.removed_at is not null and old.removed_at is null and sent > 0 then raise exception 'Shipped lines cannot be removed.'; end if;
  return new;
end $$;
create trigger batch_lines_check before update on production.batch_lines for each row execute function production.check_line_qty();
