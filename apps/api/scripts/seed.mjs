// Idempotent demo seed: 4 demo users (must_change=true), demo company with profile,
// COA (balances from the frozen page) and 3 financial years (seedFY port).
// Run after migrate: npm run seed -w @numera/api
import pg from 'pg';
import { hashPw } from '../src/scrypt.js';

// same table as companies.routes.ts DEMO_COA — keep in sync
const DEMO_COA = Object.fromEntries([
  ['6000', 'FNB Current Account', 'Bank', '—', 412000, false],
  ['6010', 'Nedbank Savings', 'Bank', '—', 95200, false],
  ['6100', 'Accounts Receivable', 'Current Asset', '—', 479500, false],
  ['6200', 'Inventory Asset', 'Current Asset', '—', 86400, false],
  ['6210', 'Work in Progress', 'Current Asset', '—', 0, false],
  ['6300', 'VAT Input (Claimable)', 'Tax Asset', '01', 62400, false],
  ['5000', 'Property & Equipment', 'Fixed Asset', '—', 1240000, false],
  ['5010', 'Accumulated Depreciation', 'Contra Asset', '—', -18600, false],
  ['9000', 'Accounts Payable', 'Current Liability', '—', 318700, false],
  ['9100', 'VAT Output (Payable)', 'Tax Liability', '01', 94860, true],
  ['9200', 'PAYE Payable', 'Tax Liability', '—', 38240, true],
  ['9210', 'UIF Payable', 'Tax Liability', '—', 4120, true],
  ['7000', 'Share Capital', 'Equity', '—', 1000000, false],
  ['7010', 'Retained Earnings', 'Equity', '—', 586580, false],
  ['1000', 'Sales — Standard VAT', 'Income', '01', 842600, false],
  ['1010', 'Sales — Zero Rated', 'Income', '02', 0, false],
  ['3000', 'Interest Income', 'Income', '—', 8400, false],
  ['2000', 'Cost of Sales', 'Expense', '01', 380200, false],
  ['4000', 'Salaries & Wages', 'Expense', '—', 92400, false],
  ['4010', 'Rent & Occupancy', 'Expense', '01', 24000, false],
  ['4020', 'Depreciation', 'Expense', '—', 18600, false],
  ['4030', 'Utilities', 'Expense', '01', 9500, false],
  ['4040', 'Telecoms', 'Expense', '01', 5000, false],
  ['4050', 'Office Supplies', 'Expense', '01', 2500, false],
  ['4060', 'Bank Charges', 'Expense', '—', 1200, false],
  ['4070', 'Insurance', 'Expense', '—', 3200, false],
  ['4080', 'Bad Debts Written Off', 'Expense', '—', 0, false],
].map((r) => [r[0], r]));
const SYS = ['6000','6010','6100','6200','6210','5020','6300','5000','5010','9000','9100','7010','1000','2000','4020'];

// legacy DEMO (Numera.html:2586) — demo-grade: every seeded user must change password on first sign-in
const DEMO_USERS = [
  ['admin', 'System Administrator', 'admin@numera.co.za', 'admin', 'Admin@2025'],
  ['nomsa', 'Nomsa Sithole', 'nomsa@numera.co.za', 'accountant', 'Nomsa@2025'],
  ['thabo', 'Thabo Mokoena', 'thabo@numera.co.za', 'bookkeeper', 'Thabo@2025'],
  ['pieter', 'Pieter de Wet', 'pieter@numera.co.za', 'viewer', 'Pieter@2025'],
];

const db = new pg.Client({ connectionString: process.env.NEON_DATABASE_URL });
await db.connect();

const seed = async () => {
  const n = (await db.query('select count(*)::int as n from users')).rows[0].n;
  if (n > 0) { console.log('already seeded (%d users) — skipping', n); return; }
  await db.query('begin');
  try {
    await db.query('insert into companies (name, seed, reg, vat_no, addr, bank_details) values ($1,$2,$3,$4,$5,$6)',
      ['Demo Company (Pty) Ltd', 'demo', '2018/123456/07', '4012345678', '123 Commissioner Street, Johannesburg, 2001', 'FNB · Acc 62012345678 · Branch 250655']);
    const co = (await db.query("select id from companies where name = 'Demo Company (Pty) Ltd'")).rows[0];

    for (const [u, n2, e, r, p] of DEMO_USERS)
      await db.query(`insert into users (username, name, email, role, password_hash, must_change) values ($1,$2,$3,$4,$5,true)`,
        [u, n2, e, r, hashPw(p)]);

    for (const [code, name, type, vat, bal, due] of Object.values(DEMO_COA))
      await db.query(`insert into accounts (company_id, code, name, type, vat_rate, opening_balance, active, is_system, due)
        values ($1,$2,$3,$4,$5,$6,true,$7,$8)`,
        [co.id, code, name, type, vat, bal, SYS.includes(code), due]);

    // seedFY port (legacy 2779–2785): income/expenses/closing columns deferred to the report batch
    await db.query(`insert into financial_years (company_id, name, start, end_date, status, is_current, history)
      values ($1,'FY 2023/24','2023-04-01','2024-03-31','closed',false,$2::jsonb)`,
      [co.id, JSON.stringify([{ t: Date.parse('2024-05-15T10:00:00'), user: 'system', action: 'Closed', note: 'Year-end close (opening data)' }])]);
    await db.query(`insert into financial_years (company_id, name, start, end_date, status, is_current) values ($1,'FY 2024/25','2024-04-01','2025-03-31','open',true)`, [co.id]);
    await db.query(`insert into financial_years (company_id, name, start, end_date, status, is_current) values ($1,'FY 2025/26','2025-04-01','2026-03-31','open',false)`, [co.id]);

    // vatDefaults port (legacy 3983), bi-monthly, shifted to the demo timeline; only the last stays open.
    // Snap figures are filled on close — the demo closed periods have no seeded docs, so snaps are computed zeros.
    const VP = [
      ['2025-07-01', '2025-08-31', '2025-09-20', '2025-09-20'],
      ['2025-09-01', '2025-10-31', '2025-11-20', '2025-11-20'],
      ['2025-11-01', '2025-12-31', null, null],
    ];
    for (const [st, en, ca, sa] of VP)
      await db.query(`insert into vat_periods (company_id, id, start, end_date, status, closed_at, closed_by, submitted_at, snap)
        values ($1,$2,$3,$4,$5,$6,'system',$7,$8::jsonb)`,
        [co.id, st.slice(0, 7), st, en, ca ? 'closed' : 'open', ca, sa,
        ca ? JSON.stringify({ outEx: 0, out: 0, inEx: 0, inn: 0, net: 0, docs: 0 }) : null]);

    // ── batch 2 demo master data (ENQ.cust/ENQ.sup/STK/CATS/NIT seeds port) ──
    const CUST = [
      ['CUST-001', 'Woolworths Ltd', 'accounts@woolworths.co.za', '4001234567', 500000, '30 days'],
      ['CUST-002', 'Shoprite Holdings', 'finance@shoprite.co.za', '4002345678', 300000, '30 days'],
      ['CUST-003', 'MTN Group', 'ap@mtn.co.za', '4003456789', 400000, '30 days'],
      ['CUST-004', 'Naspers Ltd', 'finance@naspers.com', '4004567890', 250000, '30 days'],
      ['CUST-005', 'Standard Bank', 'procurement@standardbank.co.za', '4005678901', 600000, '30 days'],
    ];
    for (const [code, name, email, vat, limit, terms] of CUST)
      await db.query('insert into customers (company_id, code, name, email, vat_no, credit_limit, terms) values ($1,$2,$3,$4,$5,$6,$7)',
        [co.id, code, name, email, vat, limit, terms]);

    const SUP = [
      ['SUP-001', 'Bidvest Facilities', 'creditors@bidvest.co.za', '4009123456', '2000', '30 days'],
      ['SUP-002', 'Eskom Holdings', 'accounts@eskom.co.za', '4008987654', '4030', '30 days'],
      ['SUP-003', 'Vodacom Business', 'ar@vodacom.co.za', '4007654321', '4040', '30 days'],
      ['SUP-004', 'Massdiscounters', 'supplies@massdiscounters.co.za', '4006543210', '4050', '30 days'],
      ['SUP-005', 'Outsurance', 'claims@outsurance.co.za', '4005432109', '4070', 'Monthly'],
    ];
    for (const [code, name, email, vat, exp, terms] of SUP)
      await db.query('insert into suppliers (company_id, code, name, email, vat_no, default_exp, terms) values ($1,$2,$3,$4,$5,$6,$7)',
        [co.id, code, name, email, vat, exp, terms]);

    const CATS = [
      ['CAT-01', 'Office Equipment'], ['CAT-02', 'Stationery & Supplies'], ['CAT-03', 'Technology Products'],
      ['CAT-04', 'Cleaning Supplies'], ['CAT-05', 'Safety Equipment'],
    ];
    for (const [code, name] of CATS)
      await db.query('insert into stock_categories (company_id, code, name, gl, cos, sales) values ($1,$2,$3,\'6200\',\'2000\',\'1000\')',
        [co.id, code, name]);

    const ITEMS = [
      ['OE-001', 'HP LaserJet Printer', 'CAT-01', 2800, 4200, 10, 'Each', null],
      ['OE-002', 'Ergonomic Office Chair', 'CAT-01', 1650, 2800, 5, 'Each', null],
      ['SS-001', 'A4 Copy Paper (500 sheets)', 'CAT-02', 68, 95, 100, 'Ream', null],
      ['SS-002', 'Whiteboard Markers (Pk 6)', 'CAT-02', 42, 65, 12, 'Pack', null],
      ['TP-001', 'Logitech Wireless Mouse', 'CAT-03', 280, 420, 30, 'Each', null],
      ['TP-002', 'USB-C Hub (7-port)', 'CAT-03', 490, 750, 8, 'Each', null],
      ['CS-001', 'Multi-Surface Cleaner 5L', 'CAT-04', 85, 130, 40, 'Litre', null],
    ];
    const MOVES = [
      ['OE-001', '2025-03-05', 'GRN-2025-011', 5],
      ['SS-001', '2025-03-03', 'GRN-2025-012', 60],
    ];
    for (const [sku, name, cat, cost, sell, open, unit, sup] of ITEMS)
      await db.query(`insert into stock_items (company_id, sku, name, cat_code, unit, cost, sell, opening_qty, vat)
        values ($1,$2,$3,$4,$5,$6,$7,$8,'Standard 15%')`, [co.id, sku, name, cat, unit, cost, sell, open]);
    for (const [sku, date, ref, qty] of MOVES)
      await db.query(`insert into stock_moves (company_id, sku, move_date, ref, description, qty_in)
        values ($1,$2,$3,$4,$5,$6)`, [co.id, sku, date, ref, 'Goods received', qty]);

    for (const [code, name, price] of [
      ['NI-001', 'Professional Services', 850], ['NI-002', 'Delivery / Freight', 150], ['NI-003', 'Installation Labour', 600],
    ])
      await db.query('insert into sales_item_types (company_id, code, name, price, gl, vat) values ($1,$2,$3,$4,\'1000\',\'15\')',
        [co.id, code, name, price]);

    // demo party-ledger display rows — sum to the seeded AR/AP opening balances (parity with legacy ENQ seeds)
    // [party_code, date, ref, doc_type, desc, dr, cr]
    const PL = [
      ['cust', 'CUST-001', '2025-02-12', 'SI-2025-036', 'Sales Invoice', 69000, 0],
      ['cust', 'CUST-001', '2025-02-15', 'CN-2025-006', 'Credit Note', 0, 5750],
      ['cust', 'CUST-001', '2025-02-28', 'RCP-2025-022', 'Receipt', 0, 63250],
      ['cust', 'CUST-001', '2025-03-12', 'SI-2025-041', 'Sales Invoice', 128400, 0],
      ['cust', 'CUST-002', '2025-03-10', 'SI-2025-040', 'Sales Invoice', 84200, 0],
      ['cust', 'CUST-003', '2025-03-05', 'SI-2025-039', 'Sales Invoice', 210000, 0],
      ['cust', 'CUST-003', '2025-03-23', 'RCP-2025-023', 'Receipt', 0, 210000],
      ['cust', 'CUST-004', '2025-03-01', 'SI-2025-038', 'Sales Invoice', 56900, 0],
      ['cust', 'CUST-005', '2025-03-02', 'SI-2025-037', 'Sales Invoice', 210000, 0],
      ['sup', 'SUP-001', '2025-03-01', 'PI-2025-022', 'Supplier Invoice', 0, 24000],
      ['sup', 'SUP-002', '2025-03-05', 'PI-2025-021', 'Supplier Invoice', 0, 9500],
      ['sup', 'SUP-003', '2025-02-01', '—', 'Opening Balance', 0, 5000],
      ['sup', 'SUP-004', '2025-02-01', '—', 'Opening Balance', 0, 2500],
      ['sup', 'SUP-005', '2025-02-01', '—', 'Opening Balance', 0, 3200],
    ];
    const PL_DESC = { 'PI-2025-022': 'Invoice BID-9821 — Rent', 'PI-2025-021': 'Invoice ESK-44321 — Electricity' };
    for (const [type, pc, date, ref, doc, dr, cr] of PL)
      await db.query(`insert into party_ledger (company_id, party_type, party_code, entry_date, ref, doc_type, description, debit, credit)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [co.id, type, pc, date, ref, doc, PL_DESC[ref] ?? (doc === 'Opening Balance' ? 'Opening balance' : doc), dr, cr]);

    // ── batch 3: assets, employees, contract/meter types, contracts, billing period (legacy assetDefaults 3219 / empDefaults 4859 / CT_DEF 3331 / MT_DEF 3341 / contractDefaults 3428) ──
    const CT_DEF = [
      ['Bank Rental', 'required', true, false], ['Inhouse Rental', 'required', false, false],
      ['Evergreen Rental', 'required', false, true], ['Service', 'optional', false, false]];
    const CUST_CODE = { 'Woolworths Ltd': 'CUST-001', 'MTN Group': 'CUST-003', 'Standard Bank': 'CUST-005', 'Shoprite Holdings': 'CUST-002' };
    for (const a of [
      ['AST-0001', 'company', 'Dell Latitude laptops (x5)', 'Computer Equipment', 'DL-5521', 'Head office', 'Woolworths Ltd', '2024-04-15', 62500, 0, 36, 'Dell SA'],
      ['AST-0002', 'company', 'Toyota Hilux 2.4 GD-6', 'Motor Vehicles', 'CA 123-456', 'Sales — T. Dlamini', 'MTN Group', '2023-09-01', 520000, 130000, 60, 'Toyota Rosebank'],
      ['AST-0003', 'company', 'Office furniture — boardroom', 'Furniture & Fittings', '', 'Boardroom', 'Standard Bank', '2022-06-10', 48000, 0, 72, 'Workspace Interiors'],
      ['AST-0004', 'company', 'Canon imageRUNNER C5560i', 'Printing Machines', 'CN-55601', 'Brackenfell — 2nd floor', 'Shoprite Holdings', '2025-02-01', 96000, 12000, 60, 'Canon SA'],
      ['AST-0005', 'customer', 'HP LaserJet Enterprise M611 (customer-owned)', 'Printing Machines', 'HP-61122', 'Cape Town — reception', 'Naspers Ltd', '2025-03-01', 0, 0, 0, ''],
      ['AST-0006', 'warehouse', 'Canon imageRUNNER C3326 (in stock)', 'Printing Machines', 'CN-33261', 'Warehouse — rack B2', null, '2025-03-05', 38000, 0, 0, 'Canon SA'],
    ])
      await db.query(
        `insert into assets (company_id, code, atype, name, cat, ser, loc, cust_code, purchase_date, cost, res, life, sup)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [co.id, a[0], a[1], a[2], a[3], a[4], a[5], a[6] ? CUST_CODE[a[6]] : null, a[7], a[8], a[9], a[10], a[11] || null]);

    for (const [name, asset, funder, ever] of CT_DEF)
      await db.query(
        `insert into contract_types (company_id, name, asset_req, funder, ever, rev, cos) values ($1,$2,$3,$4,$5,'1000','2000')`,
        [co.id, name, asset, funder, ever]);
    for (const name of ['Mono', 'Colour', 'Scan', 'Tier 1', 'Tier 2', 'Tier 3'])
      await db.query(`insert into meter_types (company_id, name, rev, cos) values ($1,$2,'1000','2000')`, [co.id, name]);

    for (const e of [
      ['EM-0001', 'Pieter Botha', 'pieter@example.co.za', '082 555 0101', true, false, true],
      ['EM-0002', 'Lerato Dlamini', 'lerato@example.co.za', '083 555 0102', false, true, false],
      ['EM-0003', 'Naledi Khumalo', 'naledi@example.co.za', '084 555 0103', true, true, false],
    ])
      await db.query(
        `insert into employees (company_id, code, name, email, phone, is_mgr, is_sales, is_tech) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [co.id, e[0], e[1], e[2], e[3], e[4], e[5], e[6]]);

    const EMP_FIND = (mgr, sales) => mgr && sales ? 'EM-0003' : mgr ? 'EM-0001' : sales ? 'EM-0002' : null;
    for (const c of [
      { id: 'CON-0001', cust: 'Woolworths Ltd', ref: 'PO-7781', start: '2025-01-01', freq: 1, esc: 7, mgr: true, sales: false, lines: [
        [1, 'Inhouse Rental', 'AST-0001', 'Laptop rental x5', 6500, 24, '2025-01-01', ''],
        [2, 'Service', '', 'Onsite support retainer', 12000, 36, '2025-01-01', '']] },
      { id: 'CON-0002', cust: 'MTN Group', ref: '', start: '2025-04-01', freq: 3, esc: 5, mgr: false, sales: true, lines: [
        [1, 'Bank Rental', 'AST-0002', 'Vehicle rental (financed)', 42000, 60, '2025-04-01', 'WesBank']] },
      { id: 'CON-0003', cust: 'Standard Bank', ref: 'SB-203', start: '2024-07-01', freq: 1, esc: 0, mgr: true, sales: true, lines: [
        [1, 'Evergreen Rental', 'AST-0003', 'Boardroom furniture', 4000, 12, '2024-07-01', '']] },
      { id: 'CON-0004', cust: 'Shoprite Holdings', ref: 'SH-PRT-01', start: '2025-03-01', freq: 1, esc: 0, mgr: false, sales: false, lines: [
        [1, 'Inhouse Rental', 'AST-0004', 'Canon C5560i rental', 1800, 36, '2025-03-01', '']],
        meters: [[1, 'AST-0004', 'Mono', 0.15, 12500], [2, 'AST-0004', 'Colour', 0.85, 3400]] },
    ]) {
      await db.query(
        `insert into contracts (company_id, code, cust_code, ref, status, start_date, freq, esc, mgr_code, sales_code)
         values ($1,$2,$3,nullif($4,''),'Active',$5,$6,$7,$8,$9)`,
        [co.id, c.id, CUST_CODE[c.cust], c.ref, c.start, c.freq, c.esc, EMP_FIND(c.mgr, c.sales), EMP_FIND(false, c.sales)]);
      for (const [ln, type, asset, desc, amt, term, start, funder] of c.lines)
        await db.query(
          `insert into contract_lines (company_id, contract_code, line_no, ctype, asset_code, descr, amt, term, start_date, funder)
           values ($1,$2,$3,$4,nullif($5,''),$6,$7,$8,$9,nullif($10,''))`,
          [co.id, c.id, ln, type, asset, desc, amt, term, start, funder]);
      for (const [mn, asset, mtype, rate, start] of (c.meters || []))
        await db.query(
          `insert into contract_meters (company_id, contract_code, meter_no, asset_code, mtype, rate, start_reading)
           values ($1,$2,$3,$4,$5,$6,$7)`, [co.id, c.id, mn, asset, mtype, rate, start]);
    }
    await db.query(`insert into billing_periods (company_id, id, status) values ($1,'2025-03','open')`, [co.id]);

    // ── batch 9: banking — bank accounts + FNB statement lines (legacy page-banking demo) ──
    // Statement lines end at 346,200 so the recon panel reproduces the legacy demo card:
    // stmt 346 200 + outstanding deposits 84 200 − cheques 18 400 = book (GL 6000) 412 000, diff 0.
    const BNK = [
      { gl: '6000', name: 'FNB Current Account', bank: 'FNB — First National Bank', acc: '62012345678', br: '250655', type: 'Current', open: 0, lr: '2025-03-31' },
      { gl: '6010', name: 'Nedbank Savings', bank: 'Nedbank', acc: '1012345678', br: '198765', type: 'Savings', open: 95200, lr: '2025-03-31' },
    ];
    for (const b of BNK)
      await db.query(
        `insert into bank_accounts (company_id, gl_code, name, bank_name, acc_no, branch_code, atype, stmt_open, last_recon_date, last_recon_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Nomsa Sithole')`,
        [co.id, b.gl, b.name, b.bank, b.acc, b.br, b.type, b.open, b.lr]);
    const fnb = (await db.query(`select id from bank_accounts where company_id=$1 and gl_code='6000'`, [co.id])).rows[0].id;
    // [date, descr, ref, dr, cr, matched]
    const FNB_TX = [
      ['2025-03-18', 'MTN Group — INV SI-2025-039', '', 0, 210000, true],
      ['2025-03-20', 'Payroll — March 2025', '', 50040, 0, true],
      ['2025-03-21', 'Direct deposit — Shoprite Holdings', '', 0, 84200, false],
      ['2025-03-22', 'Bidvest Facilities — Rent', '', 24000, 0, true],
      ['2025-03-25', 'Cheque #4412 — Bidvest Facilities', '', 18400, 0, false],
    ];
    // running balance ends at 346 200 — walk backwards to find the opening balance
    let net = 0;
    FNB_TX.forEach((t) => { net += t[4] - t[3]; });
    let bal = 346200 - net;
    for (const [d, ds, rf, dr, cr, mt] of FNB_TX) {
      bal += cr - dr;
      await db.query(
        `insert into bank_txns (company_id, bank_id, tdate, descr, ref, dr, cr, balance, matched)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [co.id, fnb, d, ds, rf, dr, cr, bal, mt]);
    }

    await db.query('commit');
    console.log('seeded: 4 demo users, Demo Company (Pty) Ltd + COA + 3 FYs + batch 2/3/9 demo data');
  } catch (e) {
    await db.query('rollback');
    throw e;
  }
};

try { await seed(); } finally { await db.end(); }
