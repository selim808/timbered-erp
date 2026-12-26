-- The doors the ERP's production screens use. Two functions, callable only by the ERP's server (service_role):
--   public.production_read(what, options)  reads;  public.production_do(who, action, details)  changes, always with a name.
-- Runs after 08. Creates functions only; no table is changed.
create or replace function public.production_read(what text, p jsonb default '{}') returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r jsonb; ln bigint;
begin
  if what = 'board' then
    with l as (select l.* from planning.batch_lines l join planning.batches b on b.id = l.batch_id where l.removed_at is null and b.status in ('draft','released'))
    , mv as (select distinct on (m.batch_item_id) m.batch_item_id, m.moved_at, m.id from production.phase_moves m where m.batch_item_id is not null and m.part_id is null and m.qty > 0 order by m.batch_item_id, m.id desc)
    , lm as (select batch_line_id, max(moved_at) at from production.phase_moves group by 1)
    select jsonb_build_object(
      'today', (now() at time zone 'Africa/Cairo')::date,
      'phases', (select jsonb_agg(jsonb_build_object('code',code,'name',name,'check',needs_check,'optional',is_optional) order by production.pos(code)) from public.phases where code is not null and is_active and production.pos(code) >= production.pos('cutting') and production.pos(code) <= production.pos('shipping')),
      'causes', (select jsonb_agg(jsonb_build_object('id',id,'name',name) order by id) from engineering.defect_causes where is_active),
      'people', (select jsonb_agg(jsonb_build_object('id',e.id,'no',v.employee_no,'name',e.name,'ar',e.name_ar,'title',e.job_title,'section',e.section,'owner',e.kind='owner','phases',(select coalesce(jsonb_agg(w.phase_code),'[]') from production.worker_phases w join human_resources.employees o on o.id=w.person_id where coalesce(o.merged_into,o.id)=e.id)) order by v.employee_no)
                 from human_resources.employees e join human_resources.v_employees v on v.id=e.id where e.is_active and e.merged_into is null and e.department_code in (select code from core_settings.departments where name in ('Core and Settings','Production'))),
      'batches', (select coalesce(jsonb_agg(jsonb_build_object('id',id,'status',status,'start',planned_start,'finish',planned_finish,'notes',notes) order by id desc),'[]') from planning.batches where status in ('draft','released')),
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'batch',l.batch_id,'no',l.line_no,'pid',l.product_id,'name',x.name,'ar',x.name_ar,'img',x.image_url,'custom',x.is_custom,'spec',l.spec,'qty',l.qty,'priority',l.priority,'due',l.required_by,'notes',l.notes,
                  'shipped',(select count(*) from production.batch_items i where i.batch_line_id=l.id and i.voided_at is null and i.shipment_line_id is not null),'last',lm.at,
                  'route',(select jsonb_agg(code order by pos) from production.route(l.id))) order by l.batch_id, l.line_no),'[]')
                from l left join engineering.products x on x.id=l.product_id left join lm on lm.batch_line_id=l.id),
      'items', (select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'line',i.batch_line_id,'no',i.item_no,'qr',i.qr_code,'phase',i.phase_code,'st',i.status,'order',coalesce(o.order_number::text,i.order_ref),'oi',i.order_item_id,'locked',i.is_locked,'since',mv.moved_at,
                  'who',(select jsonb_agg(w.person_id) from production.move_workers w where w.move_id=mv.id),'parts',(select count(*) from production.batch_item_parts q where q.batch_item_id=i.id)) order by i.batch_line_id,i.item_no),'[]')
                from production.batch_items i join l on l.id=i.batch_line_id left join mv on mv.batch_item_id=i.id left join sales.order_items oi on oi.line_item_id=i.order_item_id left join sales.orders o on o.id=oi.sales_order_id
                where i.voided_at is null and i.shipment_line_id is null and i.status<>'scrapped'),
      'issues', (select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'line',s.batch_line_id,'kind',s.kind,'body',s.body,'at',s.created_at,'by',s.created_by,'to',s.assigned_to) order by s.id desc),'[]') from production.issues s where s.status='open'),
      'unchecked', (select coalesce(jsonb_agg(jsonb_build_object('item',u.batch_item_id,'phase',u.phase_code,'at',u.done_at)),'[]') from production.v_unchecked u join production.batch_items i on i.id=u.batch_item_id where i.shipment_line_id is null and i.voided_at is null and i.status not in ('scrapped','check')),
      'outside', (select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'shop',s.name,'as',j.sent_as,'material',j.material_by,'status',j.status,'sent',j.sent_on,'due',j.due_on,'notes',j.notes,
                    'lines',(select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'line',x.batch_line_id,'phase',x.phase_code,'qty',x.qty,'back',x.returned_qty,'bad',x.rejected_qty) order by x.id),'[]') from production.outside_job_lines x where x.job_id=j.id)) order by j.id desc),'[]')
                  from production.outside_jobs j join purchasing.suppliers s on s.id=j.supplier_id where j.status in ('draft','sent')),
      'shops', (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]') from purchasing.suppliers where is_active and kind in ('workshop','both')),
      'shipments', (select coalesce(jsonb_agg(to_jsonb(z) order by z.shipped_on desc nulls last, z.id desc),'[]') from (select h.id,h.driver,h.shipped_on,h.status,h.to_location,(select coalesce(sum(qty),0) from inventory.shipment_lines x where x.shipment_id=h.id) qty from inventory.shipments h order by h.shipped_on desc nulls last, h.id desc limit 12) z),
      'moves', (select coalesce(jsonb_agg(to_jsonb(z) order by z.id desc),'[]') from (select m.id,m.batch_line_id line,m.batch_item_id item,m.phase_code phase,m.movement what,m.qty,m.moved_at at,e.name by from production.phase_moves m left join human_resources.employees e on e.id=m.recorded_by where m.moved_at >= (date_trunc('day',now() at time zone 'Africa/Cairo') at time zone 'Africa/Cairo') order by m.id desc limit 300) z)
    ) into r;
  elsif what = 'line' then
    ln := (p->>'line')::bigint;
    select jsonb_build_object(
      'items', (select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'no',i.item_no,'qr',i.qr_code,'phase',i.phase_code,'st',i.status,'order',coalesce(o.order_number::text,i.order_ref),'locked',i.is_locked,'ship',s.shipment_id,
                  'parts',(select jsonb_agg(jsonb_build_object('no',ep.part_no,'name',coalesce(ep.part_name_en,ep.part_name_ar),'phase',bp.phase_code,'st',bp.status) order by ep.part_no,ep.id) from production.batch_item_parts bp join engineering.product_parts ep on ep.id=bp.product_part_id where bp.batch_item_id=i.id)) order by i.item_no),'[]')
                from production.batch_items i left join inventory.shipment_lines s on s.id=i.shipment_line_id left join sales.order_items oi on oi.line_item_id=i.order_item_id left join sales.orders o on o.id=oi.sales_order_id where i.batch_line_id=ln and i.voided_at is null),
      'log', (select coalesce(jsonb_agg(to_jsonb(z) order by z.at desc),'[]') from (
                select m.moved_at at, i.item_no no, m.phase_code phase, m.movement what, m.qty, e.name by, coalesce(c.name||coalesce(': '||m.notes,''),m.notes) note, (select string_agg(w.name,', ') from production.move_workers mw join human_resources.employees w on w.id=mw.person_id where mw.move_id=m.id) who
                  from production.phase_moves m left join production.batch_items i on i.id=m.batch_item_id left join human_resources.employees e on e.id=m.recorded_by left join engineering.defect_causes c on c.id=m.defect_cause_id where m.batch_line_id=ln
                union all select q.checked_at, i.item_no, q.phase_code, 'check: '||q.result, q.qty, e.name, coalesce(c.name||coalesce(': '||q.notes,''),q.notes), null from production.quality_checks q left join production.batch_items i on i.id=q.batch_item_id left join human_resources.employees e on e.id=q.checked_by left join engineering.defect_causes c on c.id=q.defect_cause_id where q.batch_line_id=ln
                union all select a.moved_at, i.item_no, null, 'order', a.qty, e.name, coalesce('#'||coalesce(fo.order_number::text,a.from_ref),'stock')||' → '||coalesce('#'||coalesce(tt.order_number::text,a.to_ref),'stock')||coalesce(' · '||a.reason,''), null from planning.allocation_moves a left join production.batch_items i on i.id=a.batch_item_id left join human_resources.employees e on e.id=a.moved_by
                  left join sales.order_items fi on fi.line_item_id=a.from_order_item left join sales.orders fo on fo.id=fi.sales_order_id left join sales.order_items ti on ti.line_item_id=a.to_order_item left join sales.orders tt on tt.id=ti.sales_order_id where a.batch_line_id=ln
                order by 1 desc limit 120) z)) into r;
  elsif what = 'waiting' then       -- open order items that have no piece yet
    select coalesce(jsonb_agg(to_jsonb(z) order by z.placed, z."order"),'[]') into r from (
      select oi.line_item_id oi, o.order_number "order", o.created_at::date placed, oi.timbered_product_id pid, x.name, x.image_url img, coalesce(oi.current_quantity,oi.quantity) qty,
        (select count(*) from production.batch_items i where i.order_item_id=oi.line_item_id and i.voided_at is null and i.status<>'scrapped') have,
        (select count(*) from production.batch_items i join planning.batch_lines l on l.id=i.batch_line_id join planning.batches b on b.id=l.batch_id and b.status in ('draft','released') where l.product_id=oi.timbered_product_id and l.removed_at is null and i.voided_at is null and i.order_item_id is null and i.order_ref is null and i.shipment_line_id is null and i.status not in ('scrapped','hold') and coalesce(l.spec,'')='') free
      from sales.order_items oi join sales.orders o on o.id=oi.sales_order_id join engineering.products x on x.id=oi.timbered_product_id
      where o.cancelled_at is null and o.closed_at is null and coalesce(o.fulfillment_status,'')<>'fulfilled') z where z.qty > z.have;
  elsif what = 'products' then
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'ar',name_ar,'img',image_url,'phases',(select coalesce(jsonb_agg(phase_code),'[]') from engineering.product_phases f where f.product_id=x.id)) order by name),'[]') into r from engineering.products x where is_active and not is_custom;
  elsif what = 'parts' then         -- cut list: [{"line":1,"n":3}]
    select coalesce(jsonb_agg(jsonb_build_object('line',l.id,'n',w.n,'part',t.id,'ar',t.part_name_ar,'en',t.part_name_en,'mat',t.material_id,'matname',m.description,'family',m.family,'t',t.thickness_mm,'w',t.width_cm,'l',t.length_cm,'d',t.diameter_mm,'per',t.qty_per_unit,'total',t.qty_per_unit*w.n,'process',t.process,'notes',t.notes) order by l.batch_id,l.line_no,t.id),'[]') into r
      from jsonb_to_recordset(p->'lines') w(line bigint, n int) join planning.batch_lines l on l.id=w.line join engineering.product_parts t on t.product_id=l.product_id left join engineering.materials m on m.id=t.material_id;
  elsif what = 'output' then
    select coalesce(jsonb_agg(to_jsonb(z)),'[]') into r from (select coalesce(e.merged_into,e.id) person, phase_code phase, sum(units) units, count(distinct day) days from production.v_worker_output v join human_resources.employees e on e.id=v.person_id where day > (now() at time zone 'Africa/Cairo')::date - 30 group by 1,2) z;
  else raise exception 'Unknown request.'; end if;
  return coalesce(r,'null'::jsonb);
end $$;

create or replace function public.production_do(who bigint, action text, p jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare it record; x record; n int := 0; k bigint; t text; ids jsonb := '[]'; workers bigint[]; ym text; cause smallint; why text; undo text;
begin
  if not exists (select 1 from human_resources.employees where id = who and is_active and merged_into is null and kind in ('owner','supervisor')) then raise exception 'Choose your name first.'; end if;
  perform set_config('app.employee_id', who::text, true), set_config('app.importing', 'off', true);
  ym := to_char(now() at time zone 'Africa/Cairo','YYMM'); cause := nullif(p->>'cause','')::smallint; why := nullif(trim(p->>'why'),'');
  select array_agg(distinct v::bigint) into workers from jsonb_array_elements_text(coalesce(p->'workers','[]')) v;

  if action in ('start','finish','hold','resume','pass','rework','scrap','back','jump') then      -- pieces, exactly the ones that were on the screen
    for it in select i.*, w.phase was_phase, w.st was_st from jsonb_to_recordset(p->'items') w(id bigint, phase text, st text) join production.batch_items i on i.id = w.id order by i.id for update of i loop
      if it.phase_code <> it.was_phase or it.status <> it.was_st or it.voided_at is not null then raise exception 'Someone already moved piece % of this line. Nothing was saved; the board is refreshed.', it.item_no; end if;
      if action = 'start' then perform production.move_item(it.id, it.phase_code, 'started', why, null, workers);
      elsif action = 'finish' then
        if it.status not in ('waiting','ongoing') then raise exception 'This piece cannot be finished now.'; end if;
        if it.status = 'waiting' then perform production.move_item(it.id, it.phase_code, 'started', why, null, workers); end if;
        perform production.move_item(it.id, it.phase_code, 'done', why, null, workers);
        if coalesce((p->>'pass')::boolean,false) and exists (select 1 from public.phases where code = it.phase_code and needs_check) then perform production.check_quality(it.id, it.phase_code, 'pass', null, why); end if;
      elsif action = 'hold' then if why is null then raise exception 'Write the reason.'; end if; perform production.move_item(it.id, it.phase_code, 'hold', why);
      elsif action = 'resume' then perform production.move_item(it.id, it.phase_code, 'resumed', why);
      elsif action in ('pass','rework','scrap') and coalesce(p->>'phase',it.phase_code) in (select m.phase_code from production.phase_moves m where m.batch_item_id = it.id and m.movement = 'done' group by 1 having sum(m.qty) > 0) then
        perform production.check_quality(it.id, coalesce(p->>'phase',it.phase_code), action, cause, why);
      elsif action = 'scrap' then if cause is null then raise exception 'Choose the defect cause.'; end if; perform production.move_item(it.id, it.phase_code, 'scrap', why, cause);
      elsif action = 'pass' then raise exception 'This piece has not finished that phase yet.';
      elsif action in ('back','rework') then      -- send back to an earlier phase (or redo this one)
        t := coalesce(p->>'phase', it.phase_code);
        if cause is null then raise exception 'Choose the defect cause.'; end if;
        if production.pos(t) > production.pos(it.phase_code) or t not in (select code from production.route(it.batch_line_id)) then raise exception 'Choose an earlier phase of this product.'; end if;
        if exists (select 1 from production.phase_moves m where m.batch_item_id = it.id and m.phase_code = t and m.movement = 'done' group by m.phase_code having sum(m.qty) > 0) then perform production.check_quality(it.id, t, 'rework', cause, why);
        else
          insert into production.phase_moves(batch_line_id,batch_item_id,phase_code,movement,qty,moved_at,recorded_by,notes) select it.batch_line_id, it.id, m.phase_code, 'done', -1, now(), who, 'Rework' from production.phase_moves m
            where m.batch_item_id = it.id and m.part_id is null and m.movement = 'done' and production.pos(m.phase_code) > production.pos(t) group by m.phase_code having sum(m.qty) > 0;
          perform production.move_item(it.id, t, 'rework', why, cause); end if;
      elsif action = 'jump' then                  -- the workshop is ahead of the screen
        t := p->>'phase'; if production.pos(t) <= production.pos(it.phase_code) or t = 'shipping' then raise exception 'Choose a later phase.'; end if;
        perform production.move_item(it.id, t, 'started', coalesce(why,'Skipped forward'), null, workers); end if;
      n := n + 1; ids := ids || to_jsonb(it.id);
    end loop;
    if n = 0 or n <> jsonb_array_length(p->'items') then raise exception 'Choose at least one piece.'; end if;
    return jsonb_build_object('n', n, 'items', ids);
  elsif action = 'undo' then                      -- a wrong tap: start or finish, right after it was made
    for it in select i.* from jsonb_array_elements_text(p->'items') w join production.batch_items i on i.id = w::bigint order by i.id for update of i loop
      t := p->>'phase'; undo := p->>'what';
      if exists (select 1 from production.quality_checks where batch_item_id = it.id and phase_code = t and checked_at > now() - interval '1 day') then raise exception 'It was already checked. Send it back instead.'; end if;
      if it.status = 'hold' then raise exception 'This piece is on hold.'; end if;
      if (undo = 'start' and not (it.phase_code = t and it.status = 'ongoing')) or (undo <> 'start' and not ((it.phase_code = t and it.status = 'check') or (it.phase_code = production.next_phase(it.batch_line_id, t) and it.status = 'waiting'))) then raise exception 'This piece has moved on since; use Send back.'; end if;
      if undo <> 'start' then perform production.take_back(it.id, t, 'done'); end if;
      if undo in ('start','direct') then perform production.take_back(it.id, t, 'started'); end if; n := n + 1;
    end loop; return jsonb_build_object('n', n);
  elsif action = 'scan' then
    select i.id, i.batch_line_id into it from production.batch_items i where qr_code = upper(trim(p->>'code')) and voided_at is null;
    if it.id is null then raise exception 'Unknown label.'; end if; return jsonb_build_object('item', it.id, 'line', it.batch_line_id);
  elsif action = 'allocate' then perform planning.allocate((p->>'item')::bigint, nullif(p->>'oi','')::bigint, why); return '{"ok":true}';
  elsif action = 'allocate_oldest' then k := planning.allocate_oldest((p->>'oi')::bigint); if k is null then raise exception 'No free piece of this product. Add it to a batch.'; end if; return jsonb_build_object('item', k);
  elsif action = 'shift' then return jsonb_build_object('n', planning.shift_back((p->>'silent')::bigint, (p->>'taker')::bigint, why));
  elsif action = 'lock' then update production.batch_items set is_locked = (p->>'on')::boolean where id = (p->>'item')::bigint; return '{"ok":true}';
  elsif action = 'follow_parts' then return jsonb_build_object('n', production.follow_parts((p->>'item')::bigint));
  elsif action = 'batch_new' then
    perform pg_advisory_xact_lock(hashtext('batch_no'));
    select 'B-'||ym||'-'||lpad((coalesce(max(split_part(id,'-',3)::int),0)+1)::text,2,'0') into t from planning.batches where id like 'B-'||ym||'-%';
    insert into planning.batches(id,planned_start,planned_finish,notes,created_by) values(t,nullif(p->>'start','')::date,nullif(p->>'finish','')::date,why,who); return jsonb_build_object('batch', t);
  elsif action = 'batch_set' then
    if p->>'status' = 'closed' and exists (select 1 from production.batch_items i join planning.batch_lines l on l.id=i.batch_line_id where l.batch_id=p->>'batch' and l.removed_at is null and i.voided_at is null and i.shipment_line_id is null and i.status<>'scrapped') then raise exception 'Some pieces of this batch are not shipped yet.'; end if;
    if p->>'status' = 'released' and not exists (select 1 from planning.batch_lines where batch_id=p->>'batch' and removed_at is null and qty>0) then raise exception 'Add at least one product first.'; end if;
    if p->>'status' = 'cancelled' and (exists (select 1 from planning.batches where id=p->>'batch' and status<>'draft') or exists (select 1 from production.batch_items i join planning.batch_lines l on l.id=i.batch_line_id where l.batch_id=p->>'batch' and i.voided_at is null and (i.order_item_id is not null or i.order_ref is not null))) then raise exception 'Only a draft batch with no orders on its pieces can be cancelled.'; end if;
    if p->>'status' not in ('released','closed','cancelled') then raise exception 'Unknown status.'; end if;
    update planning.batches set status = p->>'status' where id = p->>'batch' and status in ('draft','released') and status <> p->>'status'; if not found then raise exception 'The batch already changed. Refresh.'; end if; return '{"ok":true}';
  elsif action = 'line_new' then
    perform 1 from planning.batches where id = p->>'batch' and status in ('draft','released') for update; if not found then raise exception 'Choose an open batch.'; end if;
    if coalesce((p->>'qty')::int,0) not between 1 and 500 then raise exception 'Write a quantity from 1 to 500.'; end if;
    insert into planning.batch_lines(batch_id,line_no,product_id,spec,qty,priority,required_by,notes) values(p->>'batch',(select coalesce(max(line_no),0)+1 from planning.batch_lines where batch_id=p->>'batch'),p->>'pid',nullif(trim(p->>'spec'),''),(p->>'qty')::int,coalesce(nullif(p->>'priority',''),'normal'),nullif(p->>'due','')::date,why) returning id into k;
    for x in select v::bigint oi from jsonb_array_elements_text(coalesce(p->'orders','[]')) v loop      -- the new pieces go to these order items
      select i.id into it from production.batch_items i where i.batch_line_id=k and i.order_item_id is null order by item_no limit 1; exit when it.id is null; perform planning.allocate(it.id, x.oi, 'Made for this order'); end loop;
    return jsonb_build_object('line', k);
  elsif action = 'line_set' then
    update planning.batch_lines set qty = coalesce((p->>'qty')::int,qty), priority = coalesce(p->>'priority',priority), required_by = case when p ? 'due' then nullif(p->>'due','')::date else required_by end, notes = case when p ? 'why' then why else notes end where id = (p->>'line')::bigint and removed_at is null;
    if not found then raise exception 'Batch line not found.'; end if; return '{"ok":true}';
  elsif action = 'line_remove' then
    if why is null then raise exception 'Write the reason.'; end if;
    if exists (select 1 from production.phase_moves where batch_line_id=(p->>'line')::bigint) then raise exception 'Work was already recorded on this line; it cannot be removed.'; end if;
    update planning.batch_lines set removed_at = now(), removed_note = why where id = (p->>'line')::bigint and removed_at is null; if not found then raise exception 'Batch line not found.'; end if; return '{"ok":true}';
  elsif action = 'route' then      -- this line only
    k := (p->>'line')::bigint;
    if not exists (select 1 from jsonb_array_elements_text(p->'phases')) then raise exception 'Choose at least one phase.'; end if;
    if exists (select 1 from production.batch_items i where i.batch_line_id=k and i.voided_at is null and i.shipment_line_id is null and i.status not in ('scrapped','done') and i.phase_code not in ('packing','shipping') and not (p->'phases' ? i.phase_code) and exists (select 1 from production.phase_moves m where m.batch_item_id=i.id)) then raise exception 'Some pieces are at a phase you took off.'; end if;
    delete from production.line_phases where batch_line_id=k; insert into production.line_phases select k, v from jsonb_array_elements_text(p->'phases') v where v not in ('packing','shipping');
    update production.batch_items i set phase_code = coalesce((select r.code from production.route(k) r where r.pos >= production.pos(i.phase_code) order by r.pos limit 1),'packing') where i.batch_line_id=k and i.voided_at is null and i.shipment_line_id is null and i.status='waiting' and i.phase_code not in (select code from production.route(k));
    update production.batch_items i set phase_code = production.first_phase(k) where i.batch_line_id=k and i.voided_at is null and i.status='waiting' and i.phase_code<>production.first_phase(k) and not exists (select 1 from production.phase_moves m where m.batch_line_id=k);
    return '{"ok":true}';
  elsif action = 'ship' then
    if jsonb_array_length(coalesce(p->'lines','[]')) = 0 then raise exception 'Choose at least one piece.'; end if;
    perform pg_advisory_xact_lock(hashtext('shipment_no'));
    select 'SHP-'||lpad((coalesce(max(substring(id from '^SHP-([0-9]+)$')::int),0)+1)::text,3,'0') into t from inventory.shipments;
    insert into inventory.shipments(id,to_location,driver,shipped_on,notes) values(t,coalesce(nullif(p->>'to',''),'cairo'),nullif(trim(p->>'driver'),''),coalesce(nullif(p->>'date','')::date,(now() at time zone 'Africa/Cairo')::date),why);
    insert into inventory.shipment_lines(shipment_id,batch_line_id,qty) select t, w.line, w.n from jsonb_to_recordset(p->'lines') w(line bigint, n int) order by w.line; return jsonb_build_object('shipment', t);
  elsif action = 'ship_cancel' then
    if exists (select 1 from inventory.shipments h where h.id=p->>'id' and h.shipped_on < (now() at time zone 'Africa/Cairo')::date - 7) then raise exception 'This shipment is more than a week old.'; end if;
    update inventory.shipments set status='cancelled' where id=p->>'id' and status in ('draft','sent'); if not found then raise exception 'This shipment cannot be cancelled.'; end if; return '{"ok":true}';
  elsif action = 'outside_new' then
    k := nullif(p->>'shop','')::bigint; t := nullif(trim(p->>'shop_name'),'');
    if k is null and t is not null then select id into k from purchasing.suppliers where lower(name)=lower(t); if k is null then insert into purchasing.suppliers(name) values(t) returning id into k; end if; end if;
    if k is null then raise exception 'Choose the workshop.'; end if;
    if jsonb_array_length(coalesce(p->'lines','[]')) = 0 or jsonb_array_length(coalesce(p->'phases','[]')) = 0 then raise exception 'Choose the products and at least one phase.'; end if;
    perform pg_advisory_xact_lock(hashtext('outside_no'));
    select 'OJ-'||ym||'-'||lpad((coalesce(max(split_part(id,'-',3)::int),0)+1)::text,2,'0') into t from production.outside_jobs where id like 'OJ-'||ym||'-%';
    insert into production.outside_jobs(id,supplier_id,sent_as,material_by,status,sent_on,due_on,notes,created_by) values(t,k,p->>'as',p->>'material','sent',(now() at time zone 'Africa/Cairo')::date,nullif(p->>'due','')::date,why,who);
    insert into production.outside_job_lines(job_id,batch_line_id,phase_code,qty) select t, w.line, f, w.n from jsonb_to_recordset(p->'lines') w(line bigint, n int), jsonb_array_elements_text(p->'phases') f;
    return jsonb_build_object('job', t);
  elsif action = 'outside_back' then
    update production.outside_job_lines set returned_qty = returned_qty + (p->>'n')::int, rejected_qty = rejected_qty + coalesce((p->>'bad')::int,0) where id = (p->>'id')::bigint and (p->>'n')::int > 0 and coalesce((p->>'bad')::int,0) between 0 and (p->>'n')::int returning job_id into t;
    if t is null then raise exception 'Write how many came back.'; end if;
    if not exists (select 1 from production.outside_job_lines where job_id=t and returned_qty<qty) then update production.outside_jobs set status='back', back_on=(now() at time zone 'Africa/Cairo')::date where id=t; end if; return '{"ok":true}';
  elsif action = 'outside_cancel' then
    if exists (select 1 from production.outside_job_lines where job_id=p->>'id' and returned_qty>0) then raise exception 'Some of it already came back.'; end if;
    update production.outside_jobs set status='cancelled' where id=p->>'id' and status in ('draft','sent'); if not found then raise exception 'This job cannot be cancelled.'; end if; return '{"ok":true}';
  elsif action = 'issue_new' then
    if why is null then raise exception 'Write what happened.'; end if;
    insert into production.issues(batch_line_id,kind,body,created_by,assigned_to) values(nullif(p->>'line','')::bigint,p->>'kind',why,who,nullif(p->>'to','')::bigint); return '{"ok":true}';
  elsif action = 'issue_done' then update production.issues set status='resolved', resolved_at=now(), resolved_by=who where id in (select v::bigint from jsonb_array_elements_text(p->'ids') v) and status='open'; if not found then raise exception 'It was already solved.'; end if; return '{"ok":true}';
  end if;
  raise exception 'Unknown action.';
end $$;
revoke all on function public.production_read(text,jsonb), public.production_do(bigint,text,jsonb) from public, anon, authenticated;
grant execute on function public.production_read(text,jsonb), public.production_do(bigint,text,jsonb) to service_role;
