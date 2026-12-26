-- Rule tests for 08. Everything is rolled back.
begin;
create temp table t(n int generated always as identity, name text, ok boolean, msg text);
create function pg_temp.r(n text, s text) returns void language plpgsql as $$ begin execute s; insert into t(name,ok,msg) values(n,false,'was accepted'); exception when others then insert into t(name,ok,msg) values(n,true,sqlerrm); end $$;
create function pg_temp.a(n text, s text) returns void language plpgsql as $$ begin execute s; insert into t(name,ok,msg) values(n,true,'accepted'); exception when others then insert into t(name,ok,msg) values(n,false,sqlerrm); end $$;
create function pg_temp.c(n text, b boolean) returns void language sql as $$ insert into t(name,ok,msg) values(n,coalesce(b,false),'checked') $$;
create function pg_temp.i(l int, n int) returns bigint language sql as $$ select i.id from production.batch_items i join planning.batch_lines b on b.id=i.batch_line_id where b.batch_id='B-9901-01' and b.line_no=l and item_no=n $$;
create function pg_temp.at(l int, n int) returns text language sql as $$ select phase_code||'/'||status from production.batch_items where id=pg_temp.i(l,n) $$;
create function pg_temp.o(l int, n int) returns bigint language sql as $$ select order_item_id from production.batch_items where id=pg_temp.i(l,n) $$;
set local app.importing='on'; insert into human_resources.employees(name,kind) values('Test Omar','owner'); set local app.importing='off';
select set_config('app.employee_id',(select max(id)::text from human_resources.employees where name='Test Omar'),true);
insert into sales.orders(id,order_number) select -g, 90000+g from generate_series(1,6) g;
insert into sales.order_items(line_item_id,sales_order_id,timbered_product_id,name,quantity,current_quantity) select -g,-g,'T-1','Test',case when g=5 then 2 else 1 end,case when g=5 then 2 else 1 end from generate_series(1,6) g;
insert into engineering.products(id,name) values('T-1','Shelf'),('T-2','Climber');
insert into engineering.materials(id,family,uom) values('M-T','wood','m2');
insert into engineering.product_phases values('T-1','cutting'),('T-1','assembly'),('T-1','painting');
insert into engineering.product_parts(id,product_id,part_no,qty_per_unit) values('T-1-01','T-1',1,2),('T-1-02','T-1',2,4);
insert into planning.batches(id) values('B-9901-01');
insert into planning.batch_lines(batch_id,line_no,product_id,qty) values('B-9901-01',1,'T-1',4),('B-9901-01',2,'T-2',2);
select pg_temp.c('a line of 4 makes 4 pieces with 4 labels',(select count(*)=4 and count(distinct qr_code)=4 and min(phase_code||status)='cuttingwaiting' from production.batch_items where batch_line_id=(select id from planning.batch_lines where batch_id='B-9901-01' and line_no=1)));
select pg_temp.r('work on a draft batch',format('select production.move_item(%s,''cutting'')',pg_temp.i(1,1)));
update planning.batches set status='released' where id='B-9901-01';
select pg_temp.c('release date saved by itself',(select released_at is not null from planning.batches where id='B-9901-01'));
-- orders on pieces
select pg_temp.a('give piece L1-1 to order A',format('select planning.allocate(%s,-1,''new order'')',pg_temp.i(1,1)));
select pg_temp.r('same order item on a second piece',format('select planning.allocate(%s,-1)',pg_temp.i(1,2)));
select pg_temp.r('order item that does not exist',format('select planning.allocate(%s,-999)',pg_temp.i(1,2)));
select pg_temp.c('oldest free piece is found by itself',planning.allocate_oldest(-2)=pg_temp.i(1,2));
select planning.allocate(pg_temp.i(1,3),-3,'t'), planning.allocate(pg_temp.i(1,4),-4,'t');
-- phases
select pg_temp.a('start cutting',format('select production.move_item(%s,''cutting'',''started'')',pg_temp.i(1,1)));
select pg_temp.c('it is ongoing',pg_temp.at(1,1)='cutting/ongoing');
select pg_temp.r('hold without a reason',format('select production.move_item(%s,''cutting'',''hold'')',pg_temp.i(1,1)));
select production.move_item(pg_temp.i(1,1),'cutting','hold','wood is wet');
select pg_temp.c('it is on hold',pg_temp.at(1,1)='cutting/hold');
select pg_temp.r('finish while on hold',format('select production.move_item(%s,''cutting'')',pg_temp.i(1,1)));
select production.move_item(pg_temp.i(1,1),'cutting','resumed');
select pg_temp.c('back to ongoing',pg_temp.at(1,1)='cutting/ongoing');
select production.move_item(pg_temp.i(1,1),'cutting');
select pg_temp.c('finished, waiting for its check',pg_temp.at(1,1)='cutting/check');
select pg_temp.r('finish the same phase twice',format('select production.move_item(%s,''cutting'')',pg_temp.i(1,1)));
select pg_temp.r('check a phase not finished',format('select production.check_quality(%s,''painting'',''pass'')',pg_temp.i(1,1)));
select production.check_quality(pg_temp.i(1,1),'cutting','pass');
select pg_temp.c('pass moves it to waiting in assembly',pg_temp.at(1,1)='assembly/waiting');
select production.move_item(pg_temp.i(1,1),'assembly');
select pg_temp.r('rework without a cause',format('select production.check_quality(%s,''assembly'',''rework'')',pg_temp.i(1,1)));
select production.check_quality(pg_temp.i(1,1),'assembly','rework',(select min(id) from engineering.defect_causes));
select pg_temp.c('rework goes back to waiting in assembly',pg_temp.at(1,1)='assembly/waiting');
select pg_temp.a('assemble it again',format('select production.move_item(%s,''assembly'')',pg_temp.i(1,1)));
select pg_temp.c('the board counts it once',(select raw=1 and parts=0 and not_started=3 and reworked=1 from production.v_line_progress where batch_id='B-9901-01' and line_no=1));
select pg_temp.a('start painting before the check',format('select production.move_item(%s,''painting'',''started'')',pg_temp.i(1,1)));
select pg_temp.c('but it is listed as not checked',exists(select 1 from production.v_unchecked where batch_item_id=pg_temp.i(1,1) and phase_code='assembly'));
select production.check_quality(pg_temp.i(1,1),'assembly','pass');
select pg_temp.c('a late pass does not pull it back',pg_temp.at(1,1)='painting/ongoing');
select production.move_item(pg_temp.i(1,1),'painting'), production.check_quality(pg_temp.i(1,1),'painting','pass');
insert into inventory.shipments(id,driver) values('SHP-T1','Driver');
select pg_temp.r('ship before packing','insert into inventory.shipment_lines(shipment_id,batch_line_id,qty) select ''SHP-T1'',id,1 from planning.batch_lines where batch_id=''B-9901-01'' and line_no=1');
select production.move_item(pg_temp.i(1,1),'packing');
select pg_temp.r('ship before the final check','insert into inventory.shipment_lines(shipment_id,batch_line_id,qty) select ''SHP-T1'',id,1 from planning.batch_lines where batch_id=''B-9901-01'' and line_no=1');
select production.check_quality(pg_temp.i(1,1),'packing','pass');
select pg_temp.c('packed and ready',pg_temp.at(1,1)='shipping/waiting');
-- shift back: A is silent, D takes the ready piece
select pg_temp.r('shift without a reason',format('select planning.shift_back(%s,%s,'''')',pg_temp.i(1,1),pg_temp.i(1,4)));
select pg_temp.c('4 pieces shift',planning.shift_back(pg_temp.i(1,1),pg_temp.i(1,4),'A does not answer')=4);
select pg_temp.c('D gets the ready one; A, B, C move one back',array[pg_temp.o(1,1),pg_temp.o(1,2),pg_temp.o(1,3),pg_temp.o(1,4)]=array[-4,-1,-2,-3]::bigint[]);
select pg_temp.c('the log keeps who, from, to and why',(select count(*)=4 from planning.allocation_moves m join human_resources.employees e on e.id=m.moved_by where reason='A does not answer' and from_order_item is not null and to_order_item is not null));
select pg_temp.a('ship it','insert into inventory.shipment_lines(shipment_id,batch_line_id,qty) select ''SHP-T1'',id,1 from planning.batch_lines where batch_id=''B-9901-01'' and line_no=1');
select pg_temp.c('shipped once',(select shipped=1 and ready_to_ship=0 from production.v_line_progress where batch_id='B-9901-01' and line_no=1) and pg_temp.at(1,1)='shipping/done');
select pg_temp.r('take back after shipping',format('select production.take_back(%s,''packing'')',pg_temp.i(1,1)));
update inventory.shipments set status='cancelled' where id='SHP-T1';
select pg_temp.c('cancelled truck gives the piece back',(select shipped=0 and ready_to_ship=1 from production.v_line_progress where batch_id='B-9901-01' and line_no=1) and pg_temp.at(1,1)='shipping/waiting');
-- sent back after a later phase was already started: that phase can start again
savepoint z; select production.move_item(pg_temp.i(1,2),'painting','started'), production.move_item(pg_temp.i(1,2),'assembly','rework','gap',1::smallint), production.move_item(pg_temp.i(1,2),'assembly'), production.check_quality(pg_temp.i(1,2),'assembly','pass');
select pg_temp.a('start painting again after it was sent back',format('select production.move_item(%s,''painting'',''started'')',pg_temp.i(1,2)));
select ok as z_ok from t order by n desc limit 1 \gset
rollback to z;
select pg_temp.c('start painting again after it was sent back',:'z_ok'::boolean);
-- one tap for many
select pg_temp.c('cut 3 pieces in one tap',production.move_line((select id from planning.batch_lines where batch_id='B-9901-01' and line_no=1),'cutting',3)=3);
select pg_temp.r('a 4th piece that does not exist','select production.move_line((select id from planning.batch_lines where batch_id=''B-9901-01'' and line_no=1),''cutting'',1)');
select pg_temp.c('skip cutting on line 2: assembly in one tap',production.move_line((select id from planning.batch_lines where batch_id='B-9901-01' and line_no=2),'assembly',2)=2);
select pg_temp.c('the board counts skipped cutting as passed',(select raw=2 and not_started=0 from production.v_line_progress where batch_id='B-9901-01' and line_no=2));
select production.take_back(pg_temp.i(2,2),'assembly');
select pg_temp.c('wrong tap taken back, both rows kept',(select sum(qty)=0 and count(*)=2 from production.phase_moves where batch_item_id=pg_temp.i(2,2)) and pg_temp.at(2,2)='assembly/ongoing');
-- scrap
select production.check_quality(pg_temp.i(1,4),'cutting','scrap',(select min(id) from engineering.defect_causes),'split');
select pg_temp.c('scrap frees the order and is logged',pg_temp.o(1,4) is null and exists(select 1 from planning.allocation_moves where batch_item_id=pg_temp.i(1,4) and from_order_item=-3 and reason='Scrapped'));
select pg_temp.r('give an order to a scrapped piece',format('select planning.allocate(%s,-6)',pg_temp.i(1,4)));
-- custom
select planning.allocate(pg_temp.i(2,1),-6,'custom'); update production.batch_items set is_locked=true where id=pg_temp.i(2,1);
select pg_temp.r('move a custom piece to another order',format('select planning.allocate(%s,-5)',pg_temp.i(2,1)));
-- parts
select pg_temp.c('follow 2 parts of one piece',production.follow_parts(pg_temp.i(1,2))=2);
insert into production.phase_moves(batch_line_id,batch_item_id,part_id,phase_code,movement,qty,moved_at,recorded_by) select i.batch_line_id,i.id,p.id,'painting','started',1,now(),core_settings.actor() from production.batch_items i join production.batch_item_parts p on p.batch_item_id=i.id where i.id=pg_temp.i(1,2) and p.product_part_id='T-1-02';
select pg_temp.c('part 2 at painting, the piece stays',(select phase_code='painting' and status='ongoing' from production.batch_item_parts where batch_item_id=pg_temp.i(1,2) and product_part_id='T-1-02') and pg_temp.at(1,2)='cutting/check');
-- outside workshops
insert into purchasing.suppliers(name) values('Cutting shop'),('CNC shop');
select pg_temp.a('full service: they buy the wood and cut','insert into production.outside_jobs(id,supplier_id,sent_as,material_by,status,sent_on,due_on) select ''OJ-9901-01'',id,''cut_list'',''workshop'',''sent'',current_date-5,current_date-1 from purchasing.suppliers where name=''Cutting shop''');
select pg_temp.a('our panels to CNC','insert into production.outside_jobs(id,supplier_id,sent_as,material_by,status,sent_on) select ''OJ-9901-02'',id,''parts'',''timbered'',''sent'',current_date from purchasing.suppliers where name=''CNC shop''');
insert into production.outside_job_lines(job_id,batch_line_id,phase_code,qty) select 'OJ-9901-01',id,p,2 from planning.batch_lines, unnest(array['cutting','assembly','painting']) p where batch_id='B-9901-01' and line_no=2;
select pg_temp.c('one job covers 3 phases and shows as late',(select count(*)=3 and bool_and(late) from production.v_outside_now where job='OJ-9901-01'));
select pg_temp.r('more back than was sent','update production.outside_job_lines set returned_qty=3 where job_id=''OJ-9901-01''');
update production.outside_job_lines set returned_qty=2, rejected_qty=1 where job_id='OJ-9901-01' and phase_code='cutting';
select pg_temp.c('what came back leaves the list',(select count(*)=2 from production.v_outside_now where job='OJ-9901-01'));
-- quantity
select pg_temp.a('add 2 pieces to a line','update planning.batch_lines set qty=6 where batch_id=''B-9901-01'' and line_no=1');
select pg_temp.a('take the 2 free ones off','update planning.batch_lines set qty=4 where batch_id=''B-9901-01'' and line_no=1');
select pg_temp.r('lower it under pieces in work','update planning.batch_lines set qty=1 where batch_id=''B-9901-01'' and line_no=1');
select pg_temp.r('remove a line that has orders','update planning.batch_lines set removed_at=now() where batch_id=''B-9901-01'' and line_no=1');
select pg_temp.r('edit the log','update production.phase_moves set qty=2 where batch_item_id=pg_temp.i(1,1)');
select pg_temp.r('delete a check','delete from production.quality_checks where batch_item_id=pg_temp.i(1,1)');
select pg_temp.a('Shopify sync can still delete an order line','delete from sales.order_items where line_item_id=-6');
select pg_temp.c('and the lost link is listed',exists(select 1 from production.v_lost_order_links where order_item_id=-6));
select pg_temp.a('scan a label',format('select production.scan(%L,''assembly'',''started'')',(select qr_code from production.batch_items where id=pg_temp.i(1,3))));
select set_config('app.employee_id','',true);
select pg_temp.r('any change with no name',format('select production.move_item(%s,''assembly'')',pg_temp.i(1,3)));
select pg_temp.c('every new table is logged',(select count(*)=0 from pg_tables p where schemaname in ('planning','purchasing','production','inventory','engineering') and not exists(select 1 from pg_trigger g where g.tgname='zz_log' and g.tgrelid=format('%I.%I',p.schemaname,p.tablename)::regclass)));
select n, name, case when ok then 'PASS' else 'FAIL' end as result, msg from t order by n;
rollback;
