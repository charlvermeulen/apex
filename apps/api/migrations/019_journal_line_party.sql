-- Party allocation per journal line: a line can target a customer/supplier
-- (marker on the control leg 6100/9000); party_ledger rows are written only
-- when the journal is/becomes Posted.
alter table journal_lines
  add column party_type text check (party_type in ('cust','sup')),
  add column party_code text;
