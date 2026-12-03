import { Router } from 'express';
import { z } from 'zod';
import { q } from '../db.js';
import { ApiError, AuthedReq, logEv, requireAuth, requireCan } from '../middleware.js';
import { checkPostingDate, nextDocRef, postJournal, r2, stkDate, withTx, type Client, postPartyLedger } from '../posting.js';

export const sales = Router();
sales.use(requireAuth);

const fyIdFor = async (c: Client, companyId: string, date: string): Promise<string | null> =>
  (await c.query('select id from financial_years where company_id = $1 and start <= $2 and end_date >= $3', [companyId, date, date])).rows[0]?.id ?? null;

export { fyIdFor };

// â”€â”€ Sales Invoices (legacy saveSI2 5445â€“5460 + glJournalBase 5539â€“5542) â”€â”€

const siSchema = z.object({
  customer: z.string().trim(),
  date: z.string(),
  due: z.string(),
  ref: z.string().trim().max(40).optional().default(''),
  lines: z.array(z.object({
    type: z.enum(['inv', 'non']),
    item: z.string(),          // sku for inv, NIT code for non
    qty: z.number(),
    price: z.number(),
    vat: z.number(),           // 15 | 0
  })).min(1),
});

const siOnHand = async (c: Client, companyId: string, sku: string): Promise<number> =>
  Number((await c.query(
    `select opening_qty + coalesce((select sum(qty_in - qty_out) from stock_moves where company_id = $1 and sku = $2), 0) as q
       from stock_items where company_id = $1 and sku = $2`, [companyId, sku])).rows[0]?.q ?? 0);

sales.get('/sales-invoices', requireCan('customers', 'enq'), async (req: AuthedReq, res, next) => {
  try {
    res.json((await q(
      `select s.id, s.customer_code as "cust", c.name as "custName", s.invoice_date as "date", s.due_date as "due", s.ref,
              s.excl::float as ex, s.vat::float, s.total::float as tot,
              case when s.due_date < current_date then 'Overdue' else 'Sent' end as status
         from sales_invoices s join customers c on c.company_id = s.company_id and c.code = s.customer_code
        where s.company_id = $1 order by s.invoice_date desc, s.id desc`, [req.companyId])).rows);
  } catch (e) { next(e); }
});

sales.post('/sales-invoices', requireCan('customers', 'trans'), async (req: AuthedReq, res, next) => {
  try {
    const p = siSchema.parse(req.body);
    await withTx(async (c) => {
      const cust = (await c.query('select code, name from customers where company_id = $1 and code = $2 and active', [req.companyId, p.customer])).rows[0];
      if (!cust) throw new ApiError(400, 'Select the customer.');
      if (!p.date) throw new ApiError(400, 'Enter the invoice date.');
      if (!p.due) throw new ApiError(400, 'Enter the due date.');
      if (p.due < p.date) throw new ApiError(400, 'The due date cannot be before the invoice date.');
      const pe = await checkPostingDate(c, req.companyId!, p.date, req.user);
      if (pe) throw new ApiError(400, pe);
      // line-level checks, port of saveSI2 loop (5449â€“5452)
      for (const l of p.lines) {
        if (!l.item) throw new ApiError(400, 'Select an item on every line (choose the Item Type first).');
        if (!(l.qty > 0)) throw new ApiError(400, 'Every line needs a quantity above zero.');
        if (!(l.price >= 0)) throw new ApiError(400, 'Prices cannot be negative.');
      }
      // resolve items + GL mapping (catFor 5483 via the item's category)
      const resolved: any[] = [];
      for (const l of p.lines) {
        if (l.type === 'inv') {
          const it = (await c.query(
            `select i.sku, i.name, i.cost, g.gl, g.cos, g.sales
               from stock_items i join stock_categories g on g.company_id = i.company_id and g.code = i.cat_code
              where i.company_id = $1 and i.sku = $2 and i.active`, [req.companyId, l.item])).rows[0];
          if (!it) throw new ApiError(400, 'Select an item on every line (choose the Item Type first).');
          resolved.push({ ...l, sku: it.sku, desc: it.name, cost: Number(it.cost), gl: it.sales || '1000', cos: it.cos || '2000', invgl: it.gl || '6200' });
        } else {
          const t = (await c.query('select code, name, gl from sales_item_types where company_id = $1 and code = $2 and active', [req.companyId, l.item])).rows[0];
          if (!t) throw new ApiError(400, 'Select an item on every line (choose the Item Type first).');
          resolved.push({ ...l, sku: null, desc: t.name, cost: 0, gl: t.gl, cos: null, invgl: null });
        }
      }
      // stock availability, aggregated per item across the invoice's lines (saveSI2 5452)
      const need: Record<string, number> = {};
      resolved.filter((l) => l.type === 'inv').forEach((l) => { need[l.sku] = r2((need[l.sku] || 0) + l.qty); });
      for (const [sku, n] of Object.entries(need)) {
        const avail = r2(await siOnHand(c, req.companyId!, sku));
        if (n > avail + 0.0001) {
          const key = (await c.query('select name from stock_items where company_id = $1 and sku = $2', [req.companyId, sku])).rows[0]?.name ?? sku;
          throw new ApiError(400, `Not enough stock of â€œ${sku} â€” ${key}â€: ${avail} available, ${n} on this invoice.`);
        }
      }
      // totals (saveSI2 5455): ex = Î£ qty*price, vat = Î£ r2(qty*price*vat/100)
      const ex = r2(resolved.reduce((t, l) => t + l.qty * l.price, 0));
      const vat = r2(resolved.reduce((t, l) => t + r2(l.qty * l.price * l.vat / 100), 0));
      const tot = r2(ex + vat);
      const id = await nextDocRef(c, req.companyId!, 'sales_invoices', `SI-${p.date.slice(0, 4)}`, 42);
      const fyId = await fyIdFor(c, req.companyId!, p.date);
      await c.query(
        `insert into sales_invoices (company_id, id, fy_id, customer_code, invoice_date, due_date, ref, excl, vat, total)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [req.companyId, id, fyId, cust.code, p.date, p.due, p.ref || null, ex, vat, tot],
      );
      // journal lines per glJournalBase (5539â€“5542)
      const lines: { acc: string; dr: number; cr: number; desc?: string }[] = [];
      const crLines: { acc: string; dr: number; cr: number; desc?: string }[] = [];
      const plLines: { acc: string; dr: number; cr: number; desc?: string }[] = [];
      resolved.forEach((l) => {
        crLines.push({ acc: l.gl, dr: 0, cr: r2(l.qty * l.price), desc: l.desc });
        if (l.type === 'inv' && l.cost) {
          const cc = r2(l.qty * l.cost);
          plLines.push({ acc: l.cos, dr: cc, cr: 0 });
          plLines.push({ acc: l.invgl, dr: 0, cr: cc });
        }
      });
      if (vat) crLines.push({ acc: '9100', dr: 0, cr: vat });
      const t = r2(crLines.reduce((s, l) => s + l.cr, 0));
      lines.push({ acc: '6100', dr: t, cr: 0 });
      const jid = await postJournal(c, {
        companyId: req.companyId!, fyId, date: p.date, ref: id,
        src: 'Sales Invoice', srcType: 'sales_invoice', srcId: id, desc: cust.name, userId: req.user!.id,
        lines: lines.concat(crLines, plLines),
      });
      // customer ledger row (postSaleToLedger 5462)
      await c.query(
        `insert into party_ledger (company_id, party_type, party_code, entry_date, ref, doc_type, description, debit, credit, journal_id)
         values ($1,'cust',$2,$3,$4,'Sales Invoice',$5,$6,0,$7)`,
        [req.companyId, cust.code, p.date, id, 'Sales Invoice' + (p.ref ? ' â€” ' + p.ref : ''), tot, jid],
      );
      // stock rows (postSaleToLedger 5463)
      for (const l of resolved.filter((x) => x.type === 'inv')) {
        await c.query('insert into stock_moves (company_id, sku, move_date, ref, description, qty_out) values ($1,$2,$3,$4,$5,$6)',
          [req.companyId, l.sku, p.date, id, 'Sale', l.qty]);
      }
      await logEv(req.user!.id, req.user!.username, 'Sales invoice created', `${id} Â· ${cust.name}`, req.companyId);
      res.status(201).json({ id });
    });
  } catch (e) { next(e); }
});

// â”€â”€ Credit Notes (legacy CCN form; reverse of SI) â”€â”€

// ── Historic invoice CSV import (Tax Invoice Export; new feature — no legacy oracle) ──

const fmtR = (n: number): string => 'R ' + n.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const siImportSchema = z.object({
  incomeGl: z.string().regex(/^\d{4}$/),
  invoices: z.array(z.object({
    customer: z.string().trim().min(2).max(80),
    docNo: z.string().trim().min(1).max(40),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    total: z.number().positive(),
    lines: z.array(z.object({ name: z.string().trim().min(2).max(60), amount: z.number().positive() })).min(1),
  })).min(1).max(250), // ponytail: 250-invoice cap — chunk client-side if bigger files show up
});

sales.post('/sales-invoices/import', requireCan('customers', 'trans'), async (req: AuthedReq, res, next) => {
  try {
    const p = siImportSchema.parse(req.body);
    await withTx(async (c) => {
      const co = req.companyId!;
      if (!(await c.query('select 1 as x from accounts where company_id = $1 and code = $2', [co, p.incomeGl])).rows.length)
        throw new ApiError(400, 'Choose the income account for new item types.');
      // resolve by name (matches customers_unique_name / sitypes lower-btrim uniqueness)
      const custs = new Map<string, { code: string; name: string }>();
      for (const r of (await c.query('select code, name from customers where company_id = $1 and active', [co])).rows)
        custs.set(String(r.name).toLowerCase().trim(), { code: r.code, name: r.name });
      const types = new Map<string, { code: string; name: string; gl: string; vat: string }>();
      for (const r of (await c.query('select code, name, gl, vat from sales_item_types where company_id = $1 and active', [co])).rows)
        types.set(String(r.name).toLowerCase().trim(), { code: r.code, name: String(r.name), gl: String(r.gl), vat: String(r.vat) });
      // re-import guard — sales_invoices.ref has no unique constraint, so dedupe app-side
      const taken = new Set((await c.query('select ref from sales_invoices where company_id = $1 and ref = any($2)', [co, p.invoices.map((i) => i.docNo)])).rows.map((r: any) => String(r.ref)));
      // validate everything before writing anything (all-or-nothing import)
      const errs: string[] = [];
      const peFor = new Map<string, string>();
      for (const inv of p.invoices) {
        if (taken.has(inv.docNo)) { errs.push(`Invoice "${inv.docNo}" has already been imported.`); continue; }
        if (inv.due < inv.date) { errs.push(`Invoice "${inv.docNo}": The due date cannot be before the invoice date.`); continue; }
        const sum = r2(inv.lines.reduce((t, l) => t + r2(l.amount), 0));
        if (sum !== r2(inv.total)) { errs.push(`Invoice "${inv.docNo}": The item amounts add up to ${fmtR(sum)}, not the total of ${fmtR(r2(inv.total))}.`); continue; }
        if (!peFor.has(inv.date)) peFor.set(inv.date, await checkPostingDate(c, co, inv.date, req.user));
        const pe = peFor.get(inv.date)!;
        if (pe) { errs.push(`Invoice "${inv.docNo}": ${pe}`); continue; }
      }
      if (errs.length) throw new ApiError(400, errs.slice(0, 3).join('; '));
      // create missing customers + item types
      let newCustomers = 0, newTypes = 0;
      for (const inv of p.invoices) {
        const ck = inv.customer.toLowerCase().trim();
        if (!custs.has(ck)) {
          const code = await nextDocRef(c, co, 'customers', 'CUST', 1, 'code');
          await c.query(`insert into customers (company_id, code, name, email, prov, credit_limit, terms) values ($1,$2,$3,'','Gauteng',0,'30 days')`, [co, code, inv.customer]);
          await logEv(req.user!.id, req.user!.username, 'Customer added', `${inv.customer} (${code})`, co);
          custs.set(ck, { code, name: inv.customer });
          newCustomers++;
        }
        for (const l of inv.lines) {
          const tk = l.name.toLowerCase().trim();
          if (!types.has(tk)) {
            const code = await nextDocRef(c, co, 'sales_item_types', 'NI', 1, 'code');
            await c.query('insert into sales_item_types (company_id, code, name, price, gl, vat) values ($1,$2,$3,0,$4,$5)', [co, code, l.name, p.incomeGl, '15']);
            await logEv(req.user!.id, req.user!.username, 'Sales item type added', `${code} · ${l.name}`, co);
            types.set(tk, { code, name: l.name, gl: p.incomeGl, vat: '15' });
            newTypes++;
          }
        }
      }
      // post — same shape as POST /sales-invoices (header + Dr 6100 / Cr income / Cr 9100 + party_ledger)
      let posted = 0, totSum = 0;
      for (const inv of p.invoices) {
        const cust = custs.get(inv.customer.toLowerCase().trim())!;
        const resolved = inv.lines.map((l) => {
          const t = types.get(l.name.toLowerCase().trim())!;
          const amt = r2(l.amount);
          const ex = r2(amt / 1.15); // totals are VAT-inclusive (15%): vat = amt − excl keeps Σ lines == total
          return { name: t.name, gl: t.gl, ex, vat: r2(amt - ex) };
        });
        const ex = r2(resolved.reduce((s, l) => s + l.ex, 0));
        const vat = r2(resolved.reduce((s, l) => s + l.vat, 0));
        const tot = r2(inv.total);
        const id = await nextDocRef(c, co, 'sales_invoices', `SI-${inv.date.slice(0, 4)}`, 42);
        const fyId = await fyIdFor(c, co, inv.date);
        await c.query(
          `insert into sales_invoices (company_id, id, fy_id, customer_code, invoice_date, due_date, ref, excl, vat, total)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [co, id, fyId, cust.code, inv.date, inv.due, inv.docNo, ex, vat, tot],
        );
        const crLines: { acc: string; dr: number; cr: number; desc?: string }[] = resolved.map((l) => ({ acc: l.gl, dr: 0, cr: l.ex, desc: l.name }));
        if (vat) crLines.push({ acc: '9100', dr: 0, cr: vat });
        const jid = await postJournal(c, {
          companyId: co, fyId, date: inv.date, ref: id,
          src: 'Sales Invoice', srcType: 'sales_invoice', srcId: id, desc: cust.name, userId: req.user!.id,
          lines: [{ acc: '6100', dr: tot, cr: 0 }, ...crLines],
        });
        await c.query(
          `insert into party_ledger (company_id, party_type, party_code, entry_date, ref, doc_type, description, debit, credit, journal_id)
           values ($1,'cust',$2,$3,$4,'Sales Invoice',$5,$6,0,$7)`,
          [co, cust.code, inv.date, id, 'Sales Invoice — ' + inv.docNo, tot, jid],
        );
        posted++; totSum = r2(totSum + tot);
      }
      await logEv(req.user!.id, req.user!.username, 'Historic invoices imported', `${posted} invoices · ${fmtR(totSum)}`, co);
      res.status(201).json({ inserted: posted, newCustomers, newTypes });
    });
  } catch (e) { next(e); }
});

// ── Credit Notes (legacy CCN form; reverse of SI) ──

const cnSchema = z.object({
  customer: z.string().trim(),
  orig: z.string().trim().max(40),
  date: z.string(),
  reason: z.enum(['Returned Goods', 'Pricing Error', 'Duplicate Invoice', 'Service Not Rendered', 'Other']),
  desc: z.string().trim().min(1).max(120),
  qty: z.number(),
  price: z.number(),
  vat: z.enum(['Standard 15%', 'Zero-Rated 0%', 'Exempt']),
});

sales.get('/credit-notes', requireCan('customers', 'enq'), async (req: AuthedReq, res, next) => {
  try {
    res.json((await q(
      `select id, customer_code as "cust", c.name as "custName", orig_invoice as "orig", cn_date as "date",
              reason, excl::float, vat_amt::float as "vatAmt", total::float as tot
         from credit_notes n join customers c on c.company_id = n.company_id and c.code = n.customer_code
        where n.company_id = $1 order by n.cn_date desc, n.id desc`, [req.companyId])).rows);
  } catch (e) { next(e); }
});

sales.post('/credit-notes', requireCan('customers', 'trans'), async (req: AuthedReq, res, next) => {
  try {
    const p = cnSchema.parse(req.body);
    await withTx(async (c) => {
      const cust = (await c.query('select code, name from customers where company_id = $1 and code = $2 and active', [req.companyId, p.customer])).rows[0];
      if (!cust) throw new ApiError(400, 'Select the customer.');
      if (!p.orig) throw new ApiError(400, 'Enter the original invoice number.');
      if (!p.date) throw new ApiError(400, 'Enter the credit note date.');
      if (!(p.qty > 0)) throw new ApiError(400, 'Every line needs a quantity above zero.');
      if (!(p.price >= 0)) throw new ApiError(400, 'Prices cannot be negative.');
      const pe = await checkPostingDate(c, req.companyId!, p.date, req.user);
      if (pe) throw new ApiError(400, pe);
      const ex = r2(p.qty * p.price);
      const vatAmt = p.vat === 'Standard 15%' ? r2(ex * 0.15) : 0;
      const tot = r2(ex + vatAmt);
      const id = await nextDocRef(c, req.companyId!, 'credit_notes', `CN-${p.date.slice(0, 4)}`, 9);
      const fyId = await fyIdFor(c, req.companyId!, p.date);
      await c.query(
        `insert into credit_notes (company_id, id, fy_id, customer_code, orig_invoice, cn_date, reason, description, qty, price, vat, excl, vat_amt, total)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [req.companyId, id, fyId, cust.code, p.orig, p.date, p.reason, p.desc, p.qty, p.price, p.vat, ex, vatAmt, tot],
      );
      // reverse posting: Dr revenue, Dr VAT output, Cr AR
      const jid = await postJournal(c, {
        companyId: req.companyId!, fyId, date: p.date, ref: id,
        src: 'Credit Note', srcType: 'credit_note', srcId: id, desc: cust.name, userId: req.user!.id,
        lines: [
          { acc: '6100', dr: 0, cr: tot },
          { acc: '1000', dr: ex, cr: 0 },
          ...(vatAmt ? [{ acc: '9100', dr: vatAmt, cr: 0 }] : []),
        ],
      });
      await c.query(
        `insert into party_ledger (company_id, party_type, party_code, entry_date, ref, doc_type, description, debit, credit, journal_id)
         values ($1,'cust',$2,$3,$4,'Credit Note',$5,0,$6,$7)`,
        [req.companyId, cust.code, p.date, id, 'Credit Note â€” ' + p.orig, tot, jid],
      );
      await logEv(req.user!.id, req.user!.username, 'Credit note created', `${id} Â· ${cust.code} Â· ${p.orig}`, req.companyId);
      res.status(201).json({ id });
    });
  } catch (e) { next(e); }
});

// â”€â”€ Receipts (legacy cust-rcpt; real posting: Dr bank, Cr AR) â”€â”€

const rcptSchema = z.object({
  customer: z.string().trim(),
  date: z.string(),
  bank: z.string().regex(/^\d{4}$/),
  method: z.enum(['EFT', 'Cash', 'Card', 'Cheque']).optional().default('EFT'),
  amount: z.number(),
  bankRef: z.string().trim().max(60).optional().default(''),
  alloc: z.array(z.object({ inv: z.string(), amt: z.number() })).optional().default([]),
});

// legacy cust-rcpt "Allocate to open invoices" (1503): posted SI docs with outstanding per receipt.alloc
sales.get('/open-invoices', requireCan('customers', 'trans'), async (req: AuthedReq, res, next) => {
  try {
    res.json((await q(
      `select s.id as inv, to_char(s.invoice_date, 'YYYY-MM-DD') as date,
              (s.total - coalesce((select sum((e->>'amt')::float) from receipts r, jsonb_array_elements(r.alloc) e
                     where r.company_id = s.company_id and e->>'inv' = s.id), 0)::float) as outstanding
         from sales_invoices s
        where s.company_id = $1 and s.customer_code = $2
        order by s.invoice_date desc`, [req.companyId, req.query.cust])).rows);
  } catch (e) { next(e); }
});

sales.get('/receipts', requireCan('customers', 'enq'), async (req: AuthedReq, res, next) => {
  try {
    res.json((await q(
      `select id, customer_code as "cust", c.name as "custName", receipt_date as "date",
              bank_account as bank, method, amount::float, bank_ref as "bankRef", coalesce(alloc, '[]'::jsonb) as alloc
         from receipts r join customers c on c.company_id = r.company_id and c.code = r.customer_code
        where r.company_id = $1 order by r.receipt_date desc, r.id desc`, [req.companyId])).rows);
  } catch (e) { next(e); }
});

sales.post('/receipts', requireCan('customers', 'trans'), async (req: AuthedReq, res, next) => {
  try {
    const p = rcptSchema.parse(req.body);
    await withTx(async (c) => {
      const cust = (await c.query('select code, name from customers where company_id = $1 and code = $2 and active', [req.companyId, p.customer])).rows[0];
      if (!cust) throw new ApiError(400, 'Select the customer.');
      if (!(p.amount > 0)) throw new ApiError(400, 'Enter the amount received.');
      if (!p.date) throw new ApiError(400, 'Enter the receipt date.');
      const bank = (await c.query('select code, name from accounts where company_id = $1 and code = $2', [req.companyId, p.bank])).rows[0];
      if (!bank) throw new ApiError(400, 'Select the bank account to deposit to.');
      const pe = await checkPostingDate(c, req.companyId!, p.date, req.user);
      if (pe) throw new ApiError(400, pe);
      // legacy alloc grid (1503) — over-allocation is blocked (new guard; legacy only coloured it red)
      let tot = 0;
      const alloc: { inv: string; amt: number }[] = [];
      for (const a of p.alloc) {
        if (!(a.amt > 0)) continue;
        const ok = (await c.query(`select 1 as x from sales_invoices where company_id = $1 and id = $2 and customer_code = $3`, [req.companyId, a.inv, cust.code])).rows.length;
        if (!ok) throw new ApiError(400, `${a.inv} is not an open invoice for this customer.`);
        alloc.push({ inv: a.inv, amt: r2(a.amt) });
        tot = r2(tot + r2(a.amt));
      }
      if (tot > r2(p.amount)) throw new ApiError(400, 'The allocated amounts cannot be more than the amount received.');
      const id = await nextDocRef(c, req.companyId!, 'receipts', `RCP-${p.date.slice(0, 4)}`, 24);
      const fyId = await fyIdFor(c, req.companyId!, p.date);
      await c.query(
        `insert into receipts (company_id, id, fy_id, customer_code, receipt_date, bank_account, method, amount, bank_ref, alloc)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [req.companyId, id, fyId, cust.code, p.date, bank.code, p.method, r2(p.amount), p.bankRef || null, JSON.stringify(alloc)],
      );
      const jid = await postJournal(c, {
        companyId: req.companyId!, fyId, date: p.date, ref: id,
        src: 'Receipt', srcType: 'receipt', srcId: id, desc: cust.name, userId: req.user!.id,
        lines: [{ acc: bank.code, dr: r2(p.amount), cr: 0 }, { acc: '6100', dr: 0, cr: r2(p.amount) }],
      });
      await c.query(
        `insert into party_ledger (company_id, party_type, party_code, entry_date, ref, doc_type, description, debit, credit, journal_id)
         values ($1,'cust',$2,$3,$4,'Receipt',$5,0,$6,$7)`,
        [req.companyId, cust.code, p.date, id, 'Receipt â€” ' + p.method, r2(p.amount), jid],
      );
      await logEv(req.user!.id, req.user!.username, 'Receipt posted', `${id} Â· ${cust.code} Â· ${p.method}`, req.companyId);
      res.status(201).json({ id });
    });
  } catch (e) { next(e); }
});

// â”€â”€ Customer Journals (legacy postSubJnl 2047â€“2059, persisted) â”€â”€

export const subJnlSchema = z.object({
  party: z.string().trim(),
  type: z.enum(['inc', 'dec']),
  contra: z.string().regex(/^\d{4}$/),
  amount: z.number(),
  narration: z.string().trim().min(1).max(200),
  date: z.string(),
});

export async function postSubJournal(
  c: Client, req: AuthedReq, kind: 'cust' | 'sup', p: z.infer<typeof subJnlSchema>,
): Promise<string> {
  const table = kind === 'cust' ? 'customers' : 'suppliers';
  const party = (await c.query(`select code, name from ${table} where company_id = $1 and code = $2 and active`, [req.companyId, p.party])).rows[0];
  if (!party) throw new ApiError(400, kind === 'cust' ? 'Select the customer.' : 'Select the supplier.');
  if (!(p.amount > 0)) throw new ApiError(400, 'Enter an amount and a narration before posting.');
  const contra = (await c.query('select code from accounts where company_id = $1 and code = $2', [req.companyId, p.contra])).rows[0];
  if (!contra) throw new ApiError(400, 'Choose the contra account.');
  const pe = await checkPostingDate(c, req.companyId!, p.date, req.user);
  if (pe) throw new ApiError(400, pe);
  // subJnlLines (2032â€“2038): cust Debit on inc; supplier Debit on dec
  const ctlDebit = kind === 'cust' ? p.type === 'inc' : p.type === 'dec';
  const ctl = kind === 'cust' ? '6100' : '9000';
  const amt = r2(p.amount);
  const src = kind === 'cust' ? 'customer_journal' : 'supplier_journal';
  const seq = (await c.query(`select count(*)::int as n from journals where company_id = $1 and src_type = $2`, [req.companyId, src])).rows[0].n;
  const ref = `${kind === 'cust' ? 'CJ' : 'SJ'}-${p.date.slice(0, 4)}-${String(seq + 1).padStart(3, '0')}`;
  const fyId = await fyIdFor(c, req.companyId!, p.date);
  const jid = await postJournal(c, {
    companyId: req.companyId!, fyId, date: p.date, ref,
    src: kind === 'cust' ? 'Customer Journal' : 'Supplier Journal', srcType: src, srcId: '', desc: p.narration, userId: req.user!.id,
    lines: ctlDebit
      ? [{ acc: ctl, dr: amt, cr: 0, desc: party.name }, { acc: contra.code, dr: 0, cr: amt, desc: p.narration }]
      : [{ acc: ctl, dr: 0, cr: amt, desc: party.name }, { acc: contra.code, dr: amt, cr: 0, desc: p.narration }],
  });
  // ctlDebit = balance up on the ledger (customer owedâ†‘ / supplier owedâ†“)
  await c.query(
    `insert into party_ledger (company_id, party_type, party_code, entry_date, ref, doc_type, description, debit, credit, journal_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [req.companyId, kind, party.code, p.date, ref, kind === 'cust' ? 'Customer Journal' : 'Supplier Journal', p.narration,
      ctlDebit ? amt : 0, ctlDebit ? 0 : amt, jid],
  );
  await logEv(req.user!.id, req.user!.username, kind === 'cust' ? 'Customer journal posted' : 'Supplier journal posted',
    `${ref} Â· ${party.code} Â· ${p.type === 'inc' ? 'Debit' : 'Credit'} to control`, req.companyId);
  return ref;
}

sales.post('/cust-journal', requireCan('customers', 'trans'), async (req: AuthedReq, res, next) => {
  try {
    const p = subJnlSchema.parse(req.body);
    const ref = await withTx((c) => postSubJournal(c, req, 'cust', p));
    res.status(201).json({ ref });
  } catch (e) { next(e); }
});

sales.get('/cust-journals', requireCan('customers', 'enq'), async (req: AuthedReq, res, next) => {
  try {
    res.json((await q(
      `select j.ref, j.journal_date as date, p.party_code as cust, c.name as "custName", p.description,
              case when p.debit > 0 then 'Debit' else 'Credit' end as type, greatest(p.debit, p.credit)::float as amount
         from journals j join party_ledger p on p.journal_id = j.id
           left join customers c on c.company_id = j.company_id and c.code = p.party_code
        where j.company_id = $1 and j.src_type in ('customer_journal','cust_jbatch') order by j.journal_date desc, j.ref desc`, [req.companyId])).rows);
  } catch (e) { next(e); }
});

// ── Customer/Supplier Journal Batches (legacy BATCH cb/sb 2227–2296 + IMP cb/sb 2299–2305, persisted) ──

export const pbLineSchema = z.object({
  party: z.string().trim().max(40),
  type: z.enum(['inc', 'dec']),
  contra: z.string().regex(/^\d{4}$/),
  narration: z.string().trim().max(200),
  amount: z.number(),
});

const pbRef = async (c: Client, companyId: string, srcType: string, prefix: string, date: string): Promise<string> => {
  const year = date.slice(0, 4);
  let n = (await c.query(`select count(*)::int as n from journals where company_id = $1 and src_type = $2 and ref like $3`, [companyId, srcType, `${prefix}-${year}-%`])).rows[0].n;
  for (;;) {
    const ref = `${prefix}-${year}-${String(n + 1).padStart(3, '0')}`;
    const dup = (await c.query('select 1 as x from journals where company_id = $1 and ref = $2', [companyId, ref])).rows.length;
    if (!dup) return ref;
    n++;
  }
};

export async function savePartyBatch(
  c: Client, req: AuthedReq, kind: 'cust' | 'sup',
  p: { date: string; desc: string; status: 'Posted' | 'Open'; lines: z.infer<typeof pbLineSchema>[] },
): Promise<{ ref: string; id: string; total: number }> {
  const who = kind === 'cust' ? 'customer' : 'supplier';
  // saveBatch cb/sb checks (legacy 2270–2279) in order
  if (!p.desc.trim()) throw new ApiError(400, 'Enter a batch description.');
  const L = p.lines.filter((l) => l.amount > 0);
  if (!L.length) throw new ApiError(400, 'Add at least one line with an amount.');
  if (L.some((l) => !l.narration)) throw new ApiError(400, 'Each line needs a narration.');
  const resolved = [] as { code: string; ctl: string }[];
  for (const l of L) {
    const table = kind === 'cust' ? 'customers' : 'suppliers';
    const pt = (await c.query(`select code from ${table} where company_id = $1 and lower(code) = lower($2) and active`, [req.companyId, l.party])).rows[0];
    if (!pt) throw new ApiError(400, `Unknown ${who} "${l.party}"`);
    const contra = (await c.query('select 1 as x from accounts where company_id = $1 and code = $2', [req.companyId, l.contra])).rows.length;
    if (!contra) throw new ApiError(400, `Unknown contra account "${l.contra}"`);
    resolved.push({ code: pt.code, ctl: kind === 'cust' ? '6100' : '9000' });
  }
  const pe = await checkPostingDate(c, req.companyId!, p.date, req.user);
  if (pe) throw new ApiError(400, pe);
  const srcType = kind === 'cust' ? 'cust_jbatch' : 'sup_jbatch';
  const ref = await pbRef(c, req.companyId!, srcType, kind === 'cust' ? 'CJB' : 'SJB', p.date);
  const fyId = await fyIdFor(c, req.companyId!, p.date);
  const jid = (await c.query(
    `insert into journals (company_id, fy_id, journal_date, ref, src, src_type, src_id, description, posted_by, status)
     values ($1,$2,$3,$4,$5,$6,'',$7,$8,$9) returning id`,
    [req.companyId, fyId, p.date, ref, kind === 'cust' ? 'Customer Journal Batch' : 'Supplier Journal Batch', srcType, p.desc.trim(), req.user!.id, p.status])).rows[0].id as string;
  let seq = 0;
  for (const [i, l] of L.entries()) {
    const amt = r2(l.amount);
    // subJnlLines rule (2032–2038): cust debits the control on inc; supplier credits it on inc
    const ctlDebit = kind === 'cust' ? l.type === 'inc' : l.type === 'dec';
    const legs = ctlDebit
      ? [{ a: resolved[i].ctl, dr: amt, cr: 0 }, { a: l.contra, dr: 0, cr: amt }]
      : [{ a: resolved[i].ctl, dr: 0, cr: amt }, { a: l.contra, dr: amt, cr: 0 }];
    for (const g of legs) {
      seq++;
      await c.query('insert into journal_lines (journal_id, company_id, seq, account_code, description, debit, credit, party_type, party_code) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [jid, req.companyId, seq, g.a, l.narration || null, r2(g.dr), r2(g.cr),
          g.a === resolved[i].ctl ? kind : null, g.a === resolved[i].ctl ? resolved[i].code : null]);
    }
  }
  if (p.status === 'Posted') await postPartyLedger(c, req.companyId!, jid);
  await logEv(req.user!.id, req.user!.username,
    (kind === 'cust' ? 'Customer journal batch ' : 'Supplier journal batch ') + (p.status === 'Posted' ? 'posted' : 'saved open'),
    `${ref} · ${p.desc.trim()}`, req.companyId);
  return { ref, id: jid, total: r2(L.reduce((s, l) => s + r2(l.amount), 0)) };
}

const pbBatchList = async (req: AuthedReq, srcType: string) =>
  (await q(
    `select j.id, j.journal_date as date, j.ref, j.description, j.status,
            (select count(*)::int from journal_lines l where l.journal_id = j.id) / 2 as lines,
            (select sum(greatest(l.debit, l.credit))::float from journal_lines l where l.journal_id = j.id and l.party_type is not null) as total
       from journals j where j.company_id = $1 and j.src_type = $2 order by j.journal_date desc, j.ref desc`,
    [req.companyId, srcType])).rows;

sales.post('/cust-jbatches', requireCan('customers', 'trans'), async (req: AuthedReq, res, next) => {
  try {
    const p = z.object({ date: z.string(), desc: z.string().trim(), status: z.enum(['Posted', 'Open']), lines: z.array(pbLineSchema).min(1) }).parse(req.body);
    const r = await withTx((c) => savePartyBatch(c, req, 'cust', p));
    res.status(201).json(r);
  } catch (e) { next(e); }
});

sales.get('/cust-jbatches', requireCan('customers', 'enq'), async (req: AuthedReq, res, next) => {
  try { res.json(await pbBatchList(req, 'cust_jbatch')); } catch (e) { next(e); }
});

sales.patch('/cust-jbatches/:id/post', requireCan('customers', 'trans'), async (req: AuthedReq, res, next) => {
  try {
    await withTx(async (c) => {
      const b = (await c.query(`select id, journal_date, ref from journals where company_id = $1 and id = $2 and src_type = 'cust_jbatch'`, [req.companyId, req.params.id])).rows[0];
      if (!b) throw new ApiError(404, 'Batch not found.');
      if ((await c.query(`select 1 as x from journals where id = $1 and status = 'Posted'`, [b.id])).rows.length)
        return res.json({ ok: true });
      const pe = await checkPostingDate(c, req.companyId!, b.journal_date, req.user);
      if (pe) throw new ApiError(400, pe);
      await c.query(`update journals set status = 'Posted' where id = $1`, [b.id]);
      await postPartyLedger(c, req.companyId!, b.id);
      await logEv(req.user!.id, req.user!.username, 'Customer journal batch posted', String(b.ref), req.companyId);
      res.json({ ok: true });
    });
  } catch (e) { next(e); }
});
