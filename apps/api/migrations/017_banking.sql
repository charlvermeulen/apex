-- batch 9: banking module — bank accounts + imported/seeded statement lines
create table bank_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  gl_code text not null,
  name text not null,
  bank_name text not null,
  acc_no text not null,
  branch_code text not null default '',
  atype text not null default 'Current' check (atype in ('Current','Savings')),
  stmt_open numeric(14,2) not null default 0,
  last_recon_date date,
  last_recon_by text,
  active boolean not null default true,
  unique (company_id, gl_code)
);

create table bank_txns (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  bank_id uuid not null references bank_accounts(id) on delete cascade,
  tdate date not null,
  descr text not null,
  ref text not null default '',
  dr numeric(14,2) not null default 0,
  cr numeric(14,2) not null default 0,
  balance numeric(14,2),
  matched boolean not null default false,
  matched_ref text,
  created_at timestamptz not null default now()
);
