-- Batch 10: notifications + receipt allocation leftovers.
-- purchase_orders.n_rel: PO released-notification sent date (legacy o.nRel 5822, sent once).
alter table purchase_orders add column n_rel date;

-- receipts.alloc: [{inv: "SI-2025-041", amt: 123.45}] — allocation of the receipt to open
-- invoices (legacy cust-rcpt "Allocate to open invoices" 1503; bookkeeping mark only —
-- the GL/journal and party_ledger stay exactly as they were).
alter table receipts add column alloc jsonb not null default '[]';
