// Verbatim port of the customer statement document (Numera.html statementHtml 3038-3068,
// statementText 3069, emailHtml 3075). Data shape is the GET /api/statement/:code response.
import { fmtR, fmtDMY } from './fmt';

export interface Stm {
  code: string; name: string; vat: string; email: string; addr: string;
  from: string; to: string; opening: number;
  rows: { date: string; ref: string; desc: string; dr: number; cr: number; bal: number }[];
  dr: number; cr: number; closing: number;
  buckets: number[]; overdue: number;
  company: { name: string; vat: string; post: string[]; phys: string[]; bank: string; logo: string };
}
export interface EmailSettingsLite { mode: string }

const escH = (t: string) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));
const adrLines = (t: string) => String(t || '').split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

export function statementHtml(st: Stm, msg = ''): string {
  const PER = 20, chunks: typeof st.rows[] = [];
  for (let i = 0; i < st.rows.length; i += PER) chunks.push(st.rows.slice(i, i + PER));
  if (!chunks.length) chunks.push([]);
  const N = chunks.length, G = '#8a8a8a', LN = '#dcdcdc';
  const ca = st.addr ? adrLines(st.addr) : [];
  const adr = (lab: string, lines?: string[]) =>
    `<div style="font-size:11px;font-weight:700;color:${G};text-transform:uppercase;margin-top:6px">${lab}</div>` +
    `<div style="font-size:12px;color:#555;line-height:1.55">${(lines ?? []).map(escH).join('<br>') || '&nbsp;'}</div>`;
  const th = (t: string, r?: boolean) =>
    `<th style="padding:7px 8px;font-size:11.5px;font-weight:400;font-style:italic;color:${G};text-align:${r ? 'right' : 'left'};border-top:1px solid ${LN};border-bottom:1px solid ${LN};background:#fafafa;text-transform:none;letter-spacing:0">${t}</th>`;
  const td = (v: string, r?: boolean, x?: string) =>
    `<td style="padding:11px 8px;font-size:12px;vertical-align:top;border-bottom:1px solid ${LN};text-align:${r ? 'right' : 'left'};${x || ''}">${v}</td>`;
  const pages = chunks.map((rows, pi) => {
    const last = pi === N - 1;
    let h = `<div style="font-family:Arial,Helvetica,sans-serif;color:#222;background:#fff;width:100%;max-width:794px;margin:0 auto 18px;padding:30px 34px;box-sizing:border-box;border:1px solid #ddd;${N > 1 && !last ? 'page-break-after:always;' : ''}">`;
    h += `<table style="width:100%;border-collapse:collapse"><tr><td style="vertical-align:top;width:55%">${st.company.logo
      ? `<img src="${escH(st.company.logo)}" alt="" style="max-height:140px;max-width:220px;display:block">` : '<div style="height:60px"></div>'}</td>`;
    h += `<td style="vertical-align:top;text-align:right"><div style="font-size:22px;font-weight:700;letter-spacing:.02em">STATEMENT</div>` +
      `<table style="margin-left:auto;margin-top:14px;border-collapse:collapse;font-size:12px">` +
      `<tr><td style="color:${G};padding:2px 14px 2px 0;text-align:right">DATE:</td><td style="font-weight:700;color:#555;text-align:right">${fmtDMY(st.to)}</td></tr>` +
      `<tr><td style="color:${G};padding:2px 14px 2px 0;text-align:right">PAGE:</td><td style="color:#555;text-align:right">${pi + 1}/${N}</td></tr></table></td></tr></table>`;
    h += `<table style="width:100%;border-collapse:collapse;margin:34px 0 14px"><tr>` +
      `<td style="vertical-align:top;width:52%"><div style="font-size:12px;font-weight:700;color:${G}">FROM</div>` +
      `<div style="font-size:18px;font-weight:700;text-transform:uppercase;margin:2px 0 14px">${escH(st.company.name)}</div>` +
      `<div style="font-size:12px;font-weight:700;color:#666">VAT NO: ${escH(st.company.vat)}</div>` +
      `<table style="width:100%;border-collapse:collapse"><tr><td style="vertical-align:top;width:50%">${adr('Postal address:', st.company.post.length ? st.company.post : (st.company.phys || []))}</td>` +
      `<td style="vertical-align:top">${adr('Physical address:', st.company.phys)}</td></tr></table></td>`;
    h += `<td style="vertical-align:top"><div style="font-size:12px;font-weight:700;color:${G}">TO</div>` +
      `<div style="font-size:18px;font-weight:700;text-transform:uppercase;margin:2px 0 14px">${escH(st.name)}</div>` +
      `<div style="font-size:12px;font-weight:700;color:#666">${st.vat ? 'CUSTOMER VAT NO: ' + escH(st.vat) : 'ACCOUNT: ' + escH(st.code)}</div>` +
      `${adr('Postal address:', ca)}</td></tr></table>`;
    h += `<table style="width:100%;border-collapse:collapse"><thead><tr>${th('Date')}${th('Reference')}${th('Description')}${th('Debit', true)}${th('Credit', true)}</tr></thead><tbody>`;
    if (pi === 0)
      h += `<tr>${td(fmtDMY(st.from))}${td('')}${td('Brought Forward', false, 'font-style:italic')}${td(st.opening > 0 ? fmtR(st.opening) : '', true)}${td(st.opening < 0 ? fmtR(-st.opening) : '', true)}</tr>`;
    rows.forEach((x) => {
      h += `<tr>${td(fmtDMY(x.date))}${td(escH(x.ref))}${td(escH(x.desc), false, 'font-style:italic;width:38%')}${td(x.dr ? fmtR(x.dr) : '', true)}${td(x.cr ? fmtR(x.cr) : '', true)}</tr>`;
    });
    if (!st.rows.length && pi === 0)
      h += `<tr><td colspan="5" style="padding:14px 8px;font-size:12px;color:#777;font-style:italic">No transactions in this period.</td></tr>`;
    h += `</tbody></table>`;
    if (last) {
      const a = st.buckets, b = [a[4], a[3], a[2], a[1], a[0]];
      const cell = (lab: string, v: string) =>
        `<td style="text-align:center;padding:8px 4px;border-right:1px solid ${LN};width:13%"><div style="font-size:12px;font-weight:700;margin-bottom:8px">${lab}</div><div style="font-size:12px;color:#555">${v}</div></td>`;
      h += `<div style="height:${Math.max(30, 330 - rows.length * 34)}px"></div>` +
        `<table style="width:100%;border-collapse:collapse;border-top:1px solid ${LN};border-bottom:1px solid ${LN}"><tr>` +
        ['120+ Days', '90 Days', '60 Days', '30 Days', 'Current'].map((l, i) => cell(l, fmtR(b[i]))).join('') +
        `<td style="padding:8px 8px 8px 16px;font-size:12px"><table style="width:100%;border-collapse:collapse">` +
        `<tr><td style="font-weight:700;padding-bottom:8px">Amount Due</td><td style="text-align:right;color:#555;padding-bottom:8px">${fmtR(st.closing)}</td></tr>` +
        `<tr><td style="font-weight:700">Amount Paid</td><td style="text-align:right;color:#555">${fmtR(st.cr)}</td></tr></table></td></tr></table>` +
        `<div style="margin-top:14px;font-size:11px;color:${G};line-height:1.6">Payment details: ${escH(st.company.bank)} · Reference: ${escH(st.code)} · E&amp;OE</div>`;
    }
    return h + '</div>';
  });
  let html = pages.join('');
  if (msg) html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.5">' + escH(msg).replace(/\n/g, '<br>') + '</div><br>' + html;
  return html;
}

export function statementText(st: Stm): string {
  const L = [st.company.name, 'STATEMENT — ' + st.name + ' (' + st.code + ')', 'Period: ' + st.from + ' to ' + st.to, '', 'Opening balance: ' + fmtR(st.opening)];
  st.rows.forEach((x) =>
    L.push(x.date + '  ' + x.ref + '  ' + x.desc + '  ' + (x.dr ? 'Dr ' + fmtR(x.dr) : 'Cr ' + fmtR(x.cr)) + '  Balance ' + fmtR(x.bal)));
  L.push('Closing balance: ' + fmtR(st.closing), '', 'Payment details: ' + st.company.bank + ' · Reference: ' + st.code);
  return L.join('\n');
}

// renderTpl (2959) + stmtVars (3074) with the company subject/body templates
export const renderTpl = (t: string, v: Record<string, string>) => String(t).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
export const stmtVars = (st: Stm) => ({
  customer: st.name, code: st.code, balance: fmtR(st.closing), company: st.company.name,
  date: st.to ? new Date(st.to + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '',
  overdue_line: st.overdue > 0 ? '\nOverdue amount: ' + fmtR(st.overdue) + ' — please settle immediately.' : '',
});
