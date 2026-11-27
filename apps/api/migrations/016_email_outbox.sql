-- Batch 8: email outbox + statement runs (legacy OUTBOX LS 2936-3149 / sr-list, persisted).

-- one row per email attempt (server-side send); newest first, capped at 100 per company on insert
create table email_outbox (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  company_id uuid references companies(id) on delete cascade,
  username text not null default '—',
  customer text not null default '',
  to_addr text not null default '',
  status text not null,
  detail text not null default ''
);
create index email_outbox_co_idx on email_outbox (company_id, at desc);

-- statement run history (legacy run kept runs in the DOM only — persisted here)
create table statement_runs (
  id bigint generated always as identity primary key,
  company_id uuid not null references companies(id) on delete cascade,
  ref text not null,
  run_at timestamptz not null default now(),
  from_date text not null,
  run_date text not null,
  delivery text not null, -- email | print | both
  nil boolean not null default false,
  msg text,
  results jsonb not null default '[]', -- [{code,name,balance,gen,status}]
  unique (company_id, ref)
);
