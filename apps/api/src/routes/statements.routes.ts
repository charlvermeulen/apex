import { Router } from 'express';
import { z } from 'zod';
import { q } from '../db.js';
import { ApiError, AuthedReq, logEv, requireAuth, requireCan } from '../middleware.js';
import { r2, nextDocRef, withTx } from '../posting.js';
import { sendAndLog, validEmail } from '../mailer.js';
import { ageParties } from './parties.routes.js';

// Statements + statement run + email outbox (legacy 2171-2216 run, 3021-3137 statements, 3109-3149 outbox).
export const statements = Router();
statements.use(requireAuth);

const readCust = requireCan('customers', 'rep');   // rstmt tab sits in the customers rep section
const canSend = requireCan('customers', 'trans');  // canSendStatements 3076 — send/run need trans

// GET /api/statement/:code?from&to — buildStatement (3027) + the doc header fields (statementHtml)
statements.get('/statement/:code', readCust, async (req: AuthedReq, res, next) => {
  try {
    const from = String(req.query.from || ''), to = String(req.query.to || '');
    const cust = (await q(
      `select code, name, vat_no as vat, email,
              concat_ws(', ', nullif(street,''), nullif(suburb,''), nullif(city,''), nullif(prov,''), nullif(postal_code,'')) as "addr"
         from customers where company_id = $1 and code = $2`, [req.companyId, req.params.code])).rows[0];
    if (!cust) throw new ApiError(404, 'Customer not found.');
    const rows = (await q(
      `select entry_date, ref, doc_type, description, debit::float as dr, credit::float as cr
        from party_ledger where company_id = $1 and party_type = 'cust' and party_code = $2
        order by entry_date, id`, [req.companyId, req.params.code])).rows as any[];
    let bal = 0;
    rows.forEach((r) => { if (from && r.entry_date < from) bal += r.dr - r.cr; });
    const opening = r2(bal), out: any[] = [];
    let dr = 0, cr = 0;
    rows.forEach((r) => {
      if ((from && r.entry_date < from) || (to && r.entry_date > to)) return;
      bal += r.dr - r.cr; dr += r.dr; cr += r.cr;
      out.push({ date: r.entry_date, ref: r.ref, desc: r.description, dr: r.dr || 0, cr: r.cr || 0, bal: r2(bal) });
    });
    const closing = r2(bal);
    const age = await ageParties(req.companyId, 'cust', to || undefined || '2999-12-31');
    const me = age.rows.find((r: any) => r.code === req.params.code);
    const buckets = me?.buckets ?? [0, 0, 0, 0, 0];
    const match = Math.abs((me?.total ?? 0) - closing) < 0.005; // legacy `match` 3032
    const overdue = match ? r2(buckets[1] + buckets[2] + buckets[3] + buckets[4]) : 0;
    const co = (await q(
      `select name, vat_no as vat, addr, post, bank_details as bank, logo_url as logo from companies where id = $1`,
      [req.companyId])).rows[0];
    const coAddr = (t: any) => String(t || '').split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
    res.json({
      ...cust, from, to, opening, rows: out, dr: r2(dr), cr: r2(cr), closing, buckets, overdue,
      company: {
        name: co?.name ?? '', vat: co?.vat ?? '',
        post: coAddr(co?.post), phys: coAddr(co?.addr), bank: co?.bank ?? '', logo: co?.logo ?? '',
      },
    });
  } catch (e) { next(e); }
});

// POST /api/statement/send — one email via the company's SMTP config + an outbox row (3109/3118).
// The web composes subject/html/text (same as legacy sendEmail), the server relays + logs.
statements.post('/statement/send', canSend, async (req: AuthedReq, res, next) => {
  try {
    const p = z.object({
      code: z.string().optional().default(''), name: z.string().optional().default(''), customer: z.string().optional().default(''),
      to: z.array(z.string()), cc: z.array(z.string()).optional(), subject: z.string(), html: z.string().optional(), text: z.string(),
    }).parse(req.body);
    if (!p.to.length || !p.to.every((t) => validEmail(t.trim()))) throw new ApiError(400, 'Enter a valid email address.');
    const to = p.to.map((t) => t.trim()), cc = (p.cc ?? []).map((t) => t.trim());
    if (cc.length && !cc.every((t) => validEmail(t))) throw new ApiError(400, 'Enter a valid email address.');
    const r = await sendAndLog(req.companyId!, req.user!, p.customer || p.name || '', {
      to, cc, subject: p.subject, html: p.html, text: p.text,
    });
    res.json(r);
  } catch (e) { next(e); }
});

// ── Outbox (3113/3147/3149) ──
statements.get('/outbox', readCust, async (req: AuthedReq, res, next) => {
  try {
    const rows = (await q(
      `select id, at, customer, to_addr, status, detail from email_outbox
        where company_id = $1 order by at desc, id desc limit 100`, [req.companyId])).rows as any[];
    res.json(rows.map((r) => ({ ...r, to: r.to_addr, t: r.at })));
  } catch (e) { next(e); }
});

statements.delete('/outbox', readCust, async (req: AuthedReq, res, next) => {
  try {
    await q('delete from email_outbox where company_id = $1', [req.companyId]);
    await logEv(req.user!.id, req.user!.username, 'Outbox cleared', '', req.companyId);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ── Statement run (2196 runStatements + sr-list) ──
const runSchema = z.object({
  from: z.string(), to: z.string(), delivery: z.enum(['email', 'print', 'both']), nil: z.boolean(),
  msg: z.string().optional().default(''),
  results: z.array(z.object({
    code: z.string(), name: z.string(), balance: z.number(), gen: z.boolean(), status: z.string().optional().default(''),
  })),
});

statements.post('/statement-run', canSend, async (req: AuthedReq, res, next) => {
  try {
    const p = runSchema.parse(req.body);
    await withTx(async (c) => {
      const ref = await nextDocRef(c, req.companyId!, 'statement_runs', 'SR-' + p.to.slice(0, 4), 1, 'ref');
      await c.query(
        `insert into statement_runs (company_id, ref, from_date, run_date, delivery, nil, msg, results)
         values ($1,$2,$3,$4,$5,$6,nullif($7,''),$8::jsonb)`,
        [req.companyId, ref, p.from, p.to, p.delivery, p.nil, p.msg, JSON.stringify(p.results)]);
      const gen = p.results.filter((r2v) => r2v.gen).length;
      await logEv(req.user!.id, req.user!.username, 'Statement run',
        `${ref} · ${gen} statement(s) · delivery ${p.delivery}`, req.companyId);
      res.status(201).json({ ref, gen });
    });
  } catch (e) { next(e); }
});

statements.get('/statement-runs', canSend, async (req: AuthedReq, res, next) => {
  try {
    const rows = (await q(
      `select ref, run_at, from_date, run_date, delivery, nil, msg, results from statement_runs
        where company_id = $1 order by run_at desc, id desc limit 50`, [req.companyId])).rows as any[];
    res.json(rows.map((r) => ({
      ref: r.ref, runAt: r.run_at, from: r.from_date, to: r.run_date, delivery: r.delivery, nil: r.nil,
      msg: r.msg ?? '', results: (typeof r.results === 'string' ? JSON.parse(r.results) : r.results) as any[],
    })));
  } catch (e) { next(e); }
});
