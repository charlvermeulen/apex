// Banking module (legacy page-banking 1099–1168) — accounts / reconciliation / transactions.
import { Component, ChangeDetectorRef, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService, ApiError, ToastService } from '../../core/api';
import { fmtR, dayMon, todayIso } from '../../core/fmt';
import { Acct } from '../gl/gl-coa.component';
import { matchAcc, parseDelim, parseNum } from '../gl/gl.pages';

interface BankAcc { id: string; glCode: string; name: string; bankName: string; accNo: string; branch: string; atype: string; active: boolean; glBal: number; stmtBal: number; diff: number; lastReconDate: string | null; lastReconBy: string | null }

@Component({
  selector: 'app-bank-accs', imports: [FormsModule],
  template: `
  <div class="g3" style="margin-bottom:16px">
    @for (a of rd()?.rows ?? []; track a.id) {
      <div class="stat-card"><div class="stat-lbl">{{a.name}}</div>
        <div class="stat-val" [style.color]="a.glBal < 0 ? 'var(--dn)' : 'var(--ok)'">{{fmtR(a.glBal)}}</div>
        <div class="stat-sub">Acc: {{a.accNo}}</div></div>
    }
    <div class="stat-card"><div class="stat-lbl">Total Cash</div>
      <div class="stat-val" style="color:var(--ok)">{{fmtR(rd()?.total ?? 0)}}</div>
      <div class="stat-sub">All accounts combined</div></div>
  </div>
  <div style="display:flex;justify-content:flex-end;margin-bottom:10px">
    <button class="btn btn-p btn-sm" (click)="edit()"><i class="ti ti-plus"></i> Add bank account</button></div>
  @if (showForm()) {
    <div class="card" style="margin-bottom:16px">
      <div class="card-title">{{form.id ? 'Edit Bank Account' : 'New Bank Account'}}</div>
      <div class="fr3">
        <div class="fg"><label>Account Name *</label><input [(ngModel)]="form.name"></div>
        <div class="fg"><label>Bank *</label><input [(ngModel)]="form.bankName"></div>
        <div class="fg"><label>Account Number *</label><input [(ngModel)]="form.accNo"></div></div>
      <div class="fr3">
        <div class="fg"><label>Branch Code</label><input [(ngModel)]="form.branchCode"></div>
        <div class="fg"><label>Type</label><select [(ngModel)]="form.atype"><option>Current</option><option>Savings</option></select></div>
        <div class="fg"><label>GL Account *</label><select [(ngModel)]="form.glCode">
          <option value="">— Select —</option>
          @for (a of bankAccts(); track a.code) { <option [value]="a.code">{{a.code}} — {{a.name}}</option> }</select></div></div>
      <label style="display:flex;gap:6px;align-items:center;font-weight:400;margin-bottom:10px"><input type="checkbox" [(ngModel)]="form.active" style="width:auto"> Active</label>
      <div class="form-err" [style.display]="err() ? 'block' : 'none'">{{err()}}</div>
      <div class="btn-grp"><button class="btn btn-p" (click)="save()">Save bank account</button>
        <button class="btn btn-s" (click)="showForm.set(false)">Cancel</button></div>
    </div>
  }
  <div class="card"><table>
    <thead><tr><th>Account Name</th><th>Bank</th><th>Account Number</th><th>Branch Code</th><th>Type</th>
      <th class="tr">Balance</th><th>Status</th><th style="width:120px">Action</th></tr></thead>
    <tbody>
      @for (a of rd()?.rows ?? []; track a.id) {
        <tr><td><strong>{{a.name}}</strong></td><td>{{a.bankName}}</td><td>{{a.accNo}}</td><td>{{a.branch}}</td><td>{{a.atype}}</td>
          <td class="tr" [style.color]="a.glBal < 0 ? 'var(--dn)' : 'var(--ok)'">{{fmtR(a.glBal)}}</td>
          <td><span class="chip" [class.c-ok]="Math.abs(a.diff) < 0.005" [class.c-wn]="Math.abs(a.diff) >= 0.005">{{Math.abs(a.diff) < 0.005 ? 'Reconciled' : 'Unreconciled'}}</span></td>
          <td><button class="btn btn-s btn-sm" (click)="edit(a)">Edit</button></td></tr>
      } @empty { <tr><td colspan="8" style="text-align:center;color:var(--txm)">No bank accounts yet.</td></tr> }
    </tbody></table></div>`,
})
export class BankAccsComponent {
  fmtR = fmtR; Math = Math;
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  private s = signal<{ rows: BankAcc[]; total: number } | null>(null);
  rd = () => this.s();
  accs = signal<Acct[]>([]);
  showForm = signal(false);
  err = signal('');
  form: { id?: string; name: string; bankName: string; accNo: string; branchCode: string; atype: string; glCode: string; active: boolean } =
    { name: '', bankName: '', accNo: '', branchCode: '', atype: 'Current', glCode: '', active: true };

  bankAccts = () => this.accs().filter((a) => a.type === 'Bank');
  constructor() { void this.reload(); }
  async reload() {
    const [r, a] = await Promise.all([this.api.get<{ rows: BankAcc[]; total: number }>('/banking/accounts'), this.api.get<Acct[]>('/gl/accounts')]);
    this.s.set(r); this.accs.set(a); this.cdr.detectChanges();
  }
  edit(a?: BankAcc) {
    this.form = a
      ? { id: a.id, name: a.name, bankName: a.bankName, accNo: a.accNo, branchCode: a.branch, atype: a.atype, glCode: a.glCode, active: a.active }
      : { name: '', bankName: '', accNo: '', branchCode: '', atype: 'Current', glCode: '', active: true };
    this.showForm.set(true); this.err.set(''); this.cdr.detectChanges();
  }
  async save() {
    this.err.set('');
    try {
      if (this.form.id) await this.api.patch('/banking/accounts/' + this.form.id, this.form);
      else await this.api.post('/banking/accounts', this.form);
      this.toast.show('Bank account saved.');
      this.showForm.set(false); await this.reload();
    } catch (e) { this.err.set((e as ApiError).message); this.cdr.detectChanges(); }
  }
}

interface Recon { id: string; name: string; bankName: string; glCode: string; stmtBal: number; dep: number; chq: number; adjusted: number; book: number; diff: number; lastReconDate: string | null; lastReconBy: string | null; items: { id: string; date: string; descr: string; ref: string; bankAmt: number; glAmt: number | null; diff: number }[] }

@Component({
  selector: 'app-bank-recon', imports: [FormsModule],
  template: `
  <div class="fr" style="margin-bottom:12px">
    <div class="fg" style="min-width:280px"><label>Bank account</label>
      <select [(ngModel)]="selId" (ngModelChange)="load()">
        @for (a of accs(); track a.id) { <option [value]="a.id">{{a.glCode}} — {{a.name}}</option> }</select></div></div>
  @if (r()) {
    <div class="g2">
      <div class="card">
        <div class="card-title">Bank Statement Balance — {{r()!.name}}</div>
        <div style="font-size:26px;font-weight:700;margin:10px 0">{{fmtR(r()!.stmtBal)}}</div>
        <div class="rr"><div class="rr-name">Outstanding Deposits</div><div class="rr-val" style="color:var(--ok)">+ {{fmtR(r()!.dep)}}</div></div>
        <div class="rr"><div class="rr-name">Outstanding Cheques</div><div class="rr-val" style="color:var(--dn)">− {{fmtR(r()!.chq)}}</div></div>
        <div class="rr" style="border:none"><div class="rr-name" style="font-weight:700">Adjusted Balance</div><div class="rr-val">{{fmtR(r()!.adjusted)}}</div></div>
      </div>
      <div class="card">
        <div class="card-title">Book Balance (GL {{r()!.glCode}})</div>
        <div style="font-size:26px;font-weight:700;margin:10px 0">{{fmtR(r()!.book)}}</div>
        <div class="pb"><div class="pb-f" [style.width]="r()!.book ? '' : '0'" [style.background]="Math.abs(r()!.diff) < 0.005 ? 'var(--ok)' : 'var(--wn)'"></div></div>
        @if (Math.abs(r()!.diff) < 0.005) {
          <div style="font-size:12px;color:var(--ok);margin-top:8px"><i class="ti ti-circle-check"></i> Fully Reconciled — Difference: R 0.00</div>
        } @else {
          <div style="font-size:12px;color:var(--wn);margin-top:8px"><i class="ti ti-alert-triangle"></i> Out of balance by {{fmtR(Math.abs(r()!.diff))}}</div>
        }
        @if (r()!.lastReconDate) { <div style="margin-top:12px;font-size:12px;color:var(--tx2)">Last reconciled: {{dayMon(r()!.lastReconDate!)}} · By: {{r()!.lastReconBy}}</div> }
      </div>
    </div>
    <div class="card">
      <div class="card-title">Unreconciled Items</div>
      <table>
        <thead><tr><th>Date</th><th>Description</th><th class="tr">Bank Amt</th><th class="tr">GL Amt</th><th class="tr">Diff</th><th>Action</th></tr></thead>
        <tbody>
          @for (it of r()!.items; track it.id) {
            <tr><td>{{dayMon(it.date)}}</td><td>{{it.descr}}</td>
              <td class="tr" [style.color]="it.bankAmt > 0 ? 'var(--ok)' : 'var(--dn)'">{{it.bankAmt > 0 ? fmtR(it.bankAmt) : '−R ' + fmtR(Math.abs(it.bankAmt)).slice(2)}}</td>
              <td class="tr">—</td><td class="tr" style="color:var(--wn)">{{fmtR(it.diff)}}</td>
              <td><button class="btn btn-s btn-sm" (click)="match(it)">Match</button></td></tr>
          } @empty { <tr><td colspan="6" style="text-align:center;color:var(--txm)">Everything matches — no unreconciled items.</td></tr> }
        </tbody></table>
    </div>
  }`,
})
export class BankReconComponent {
  fmtR = fmtR; dayMon = dayMon; Math = Math;
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  accs = signal<BankAcc[]>([]);
  private rs = signal<Recon | null>(null);
  r = () => this.rs();
  err = signal('');
  selId = '';

  constructor() { void this.init(); }
  async init() {
    const res = await this.api.get<{ rows: BankAcc[] }>('/banking/accounts');
    this.accs.set(res.rows); this.selId = res.rows[0]?.id ?? ''; this.cdr.detectChanges();
    await this.load();
  }
  async load() {
    if (!this.selId) { this.rs.set(null); this.cdr.detectChanges(); return; }
    this.rs.set(await this.api.get('/banking/recon?id=' + this.selId)); this.cdr.detectChanges();
  }
  async match(it: Recon['items'][number]) {
    this.err.set('');
    try {
      const r = await this.api.post<{ ref: string }>('/banking/txns/' + it.id + '/match', {});
      this.toast.show('Matched to cashbook entry ' + r.ref + '.');
      await this.load();
    } catch (e) { this.err.set((e as ApiError).message); this.cdr.detectChanges(); }
  }
}

interface Txn { id: string; date: string; descr: string; ref: string; dr: number; cr: number; balance: number | null; matched: boolean; matchedRef: string | null }

@Component({
  selector: 'app-bank-txn', imports: [FormsModule],
  template: `
  <div class="card">
    <div class="sec-hdr">
      <div class="fg" style="min-width:280px"><label>Bank account</label>
        <select [(ngModel)]="selId" (ngModelChange)="reload()">
          @for (a of accs(); track a.id) { <option [value]="a.id">{{a.glCode}} — {{a.name}}</option> }</select></div>
      <button class="btn btn-p btn-sm" (click)="imp()"><i class="ti ti-file-import"></i> Import Statement</button></div>
    <table><thead><tr><th>Date</th><th>Description</th><th>Type</th><th class="tr">Debit</th><th class="tr">Credit</th><th class="tr">Balance</th><th>Status</th></tr></thead>
    <tbody>
      @for (t of rows(); track t.id) {
        <tr><td>{{dayMon(t.date)}}</td><td>{{t.descr}}</td>
          <td><span class="chip" [class.c-bl]="t.cr > 0" [class.c-gr]="t.dr > 0">{{t.cr > 0 ? 'Receipt' : 'Payment'}}</span></td>
          <td class="tr" [style.color]="t.dr ? 'var(--dn)' : ''">{{t.dr ? fmtR(t.dr) : ''}}</td>
          <td class="tr" [style.color]="t.cr ? 'var(--ok)' : ''">{{t.cr ? fmtR(t.cr) : ''}}</td>
          <td class="tr">{{t.balance != null ? fmtR(t.balance) : '—'}}</td>
          <td><span class="chip" [class.c-ok]="t.matched" [class.c-wn]="!t.matched">{{t.matched ? 'Matched' : 'Unmatched'}}</span></td></tr>
      } @empty { <tr><td colspan="7" style="text-align:center;color:var(--txm)">No bank statement lines yet.</td></tr> }
    </tbody></table>
  </div>
  @if (impOpen()) {
    <div class="modal-bg" style="display:block" (click)="impOpen.set(false)">
      <div class="modal" style="width:720px" (click)="$event.stopPropagation()">
        <div class="modal-hdr"><div class="modal-ttl">Import bank statement lines</div><button class="modal-close" (click)="impOpen.set(false)">✕</button></div>
        <div style="font-size:12px;color:var(--tx2);margin-bottom:12px">Columns: Date, Description, Reference, Debit, Credit, Balance. Use a header row; comma, semicolon and tab-separated data all work.</div>
        <div class="fg" style="margin-bottom:12px"><label>Choose a CSV file…</label><input type="file" accept=".csv,text/csv" (change)="file($any($event.target))"></div>
        <div class="fg" style="margin-bottom:12px"><label>…or paste rows copied from Excel / CSV</label>
          <textarea [ngModel]="txt()" (ngModelChange)="txt.set($event); preview()" rows="4" style="font-family:monospace;font-size:12px"></textarea></div>
        @if (prev().length) {
          <div style="font-size:13px;margin-bottom:8px"><strong>{{valid()}}</strong> valid, <strong style="color:var(--dn)">{{prev().length - valid()}}</strong> with errors
            {{prev().length - valid() ? '— rows with errors will be skipped.' : ''}}</div>
          <div style="max-height:220px;overflow:auto;margin-bottom:12px"><table><thead><tr><th style="width:36px">#</th><th>Row</th><th>Status</th></tr></thead><tbody>
            @for (p of prev(); track $index) { <tr><td>{{$index + 1}}</td><td>{{p.raw}}</td>
              <td>@if (p.e.length) { <span class="chip c-dn">{{p.e.join('; ')}}</span> } @else { <span class="chip c-ok">OK</span> }</td></tr> }
          </tbody></table></div>
        } @else { <div style="font-size:12px;color:var(--txm);margin-bottom:12px">Choose a file or paste rows to preview them here.</div> }
        <div class="btn-grp"><button class="btn btn-p" (click)="apply()" [disabled]="!valid()">Import {{valid()}} line{{valid() === 1 ? '' : 's'}}</button>
          <button class="btn btn-s" (click)="impOpen.set(false)">Cancel</button></div>
        <div class="form-err" [style.display]="err() ? 'block' : 'none'">{{err()}}</div>
      </div></div>
  }`,
})
export class BankTxnComponent {
  fmtR = fmtR; dayMon = dayMon;
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  accs = signal<BankAcc[]>([]);
  private rs = signal<Txn[]>([]);
  rows = () => this.rs();
  err = signal('');
  selId = ''; from = ''; to = '';
  impOpen = signal(false);
  txt = signal('');
  private prevS = signal<{ raw: string; e: string[]; row?: any }[]>([]);
  prev = this.prevS.asReadonly();
  valid = () => this.prevS().filter((p) => !p.e.length).length;

  constructor() { void this.init(); }
  async init() {
    const res = await this.api.get<{ rows: BankAcc[] }>('/banking/accounts');
    this.accs.set(res.rows); this.selId = res.rows[0]?.id ?? ''; this.cdr.detectChanges();
    await this.reload();
  }
  async reload() {
    if (!this.selId) { this.rs.set([]); this.cdr.detectChanges(); return; }
    this.rs.set(await this.api.get('/banking/txns?bank=' + this.selId)); this.cdr.detectChanges();
  }
  imp() { this.txt.set(''); this.prevS.set([]); this.err.set(''); this.impOpen.set(true); this.cdr.detectChanges(); }
  file(inp: HTMLInputElement) {
    const f = inp.files?.[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => { this.txt.set(String(r.result).replace(/^﻿/, '')); this.preview(); };
    r.readAsText(f);
  }
  preview() {
    if (!this.txt().trim()) { this.prevS.set([]); return; }
    let rows = parseDelim(this.txt());
    if (rows.length && rows[0][0].toLowerCase().startsWith('date')) rows = rows.slice(1);
    const out: { raw: string; e: string[]; row?: any }[] = [];
    rows.slice(0, 500).forEach((r) => {
      const e: string[] = [];
      const date = /^\d{4}-\d{2}-\d{2}$/.test((r[0] || '').trim()) ? (r[0] || '').trim() : '';
      if (!date) e.push('Invalid date "' + (r[0] || '') + '"');
      const descr = (r[1] || '').trim(); if (!descr) e.push('Description required');
      const dr = parseNum(r[3]), cr = parseNum(r[4]);
      if (isNaN(dr) || isNaN(cr) || dr < 0 || cr < 0) e.push('Debit/credit must be positive numbers');
      else if ((dr > 0) === (cr > 0)) e.push('Enter either a debit or a credit');
      const bal = (r[5] ?? '').trim() === '' ? null : parseNum(r[5]);
      if (bal !== null && isNaN(bal)) e.push('Balance must be a number');
      const row = { date, descr, ref: (r[2] || '').trim(), dr: dr > 0 ? dr : 0, cr: cr > 0 ? cr : 0, balance: bal };
      out.push({ raw: r.join(' | '), e, row: e.length ? undefined : row });
    });
    this.prevS.set(out); this.cdr.detectChanges();
  }
  async apply() {
    const rows = this.prevS().filter((p) => !p.e.length).map((p) => p.row);
    if (!rows.length) return;
    this.err.set('');
    try {
      await this.api.post('/banking/txns', { bank: this.selId, rows });
      this.toast.show('Imported ' + rows.length + ' statement line' + (rows.length === 1 ? '' : 's') + '.');
      this.impOpen.set(false); await this.reload();
    } catch (e) { this.err.set((e as ApiError).message); this.cdr.detectChanges(); }
  }
}
