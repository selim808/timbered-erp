-- Timbered ERP · Production module · schema v0.1 (draft for review)
-- Postgres 15+. Adds one new schema, "production". It touches no existing schema or table.
-- Rules: a fact is stored once; history is never edited or deleted (corrections are new rows);
--        anything that can be worked out (progress, ready, late) is a view, never a typed number.

create schema production;

-- ───────────── shared tables the module needs (they belong to Core / Sales) ─────────────
create table production.products (
  id            text primary key,                       -- Timbered product ID (Shopify timbered.product_id) or CUST-###
  name          text not null,
  sku           text,
  product_type  text,
  image_url     text,
  is_custom     boolean not null default false,
  is_active     boolean not null default true
);

create table production.people (
  id         bigint generated always as identity primary key,
  name       text not null unique,
  kind       text not null check (kind in ('owner','supervisor','worker','external','system')),
  is_active  boolean not null default true
);

create table production.orders (                              -- filled by the Sales module from Shopify; only the number is needed here
  order_no   text primary key,
  placed_at  timestamptz
);

-- ───────────── how a product is made ─────────────
create table production.stages (
  code         text primary key,
  name         text not null unique,
  position     smallint not null unique,
  bucket       text check (bucket in ('parts','raw','finished','ready')),   -- where units sit once the stage is done
  weight_pct   numeric(5,2) not null default 0 check (weight_pct between 0 and 100),
  is_optional  boolean not null default false,
  is_active    boolean not null default true
);

create table production.product_specs (                  -- one row per product: hours and drying times
  product_id       text primary key references production.products,
  assembly_hours   numeric(8,2) check (assembly_hours >= 0),
  painting_hours   numeric(8,2) check (painting_hours >= 0),
  glue_dry_hours   numeric(8,2) check (glue_dry_hours >= 0),
  paint_dry_hours  numeric(8,2) check (paint_dry_hours >= 0),
  product_size     text,
  drawing_links    text
);

create table production.product_stages (                 -- the route: which stages this product goes through
  product_id  text not null references production.products,
  stage_code  text not null references production.stages,
  primary key (product_id, stage_code)
);

create table production.materials (
  id           text primary key,                         -- e.g. PLY-CTR-12S
  family       text not null,
  description  text,
  uom          text not null,                            -- m3, m2, piece…
  is_active    boolean not null default true
);

create table production.material_prices (                -- price history: a new price is a new row
  id           bigint generated always as identity primary key,
  material_id  text not null references production.materials,
  price        numeric(12,2) not null check (price >= 0),
  valid_from   date not null,
  note         text,
  unique (material_id, valid_from)
);

create table production.cut_list_parts (
  id             text primary key,                       -- e.g. 16095-01
  product_id     text not null references production.products,
  part_name_ar   text,
  part_name_en   text,
  material_id    text references production.materials,   -- empty = still to be chosen
  thickness_mm   numeric(8,2),
  width_cm       numeric(8,2),
  length_cm      numeric(8,2),
  diameter_mm    numeric(8,2),
  qty_per_unit   numeric(10,3) not null check (qty_per_unit > 0),
  net_qty        numeric(14,8),                          -- in the material's unit, before waste
  process        text,
  notes          text,
  review_note    text                                    -- why this row still needs checking
);

-- ───────────── batches and what is in them ─────────────
create table production.batches (
  id               text primary key check (id ~ '^B-[0-9]{4}-[0-9]{2,}$'),
  status           text not null default 'draft' check (status in ('draft','released','closed','cancelled')),
  planned_start    date,
  planned_finish   date,
  material_source  text check (material_source in ('cutting_centre','own_material','mixed')),
  notes            text,
  created_at       timestamptz not null default now(),
  created_by       bigint references production.people,
  check (planned_finish is null or planned_start is null or planned_finish >= planned_start)
);

create table production.batch_lines (
  id            bigint generated always as identity primary key,
  batch_id      text not null references production.batches,
  line_no       int not null check (line_no > 0),
  product_id    text references production.products,           -- empty only for old removed lines whose product is unknown
  spec          text,                                    -- colour, size or other difference
  qty           int not null check (qty >= 0),
  source        text not null default 'orders' check (source in ('orders','min_stock','forecast','mixed')),
  priority      text not null default 'normal' check (priority in ('normal','high','extreme')),
  required_by   date,
  notes         text,
  removed_at    timestamptz,                             -- a line is never deleted: its history stays linked
  removed_note  text,
  unique (batch_id, line_no),
  check (removed_at is not null or product_id is not null)
);
create index on production.batch_lines (product_id);

create table production.line_stages (                    -- only when ONE line follows a different route from its product
  batch_line_id  bigint not null references production.batch_lines,
  stage_code     text not null references production.stages,
  primary key (batch_line_id, stage_code)
);

-- ───────────── who the units are for ─────────────
create table production.allocations (
  id               bigint generated always as identity primary key,
  batch_line_id    bigint not null references production.batch_lines,
  order_no         text references production.orders,         -- empty = for stock
  qty              int not null check (qty > 0),
  status           text not null default 'active' check (status in ('active','cancelled')),
  status_date      date not null default current_date,
  replaces_id      bigint references production.allocations,
  priority         text not null default 'normal' check (priority in ('normal','high','extreme')),
  required_by      date,
  notes            text
);
create index on production.allocations (batch_line_id) where status = 'active';
create index on production.allocations (order_no);

-- ───────────── the movement log: the heart of the module ─────────────
create table production.defect_causes (
  id         smallint generated always as identity primary key,
  name       text not null unique,
  is_active  boolean not null default true
);

create table production.stage_moves (
  id               bigint generated always as identity primary key,
  batch_line_id    bigint not null references production.batch_lines,
  stage_code       text not null references production.stages,
  movement         text not null check (movement in ('started','done','rework')),
  qty              int not null check (qty <> 0),        -- negative = a correction or units moved back
  moved_at         timestamptz not null,                 -- when it happened in the workshop
  recorded_at      timestamptz not null default now(),   -- when it was typed
  recorded_by      bigint references production.people,
  defect_cause_id  smallint references production.defect_causes,
  notes            text,
  request_id       text unique                           -- the same tap sent twice is saved once
);
create index on production.stage_moves (batch_line_id, stage_code);
create index on production.stage_moves (moved_at);

create table production.move_workers (                   -- one row per worker, so output per person can be counted
  move_id    bigint not null references production.stage_moves,
  person_id  bigint not null references production.people,
  primary key (move_id, person_id)
);

create table production.worker_stages (                  -- who can work at which stage
  person_id   bigint not null references production.people,
  stage_code  text not null references production.stages,
  primary key (person_id, stage_code)
);

create table production.work_assignments (
  id             bigint generated always as identity primary key,
  batch_line_id  bigint not null references production.batch_lines,
  stage_code     text not null references production.stages,
  person_id      bigint not null references production.people,
  qty            int not null check (qty > 0),
  status         text not null default 'open' check (status in ('open','done','cancelled')),
  assigned_on    date not null default current_date,
  assigned_by    bigint references production.people,
  note           text
);

-- ───────────── workshop → warehouse ─────────────
create table production.shipments (
  id          text primary key,                          -- e.g. SHP-019
  shipped_on  date,
  status      text not null default 'sent' check (status in ('draft','sent','received','cancelled')),
  notes       text
);
create table production.shipment_lines (
  id             bigint generated always as identity primary key,
  shipment_id    text not null references production.shipments,
  batch_line_id  bigint not null references production.batch_lines,
  qty            int not null check (qty > 0),
  notes          text
);
create index on production.shipment_lines (batch_line_id);

-- ───────────── blockers, notes, photos, materials ─────────────
create table production.issues (
  id             bigint generated always as identity primary key,
  batch_line_id  bigint references production.batch_lines,
  kind           text not null check (kind in ('blocker','note','action','request')),
  body           text not null,
  status         text not null default 'open' check (status in ('open','resolved')),
  created_at     timestamptz not null default now(),
  created_by     bigint references production.people,
  assigned_to    bigint references production.people,
  resolved_at    timestamptz,
  resolved_by    bigint references production.people,
  auto_ref       text                                    -- set when the system wrote it
);
create index on production.issues (batch_line_id) where status = 'open';

create table production.photos (
  id             bigint generated always as identity primary key,
  batch_line_id  bigint references production.batch_lines,
  issue_id       bigint references production.issues,
  url            text not null,
  note           text,
  taken_at       timestamptz not null default now(),
  taken_by       bigint references production.people
);

create table production.material_moves (                 -- stock of a material = the sum of its rows
  id             bigint generated always as identity primary key,
  material_id    text not null references production.materials,
  kind           text not null check (kind in ('purchase','issue','return','adjust')),
  qty            numeric(14,4) not null check (qty <> 0),  -- + in, − out
  unit_cost      numeric(14,4) check (unit_cost >= 0),
  batch_id       text references production.batches,
  supplier       text,
  moved_on       date not null default current_date,
  recorded_by    bigint references production.people,
  notes          text,
  legacy_ref     text unique
);
