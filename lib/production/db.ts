import { createAdminClient } from '@/lib/supabase/admin';

// The production module talks to the new database only, through two database
// functions (new-erp/production/10_production_screens.sql). All business rules
// live there; no Google Sheet is read or written.

/** Reads one screen's data. */
export async function productionRead(what: string, p: Record<string, unknown> = {}) {
  const { data, error } = await createAdminClient().rpc('production_read', { what, p });
  if (error) throw new Error(friendly(error.message));
  return data;
}

/** Saves one action in one transaction, logged under the employee `who`. */
export async function productionDo(who: number, action: string, p: Record<string, unknown> = {}) {
  const { data, error } = await createAdminClient().rpc('production_do', { who, action, p });
  if (error) throw new Error(friendly(error.message));
  return data;
}

const friendly = (m: string) =>
  /could not find the function|schema cache/i.test(m) ? 'The new production database is not switched on yet.'
  : /violates|invalid input|syntax/i.test(m) ? 'Something in the form is not valid. Nothing was saved.' : m;
