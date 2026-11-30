// Rep tabs for customers/suppliers (legacy cust 471–479 / sup 673–680 — batch 9; Sales by Customer
// and Purchases & Input VAT variants live in the reports module where legacy also duplicated them).
import { Component, ChangeDetectorRef, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { ApiService } from '../core/api';
import { fmtR, dayMon, todayIso } from '../core/fmt';
import { Exporter, RepCol, ExportSpec } from '../core/export';

const AGE_NOTE = 'Outstanding balances by age. Payments and credit notes are applied to the oldest documents first, and each remaining document is aged from its date to the “as at” date. Current is 0–30 days.';
type Kind = 'cust' | 'sup';

// paren money like legacy register rows — '(R 8,696)'
const fmtP = (n: number): string => Math.abs(n) < 0.005 ? '—' : (n < 0 ? `(R ${Math.abs(n).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})` : fmtR(n));

@Component({
  selector: 'app-party-rlist', imports: [FormsModule],
  template: `
  <div class="card">
    <div class="card-title"><span>{{title}} <span style="font-size:12px;font-weight:400;color:var(--txm)">As at {{dayMon(rd()?.asAt ?? todayIso())}}</span></span>
      <span style="display:flex;gap:6px">
        <button class="btn btn-s btn-sm" (click)="ex('pdf')"><i class="ti ti-file-type-pdf"></i> PDF</button>
        <button class="btn btn-s btn-sm" (click)="ex('xlsx')"><i class="ti ti-file-spreadsheet"></i> Excel</button></span></div>
    <table><thead><tr><th>Code</th><th>{{whoLabel}}</th><th>VAT No.</th><th>Terms</th>
      @if (kind === 'cust') { <th class="tr">Credit Limit</th> }
      <th class="tr">{{balLabel}}</th>
      @if (kind === 'cust') { <th class="tr">Available</th> }</tr></thead>
    <tbody>
      @for (r of rd()?.rows ?? []; track r.code) {
        <tr><td>{{r.code}}</td><td><strong>{{r.name}}</strong></td><td>{{r.vatNo || '—'}}</td><td>{{r.terms}}</td>
          @if (kind === 'cust') { <td class="tr">{{fmtR(r.limit)}}</td> }
          <td class="tr">{{r.balance ? fmtR(r.balance) : '—'}}</td>
          @if (kind === 'cust') { <td class="tr">{{fmtR(r.available)}}</td> }</tr>
      }
      @empty { <tr><td colspan="7" style="color:var(--txm)">Nothing to report for these filters.</td></tr> }
      @if (rd()?.rows?.length) { <tr class="tg"><td>{{kind === 'sup' ? 'Total (agrees to GL 9000)' : 'Total'}}</td><td></td><td></td><td></td>
        @if (kind === 'cust') { <td class="tr">{{fmtR(rd()?.tot?.limit)}}</td> }
        <td class="tr">{{fmtR(rd()?.tot?.balance)}}</td>
        @if (kind === 'cust') { <td class="tr">{{fmtR(rd()?.tot?.available)}}</td> }</tr> }
    </tbody></table>
  </div>`,
})
export class PartyRlistComponent {
  fmtR = fmtR; dayMon = dayMon; todayIso = todayIso;
  kind: Kind;
  private api = inject(ApiService);
  private exp = inject(Exporter);
  private cdr = inject(ChangeDetectorRef);
  private s = signal<{ asAt: string; rows: any[]; tot: any } | null>(null);
  rd = () => this.s();
  title = ''; whoLabel = ''; balLabel = '';

  constructor() {
    this.kind = (inject(ActivatedRoute).snapshot.data?.['kind'] ?? 'cust') as Kind;
    this.title = this.kind === 'cust' ? 'Customer Listing' : 'Supplier Listing';
    this.whoLabel = this.kind === 'cust' ? 'Customer' : 'Supplier';
    this.balLabel = this.kind === 'cust' ? 'Balance' : 'Balance Owing';
    void this.load();
  }
  async load() {
    this.s.set(await this.api.get('/rlist/' + this.kind)); this.cdr.detectChanges();
  }
  ex(mode: 'pdf' | 'xlsx') {
    const d = this.rd(); if (!d) return;
    const cols: RepCol[] = [{ h: 'Code' }, { h: this.whoLabel }, { h: 'VAT No.' }, { h: 'Terms' },
      ...(this.kind === 'cust' ? [{ h: 'Credit Limit', t: 'm' as const }] : []), { h: this.balLabel, t: 'm' as const },
      ...(this.kind === 'cust' ? [{ h: 'Available', t: 'm' as const }] : [])];
    const rows = d.rows.map((r) => [r.code, r.name, r.vatNo || '—', r.terms,
      ...(this.kind === 'cust' ? [r.limit] : []), r.balance,
      ...(this.kind === 'cust' ? [r.available] : [])]);
    const totals = [null, null, null, null,
      ...(this.kind === 'cust' ? [d.tot.limit] : []), d.tot.balance,
      ...(this.kind === 'cust' ? [d.tot.available] : [])];
    this.exp.download({ title: this.title, sub: 'As at ' + d.asAt, sections: [{ cols, rows, totals }] }, mode === 'xlsx' ? 'xlsx' : 'pdf');
  }
}

@Component({
  selector: 'app-party-rreg', imports: [FormsModule],
  template: `
  <div class="card">
    <div class="card-title"><span>{{title}} <span style="font-size:12px;font-weight:400;color:var(--txm)">{{sub()}}</span></span>
      <span style="display:flex;gap:6px">
        <button class="btn btn-s btn-sm" (click)="ex('pdf')"><i class="ti ti-file-type-pdf"></i> PDF</button>
        <button class="btn btn-s btn-sm" (click)="ex('xlsx')"><i class="ti ti-file-spreadsheet"></i> Excel</button></span></div>
    <div class="fr" style="margin-bottom:10px">
      <div class="fg"><label>From date</label><input type="date" [(ngModel)]="from" (ngModelChange)="load()"></div>
      <div class="fg"><label>To date</label><input type="date" [(ngModel)]="to" (ngModelChange)="load()"></div></div>
    <table><thead><tr><th>Date</th><th>Document</th><th>{{whoLabel}}</th><th>Type</th><th class="tr">Excl. VAT</th>
      <th class="tr">{{vatLabel}}</th><th class="tr">Total</th></tr></thead>
    <tbody>
      @for (r of rd()?.rows ?? []; track r.ref) {
        <tr><td>{{dayMon(r.date)}}</td><td>{{r.ref}}</td><td>{{r.party}}</td>
          <td><span class="chip" [class.c-bl]="r.dtype === 'Invoice'" [class.c-dn]="r.dtype === 'Credit Note'" [class.c-wn]="r.dtype === 'Debit Note'">{{r.dtype}}</span></td>
          <td class="tr">{{fmtP(r.excl)}}</td><td class="tr">{{fmtP(r.vat)}}</td><td class="tr">{{fmtP(r.total)}}</td></tr>
      }
      @empty { <tr><td colspan="7" style="color:var(--txm)">Nothing to report for these filters.</td></tr> }
      @if (rd()?.rows?.length) { <tr class="tg"><td>Net total</td><td></td><td></td><td></td>
        <td class="tr">{{fmtP(rd()?.tot?.excl ?? 0)}}</td><td class="tr">{{fmtP(rd()?.tot?.vat ?? 0)}}</td><td class="tr">{{fmtP(rd()?.tot?.total ?? 0)}}</td></tr> }
    </tbody></table>
  </div>`,
})
export class PartyRregComponent {
  fmtP = fmtP; dayMon = dayMon;
  kind: Kind;
  private api = inject(ApiService);
  private exp = inject(Exporter);
  private cdr = inject(ChangeDetectorRef);
  from = ''; to = '';
  private s = signal<{ from: string; to: string; rows: any[]; tot: any } | null>(null);
  rd = () => this.s();
  title = ''; whoLabel = ''; vatLabel = '';

  constructor() {
    this.kind = (inject(ActivatedRoute).snapshot.data?.['kind'] ?? 'cust') as Kind;
    this.title = this.kind === 'cust' ? 'Sales Invoice & Credit Note Register' : 'Invoice & Debit Note Register';
    this.whoLabel = this.kind === 'cust' ? 'Customer' : 'Supplier';
    this.vatLabel = this.kind === 'cust' ? 'VAT' : 'Input VAT';
    void this.load();
  }
  sub = () => {
    const d = this.rd(); if (!d || (!d.from && !d.to)) return 'All documents';
    return (d.from ? dayMon(d.from) : '…') + ' – ' + (d.to ? dayMon(d.to) : dayMon(todayIso()));
  };
  async load() {
    this.s.set(await this.api.get(`/rreg/${this.kind}?from=${this.from}&to=${this.to}`)); this.cdr.detectChanges();
  }
  ex(mode: 'pdf' | 'xlsx') {
    const d = this.rd(); if (!d) return;
    const spec: ExportSpec = {
      title: this.title, sub: 'Net ' + fmtR(d.tot.total),
      sections: [{ cols: [{ h: 'Date' }, { h: 'Document' }, { h: this.whoLabel }, { h: 'Type' }, { h: 'Excl. VAT', t: 'm' }, { h: this.vatLabel, t: 'm' }, { h: 'Total', t: 'm' }],
        rows: d.rows.map((r) => [r.date, r.ref, r.party, r.dtype, r.excl, r.vat, r.total]),
        totals: [null, null, null, null, d.tot.excl, d.tot.vat, d.tot.total] }],
    };
    this.exp.download(spec, mode === 'xlsx' ? 'xlsx' : 'pdf');
  }
}

@Component({
  selector: 'app-party-rage', imports: [FormsModule],
  template: `
  <div class="card">
    <div class="card-title"><span>{{title}}</span>
      <span style="display:flex;gap:6px">
        <button class="btn btn-s btn-sm" (click)="ex('pdf')"><i class="ti ti-file-type-pdf"></i> PDF</button>
        <button class="btn btn-s btn-sm" (click)="ex('xlsx')"><i class="ti ti-file-spreadsheet"></i> Excel</button>
        <button class="btn btn-s btn-sm" (click)="ex('csv')"><i class="ti ti-file-text"></i> CSV</button></span></div>
    <div style="font-size:12px;color:var(--txm);margin-bottom:10px">{{AGE_NOTE}}</div>
    <div class="fr3" style="margin-bottom:10px">
      <div class="fg"><label>As at</label><input type="date" [(ngModel)]="asAt" (ngModelChange)="load()"></div>
      <div class="fg"><label>{{whoLabel}}</label><select [(ngModel)]="who">
        <option value="">All</option>
        @for (r of rd()?.rows ?? []; track r.code) { <option [value]="r.code">{{r.name}}</option> }</select></div>
      <div class="fg"><label>View</label><select [(ngModel)]="view">
        <option value="sum">Summary — one line per {{kind === 'cust' ? 'customer' : 'supplier'}}</option>
        <option value="det">Detailed — every open document</option></select></div></div>
    <label style="display:flex;gap:6px;align-items:center;font-weight:400;margin-bottom:10px">
      <input type="checkbox" [(ngModel)]="hideZero" style="width:auto"> Hide {{kind === 'cust' ? 'customers' : 'suppliers'}} with a zero balance</label>
    @if (view === 'sum') {
      <table><thead><tr><th>{{whoLabel}}</th>
        @for (l of rd()?.labels ?? []; track $index) { <th class="tr">{{l}}</th> }
        <th class="tr">Total</th></tr></thead>
      <tbody>
        @for (r of shown(); track r.code) {
          <tr><td>{{r.name}}</td>
            @for (b of r.buckets; track $index) { <td class="tr">{{b ? fmtR(b) : '—'}}</td> }
            <td class="tr"><strong>{{r.total ? fmtR(r.total) : 'R 0'}}</strong></td></tr>
        }
        @empty { <tr><td style="color:var(--txm)">Nothing to report for these filters.</td></tr> }
        @if (rd()?.rows?.length) { <tr class="tg"><td>Total</td>
          @for (t of rd()?.tot ?? []; track $index) { <td class="tr">{{fmtR(t)}}</td> }
          <td class="tr">{{fmtR(rd()?.grand ?? 0)}}</td></tr> }
      </tbody></table>
    } @else {
      <table><thead><tr><th>{{whoLabel}}</th><th>Document</th><th>Date</th><th>Description</th><th>Bucket</th><th class="tr">Amount</th></tr></thead>
      <tbody>
        @for (r of det(); track r.code + r.ref) {
          <tr><td>{{r.name}}</td><td>{{r.ref}}</td><td>{{r.date ? dayMon(r.date) : '—'}}</td><td>{{r.desc || '—'}}</td><td>{{r.bucket}}</td><td class="tr">{{fmtR(r.amt)}}</td></tr>
        }
        @empty { <tr><td colspan="6" style="color:var(--txm)">Nothing to report for these filters.</td></tr> }
        @if (det().length) { <tr class="tg"><td>Total</td><td></td><td></td><td></td><td></td><td class="tr">{{fmtR(det().reduce((s, r) => s + r.amt, 0))}}</td></tr> }
      </tbody></table>
    }</div>`,
})
export class PartyRageComponent {
  fmtR = fmtR; dayMon = dayMon; AGE_NOTE = AGE_NOTE;
  kind: Kind;
  private api = inject(ApiService);
  private exp = inject(Exporter);
  private cdr = inject(ChangeDetectorRef);
  asAt = todayIso(); who = ''; view: 'sum' | 'det' = 'sum'; hideZero = true;
  private s = signal<{ rows: any[]; tot: number[]; grand: number; labels: string[] } | null>(null);
  rd = () => this.s();
  title = ''; whoLabel = '';

  constructor() {
    this.kind = (inject(ActivatedRoute).snapshot.data?.['kind'] ?? 'cust') as Kind;
    this.title = this.kind === 'cust' ? 'Customer Age Analysis' : 'Supplier Age Analysis';
    this.whoLabel = this.kind === 'cust' ? 'Customer' : 'Supplier';
    void this.load();
  }
  shown = () => {
    const rows = this.rd()?.rows ?? [];
    return rows.filter((r) => (!this.who || r.code === this.who) && (!this.hideZero || r.total > 0.004));
  };
  det = () => {
    const labels = this.rd()?.labels ?? [];
    const out: { code: string; name: string; ref: string; date: string; desc: string; bucket: string; amt: number }[] = [];
    this.shown().forEach((p) => p.det.forEach((d: any) => out.push({ code: p.code, name: p.name, ref: d.ref, date: d.date, desc: d.desc, bucket: d.ref ? labels[d.b] : 'Unallocated payments / credits', amt: d.amt })));
    return out;
  };
  async load() {
    this.s.set(await this.api.get(`/age/${this.kind}?asAt=${this.asAt}`)); this.cdr.detectChanges();
  }
  ex(mode: 'pdf' | 'xlsx' | 'csv') {
    if (this.view === 'sum') {
      const cols: RepCol[] = [{ h: this.whoLabel }, ...(this.rd()?.labels ?? []).map((l) => ({ h: l, t: 'm' as const })), { h: 'Total', t: 'm' as const }];
      const rows = this.shown().map((r) => [r.name, ...r.buckets, r.total]);
      this.exp.download({ title: this.title, sub: 'As at ' + this.asAt, sections: [{ cols, rows, totals: [null, ...(this.rd()?.tot ?? []), this.rd()?.grand] }] }, mode);
    } else {
      const d = this.det();
      const cols: RepCol[] = [{ h: this.whoLabel }, { h: 'Document' }, { h: 'Date' }, { h: 'Description' }, { h: 'Bucket' }, { h: 'Amount', t: 'm' as const }];
      const rows = d.map((r) => [r.name, r.ref, r.date, r.desc || '—', r.bucket, r.amt]);
      this.exp.download({ title: this.title, sub: 'As at ' + this.asAt, sections: [{ cols, rows, totals: [null, null, null, null, null, rows.reduce((s, r) => s + Number(r[5]), 0)] }] }, mode);
    }
  }
}

@Component({
  selector: 'app-party-rrec', imports: [FormsModule],
  template: `
  <div class="card">
    <div class="card-title"><span>{{title}} <span style="font-size:12px;font-weight:400;color:var(--txm)">As at {{dayMon(todayIso())}}</span></span>
      <span style="display:flex;gap:6px">
        <button class="btn btn-s btn-sm" (click)="ex('pdf')"><i class="ti ti-file-type-pdf"></i> PDF</button>
        <button class="btn btn-s btn-sm" (click)="ex('xlsx')"><i class="ti ti-file-spreadsheet"></i> Excel</button></span></div>
    <table><thead><tr><th>Item</th><th class="tr">Amount</th></tr></thead>
    <tbody>
      <tr><td>{{subLabel}}</td><td class="tr">{{fmtR(rd()?.sub ?? 0)}}</td></tr>
      <tr><td>GL {{rd()?.glCode}} — {{glName}}</td><td class="tr">{{fmtR(rd()?.gl ?? 0)}}</td></tr>
      <tr class="tg"><td>Difference</td><td class="tr">{{fmtR(rd()?.diff ?? 0)}}</td></tr>
    </tbody></table>
    <div style="margin-top:12px">
      @if (Math.abs(rd()?.diff ?? 1) < 0.005) { <span class="chip c-ok">✓ Sub-ledger agrees to control account</span> }
      @else { <span class="chip c-wn">✗ Does not agree — investigate the difference above</span> }</div>
  </div>`,
})
export class PartyRrecComponent {
  fmtR = fmtR; dayMon = dayMon; todayIso = todayIso; Math = Math;
  kind: Kind;
  private api = inject(ApiService);
  private exp = inject(Exporter);
  private cdr = inject(ChangeDetectorRef);
  private s = signal<{ kind: string; glCode: string; sub: number; gl: number; diff: number } | null>(null);
  rd = () => this.s();
  title = ''; subLabel = ''; glName = '';

  constructor() {
    this.kind = (inject(ActivatedRoute).snapshot.data?.['kind'] ?? 'cust') as Kind;
    this.title = this.kind === 'cust' ? 'Debtors Control Reconciliation' : 'Creditors Control Reconciliation';
    this.subLabel = this.kind === 'cust' ? 'Total of customer balances (sub-ledger)' : 'Total of supplier balances (sub-ledger)';
    this.glName = this.kind === 'cust' ? 'Accounts Receivable' : 'Accounts Payable';
    void this.load();
  }
  async load() {
    this.s.set(await this.api.get('/rrec/' + this.kind)); this.cdr.detectChanges();
  }
  ex(mode: 'pdf' | 'xlsx') {
    const d = this.rd(); if (!d) return;
    this.exp.download({
      title: this.title, sub: 'As at ' + todayIso(),
      sections: [{ cols: [{ h: 'Item' }, { h: 'Amount', t: 'm' }],
        rows: [[this.subLabel, d.sub], [`GL ${d.glCode} — ${this.glName}`, d.gl]],
        totals: ['Difference', d.diff] }],
    }, mode === 'xlsx' ? 'xlsx' : 'pdf');
  }
}

// Purchases & Input VAT by supplier (legacy sup-rpur 674)
@Component({
  selector: 'app-party-rpur', imports: [FormsModule],
  template: `
  <div class="card">
    <div class="card-title"><span>Purchases &amp; Input VAT by Supplier <span style="font-size:12px;font-weight:400;color:var(--txm)">All captured periods · s16(3) VAT Act</span></span>
      <span style="display:flex;gap:6px">
        <button class="btn btn-s btn-sm" (click)="ex('pdf')"><i class="ti ti-file-type-pdf"></i> PDF</button>
        <button class="btn btn-s btn-sm" (click)="ex('xlsx')"><i class="ti ti-file-spreadsheet"></i> Excel</button></span></div>
    <table><thead><tr><th>Supplier</th><th>VAT No.</th><th class="tr">Purchases (Excl.)</th><th class="tr">Input VAT</th><th class="tr">Total</th><th>Input VAT Status</th></tr></thead>
    <tbody>
      @for (r of rd()?.rows ?? []; track r.code) {
        <tr><td>{{r.name}}</td><td>{{r.vatNo || '—'}}</td><td class="tr">{{fmtR(r.excl)}}</td><td class="tr">{{r.vat ? fmtR(r.vat) : '—'}}</td><td class="tr">{{fmtR(r.total)}}</td>
          <td>@if (r.vat) { <span class="chip c-ok">Claimable</span> } @else { <span class="chip c-gr">Exempt</span> }</td></tr>
      }
      @empty { <tr><td colspan="6" style="color:var(--txm)">Nothing to report for these filters.</td></tr> }
      @if (rd()?.rows?.length) { <tr class="tg"><td>Total</td><td></td>
        <td class="tr">{{fmtR(rd()?.tot?.excl ?? 0)}}</td><td class="tr">{{fmtR(rd()?.tot?.vat ?? 0)}}</td><td class="tr">{{fmtR(rd()?.tot?.total ?? 0)}}</td><td></td></tr> }
    </tbody></table>
  </div>`,
})
export class PartyRpurComponent {
  fmtR = fmtR;
  private api = inject(ApiService);
  private exp = inject(Exporter);
  private cdr = inject(ChangeDetectorRef);
  private s = signal<{ rows: any[]; tot: any } | null>(null);
  rd = () => this.s();

  constructor() { void this.load(); }
  async load() {
    this.s.set(await this.api.get<{ rows: any[]; tot: any }>('/rpur/sup')); this.cdr.detectChanges();
  }
  ex(mode: 'pdf' | 'xlsx') {
    const d = this.rd(); if (!d) return;
    this.exp.download({
      title: 'Purchases & Input VAT by Supplier', sub: 's16(3) VAT Act · Net ' + fmtR(d.tot.total),
      sections: [{ cols: [{ h: 'Supplier' }, { h: 'VAT No.' }, { h: 'Purchases (Excl.)', t: 'm' }, { h: 'Input VAT', t: 'm' }, { h: 'Total', t: 'm' }],
        rows: d.rows.map((r) => [r.name, r.vatNo || '—', r.excl, r.vat, r.total]),
        totals: [null, null, d.tot.excl, d.tot.vat, d.tot.total] }],
    }, mode === 'xlsx' ? 'xlsx' : 'pdf');
  }
}
