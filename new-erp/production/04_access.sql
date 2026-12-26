-- Closes the module to the browser: the public (anon) and signed-in API roles can read or write nothing.
-- Only the server reaches these tables. Open single views later, one policy at a time.
do $$
declare r record; s text; a text;
begin
  for r in select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
           where n.nspname in ('production') and c.relkind='r' loop
    execute format('alter table %I.%I enable row level security', r.nspname, r.relname);
  end loop;
  for r in select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
           where n.nspname in ('production') and c.relkind='v' loop
    execute format('alter view %I.%I set (security_invoker = true)', r.nspname, r.relname);
  end loop;
  foreach a in array array['anon','authenticated'] loop
    if exists (select 1 from pg_roles where rolname=a) then
      foreach s in array array['production'] loop
        execute format('revoke all on schema %I from %I', s, a);
        execute format('revoke all on all tables in schema %I from %I', s, a);
        execute format('revoke all on all functions in schema %I from public, %I', s, a);
      end loop;
    end if;
  end loop;
end $$;
