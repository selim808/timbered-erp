# New ERP: production module (draft v0.1)

The database that will replace the Planning and Tracking Google Sheets. The screens stay the same.
Nothing in the live app reads these files yet.

Installed on 25-Dec-26 in the `timbered-erp` Supabase project, in its own schema `production`
(migration `production_module_v0_1`). It does not touch `sales`, `finance` or `public`.
To remove it completely: `drop schema production cascade;` (this deletes its data).

To rebuild it on a test database, run in order:

1. `01_schema.sql`: 23 tables in the `production` schema
2. `02_rules_views.sql`: rules the database enforces, and the progress views
3. `03_seed.sql`: stages and defect causes
4. `04_access.sql`: closes everything to the browser roles
5. `05_tests.sql`: 17 rule tests, rolled back at the end; every line must say PASS

Final folders, tested, not installed yet:

6. `06_departments_log_qr.sql`: department folders and codes, product variants, the change log on every table, one QR label per piece
7. `07_tests_departments_log_qr.sql`: 22 tests, rolled back

The app must run `select set_config('app.employee_id', '<id>', true)` in each transaction, so the log knows who it is.
After adding a table, run `select core_settings.log_all_tables();`.

`erd.svg` is the diagram of steps 1 to 5. Real production data is never committed here.

## Working defaults (can change later)
- Stages may be skipped; `production.v_skipped_stages` shows where.
- Units with no order are stock.
- Quality check is part of packing.
- One label per piece.

## Build order
Production, then finance, CRM and warehouse. Each runs beside the old system until the totals match.
