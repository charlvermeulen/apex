import { q } from './db.js';
import { ApiError, type AuthedReq } from './middleware.js';

export type Client = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }> };

// Transaction wrapper: fn receives a pg client with the tx open.
export const withTx = async <T>(fn: (c: Client) => Promise<T>): Promise<T> => {
  const c = await import('./db.js').then((m) => m.db.connect());
  try {
    await c.query('begin');
    const r = await fn(c);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
};

export const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

const MONS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
// legacy stkDate 5364 — ledger display date '05 Mar 2025'
export const stkDate = (iso: string): string => {
  const [y, m, d] = iso.split('-');
  return `${d} ${MONS[+m - 1]} ${y}`;
};
// legacy fmtD(v, 1) 2175 — error strings '5 Mar 2025'
export const fmtD = (iso: string): string => {
  const [y, m, d] = iso.split('-').map(Number) as [string, number, number];
  const s = `${d} ${MONS[m - 1]}`;
  return y ? `${s} ${y}` : s;
};

export interface JournalLine { acc: string; dr: number; cr: number; desc?: string; party?: { type: 'cust' | 'sup'; code: string } | null }

// resolve a party code or fall back to null (customer first, then supplier; active only)
export const resolveParty = async (
  c: Client, companyId: string, code: string,
): Promise<{ type: 'cust' | 'sup'; code: string; ctl: '6100' | '9000' } | null> => {
  const cu = (await c.query('select code from customers where company_id = $1 and active', [companyId])).rows;
  const hit = cu.find((r: any) => r.code.toLowerCase() === code.toLowerCase());
  if (hit) return { type: 'cust', code: hit.code, ctl: '6100' };
  const su = (await c.query('select code from suppliers where company_id = $1 and active', [companyId])).rows;
  const hitS = su.find((r: any) => r.code.toLowerCase() === code.toLowerCase());
  if (hitS) return { type: 'sup', code: hitS.code, ctl: '9000' };
  return null;
};

// one party_ledger row per party-marked journal line; call ONLY when the journal is Posted
// (enquiries read party_ledger unconditionally — Open batches must not leak into balances).
export const postPartyLedger = async (c: Client, companyId: string, journalId: string): Promise<void> => {
  const j = (await c.query(`select journal_date, ref, src from journals where company_id = $1 and id = $2`, [companyId, journalId])).rows[0];
  if (!j) return;
  const ls = (await c.query(
    `select account_code, description, debit::float8 as debit, credit::float8 as credit, party_type, party_code from journal_lines
      where journal_id = $1 and party_type is not null order by seq`, [journalId])).rows;
  for (const l of ls) {
    await c.query(
      `insert into party_ledger (company_id, party_type, party_code, entry_date, doc_type, ref, description, debit, credit, journal_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [companyId, l.party_type, l.party_code, j.journal_date, j.src, j.ref, l.description ?? '', r2(l.debit), r2(l.credit), journalId],
    );
  }
};


// Port of glJournalBase's add() (5536): zero lines dropped, journal + lines inserted.
export const postJournal = async (
  c: Client,
  p: { companyId: string; fyId: string | null; date: string; ref: string; src: string; srcType: string; srcId: string; desc: string; userId: string | null; lines: JournalLine[] },
): Promise<string> => {
  const lines = p.lines.filter((l) => l.dr || l.cr);
  if (!lines.length) throw new ApiError(400, 'The journal has no lines to post.');
  const jr = await c.query(
    `insert into journals (company_id, fy_id, journal_date, ref, src, src_type, src_id, description, posted_by, status)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Posted') returning id`,
    [p.companyId, p.fyId, p.date, p.ref, p.src, p.srcType, p.srcId, p.desc, p.userId],
  );
  const id = jr.rows[0].id as string;
  let seq = 0;
  for (const l of lines) {
    seq++;
    await c.query(
      `insert into journal_lines (journal_id, company_id, seq, account_code, description, debit, credit, party_type, party_code)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, p.companyId, seq, l.acc, l.desc ?? null, r2(l.dr), r2(l.cr), l.party?.type ?? null, l.party?.code ?? null],
    );
  }
  return id;
};

// Port of vatLabel (legacy 3979): 'Jan/Feb 2025' within one year, 'Oct 2024 – Jan 2025' across.
export const vatLabel = (st: string, en: string): string => {
  const a = st.slice(5, 7), b = en.slice(5, 7), ya = st.slice(0, 4), yb = en.slice(0, 4);
  if (st.slice(0, 7) === en.slice(0, 7)) return `${MONS[+a - 1]} ${ya}`;
  return ya === yb ? `${MONS[+a - 1]}/${MONS[+b - 1]} ${ya}` : `${MONS[+a - 1]} ${ya} – ${MONS[+b - 1]} ${yb}`;
};

// Port of checkPostingDate (legacy 2791–2799), VAT-period check landed with batch 6 (3976).
// Batch 10: blocked attempts are logged (legacy 2797 logEv 'Posting blocked'). logEv writes on
// the pool, so the row survives the caller's rollback; user optional for system-side checks.
type Who = { id?: string; username?: string } | null | undefined;
export const checkPostingDate = async (c: Client, companyId: string, iso: string, user?: Who): Promise<string> => {
  const { logEv } = await import('./middleware.js');
  const blocked = async (e: string): Promise<string> => { void logEv(user?.id ?? null, user?.username || '—', 'Posting blocked', iso + ' — ' + e.slice(0, 80), companyId); return e; };
  if (!iso) return blocked('Enter a posting date.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return blocked('Enter a posting date.');
  const fys = (await c.query('select id, name, start, end_date as "end", status from financial_years where company_id = $1 order by start', [companyId])).rows;
  const fy = fys.find((f: any) => iso >= f.start && iso <= f.end);
  if (!fy) return await blocked(`No financial year exists for ${fmtD(iso)}. Add one under Settings → Financial Years.`);
  if (fy.status !== 'open')
    return await blocked(`${fy.name} is closed, so posting dates in it are blocked. Ask an administrator to reopen it under Settings → Financial Years.`);
  const vp = (await c.query(
    `select start, end_date as "end" from vat_periods where company_id = $1 and status = 'closed' and start <= $2 and end_date >= $2`,
    [companyId, iso],
  )).rows[0];
    if (vp) return await blocked(`The VAT period ${vatLabel(vp.start, vp.end)} is closed, so documents dated ${fmtD(iso)} cannot be posted. Reopen it under VAT Returns → VAT Periods.`);
  return '';
};

// Count-based numbering, port of siRef (5415) / siNextRef (5118):
// seq = offset + row count, advancing on collision. pad: legacy nextId width (CON/AST/EM/ESC 4, CINV 5).
export const nextDocRef = async (
  c: Client, companyId: string, table: string, prefix: string, offset: number, idCol: 'id' | 'code' | 'ref' = 'id', pad = 3,
): Promise<string> => {
  let n = (await c.query(`select count(*)::int as n from ${table} where company_id = $1`, [companyId])).rows[0].n;
  for (;;) {
    const ref = `${prefix}-${String(offset + n).padStart(pad, '0')}`;
    const dup = (await c.query(`select 1 as x from ${table} where company_id = $1 and ${idCol} = $2`, [companyId, ref])).rows.length;
    if (!dup) return ref;
    n++;
  }
};
