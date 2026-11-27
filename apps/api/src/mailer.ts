import { q } from './db.js';
import { decrypt } from './crypto.js';
import { logEv } from './middleware.js';
import { r2 } from './posting.js';

// Server-side sendEmail (legacy 2960-2982). mailto mode cannot be driven from the server —
// the response carries a mailto: URL for the client to open (outbox row still logged).

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const splitAddr = (v: string) => String(v || '').split(/[;,]/).map((x) => x.trim()).filter(Boolean);

export interface EmailMsg {
  to: string[];
  cc?: string[];
  subject: string;
  html?: string;
  text: string;
}

export type SendResult = { status: string; detail: string; mailto?: string };

export const loadSettings = async (companyId: string) => {
  const r = await q('select * from email_settings where company_id = $1', [companyId]);
  return r.rows[0];
};

// buildPayload (2960)
const buildPayload = (c: any, msg: EmailMsg, action: string) => {
  const pass = c.smtp_pass_enc ? decrypt(c.smtp_pass_enc) : '';
  return {
    action: action || 'send',
    smtp: { host: c.host, port: Number(c.port), security: c.security ?? 'starttls', user: c.smtp_user || '', pass },
    from: { name: c.from_name || '', address: c.from_email || '' },
    replyTo: c.reply_to || undefined,
    bcc: c.bcc ? splitAddr(c.bcc) : undefined,
    to: msg.to, cc: msg.cc && msg.cc.length ? msg.cc : undefined,
    subject: msg.subject, html: msg.html, text: msg.text,
  };
};

const relayCall = async (c: any, action: 'send' | 'verify', msg?: EmailMsg): Promise<SendResult> => {
  try {
    const ctl = new AbortController();
    const tm = setTimeout(() => ctl.abort(), 20000);
    const res = await fetch(String(c.relay_url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + c.relay_token },
      body: JSON.stringify(buildPayload(c, msg ?? { to: [], subject: '', text: '' }, action)),
      signal: ctl.signal,
    });
    clearTimeout(tm);
    let j: { ok?: boolean; error?: string; messageId?: string } = {};
    try { j = await res.json(); } catch { /* empty body on failure */ }
    if (res.ok && j.ok)
      return { status: action === 'verify' ? 'Verified' : 'Sent', detail: action === 'verify' ? `Connected to ${c.host}:${c.port}` : 'Accepted by ' + c.host + (j.messageId ? ' · ' + j.messageId : '') };
    return { status: 'Failed', detail: j.error || 'Relay returned HTTP ' + res.status };
  } catch (e: unknown) {
    const err = e as { name?: string; message?: string };
    return { status: 'Failed', detail: err.name === 'AbortError' ? 'The relay did not respond within 20 seconds.' : `Could not reach the relay (${err.message || 'network error'}). Check the URL, that it is running, and that CORS is allowed.` };
  }
};

// sendEmail (2974): mode dispatch. Outbox logging is the caller's job (statement send / bulk / run).
export const sendEmail = async (companyId: string, msg: EmailMsg): Promise<SendResult> => {
  const c = await loadSettings(companyId);
  const mode = c?.mode ?? 'simulate';
  if (mode === 'simulate') return { status: 'Simulated', detail: 'Demo mode — nothing was delivered.' };
  if (mode === 'mailto') {
    const url = 'mailto:' + msg.to.join(',') + '?' + (msg.cc && msg.cc.length ? 'cc=' + encodeURIComponent(msg.cc.join(',')) + '&' : '')
      + 'subject=' + encodeURIComponent(msg.subject) + '&body=' + encodeURIComponent(msg.text.slice(0, 1800));
    return { status: 'Open Mailto', mailto: url, detail: 'Review and send it from your email program.' };
  }
  return relayCall(c, 'send', msg);
};

// mailto url → human status (the web opens the URL; the outbox shows what happened)
export const mailtoStatus = (): string => 'Opened in email app';

// send + one outbox row (legacy addOutbox 3109 + the logEv the statement flows do)
export const sendAndLog = async (
  companyId: string, user: { id: string; username: string } | null, customer: string, msg: EmailMsg,
  action = 'Statement emailed',
): Promise<SendResult> => {
  const r = await sendEmail(companyId, msg);
  const status = r.status === 'Open Mailto' ? mailtoStatus() : r.status;
  await q(
    `insert into email_outbox (company_id, username, customer, to_addr, status, detail)
     values ($1,$2,$3,$4,$5,$6)`,
    [companyId, user?.username || '—', customer || '', msg.to.join(', '), status, r.detail],
  );
  // legacy cap: OUTBOX.slice(0,100)
  await q(
    `delete from email_outbox where company_id = $1 and id in (
       select id from email_outbox where company_id = $1 order by at desc, id desc offset 100)`,
    [companyId],
  );
  await logEv(user?.id ?? null, user?.username || '—', action,
    `${customer} → ${msg.to.join(', ')} (${r.status === 'Open Mailto' ? mailtoStatus() : r.status})`, companyId);
  return { status, detail: r.detail, mailto: r.mailto };
};

export const validEmail = (v: string): boolean => EMAIL_RE.test(v);
export const money = (n: number): string => 'R ' + r2(n).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
