-- Short code for each main phase group, shown before its name (e.g. "PR Production").
alter table public.phase_groups add column if not exists abbr text;
update public.phase_groups set abbr = case name
  when 'Confirmation' then 'CF'
  when 'Planning' then 'PL'
  when 'Production' then 'PR'
  when 'Warehouse' then 'WH'
  when 'Delivery' then 'DL'
  when 'After-sales' then 'AS'
  else abbr end;
