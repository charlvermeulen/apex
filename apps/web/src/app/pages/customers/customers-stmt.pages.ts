// Customer Statements + Statement Run + Email Outbox
// (legacy rstmt/stmt tabs; buildStatement 3027, statementHtml 3038, runStatements 2196, outbox 3109-3149)
import { Component, inject, signal } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';
import { ApiService, ApiError, ToastService } from '../../core/api';
import { AuthStore } from '../../core/auth.store';
import { Exporter } from '../../core/export';
import { fmtR, fmtD, fmtDMY, todayIso } from '../../core/fmt';
import { statementHtml, statementText, renderTpl, stmtVars, type Stm } from '../../core/statement-doc';

const dateAddMonthsIso = (iso: string, n: number): string => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const dt = new Date(y, m - 1 + n, 1);
  const last = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate();
  const p = (x: number) => String(x).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(Math.min(d, last))}`;
};

export const outboxStatusChip = (s: string) =>
  s === 'Failed' ? 'c-dn' : s === 'Sent' ? 'c-ok' : s === 'Simulated' ? 'c-wn' : 'c-bl'; // 3147

type EmailCfg = { mode: string; subject_tpl?: string; body_tpl?: string };

@Component({
  selector: 'app-cust-stmts',
  imports: [FormsModule],
  template: `
  <div class="card" style="margin-bottom:16px"><div class="card-title">Customer Statements
    @if (emailCfg(); as e) { <span class="chip" [class.c-ok]="e.mode==='relay'" [class.c-wn]="e.mode==='simulate'" [class.c-bl]="e.mode==='mailto'">Delivery: {{modeLabel(e.mode)}}</span> }</div>
    <div class="fr3">
      <div class="fg"><label>Customer *</label><select [(ngModel)]="cust" (ngModelChange)="load()">@for (c of custs(); track c.code) { <option [value]="c.code">{{c.name}}</option> }</select></div>
      <div class="fg"><label>Period From</label><input type="date" [(ngModel)]="from" (ngModelChange)="load()"></div>
      <div class="fg"><label>Statement Date *</label><input type="date" [(ngModel)]="to" (ngModelChange)="load()"></div></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      @if (canSend()) { <button class="btn btn-p btn-sm" (click)="openSend()"><i class="ti ti-mail"></i> Email statement</button>
        <button class="btn btn-s btn-sm" (click)="sendBulk()"><i class="ti ti-mails"></i> Email all with balances</button> }
      <button class="btn btn-s btn-sm" (click)="print()"><i class="ti ti-file-type-pdf"></i> PDF (Print / Save as PDF)</button>
      <button class="btn btn-s btn-sm" (click)="exportXlsx()"><i class="ti ti-file-spreadsheet"></i> Excel</button>
      <button class="btn btn-s btn-sm" (click)="download()"><i class="ti ti-download"></i> HTML</button>
    </div>
  </div>
  @if (bad()) { <div class="card" style="color:var(--dn)">{{bad()}}</div> }
  @else if (st(); as s) { <div [innerHTML]="paper()"></div> }
  @if (bulkRes().length) {
    <div class="card" style="margin-bottom:16px"><div class="card-title">Bulk send results</div>
      <table><thead><tr><th>Customer</th><th class="tr">Balance</th><th>Result</th></tr></thead><tbody>
        @for (r of bulkRes(); track r.name) { <tr><td>{{r.name}}</td><td class="tr">{{fmtR(r.bal)}}</td><td>{{r.res}}</td></tr> }
      </tbody></table></div>
  }
  @if (sendOpen()) {
    <div class="modal-bg" style="display:block" (click)="closeSend($event)">
      <div class="modal" style="width:640px" (click)="$event.stopPropagation()">
        <div class="modal-hdr"><div class="modal-ttl">Email Statement</div><button class="modal-close" (click)="closeSend()">âœ•</button></div>
        <div class="fg"><label>To *</label><input [(ngModel)]="ssTo" placeholder="accounts@customer.co.za"></div>
        <div class="fg"><label>CC</label><input [(ngModel)]="ssCc" placeholder="Optional â€” comma-separated"></div>
        <div class="fg"><label>Message (the statement is added underneath)</label><textarea [(ngModel)]="ssMsg" rows="7"></textarea></div>
        @if (ssErr()) { <div class="form-err" style="display:block">{{ssErr()}}</div> }
        <div class="btn-grp"><button class="btn btn-p" (click)="doSend()" [disabled]="sending()"><i class="ti ti-send"></i> {{sending() ? 'Sendingâ€¦' : 'Send'}}</button><button class="btn btn-s" (click)="closeSend()">Cancel</button></div>
      </div></div>
  }
  <div class="card"><div class="card-title">Email Outbox <button class="btn btn-s btn-sm" (click)="clearOutbox()"><i class="ti ti-trash"></i> Clear</button></div>
    <table><thead><tr><th style="width:150px">Time</th><th>Customer</th><th>To</th><th>Status</th><th>Detail</th></tr></thead><tbody>
      @if (outbox().length) { @for (o of outbox(); track o.id) {
        <tr><td>{{fmtT(o.t)}}</td><td>{{o.customer}}</td><td>{{o.to}}</td>
          <td><span class="chip" [class]="outChip(o.status)">{{o.status}}</span></td><td style="font-size:12px;color:var(--tx2)">{{o.detail}}</td></tr> } }
      @else { <tr><td colspan="5" style="color:var(--txm)">No emails sent yet.</td></tr> }
    </tbody></table></div>
  `,
})
export class StmtsComponent {
  fmtR = fmtR;
  auth = inject(AuthStore);
  api = inject(ApiService);
  toast = inject(ToastService);
  exp = inject(Exporter);
  private san = inject(DomSanitizer);

  cust = '';
  from = dateAddMonthsIso(todayIso(), -1);
  to = todayIso();
  private custsS = signal<{ code: string; name: string; email: string; balance: number }[]>([]);
  custs = this.custsS.asReadonly();
  private stS = signal<Stm | null>(null);
  st = this.stS.asReadonly();
  private emailCfgS = signal<EmailCfg | null>(null);
  emailCfg = this.emailCfgS.asReadonly();
  private outboxS = signal<any[]>([]);
  outbox = this.outboxS.asReadonly();
  private bulkS = signal<{ name: string; bal: number; res: string }[]>([]);
  bulkRes = this.bulkS.asReadonly();

  // email modal state (ss-* 1818-1824)
  sendOpen = signal(false);
  ssTo = signal(''); ssCc = signal(''); ssMsg = signal(''); ssErr = signal('');
  sending = signal(false);

  canSend = () => this.auth.canSec()('customers', 'trans');
  bad = () => (this.to < this.from && this.stS() !== null) || (this.to < this.from) ? 'The statement date must be on or after the period start.' : '';

  ngOnInit() { void this.init(); }

  async init() {
    try {
      this.custsS.set(await this.api.get<any[]>('/customers'));
    } catch { /* deny handled by the guard */ }
    this.emailCfgS.set(await this.api.get<EmailCfg>('/settings/email').catch(() => null));
    this.loadOutbox();
    if (this.custs().length && !this.cust) { this.cust = this.custs()[0].code; }
    void this.load();
  }

  loadOutbox() { void this.api.get<any[]>('/outbox').then((r) => this.outboxS.set(r)).catch(() => {}); }

  paper = () => this.san.bypassSecurityTrustHtml(this.st() ? statementHtml(this.st()!) : '');

  async load() {
    if (!this.cust) { this.stS.set(null); return; }
    if (this.to < this.from) { this.stS.set(null); return; } // legacy 3085 guard
    try {
      this.stS.set(await this.api.get<Stm>(`/statement/${this.cust}?from=${this.from}&to=${this.to}`));
    } catch { this.stS.set(null); }
  }

  mailTpl = () => this.emailCfg() ?? { mode: 'simulate', subject_tpl: '', body_tpl: '' };

  // curStatement 3077 â€” st() already IS the current statement
  noCust = () => { if (!this.cust) { this.toast.show('Add a customer first (Customers â†’ Maintenance â†’ Add Customer).'); return true; } return false; };

  fullDoc(st: Stm) {
    return '<!doctype html><html><head><meta charset="utf-8"><title>Statement ' + st.code + '</title><style>body{margin:20px;background:#fff}@media print{body{margin:0}div{border:none!important;margin:0!important}}</style></head><body>' + statementHtml(st) + '</body></html>';
  }
  print() {
    if (this.noCust()) return;
    const w = window.open('', '_blank');
    if (!w) { alert('The pop-up was blocked. Allow pop-ups for this page, or use Download.'); return; }
    w.document.write(this.fullDoc(this.st()!)); w.document.close();
    w.focus(); setTimeout(() => w.print(), 300);
  }
  download() {
    if (this.noCust()) return;
    const st = this.st()!, a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([this.fullDoc(st)], { type: 'text/html;charset=utf-8' }));
    a.download = 'Statement_' + st.code + '_' + st.to + '.html';
    document.body.appendChild(a); a.click(); a.remove();
  }
  exportXlsx() {
    if (this.noCust()) return;
    const st = this.st()!;
    const ok = this.exp.download({
      title: 'Statement â€” ' + st.name, sub: 'Account ' + st.code + ' Â· ' + fmtD(st.from, true) + ' to ' + fmtD(st.to, true),
      sections: [{
        cols: [{ h: 'Date', t: 'd' }, { h: 'Reference' }, { h: 'Description' }, { h: 'Debit', t: 'm' }, { h: 'Credit', t: 'm' }, { h: 'Balance', t: 'm' }],
        rows: [[st.from, '', 'Brought forward', st.opening > 0 ? st.opening : '', st.opening < 0 ? -st.opening : '', st.opening]]
          .concat(st.rows.map((x) => [x.date, x.ref, x.desc, x.dr || '', x.cr || '', x.bal])),
        totals: ['', '', 'Closing balance', st.dr, st.cr, st.closing],
      }],
    }, 'xlsx');
    if (!ok) this.toast.show('Nothing to export.');
  }

  // openSendStatement 3103 â†’ modal; doSendStatement 3110
  openSend() {
    if (this.noCust()) return;
    if (!this.canSend()) return;
    if (!this.st()) return;
    const st = this.st()!;
    this.ssTo.set(st.email || ''); this.ssCc.set(''); this.ssMsg.set(this.mailTpl().body_tpl ?? '');
    this.ssErr.set(''); this.sendOpen.set(true);
  }
  async doSend() {
    const st = this.st(); if (!st) return;
    const to = this.ssTo().split(/[;,]/).map((x) => x.trim()).filter(Boolean);
    if (!to.length) { this.ssErr.set('Enter the recipient email address.'); return; }
    this.sending.set(true);
    const v = stmtVars(st), body = this.ssMsg();
    try {
      const r = await this.api.post<{ status: string; detail: string; mailto?: string }>('/statement/send', {
        customer: st.name, to, cc: this.ssCc().split(/[;,]/).map((x) => x.trim()).filter(Boolean),
        subject: renderTpl(this.mailTpl().subject_tpl ?? '', v), html: statementHtml(st, body), text: body + '\n\n' + statementText(st),
      });
      if (r.mailto) window.open(r.mailto, '_self');
      this.sendOpen.set(false); this.loadOutbox();
      this.toast.show(r.status === 'Sent' ? 'Statement sent to ' + to.join(', ') + '.'
        : r.status === 'Simulated' ? 'Simulated send â€” nothing was delivered (demo mode).' : r.status);
    } catch (e) {
      this.ssErr.set(e instanceof ApiError ? e.message : 'Something went wrong on the server.');
    } finally { this.sending.set(false); }
  }
  closeSend(e?: MouseEvent) { if (!e || (e.target as HTMLElement).classList.contains('modal-bg')) this.sendOpen.set(false); }

  // sendAllStatements 3127 â€” loop with-balance customers through the single-statement send
  async sendBulk() {
    if (!this.canSend()) return;
    const list = (await Promise.all(this.custs().map((c) => this.api.get<Stm>(`/statement/${c.code}?from=${this.from}&to=${this.to}`))))
      .filter((st) => st.closing > 0);
    if (!list.length) { this.toast.show('No customers with an outstanding balance.'); return; }
    const demo = this.emailCfg()?.mode === 'simulate' ? '\n\nDemo mode: nothing will actually be delivered.' : '';
    if (!confirm('Email statements to ' + list.length + ' customer(s)?' + demo)) return;
    const res: { name: string; bal: number; res: string }[] = [];
    for (const st of list) {
      let status = 'Failed', out = '';
      try {
        const v = stmtVars(st), body = renderTpl(this.mailTpl().body_tpl ?? '', v);
        const r = await this.api.post<{ status: string; detail: string; mailto?: string }>('/statement/send', {
          customer: st.name, to: [st.email], cc: [],
          subject: renderTpl(this.mailTpl().subject_tpl ?? '', v), html: statementHtml(st, body), text: body + '\n\n' + statementText(st),
        });
        status = r.status; out = r.detail;
        if (r.mailto) window.open(r.mailto, '_self');
      } catch (e) { out = e instanceof ApiError ? e.message : 'Send failed.'; }
      res.push({ name: st.name, bal: st.closing, res: status === 'Open Mailto' ? 'Opened in email app' : status + (out ? ' â€” ' + out : '') });
    }
    this.bulkS.set(res);
    this.loadOutbox();
    const sent = res.filter((r) => r.res === 'Sent').length;
    const sim = res.filter((r) => r.res === 'Simulated' || r.res === 'Opened in email app').length;
    this.toast.show(sent ? `Emailed ${sent} statement(s).` : sim ? `Simulated ${sim} statement(s) â€” nothing delivered (demo mode).` : 'Statements failed to send.');
  }

  async clearOutbox() {
    if (!confirm('Clear the email outbox history?')) return;
    await this.api.del('/outbox');
    this.loadOutbox();
  }

  modeLabel = (m: string) => ({ simulate: 'Demo mode â€” emails are simulated', mailto: 'Email app (mailto)', relay: 'Mail relay' })[m] ?? m;
  outChip = outboxStatusChip;
  fmtT = (s: string) => new Date(s).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  fmtD = fmtD; fmtDMY = fmtDMY;
}

// ── Statement Run (legacy cust-stmt tab 631-646, runStatements 2196) ──
interface RunRow { code: string; name: string; email: string; balance: number; overdue: number; chk: boolean }
interface RunResult { code: string; name: string; balance: number; gen: boolean; status: string }

@Component({
  selector: 'app-cust-run',
  imports: [FormsModule],
  template: `
  <div class="notice"><i class="ti ti-info-circle"></i> A statement run generates account statements for many customers in one pass. Select the customers, choose the delivery method and run. Each run is logged below.</div>
  <div class="card" style="margin-bottom:16px"><div class="card-title">Statement Run</div>
    <div class="fr3"><div class="fg"><label>Run Ref</label><input value="Auto (SR-…)" disabled></div>
      <div class="fg"><label>Period From</label><input type="date" [(ngModel)]="from"></div>
      <div class="fg"><label>Statement Date *</label><input type="date" [(ngModel)]="to"></div></div>
    <div class="fr3">
      <div class="fg"><label>Statement Type</label><select><option>Open Item (outstanding only)</option><option>Brought Forward (all activity)</option></select></div>
      <div class="fg"><label>Delivery</label><select [(ngModel)]="delivery"><option value="email">Email to customers</option><option value="print">Print</option><option value="both">Email and print</option></select></div>
      <div class="fg"><label>Options</label><label style="display:flex;gap:8px;align-items:center;font-weight:400;padding-top:8px"><input type="checkbox" [(ngModel)]="nil" style="width:auto"> Include nil-balance customers</label></div></div>
    <div class="fg" style="margin-bottom:14px"><label>Message on statement (optional)</label><input [(ngModel)]="msg" placeholder="e.g. Please settle overdue amounts by 15 April"></div>
    <div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap">
      <button class="btn btn-s btn-sm" (click)="select('all')">Select all</button>
      <button class="btn btn-s btn-sm" (click)="select('bal')">With balances</button>
      <button class="btn btn-s btn-sm" (click)="select('over')">Overdue only</button>
      <button class="btn btn-s btn-sm" (click)="select('none')">Clear</button></div>
    <table><thead><tr><th style="width:36px"></th><th>Customer</th><th>Email</th><th class="tr">Balance</th><th class="tr">Overdue</th></tr></thead><tbody>
      @for (r of rows(); track r.code) {
        <tr><td><input type="checkbox" [(ngModel)]="r.chk" style="width:auto"></td>
          <td><strong>{{r.name}}</strong><div style="font-size:11px;color:var(--txm)">{{r.code}}</div></td>
          <td>{{r.email}}</td><td class="tr">{{fmtR(r.balance)}}</td>
          <td class="tr" style="color:var(--dn)">{{r.overdue ? fmtR(r.overdue) : '—'}}</td></tr>
      } @empty { <tr><td colspan="5" style="color:var(--txm)">No customers yet.</td></tr> }
    </tbody></table>
    <div class="btn-grp"><button class="btn btn-p" (click)="run()" [disabled]="running()"><i class="ti ti-player-play"></i> {{running() ? 'Running…' : 'Run Statements'}}</button></div>
  </div>
  @if (lastRun(); as r) {
    <div class="card" style="margin-bottom:16px"><div class="card-title">Run {{r.ref}} complete <span class="chip c-ok">{{r.gen}} statement{{r.gen === 1 ? '' : 's'}} generated</span></div>
      <table><thead><tr><th>Customer</th><th class="tr">Balance</th><th>Result</th></tr></thead><tbody>
        @for (x of r.results; track x.code) { <tr><td>{{x.name}}</td><td class="tr">{{fmtR(x.balance)}}</td><td>{{x.status}}</td></tr> }
      </tbody></table></div>
  }
  <div class="card"><div class="card-title">Previous Statement Runs</div>
    <table><thead><tr><th>Run Ref</th><th>Statement Date</th><th class="tr">Statements</th><th class="tr">Total Outstanding</th><th>Delivery</th></tr></thead><tbody>
      @if (runs().length) { @for (r of runs(); track r.ref) {
        <tr><td>{{r.ref}}</td><td>{{fmtD(r.to, true)}}</td><td class="tr">{{r.gen}}</td><td class="tr">{{fmtR(r.tot)}}</td><td>{{r.delivery === 'email' ? 'Email' : r.delivery === 'print' ? 'Print' : 'Email & print'}}</td></tr> } }
      @else { <tr><td colspan="5" style="color:var(--txm)">No statement runs yet.</td></tr> }
    </tbody></table></div>
  `,
})
export class CustRunComponent {
  fmtR = fmtR; fmtD = fmtD;
  api = inject(ApiService);
  auth = inject(AuthStore);
  toast = inject(ToastService);

  from = dateAddMonthsIso(todayIso(), -1);
  to = todayIso();
  delivery: 'email' | 'print' | 'both' = 'email';
  nil = false;
  msg = '';
  running = signal(false);
  private rowsS = signal<RunRow[]>([]);
  rows = this.rowsS.asReadonly();
  private runsS = signal<{ ref: string; to: string; gen: number; tot: number; delivery: string }[]>([]);
  runs = this.runsS.asReadonly();
  private lastS = signal<{ ref: string; gen: number; results: RunResult[] } | null>(null);
  lastRun = this.lastS.asReadonly();
  private mailTpl: EmailCfg | null = null;

  ngOnInit() { void this.init(); }

  async init() {
    this.mailTpl = await this.api.get<EmailCfg>('/settings/email').catch(() => null) as EmailCfg | null;
    const custs = await this.api.get<any[]>('/customers').catch(() => [] as any[]);
    const age = await this.api.get<any>('/age/cust').catch(() => null); // overdue per customer (buckets 1-4)
    const byCode = new Map<string, any>((age?.rows ?? []).map((r: any) => [r.code, r]));
    this.rowsS.set(custs.map((c) => ({
      code: c.code, name: c.name, email: c.email, balance: c.balance,
      overdue: (byCode.get(c.code)?.buckets ?? []).slice(1).reduce((t: number, x: number) => t + x, 0),
      chk: false,
    })));
    void this.loadRuns();
  }

  async loadRuns() {
    try { this.runsS.set((await this.api.get<any[]>('/statement-runs')).map((r) => ({
      ref: r.ref, to: r.to, gen: r.results.filter((x2: RunResult) => x2.gen).length,
      tot: r.results.reduce((t: number, x: RunResult) => t + x.balance, 0), delivery: r.delivery,
    }))); } catch { /* denied */ }
  }

  // selectCust 2181
  select(m: 'all' | 'bal' | 'over' | 'none') {
    this.rowsS().forEach((r) => { r.chk = m === 'all' || (m === 'bal' && r.balance > 0) || (m === 'over' && r.overdue > 0); });
  }

  // runStatements 2196 — email delivery actually sends through /statement/send
  async run() {
    if (!this.to) { this.toast.show('Choose a statement date.'); return; }
    const sel = this.rowsS().filter((r) => r.chk);
    if (!sel.length) { this.toast.show('Select at least one customer.'); return; }
    this.running.set(true);
    const results: RunResult[] = [];
    for (const r of sel) {
      const b = r.balance;
      if (b === 0 && !this.nil) { results.push({ code: r.code, name: r.name, balance: b, gen: false, status: 'Skipped — nil balance' }); continue; }
      let status = 'Queued for print';
      if (this.delivery !== 'print') {
        try {
          const st = await this.api.get<Stm>(`/statement/${r.code}?from=${this.from}&to=${this.to}`);
          const v = stmtVars(st), body = this.msg || renderTpl(this.mailTpl?.body_tpl ?? '', v);
          const send = await this.api.post<{ status: string; mailto?: string; detail: string }>('/statement/send', {
            customer: r.name, to: [r.email], cc: [],
            subject: renderTpl(this.mailTpl?.subject_tpl ?? '', v) || `Statement of account — ${r.name} — ${this.to}`,
            html: statementHtml(st, body), text: body + '\n\n' + statementText(st),
          });
          if (send.mailto) window.open(send.mailto, '_self');
          status = send.status === 'Open Mailto' ? 'Opened in email app' : send.status === 'Sent' ? 'Emailed to ' + r.email
            : send.status === 'Simulated' ? 'Simulated (demo mode)' : send.status;
        } catch { status = 'Failed'; }
        if (this.delivery === 'both') status += ' · queued for print';
      }
      results.push({ code: r.code, name: r.name, balance: b, gen: true, status });
    }
    const gen = results.filter((x2) => x2.gen).length;
    try {
      const saved = await this.api.post<{ ref: string }>('/statement-run', {
        from: this.from, to: this.to, delivery: this.delivery, nil: this.nil, msg: this.msg, results,
      });
      this.lastS.set({ ref: saved.ref, gen, results });
      this.toast.show(`Run ${saved.ref} complete — ${gen} statement${gen === 1 ? '' : 's'}.`);
    } catch { this.toast.show('The run could not be saved.'); }
    void this.loadRuns();
    this.running.set(false);
  }
}
