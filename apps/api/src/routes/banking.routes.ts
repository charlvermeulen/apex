import { Router } from 'express';
import { z } from 'zod';
import { q } from '../db.js';
import { ApiError, AuthedReq, logEv, requireAuth, requireCan } from '../middleware.js';
import { checkPostingDate, nextDocRef, r2, withTx, type Client, resolveParty, postPartyLedger } from '../posting.js';

// Banking module (legacy page-banking 1099 + cashbook batches gl-cbatch 313, batch-2 deferred).
// Legacy module has no section bar â€” guarded banking '*' like vat.
export const banking = Router();
banking.use(requireAuth);

const GL_BALANCE = `
  (a.opening_balance + coalesce((select sum(l.debit - l.credit) from journal_lines l join journals j on j.id = l.journal_id
    where l.company_id = a.company_id and l.account_code = a.code and j.status = 'Posted'), 0))::float`;



const acctSchema = z.object({
  name: z.string().trim().min(1),
  bankName: z.string().trim().min(1),
  accNo: z.string().trim().min(1),
  branchCode: z.string().trim().optional().default(''),
  atype: z.enum(['Current', 'Savings']).optional().default('Current'),
  glCode: z.string().trim().regex(/^\d{4}$/),
  active: z.boolean().optional().default(true),
});

banking.get('/banking/accounts', requireCan('banking', '*'), async (req: AuthedReq, res, next) => {
  try {
    const rows = (await q(
      `select ba.id, ba.gl_code as "glCode", ba.name, ba.bank_name as "bankName", ba.acc_no as "accNo",
              ba.branch_code as "branch", ba.atype, ba.active, ${GL_BALANCE} as "glBal",
              ba.stmt_open::float as "stmtOpen", ba.last_recon_date as "lastReconDate", ba.last_recon_by as "lastReconBy",
              coalesce((select t.balance::float from bank_txns t where t.bank_id = ba.id order by t.tdate desc, t.created_at desc limit 1), ba.stmt_open)::float as "stmtBal",
              coalesce((select sum(t.cr)::float from bank_txns t where t.bank_id = ba.id and not t.matched), 0) as "unCr",
              coalesce((select sum(t.dr)::float from bank_txns t where t.bank_id = ba.id and not t.matched), 0) as "unDr"
         from bank_accounts ba
         join accounts a on a.company_id = ba.company_id and a.code = ba.gl_code
        where ba.company_id = $1 order by ba.gl_code`, [req.companyId])).rows;
    // status chip matches the recon panel: reconciled iff book == statement + outstanding items
    const out = rows.map((r) => ({ ...r, diff: r2(r.glBal - (r.stmtBal + r.unCr - r.unDr)) }));
    res.json({ rows: out, total: r2(out.reduce((s, r) => s + r.glBal, 0)) });
  } catch (e) { next(e); }
});

banking.post('/banking/accounts', requireCan('banking', '*'), async (req: AuthedReq, res, next) => {
  try {
    const p = acctSchema.parse(req.body);
    await withTx(async (c) => {
      if (!p.name) throw new ApiError(400, 'Enter the account name.');
      if (!p.bankName) throw new ApiError(400, 'Enter the bank name.');
      if (!p.accNo) throw new ApiError(400, 'Enter the account number.');
      const g = (await c.query('select 1 as x from accounts where company_id = $1 and code = $2', [req.companyId, p.glCode])).rows.length;
      if (!g) throw new ApiError(400, `Unknown account "${p.glCode}".`);
      const dup = (await c.query('select 1 as x from bank_accounts where company_id = $1 and gl_code = $2', [req.companyId, p.glCode])).rows.length;
      if (dup) throw new ApiError(409, 'That GL account is already linked to a bank account.');
      await c.query(
        `insert into bank_accounts (company_id, gl_code, name, bank_name, acc_no, branch_code, atype, active)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [req.companyId, p.glCode, p.name, p.bankName, p.accNo, p.branchCode, p.atype, p.active],
      );
      await logEv(req.user!.id, req.user!.username, 'Bank account added', `${p.name} Â· ${p.glCode}`, req.companyId);
      res.status(201).json({ ok: true });
    });
  } catch (e) { next(e); }
});

banking.patch('/banking/accounts/:id', requireCan('banking', '*'), async (req: AuthedReq, res, next) => {
  try {
    const p = acctSchema.partial().parse(req.body);
    await withTx(async (c) => {
      const cur = (await c.query('select id, gl_code from bank_accounts where company_id = $1 and id = $2', [req.companyId, req.params.id])).rows[0];
      if (!cur) throw new ApiError(404, 'Bank account not found.');
      if (p.glCode && p.glCode !== cur.gl_code) {
        const g = (await c.query('select 1 as x from accounts where company_id = $1 and code = $2', [req.companyId, p.glCode])).rows.length;
        if (!g) throw new ApiError(400, `Unknown account "${p.glCode}".`);
        const dup = (await c.query('select 1 as x from bank_accounts where company_id = $1 and gl_code = $2 and id <> $3', [req.companyId, p.glCode, cur.id])).rows.length;
        if (dup) throw new ApiError(409, 'That GL account is already linked to a bank account.');
      }
      await c.query(
        `update bank_accounts set
           gl_code = coalesce($3, gl_code), name = coalesce($4, name), bank_name = coalesce($5, bank_name),
           acc_no = coalesce($6, acc_no), branch_code = coalesce($7, branch_code), atype = coalesce($8, atype),
           active = coalesce($9, active)
         where company_id = $1 and id = $2`,
        [req.companyId, cur.id, p.glCode ?? null, p.name ?? null, p.bankName ?? null, p.accNo ?? null, p.branchCode ?? null, p.atype ?? null, p.active ?? null],
      );
      await logEv(req.user!.id, req.user!.username, 'Bank account updated', String(cur.gl_code), req.companyId);
      res.json({ ok: true });
    });
  } catch (e) { next(e); }
});

// â”€â”€ Recon (page-banking/bank-recon 1124â€“1152) â”€â”€
// Adopted semantics: statement balance from the latest imported line's running balance (or stmt_open);
// outstanding items are the UNMATCHED statement lines (deposits added, cheques subtracted); adjusted is
// compared against the GL book balance â€” the demo seed reconciles exactly like the legacy demo card.
async function reconRow(c: Client, companyId: string, id: string) {
  const ba = (await c.query(
    `select ba.id, ba.gl_code, ba.name, ba.bank_name, ba.acc_no, ba.stmt_open::float as "stmtOpen",
            ba.last_recon_date, ba.last_recon_by, ${GL_BALANCE} as "glBal"
       from bank_accounts ba
       join accounts a on a.company_id = ba.company_id and a.code = ba.gl_code
      where ba.company_id = $1 and ba.id = $2`, [companyId, id])).rows[0];
  if (!ba) throw new ApiError(404, 'No such bank account.');
  const last = (await c.query(
    `select balance::float as v from bank_txns where bank_id = $1::uuid order by tdate desc, created_at desc limit 1`, [ba.id])).rows[0];
  const stmtBal = last ? Number(last.v) : Number(ba.stmtOpen);
  const un = (await c.query(
    `select id, tdate, descr, ref, dr::float as dr, cr::float as cr, matched, matched_ref as "matchedRef"
       from bank_txns where bank_id = $1 and not matched order by tdate`, [ba.id])).rows;
  const dep = r2(un.reduce((s, u) => s + u.cr, 0));
  const chq = r2(un.reduce((s, u) => s + u.dr, 0));
  const adjusted = r2(stmtBal + dep - chq);
  const book = r2(ba.glBal);
  const items = [];
  for (const u of un) {
    items.push({ id: u.id, date: u.tdate, descr: u.descr, ref: u.ref, bankAmt: u.cr || -u.dr, glAmt: null, diff: Math.abs(u.cr - u.dr) });
  }
  return {
    id: ba.id, name: ba.name, bankName: ba.bank_name, glCode: ba.gl_code, stmtBal, dep, chq, adjusted, book,
    diff: r2(book - adjusted), lastReconDate: ba.last_recon_date, lastReconBy: ba.last_recon_by,
    items,
  };
}

banking.get('/banking/recon', requireCan('banking', '*'), async (req: AuthedReq, res, next) => {
  try {
    await withTx(async (c) => res.json(await reconRow(c, req.companyId!, String(req.query.id || ''))));
  } catch (e) { next(e); }
});

banking.get('/banking/txns', requireCan('banking', '*'), async (req: AuthedReq, res, next) => {
  try {
    const bank = String(req.query.bank || '');
    const rows = (await q(
      `select id, tdate as date, descr, ref, dr::float as dr, cr::float as cr, balance::float as balance, matched, matched_ref as "matchedRef"
         from bank_txns where company_id = $1 and bank_id = $2 order by tdate desc, created_at desc`, [req.companyId, bank])).rows;
    res.json(rows);
  } catch (e) { next(e); }
});

// statement import (legacy Import Statement alert 1156 â€” real CSV rows parsed client-side)
banking.post('/banking/txns', requireCan('banking', '*'), async (req: AuthedReq, res, next) => {
  try {
    const p = z.object({
      bank: z.string().uuid(),
      rows: z.array(z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        descr: z.string().trim().min(1).max(200),
        ref: z.string().trim().max(40).optional().default(''),
        dr: z.number().min(0).optional().default(0),
        cr: z.number().min(0).optional().default(0),
        balance: z.number().nullable().optional().default(null),
      })).min(1),
    }).parse(req.body);
    await withTx(async (c) => {
      const b = (await c.query('select id from bank_accounts where company_id = $1 and id = $2', [req.companyId, p.bank])).rows[0];
      if (!b) throw new ApiError(404, 'No such bank account.');
      for (const r of p.rows)
        await c.query(
          `insert into bank_txns (company_id, bank_id, tdate, descr, ref, dr, cr, balance)
           values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [req.companyId, b.id, r.date, r.descr, r.ref, r2(r.dr), r2(r.cr), r.balance]);

      await logEv(req.user!.id, req.user!.username, 'Bank statement imported', `${p.rows.length} line(s)`, req.companyId);
      res.status(201).json({ n: p.rows.length });
    });
  } catch (e) { next(e); }
});

// Match pairs the statement line with an un-matched posted cashbook bank leg of the same magnitude.
banking.post('/banking/txns/:id/match', requireCan('banking', '*'), async (req: AuthedReq, res, next) => {
  try {
    await withTx(async (c) => {
      const t = (await c.query('select id, bank_id, matched, dr::float as dr, cr::float as cr from bank_txns where company_id = $1 and id = $2', [req.companyId, req.params.id])).rows[0];
      if (!t) throw new ApiError(404, 'No such transaction.');
      if (t.matched) throw new ApiError(409, 'This transaction is already matched.');
      const bank = (await c.query('select gl_code from bank_accounts where company_id = $1 and id = $2', [req.companyId, t.bank_id])).rows[0];
      const want = r2(t.cr || t.dr);
      const side = t.cr > 0 ? 'dr' : 'cr'; // statement deposit â†” cashbook debit leg, payment â†” credit leg
      const cand = (await c.query(
        `select j.ref, l.seq from journals j join journal_lines l on l.journal_id = j.id
          where j.company_id = $1 and j.src_type = 'cashbook' and j.src_id = $2 and j.status = 'Posted'
            and l.account_code = $2 and l.${side === 'dr' ? 'debit' : 'credit'} = $3
            and l.${side === 'dr' ? 'credit' : 'debit'} = 0
            and not exists (select 1 from bank_txns x where x.company_id = $1 and x.matched_ref = j.ref || '#' || l.seq)
          order by j.journal_date, j.ref, l.seq limit 1`, [req.companyId, bank.gl_code, want])).rows[0];
      if (!cand) throw new ApiError(409, 'No matching cashbook entry found for this amount.');
      await c.query('update bank_txns set matched = true, matched_ref = $3 where company_id = $1 and id = $2',
        [req.companyId, t.id, `${cand.ref}#${cand.seq}`]);
      await logEv(req.user!.id, req.user!.username, 'Bank transaction matched', String(cand.ref), req.companyId);
      res.json({ ref: cand.ref });
    });
  } catch (e) { next(e); }
});

// â”€â”€ Cashbook batches (legacy gl-cbatch 313 + saveBatch cx 2267â€“2283, batch-2 deferred) â”€â”€
// Journal rows: src_type 'cashbook', src_id = bank gl_code. Receipt: Dr bank / Cr contra (/Cr VAT out);
// Payment: Cr bank / Dr contra (/Dr VAT in) â€” the gl-cbatch notice verbatim.

const cxLine = z.object({
  date: z.string().optional().default(''),
  type: z.enum(['rcp', 'pay']),
  ref: z.string().trim().max(40).optional().default(''),
  nar: z.string().trim().max(200),
  acc: z.string().trim().min(1).max(40), // 4-digit GL contra or CUST-xxx/SUP-xxx party code
  vat: z.enum(['15', '0']).optional().default('0'),
  amt: z.number().min(0),
});

const cxFig = (L: z.infer<typeof cxLine>[]) => {
  let rc = 0, pa = 0, vo = 0, vi = 0;
  L.forEach((l) => {
    const v = l.vat === '15' ? r2(l.amt * 15 / 115) : 0;
    if (l.type === 'rcp') { rc += l.amt; vo += v; } else { pa += l.amt; vi += v; }
  });
  return { rc: r2(rc), pa: r2(pa), vo: r2(vo), vi: r2(vi), net: r2(rc - pa) };
};

// count-based ref scoped to cashbook journals (legacy BATCH cx counter)
const nextCxRef = async (c: Client, companyId: string, date: string): Promise<string> => {
  const year = date.slice(0, 4);
  let n = (await c.query(`select count(*)::int as n from journals where company_id = $1 and src_type = 'cashbook' and ref like $2`, [companyId, `CBB-${year}-%`])).rows[0].n;
  for (;;) {
    const ref = `CBB-${year}-${String(n + 1).padStart(3, '0')}`;
    const dup = (await c.query('select 1 as x from journals where company_id = $1 and ref = $2', [companyId, ref])).rows.length;
    if (!dup) return ref;
    n++;
  }
};

banking.get('/banking/batches', requireCan('banking', '*'), async (req: AuthedReq, res, next) => {
  try {
    res.json((await q(
      `select j.id, j.ref, j.journal_date as date, j.description, j.status, j.src_id as "bank",
              (select count(*)::int from journal_lines l where l.journal_id = j.id) as lines,
              (select sum(l.debit - l.credit)::float from journal_lines l where l.journal_id = j.id and l.account_code = j.src_id) as net
         from journals j where j.company_id = $1 and j.src_type = 'cashbook' order by j.journal_date desc, j.ref desc`,
      [req.companyId])).rows);
  } catch (e) { next(e); }
});

banking.post('/banking/batches', requireCan('banking', '*'), async (req: AuthedReq, res, next) => {
  try {
    const p = z.object({
      date: z.string(),
      desc: z.string().trim(),
      bank: z.string().trim(),
      status: z.enum(['Posted', 'Open']),
      lines: z.array(cxLine).min(1),
    }).parse(req.body);
    await withTx(async (c) => {
      // saveBatch('cx') verbatim checks (2267â€“2279)
      if (!p.desc) throw new ApiError(400, 'Enter a batch description.');
      if (!/^\d{4}$/.test(p.bank)) throw new ApiError(400, 'Choose a bank account.');
      const bank = (await c.query('select ba.id, ba.gl_code, ba.name, a.type as gltype from bank_accounts ba join accounts a on a.company_id = ba.company_id and a.code = ba.gl_code where ba.company_id = $1 and ba.gl_code = $2 and ba.active', [req.companyId, p.bank])).rows[0];
      if (!bank) throw new ApiError(400, 'Choose a bank account.');
      const L = p.lines.filter((l) => l.amt > 0);
      if (!L.length) throw new ApiError(400, 'Add at least one line with an amount.');
      if (L.some((l) => !l.acc || !l.nar)) throw new ApiError(400, 'Each line needs a description and a contra account.');
      const resolved = [] as { acc: string; party: { type: 'cust' | 'sup'; code: string } | null }[];
      for (const l of L) {
        if (/^\d{4}$/.test(l.acc)) {
          const a = (await c.query('select 1 as x from accounts where company_id = $1 and code = $2', [req.companyId, l.acc])).rows.length;
          if (!a) throw new ApiError(400, `Unknown account "${l.acc}".`);
          resolved.push({ acc: l.acc, party: null });
        } else {
          const pt = await resolveParty(c, req.companyId!, l.acc);
          if (!pt) throw new ApiError(400, `Unknown account "${l.acc}".`);
          resolved.push({ acc: pt.ctl, party: { type: pt.type, code: pt.code } });
        }
      }
      const f = cxFig(L);
      if (p.status === 'Posted') {
        const dates = [p.date, ...L.map((l) => l.date).filter(Boolean)];
        for (const d of dates) {
          const pe = await checkPostingDate(c, req.companyId!, d, req.user);
          if (pe) throw new ApiError(400, pe);
        }
        // VAT legs need the tax accounts (batch-5 precedent: named 400 guard)
        if (f.vo > 0) {
          const v = (await c.query('select 1 as x from accounts where company_id = $1 and code = \'9100\'', [req.companyId])).rows.length;
          if (!v) throw new ApiError(400, 'Cashbook needs account 9100 â€” VAT Output (Payable) on the Chart of Accounts.');
        }
        if (f.vi > 0) {
          const v = (await c.query('select 1 as x from accounts where company_id = $1 and code = \'6300\'', [req.companyId])).rows.length;
          if (!v) throw new ApiError(400, 'Cashbook needs account 6300 â€” VAT Input (Claimable) on the Chart of Accounts.');
        }
      }
      const ref = await nextCxRef(c, req.companyId!, p.date);
      const fyId = (await c.query('select id from financial_years where company_id = $1 and start <= $2 and end_date >= $3', [req.companyId, p.date, p.date])).rows[0]?.id ?? null;
      const jid = (await c.query(
        `insert into journals (company_id, fy_id, journal_date, ref, src, src_type, src_id, description, posted_by, status)
         values ($1,$2,$3,$4,'Cashbook Batch','cashbook',$5,$6,$7,$8) returning id`,
        [req.companyId, fyId, p.date, ref, bank.gl_code, p.desc, req.user!.id, p.status])).rows[0].id as string;
      let seq = 0;
      for (const [i, l] of L.entries()) {
        const vat = l.vat === '15' ? r2(l.amt * 15 / 115) : 0;
        const net = r2(l.amt - vat);
        const rl = resolved[i];
        const legs = l.type === 'rcp'
          ? [{ a: bank.gl_code, dr: l.amt, cr: 0 }, { a: rl.acc, dr: 0, cr: net, p: rl.party }, ...(vat > 0 ? [{ a: '9100', dr: 0, cr: vat }] : [])]
          : [{ a: bank.gl_code, dr: 0, cr: l.amt }, { a: rl.acc, dr: net, cr: 0, p: rl.party }, ...(vat > 0 ? [{ a: '6300', dr: vat, cr: 0 }] : [])];
        for (const g of legs) {
          seq++;
          await c.query('insert into journal_lines (journal_id, company_id, seq, account_code, description, debit, credit, party_type, party_code) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
            [jid, req.companyId, seq, g.a, l.nar || null, r2(g.dr), r2(g.cr), g.p?.type ?? null, g.p?.code ?? null]);
        }
      }
      if (p.status === 'Posted') await postPartyLedger(c, req.companyId!, jid);
      await logEv(req.user!.id, req.user!.username, p.status === 'Posted' ? 'Cashbook batch posted' : 'Cashbook batch saved open', `${ref} Â· ${p.desc}`, req.companyId);
      res.status(201).json({ ref, id: jid, net: f.net, rc: f.rc, pa: f.pa, vo: f.vo, vi: f.vi });
    });
  } catch (e) { next(e); }
});

banking.patch('/banking/batches/:id/post', requireCan('banking', '*'), async (req: AuthedReq, res, next) => {
  try {
    await withTx(async (c) => {
      const b = (await c.query(`select id, journal_date, ref from journals where company_id = $1 and id = $2 and src_type = 'cashbook'`, [req.companyId, req.params.id])).rows[0];
      if (!b) throw new ApiError(404, 'Batch not found.');
      if ((await c.query(`select 1 as x from journals where id = $1 and status = 'Posted'`, [b.id])).rows.length)
        return res.json({ ok: true });
      const pe = await checkPostingDate(c, req.companyId!, b.journal_date, req.user);
      if (pe) throw new ApiError(400, pe);
      await c.query(`update journals set status = 'Posted' where id = $1`, [b.id]);
      await postPartyLedger(c, req.companyId!, b.id);
      await logEv(req.user!.id, req.user!.username, 'Cashbook batch posted', String(b.ref), req.companyId);
      res.json({ ok: true });
    });
  } catch (e) { next(e); }
});

// figures helper reused by the cashbook form UI (legacy BANK map + calcBatch 'From <bal>' stat)
banking.get('/banking/figures', requireCan('banking', '*'), async (_req: AuthedReq, res, next) => {
  try {
    res.json((await q(
      `select ba.gl_code, ba.gl_code || ' â€” ' || ba.name as label,
              (a.opening_balance + coalesce((select sum(l.debit - l.credit) from journal_lines l join journals j on j.id = l.journal_id
                where l.company_id = ba.company_id and l.account_code = ba.gl_code and j.status = 'Posted'), 0))::float as bal
         from bank_accounts ba
         join accounts a on a.company_id = ba.company_id and a.code = ba.gl_code
        where ba.company_id = $1 and ba.active order by ba.gl_code`,
      [_req.companyId])).rows);
  } catch (e) { next(e); }
});

