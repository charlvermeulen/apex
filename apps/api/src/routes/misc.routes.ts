import { Router } from 'express';
import { q } from '../db.js';
import { ApiError, AuthedReq, logEv, requireAuth, requireCan } from '../middleware.js';

export const misc = Router();
misc.use(requireAuth);

// activity log — canSec settings:log. Failed sign-ins show with '—' (no user).
misc.get('/activity-log', requireCan('settings', 'log'), async (req: AuthedReq, res, next) => {
  try {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 300));
    const p: (string | number)[] = [];
    let where = '';
    if (req.companyId && req.query.mine === '1') { where = 'company_id = $1'; p.push(req.companyId); }
    const rows = (await q(`select a.id, a.at, a.username, a.action, a.detail, c.name as company
      from activity_log a left join companies c on c.id = a.company_id
      ${where ? 'where ' + where : ''} order by a.at desc limit ${limit}`, p)).rows;
    res.json(rows);
  } catch (e) { next(e); }
});

// ── Dashboard KPIs (legacy dashFin 5287 / renderDash 5299 / renderRatios 5271) ──
// Same fin-model math as /reports/fin, aggregated server-side; every role has dashboard:'*'.

const BASE_START = '2024-04-01', BASE_END = '2025-03-31'; // opening TB anchor (matches the seed's TB_BASE)
const r2v = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const MONS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

misc.get('/dash', requireCan('dashboard', '*'), async (req: AuthedReq, res, next) => {
  try {
    const fys = (await q(
      `select id, name, start, end_date as "end", status, is_current
         from financial_years where company_id = $1 order by start`, [req.companyId])).rows as any[];
    const today = new Date().toISOString().slice(0, 10);
    const fy = fys.find((f) => String(f.id) === String(req.query.fy ?? ''))
      || fys.find((f) => f.is_current) || fys[fys.length - 1] || null;
    const mode = req.query.mode === 'fy' ? 'fy' : 'ytd';
    const to = fy ? (mode === 'ytd' && today < fy.end ? (today < fy.start ? fy.start : today) : fy.end) : '';
    const from = fy ? fy.start : '';

    const lines = (await q(
      `select j.journal_date as date, l.account_code as code, l.debit::float as dr, l.credit::float as cr
         from journal_lines l join journals j on j.id = l.journal_id
        where l.company_id = $1 and j.status = 'Posted'`, [req.companyId])).rows as any[];
    const accs = (await q(
      `select code, name, type, opening_balance::float as open from accounts where company_id = $1 order by code`,
      [req.companyId])).rows as any[];
    // opening_balance is display-normal (credit side positive); dr-normal sides = first digit 2/4/5/6
    const drSide = (c: string) => '2456'.includes(String(c)[0]);
    const baseIn = (!from || from <= BASE_START) && (!to || to >= BASE_END);
    const drBase = new Map<string, number>(); // dr-normal opening, credit-negative
    accs.forEach((a) => drBase.set(a.code, drSide(a.code) ? a.open : -a.open));
    const drn = (c: string): number => drBase.get(c) ?? 0;

    // movement windows: before `from` / inside [from..to]
    const before = new Map<string, number>(), inside = new Map<string, number>();
    for (const l of lines) {
      const d = String(l.date).slice(0, 10), net = l.dr - l.cr;
      if (from && d < from) before.set(l.code, (before.get(l.code) ?? 0) + net);
      else if (!to || d <= to) inside.set(l.code, (inside.get(l.code) ?? 0) + net);
    }
    const plNet = (c: string): number => r2v((baseIn ? (drn(c)) : 0) + (inside.get(c) ?? 0));
    // cumulative dr-normal balance as at `to` (all journals up to `to`)
    const cumTo = new Map<string, number>();
    for (const l of lines) {
      const d = String(l.date).slice(0, 10);
      if (to && d > to) continue;
      cumTo.set(l.code, (cumTo.get(l.code) ?? 0) + l.dr - l.cr);
    }
    const cum = (c: string): number => r2v(drn(c) + (cumTo.get(c) ?? 0));

    const isRev = (c: string) => c < '2000' || (c >= '3000' && c < '4000');
    const isExp = (c: string) => (c >= '2000' && c < '3000') || (c >= '4000' && c < '5000');
    const codesOf = (f: (c: string) => boolean) => [...drBase.keys()].filter(f);
    const sum = (f: (c: string) => boolean, fn: (c: string) => number) =>
      r2v(codesOf(f).reduce((t, c) => t + fn(c), 0));

    const revenue = -sum(isRev, plNet);
    const cos = sum((c) => c >= '2000' && c < '3000', plNet);
    const expAll = sum(isExp, plNet);
    const gross = r2v(revenue - cos), ebit = r2v(revenue - expAll);
    const tax = ebit > 0 ? r2v(ebit * 0.27) : 0, net = r2v(ebit - tax);
    const cash = sum((c) => (accs.find((a: any) => a.code === c)?.type ?? '') === 'Bank', cum);
    const ar = cum('6100');
    const inv = r2v(cum('6200') + cum('6220'));
    const ca = sum((c) => c >= '6000' && c < '7000', cum);
    const ta = sum((c) => c >= '5000' && c < '7000', cum);
    const cl = -sum((c) => c >= '8000', cum);
    const ap = -cum('9000');
    const vat = -r2v(cum('9100') + cum('6300'));
    const eq = r2v(ta - cl);

    const debtors = (await q(
      `select p.code, p.name, coalesce((select sum(l.debit - l.credit) from party_ledger l
          where l.company_id = p.company_id and l.party_type = 'cust' and l.party_code = p.code), 0)::float as bal
         from customers p where p.company_id = $1`, [req.companyId])).rows as any[];
    const topCust = debtors.filter((d) => d.bal > 0.004).sort((a, b) => b.bal - a.bal).slice(0, 6)
      .map((d) => ({ code: d.code, name: d.name, bal: r2v(d.bal) }));
    const topExp = codesOf(isExp)
      .map((c) => ({ code: c, name: (accs.find((a: any) => a.code === c) ?? {}).name ?? c, amt: plNet(c) }))
      .filter((x) => x.amt > 0.004).sort((a, b) => b.amt - a.amt).slice(0, 6);

    // monthly revenue bars (5307-5310); Opening bar only when the window spans the opening TB anchor
    const base = baseIn;
    const bars: { label: string; amt: number }[] = [];
    if (fy) {
      if (base) {
        const b0 = -r2v(codesOf(isRev).reduce((t, c) => t + drn(c), 0));
        if (b0) bars.push({ label: 'Opening', amt: b0 });
      }
      let d = fy.start;
      for (let i = 0; i < 12; i++) {
        const end = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1 + 1, 1) - 1).toISOString().slice(0, 10);
        if (d > to) break;
        const amt = -Object.keys(drBase).filter(isRev).reduce((t, c) => {
          let s = 0;
          for (const l of lines) {
            const dd = String(l.date).slice(0, 10);
            if (l.code === c && dd >= d && dd <= end && (!to || dd <= to)) s += l.dr - l.cr;
          }
          return t + s;
        }, 0);
        bars.push({ label: MONS[+d.slice(5, 7) - 1], amt: r2v(amt) });
        d = new Date(Date.parse(end) + 864e5).toISOString().slice(0, 10);
      }
    }

    // ratios (renderRatios 5271)
    const days = from && to ? Math.max(1, daysBetween(from, to) + 1) : 365;
    const dv = (a: number, b: number) => (b ? a / b : NaN);
    const dso = dv(Math.abs(ar), revenue) * days, dio = dv(Math.abs(inv), cos) * days, dpo = dv(Math.abs(ap), cos) * days;
    const cr2 = dv(ca, cl), qr = dv(ca - Math.abs(inv), cl), cashr = dv(cash, cl);
    const gm = dv(gross, revenue), om = dv(ebit, revenue), nm2 = dv(net, revenue);
    const de = dv(cl, eq), er = dv(eq, ta), ccc = dso + dio - dpo;
    const roe = dv(net, eq);
    const rt = (v: number, dp: number, t: number, ge: boolean) => ({
      v: isFinite(v) ? +v.toFixed(dp) : null,
      ok: isFinite(v) ? (ge ? v >= t : v <= t) : null,
    });
    const rtx = (v: number, dp: number) => ({ v: isFinite(v) ? +v.toFixed(dp) : null, ok: null }); // no health chip (legacy)
    const ratios = {
      days: isFinite(days) ? days : null,
      basis: fy ? (mode === 'ytd' ? 'Year to date · ' : '') + fy.name + (mode === 'ytd' && to < fy.end ? ' to ' + to : '') : 'all periods',
      current: rt(cr2, 2, 1.5, true), quick: rt(qr, 2, 1, true), cashRatio: rt(cashr, 2, 0.5, true),
      dso: rt(dso, 1, 45, false), dpo: rtx(dpo, 1), dio: rtx(dio, 1),
      ccc: rt(ccc, 1, 60, false),
      gm: rt(gm, 2, 0.3, true), om: rt(om, 2, 0.1, true), nm: rt(nm2, 2, 0.08, true),
      roe: rtx(roe, 2),
      de: rt(de, 2, 1, false), er: rt(er, 2, 0.4, true),
      wc: r2v(ca - cl),
    };

    res.json({
      fys: fys.map((f) => ({ id: f.id, name: f.name, current: f.is_current })),
      fy: fy ? { id: fy.id, name: fy.name, start: fy.start, end: fy.end, status: fy.status } : null,
      mode, from, to,
      kpi: {
        revenue, expAll, net, vat,
        expPct: revenue ? Math.round(expAll / revenue * 100) : null,
        marginPct: revenue ? +(net / revenue * 100).toFixed(1) : null,
      },
      bars, pos: { cash: r2v(cash), ar: r2v(ar), ap: r2v(ap), vat: r2v(vat), eq },
      topCust, topExp,
      ratios,
    });
  } catch (e) { next(e); }
});

// GL summary seam — trial balance from opening balances ± materialized journal lines
misc.get('/gl/summary', async (req: AuthedReq, res, next) => {
  try {
    const rows = (await q(`
      select a.code, a.name, a.type, a.vat_rate,
             a.opening_balance
               + coalesce((select sum(l.debit - l.credit) from journal_lines l join journals j on j.id = l.journal_id
                           where l.company_id = a.company_id and l.account_code = a.code and j.status = 'Posted'), 0) as balance
        from accounts a where a.company_id = $1 and a.active order by a.code`, [req.companyId])).rows;
    res.json(rows);
  } catch (e) { next(e); }
});
