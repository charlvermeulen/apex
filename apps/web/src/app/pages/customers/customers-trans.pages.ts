import { Component, ChangeDetectorRef, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { ApiService, ApiError, ToastService } from '../../core/api';
import { AuthStore } from '../../core/auth.store';
import { fmtR, dayMon, todayIso, stkDate } from '../../core/fmt';
import { parseDelim, parseNum, matchAcc, matchParty, type Party } from '../gl/gl.pages';

const dayAdd = (iso: string, d: number): string => { const t = new Date(iso); t.setDate(t.getDate() + d); return t.toISOString().slice(0, 10); };

// ── Historic invoice import (Tax Invoice Export CSV — new feature, no legacy oracle) ──
interface ImpInv { customer: string; docNo: string; date: string; due: string; total: number; lines: { name: string; amount: number }[] }

// dd/mm/yyyy (the export's format) → ISO; ISO passes through
const exportIso = (v: string): string => {
  const t = (v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
};
const r2c = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

@Component({
  selector: 'app-cust-si-import', imports: [FormsModule],
  template: `
  @if (key()) {
    <div class="modal-bg" style="display:block" (click)="close()">
      <div class="modal" style="width:860px" (click)="$event.stopPropagation()">
        <div class="modal-hdr"><div class="modal-ttl">Import historic invoices</div><button class="modal-close" (click)="close()">✕</button></div>
        <div style="font-size:12px;color:var(--tx2);margin-bottom:12px">Paste or upload a Tax Invoice Export CSV. The first nine columns (Customer Name, Document Number, Date, Due Date, Total, Amount Due…) are read by name; every remaining headed column becomes an invoice line (item type). Invoiced totals are treated as VAT-inclusive.</div>
        <div class="fg" style="margin-bottom:12px"><label>Choose a CSV file…</label>
          <input type="file" accept=".csv,text/csv" (change)="file($any($event.target))"></div>
        <div class="fg" style="margin-bottom:12px"><label>…or paste rows copied from Excel / CSV</label>
          <textarea [ngModel]="txt()" (ngModelChange)="txt.set($event); preview()" rows="5" style="font-family:monospace;font-size:12px"></textarea></div>
        @if (headErr()) { <div class="form-err" style="display:block">{{headErr()}}</div> }
        @if (needGl()) {
          <div class="fr" style="margin-bottom:12px">
            <div class="fg"><label>Income account for new item types *</label>
              <select [(ngModel)]="incomeGl">
                <option value="">— Select —</option>
                @for (a of accs(); track a.code) { <option [value]="a.code">{{a.code}} — {{a.name}}</option> }</select></div>
            <div class="fg"><label>&nbsp;</label><div style="font-size:12px;color:var(--tx2)">Item columns that don't match an existing item type are created against this account.</div></div>
          </div>
        }
        @if (prev().length) {
          <div style="font-size:13px;margin-bottom:8px"><strong>{{valid()}}</strong> valid, <strong style="color:var(--dn)">{{prev().length - valid()}}</strong> with errors · Total {{fmtR(totSum())}}
            {{prev().length - valid() ? ' — rows with errors will be skipped.' : ''}}</div>
          <div style="max-height:260px;overflow:auto;margin-bottom:12px"><table><thead><tr><th style="width:34px">#</th><th>Invoice</th><th>Customer</th><th>Date</th><th>Due</th><th class="tr">Total</th><th class="tr">Items</th><th>Status</th></tr></thead><tbody>
            @for (p of prev(); track $index) { <tr><td>{{$index + 1}}</td><td>{{p.doc}}</td>
              <td>{{p.cust}} @if (p.newCust && !p.e.length) { <span class="chip c-wn">new customer</span> }</td>
              <td>{{p.date}}</td><td>{{p.due}}</td><td class="tr">{{p.tot ? fmtR(p.tot) : ''}}</td><td class="tr">{{p.sum ? fmtR(p.sum) : ''}}</td>
              <td>@if (p.e.length) { <span class="chip c-dn">{{p.e.join('; ')}}</span> } @else { <span class="chip c-ok">OK</span> }</td></tr> }
          </tbody></table></div>
          @if (sendErr()) { <div class="form-err" style="display:block">{{sendErr()}}</div> }
        } @else if (!headErr()) { <div style="font-size:12px;color:var(--txm);margin-bottom:12px">Choose a file or paste rows to preview them here.</div> }
        <div class="btn-grp"><button class="btn btn-p" (click)="apply()" [disabled]="!valid() || busy()">Import {{valid()}} invoice{{valid() === 1 ? '' : 's'}}</button>
          <button class="btn btn-s" (click)="close()">Cancel</button></div>
      </div></div>
  }`,
})
export class CustSiImportComponent {
  fmtR = fmtR;
  custs = input<{ code: string; name: string }[]>([]);
  nits = input<{ code: string; name: string }[]>([]);
  accs = input<{ code: string; name: string; type: string }[]>([]);
  existingRefs = input<string[]>([]);
  key = signal(false);
  busy = signal(false);
  txt = signal('');
  headErr = signal(''); sendErr = signal('');
  incomeGl = '';
  done: ((r: { inserted: number; newCustomers: number; newTypes: number }) => void) | null = null;
  private prevS = signal<{ raw: string; doc: string; cust: string; date: string; due: string; tot: number; sum: number; newCust: boolean; e: string[]; inv?: ImpInv }[]>([]);
  prev = this.prevS.asReadonly();
  valid = () => this.okInv().length;
  private toast = inject(ToastService);
  private api = inject(ApiService);
  private cdr = inject(ChangeDetectorRef);

  okInv = (): ImpInv[] => this.prevS().filter((p) => !p.e.length).map((p) => p.inv!);
  totSum = () => this.okInv().reduce((t, i) => t + i.total, 0);
  // an income account is only needed when some item column doesn't match an existing item type
  needGl = () => !!this.okInv().some((i) => i.lines.some((l) => !this.nits().some((t) => t.name.toLowerCase().trim() === l.name.toLowerCase().trim())));

  open(onDone: (r: { inserted: number; newCustomers: number; newTypes: number }) => void) {
    this.key.set(true); this.txt.set(''); this.prevS.set([]); this.headErr.set(''); this.sendErr.set('');
    this.incomeGl = this.accs().find((a) => a.type === 'Income')?.code ?? '';
    this.done = onDone;
  }
  close() { if (!this.busy()) this.key.set(false); }
  file(inp: HTMLInputElement) {
    const f = inp.files?.[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => { this.txt.set(String(r.result).replace(/^﻿/, '')); this.preview(); };
    r.readAsText(f);
  }
  preview() {
    this.headErr.set(''); this.sendErr.set('');
    const rows = parseDelim(this.txt());
    const h = (rows[0] ?? []).map((c) => c.trim());
    const nameIdx = h.findIndex((c) => /^customer name$/i.test(c));
    const docIdx = h.findIndex((c) => /^document number$/i.test(c));
    const dateIdx = h.findIndex((c) => /^date$/i.test(c));
    const dueIdx = h.findIndex((c) => /^due date$/i.test(c));
    const totIdx = h.findIndex((c) => /^total$/i.test(c));
    const payIdx = h.findIndex((c) => /^amount due$/i.test(c));
    if (nameIdx < 0 || docIdx < 0 || dateIdx < 0 || dueIdx < 0) {
      this.prevS.set([]);
      this.headErr.set(rows.length ? 'This doesn\'t look like a Tax Invoice Export — expected header columns Customer Name, Document Number, Customer Ref., Date, Due Date, Total, Amount Due.' : '');
      return;
    }
    // item-type columns: everything after "Status" (or the last fixed column) up to the first blank header
    let lastFixed = Math.max(nameIdx, docIdx, dateIdx, dueIdx, totIdx, payIdx);
    const stIdx = h.findIndex((c) => /^status$/i.test(c));
    if (stIdx > lastFixed) lastFixed = stIdx;
    if (totIdx < 0 || payIdx < 0) { this.prevS.set([]); this.headErr.set('This doesn\'t look like a Tax Invoice Export — missing the Total and/or Amount Due column.'); return; }
    const itemCols: { idx: number; name: string; e: string | null }[] = [];
    for (let j = lastFixed + 1; j < h.length && h[j]; j++) itemCols.push({ idx: j, name: h[j], e: h[j].length < 2 || h[j].length > 60 ? `Item column "${h[j]}" must be 2–60 characters to create an item type.` : null });
    const seen = new Set<string>();
    const existing = new Set(this.existingRefs().map((r) => r.toLowerCase().trim()));
    const out: { raw: string; doc: string; cust: string; date: string; due: string; tot: number; sum: number; newCust: boolean; e: string[]; inv?: ImpInv }[] = [];
    rows.slice(1).filter((r) => r.some((c) => (c || '').trim())).slice(0, 500).forEach((r) => {
      const e: string[] = [];
      const cust = (r[nameIdx] || '').trim();
      if (!cust) e.push('Customer name required.');
      const docNo = (r[docIdx] || '').trim();
      if (!docNo) e.push('Invoice number required.');
      else if (seen.has(docNo.toLowerCase())) e.push(`Invoice number "${docNo}" appears more than once in the file.`);
      else if (existing.has(docNo.toLowerCase())) e.push(`Invoice "${docNo}" has already been imported.`);
      if (docNo) seen.add(docNo.toLowerCase());
      const date = exportIso(r[dateIdx]);
      if (!date) e.push(`Date "${(r[dateIdx] || '').trim()}" is not a valid dd/mm/yyyy date.`);
      const due = exportIso(r[dueIdx]);
      if (!due) e.push(`Due date "${(r[dueIdx] || '').trim()}" is not a valid dd/mm/yyyy date.`);
      if (date && due && due < date) e.push('The due date cannot be before the invoice date.');
      const total = parseNum(r[totIdx]);
      if (!(total > 0)) e.push(`The invoiced total "${(r[totIdx] || '').trim()}" is not a valid amount.`);
      const amountDue = parseNum(r[payIdx]);
      let sum = 0;
      const lines: { name: string; amount: number }[] = [];
      for (const c of itemCols) {
        if (c.e && !e.includes(c.e)) e.push(c.e);
        const v = parseNum(r[c.idx]);
        if (Number.isNaN(v) || v === 0) continue;
        if (v < 0) { e.push(`Item column "${c.name}" amounts cannot be negative.`); continue; }
        lines.push({ name: c.name, amount: r2c(v) });
        sum = r2c(sum + r2c(v));
      }
      if (total > 0 && !lines.length) e.push('Every item amount is zero.');
      if (total > 0 && lines.length && sum !== r2c(total)) e.push(`The item amounts add up to ${fmtR(sum)}, not the total of ${fmtR(total)}.`);
      if (Number.isFinite(amountDue) && total > 0 && amountDue > 0 && amountDue < r2c(total))
        e.push(`The amount due (${fmtR(amountDue)}) is less than the invoiced total (${fmtR(total)}) — part-paid invoices must be captured manually.`);
      const newCust = !!cust && !this.custs().some((c) => c.name.toLowerCase().trim() === cust.toLowerCase().trim());
      const inv: ImpInv = { customer: cust, docNo, date, due, total: total > 0 ? total : 0, lines };
      out.push({ raw: r.join(' | '), doc: docNo, cust, date, due, tot: total > 0 ? total : 0, sum, newCust, e, inv: e.length ? undefined : inv });
    });
    this.prevS.set(out); this.cdr.detectChanges();
  }
  async apply() {
    const invoices = this.okInv();
    if (!invoices.length || this.busy()) return;
    if (invoices.length > 250) { this.sendErr.set('Import up to 250 invoices at a time — split the file.'); return; }
    if (this.needGl() && !this.incomeGl) { this.sendErr.set('Choose the income account for new item types.'); return; }
    this.sendErr.set(''); this.busy.set(true);
    try {
      const r = await this.api.post<{ inserted: number; newCustomers: number; newTypes: number }>('/sales-invoices/import', { incomeGl: this.incomeGl, invoices });
      const bits = [`Imported ${r.inserted} invoice${r.inserted === 1 ? '' : 's'}.`];
      if (r.newCustomers) bits.push(`${r.newCustomers} new customer${r.newCustomers === 1 ? '' : 's'}.`);
      if (r.newTypes) bits.push(`${r.newTypes} new item type${r.newTypes === 1 ? '' : 's'}.`);
      this.toast.show(bits.join(' '));
      this.busy.set(false); this.key.set(false);
      this.done?.(r);
    } catch (err) {
      this.sendErr.set((err as ApiError).message); this.busy.set(false); this.cdr.detectChanges();
    }
  }
}

// ── Sales Invoices: list (inv-list) + New Sales Invoice (saveSI2 port) ──
interface Si { id: string; cust: string; custName: string; date: string; due: string; ref?: string; ex: number; vat: number; tot: number; status: string; }

@Component({
  selector: 'app-cust-si', imports: [FormsModule, CustSiImportComponent],
  template: `
  <div class="card">
    <div class="notice"><i class="ti ti-info-circle"></i> <strong>Sales Invoice</strong> — one-off sale of goods or services (numbered SI-). Recurring contract and rental billing is done under Contract Billing and appears under Contract Invoices (numbered CINV-). SARS Tax Invoice — s20(4) VAT Act 89/1991. Must include supplier VAT No., customer VAT No., invoice number, date, description, quantity, unit price, VAT amount, and total.</div>
    <div class="tab-bar" style="margin:0 0 12px">
      <button class="tab" [class.active]="!newing()" (click)="list()">Sales Invoice List</button>
      <button class="tab" [class.active]="newing()" (click)="newInv()">New Sales Invoice</button>
      @if (!newing()) {
        <button class="tab" style="margin-left:auto" (click)="importSi()"><i class="ti ti-file-import"></i> Import historic invoices</button>
      }
    </div>

    @if (!newing()) {
      <table><thead><tr><th>Invoice #</th><th>Customer</th><th>Date</th><th>Due Date</th><th class="tr">Excl. VAT</th><th class="tr">VAT 15%</th><th class="tr">Total Incl.</th><th>Status</th></tr></thead>
      <tbody>
        @for (s of inv(); track s.id) {
          <tr><td>{{s.id}}</td><td>{{s.custName}}</td><td>{{dayMon(s.date)}}</td><td>{{dayMon(s.due)}}</td>
            <td class="tr">{{fmtR(s.ex)}}</td><td class="tr">{{fmtR(s.vat)}}</td><td class="tr">{{fmtR(s.tot)}}</td>
            <td><span class="chip" [class.c-dn]="s.status === 'Overdue'" [class.c-bl]="s.status !== 'Overdue'">{{s.status}}</span></td></tr>
        } @empty { <tr><td colspan="8" style="text-align:center;color:var(--txm)">No sales invoices yet.</td></tr> }
      </tbody></table>
    } @else {
      <div class="fr">
        <div class="fg"><label>Customer *</label><select [(ngModel)]="f.customer">
          <option value="">— Select —</option>
          @for (c of custs(); track c.code) { <option [value]="c.code">{{c.name}}</option> }</select></div>
        <div class="fg"><label>Invoice #</label><input value="Auto" disabled></div></div>
      <div class="fr">
        <div class="fg"><label>Invoice Date *</label><input type="date" [(ngModel)]="f.date"></div>
        <div class="fg"><label>Due Date *</label><input type="date" [(ngModel)]="f.due"></div>
        <div class="fg"><label>Reference / PO# <span style="color:var(--txm)">(Optional)</span></label><input [(ngModel)]="f.ref" maxlength="40"></div></div>
      <table style="margin-top:10px"><thead><tr><th>Item Type *</th><th>Item *</th><th>Qty</th><th>Unit Price (Excl.)</th><th>VAT Type</th><th class="tr">Line Total</th><th class="tr">VAT</th><th></th></tr></thead>
      <tbody>
        @for (l of lines(); track $index; let i = $index) {
          <tr>
            <td><select [(ngModel)]="l.type" (ngModelChange)="typeChanged(i)">
              <option value="inv">Inventory</option><option value="non">Non Inventory</option></select></td>
            <td><select [(ngModel)]="l.item" (ngModelChange)="pick(i)">
              <option value="">— Select —</option>
              @if (l.type === 'inv') { @for (it of items(); track it.sku) { <option [value]="it.sku">{{it.sku}} ({{it.avail}} available)</option> } }
              @else { @for (t of nits(); track t.code) { <option [value]="t.code">{{t.name}}</option> } }</select></td>
            <td><input type="number" style="width:80px" min="0" step="any" [(ngModel)]="l.qty" (ngModelChange)="calc()"></td>
            <td><input type="number" style="width:110px" min="0" step="0.01" [(ngModel)]="l.price" (ngModelChange)="calc()"></td>
            <td><select [(ngModel)]="l.vat" (ngModelChange)="calc()">
              <option [ngValue]="15">Standard 15%</option><option [ngValue]="0">Zero-Rated 0%</option><option [ngValue]="'e'">Exempt</option></select></td>
            <td class="tr">{{fmtR(l.lt)}}</td><td class="tr">{{fmtR(l.vt)}}</td>
            <td><button class="btn btn-s btn-sm" type="button" (click)="rm(i)">✕</button></td></tr>
        }
      </tbody></table>
      <button class="btn btn-s btn-sm" style="margin-top:8px" (click)="add()"><i class="ti ti-plus"></i> Add line</button>
      <div style="margin-top:10px;display:flex;justify-content:flex-end">
        <table style="max-width:340px"><tbody>
          <tr><td>Subtotal (Excl. VAT)</td><td class="tr">{{fmtR(tot().ex)}}</td></tr>
          <tr><td>VAT @ 15%</td><td class="tr">{{fmtR(tot().vt)}}</td></tr>
          <tr class="tg"><td>Total (Incl. VAT)</td><td class="tr">{{fmtR(tot().t)}}</td></tr>
        </tbody></table></div>
      <div class="form-err" [style.display]="err() ? 'block' : 'none'">{{err()}}</div>
      <div class="btn-grp">
        <button class="btn btn-p" (click)="save()" [disabled]="busy()"><i class="ti ti-device-floppy"></i> Save Invoice</button>
        <button class="btn btn-s" (click)="list()">Clear</button></div>
    }
  </div>
  <app-cust-si-import [custs]="custs()" [nits]="nits()" [accs]="accs()" [existingRefs]="inv().map((s) => s.ref || '')" />`,
})
export class CustSiComponent {
  fmtR = fmtR; dayMon = dayMon;
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  auth = inject(AuthStore);
  siImp = viewChild(CustSiImportComponent);

  inv = signal<Si[]>([]); custs = signal<{ code: string; name: string }[]>([]); items = signal<{ sku: string; name: string; sell: number; vat: string; avail: number }[]>([]); nits = signal<{ code: string; name: string; price: number; vat: string }[]>([]);
  accs = signal<{ code: string; name: string; type: string }[]>([]);
  newing = signal(false); busy = signal(false); err = signal('');
  lines = signal<{ type: string; item: string; qty: number; price: number; vat: number; lt: number; vt: number }[]>([]);
  f = { customer: '', date: todayIso(), due: dayAdd(todayIso(), 30), ref: '' };

  constructor() { void this.reload(); }
  async reload() {
    const [inv, custs, items, nits, accs] = await Promise.all([
      this.api.get<Si[]>('/sales-invoices'), this.api.get<{ code: string; name: string }[]>('/customers'),
      this.api.get<{ sku: string; name: string; sell: number; vat: string; moves: number; open: number }[]>('/inv/items').catch(() => [] as { sku: string; name: string; sell: number; vat: string; moves: number; open: number }[]),
      this.api.get<{ code: string; name: string; price: number; vat: string }[]>('/sitypes').catch(() => [] as { code: string; name: string; price: number; vat: string }[]),
      this.api.get<{ code: string; name: string; type: string }[]>('/gl/accounts').catch(() => [] as { code: string; name: string; type: string }[]),
    ]);
    this.inv.set(inv); this.custs.set(custs);
    this.items.set(items.map((i) => ({ ...i, avail: (i.open || 0) + (i.moves || 0) })));
    this.nits.set(nits); this.accs.set(accs); this.cdr.detectChanges();
  }
  importSi() {
    this.siImp()?.open(async () => { await this.reload(); });
  }
  list() { this.newing.set(false); this.cd(); }
  newInv() {
    this.f = { customer: '', date: todayIso(), due: dayAdd(todayIso(), 30), ref: '' };
    this.err.set(''); this.lines.set([]); this.add();
    this.newing.set(true); this.cd();
  }
  add() { this.lines.update((l) => [...l, { type: 'inv', item: '', qty: 1, price: 0, vat: 15, lt: 0, vt: 0 }]); }
  rm(i: number) { this.lines.update((l) => l.filter((_, j) => j !== i)); this.calc(); }
  typeChanged(i: number) {
    this.lines.update((l) => l.map((x, j) => j === i ? { ...x, item: '', price: 0 } : x));
    this.calc();
  }
  pick(i: number) {
    const l = this.lines()[i];
    let price = 0, vat = 15;
    if (l.type === 'inv') {
      const it = this.items().find((x) => x.sku === l.item);
      if (it) { price = it.sell; vat = it.vat === 'Standard 15%' ? 15 : 0; }
    } else {
      const t = this.nits().find((x) => x.code === l.item);
      if (t) { price = t.price; vat = t.vat === '15' ? 15 : 0; }
    }
    this.lines.update((ls) => ls.map((x, j) => j === i ? { ...x, price, vat } : x));
    this.calc();
  }
  calc() {
    this.lines.update((l) => l.map((x) => {
      const lt = Math.round(x.qty * x.price * 100) / 100;
      return { ...x, lt, vt: Math.round(lt * (x.vat as number > 10 ? (x.vat as number) / 100 : 0) * 100) / 100 };
    }));
    this.cd();
  }
  tot = () => {
    const ex = this.lines().reduce((s, l) => s + l.lt, 0), vt = this.lines().reduce((s, l) => s + l.vt, 0);
    return { ex, vt, t: ex + vt };
  };
  private cd() { this.cdr.detectChanges(); }

  async save() {
    this.err.set('');
    const vatVal = (v: unknown): number => (v === 15 ? 15 : 0); // Exempt posts as zero-rated
    const body = {
      customer: this.f.customer, date: this.f.date, due: this.f.due, ref: this.f.ref,
      lines: this.lines().map((l) => ({ type: l.type, item: l.item, qty: Number(l.qty), price: Number(l.price), vat: vatVal(l.vat) })),
    };
    try {
      const r = await this.api.post<{ id: string }>('/sales-invoices', body);
      this.toast.show('Sales invoice ' + r.id + ' saved.');
      this.newing.set(false); await this.reload();
    } catch (e) { this.err.set((e as ApiError).message); this.cd(); }
  }
}

// ── Credit Notes: list + New Credit Note ──
@Component({
  selector: 'app-cust-cn', imports: [FormsModule],
  template: `
  <div class="card">
    <div class="notice" style="margin-bottom:12px"><i class="ti ti-info-circle"></i> Credit notes must reference the original tax invoice number per s21 of the VAT Act. Output VAT is reduced accordingly.</div>
    <div class="tab-bar" style="margin:0 0 12px">
      <button class="tab" [class.active]="!newing()" (click)="showList()">Credit Note List</button>
      <button class="tab" [class.active]="newing()" (click)="newCn()">New Credit Note</button>
    </div>
    @if (!newing()) {
      <table><thead><tr><th>CN #</th><th>Customer</th><th>Orig. Invoice</th><th>Date</th><th class="tr">Excl. VAT</th><th class="tr">VAT</th><th class="tr">Total</th><th>Reason</th></tr></thead>
      <tbody>
        @for (c of list(); track c.id) {
          <tr><td>{{c.id}}</td><td>{{c.custName}}</td><td>{{c.orig}}</td><td>{{dayMon(c.date)}}</td>
            <td class="tr">{{fmtR(c.ex)}}</td><td class="tr">{{fmtR(c.vatAmt)}}</td><td class="tr">{{fmtR(c.tot)}}</td><td>{{c.reason}}</td></tr>
        } @empty { <tr><td colspan="8" style="text-align:center;color:var(--txm)">No credit notes yet.</td></tr> }
      </tbody></table>
    } @else {
      <div class="fr">
        <div class="fg"><label>Customer *</label><select [(ngModel)]="f.customer">
          <option value="">— Select —</option>
          @for (c of custs(); track c.code) { <option [value]="c.code">{{c.name}}</option> }</select></div>
        <div class="fg"><label>Original Invoice # *</label><input [(ngModel)]="f.orig" maxlength="40" placeholder="e.g. SI-2025-041"></div></div>
      <div class="fr">
        <div class="fg"><label>Credit Note Date *</label><input type="date" [(ngModel)]="f.date"></div>
        <div class="fg"><label>CN Reference #</label><input value="Auto" disabled></div></div>
      <div class="fr">
        <div class="fg"><label>Reason</label><select [(ngModel)]="f.reason">
          <option>Returned Goods</option><option>Pricing Error</option><option>Duplicate Invoice</option><option>Service Not Rendered</option><option>Other</option></select></div></div>
      <table style="margin-top:10px"><thead><tr><th>Description</th><th>Qty</th><th>Unit Price (Excl.)</th><th>VAT</th><th class="tr">Amount</th><th class="tr">VAT Adj.</th></tr></thead>
      <tbody><tr>
        <td><input [(ngModel)]="f.desc" maxlength="120"></td>
        <td><input type="number" style="width:80px" min="0" step="any" [(ngModel)]="f.qty" (ngModelChange)="calc()"></td>
        <td><input type="number" style="width:110px" min="0" step="0.01" [(ngModel)]="f.price" (ngModelChange)="calc()"></td>
        <td><select [(ngModel)]="f.vat"><option>Standard 15%</option><option>Zero-Rated 0%</option><option>Exempt</option></select></td>
        <td class="tr">{{fmtR(ex())}}</td><td class="tr">{{fmtR(vatAmt())}}</td></tr></tbody></table>
      <div class="form-err" [style.display]="err() ? 'block' : 'none'">{{err()}}</div>
      <div class="btn-grp"><button class="btn btn-p" (click)="save()" [disabled]="busy()"><i class="ti ti-device-floppy"></i> Issue Credit Note</button></div>
    }
  </div>`,
})
export class CustCnComponent {
  fmtR = fmtR; dayMon = dayMon;
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  list = signal<{ id: string; custName: string; orig: string; date: string; ex: number; vatAmt: number; tot: number; reason: string }[]>([]);
  custs = signal<{ code: string; name: string }[]>([]);
  newing = signal(false); busy = signal(false); err = signal('');
  f = { customer: '', orig: '', date: todayIso(), reason: 'Returned Goods', desc: '', qty: 1, price: 0, vat: 'Standard 15%' };

  constructor() { void this.reload(); }
  async reload() {
    const [l, c] = await Promise.all([this.api.get<{ id: string; custName: string; orig: string; date: string; ex: number; vatAmt: number; tot: number; reason: string }[]>('/credit-notes'), this.api.get<{ code: string; name: string }[]>('/customers')]);
    this.list.set(l); this.custs.set(c); this.cdr.detectChanges();
  }
  ex = () => Math.round(Number(this.f.qty) * Number(this.f.price) * 100) / 100;
  vatAmt = () => this.f.vat === 'Standard 15%' ? Math.round(this.ex() * 15) / 100 : 0;
  calc() { this.cdr.detectChanges(); }
  newCn() { this.f = { customer: '', orig: '', date: todayIso(), reason: 'Returned Goods', desc: '', qty: 1, price: 0, vat: 'Standard 15%' }; this.newing.set(true); this.cdr.detectChanges(); }
  showList() { this.newing.set(false); this.cdr.detectChanges(); }
  async save() {
    this.err.set('');
    try {
      const r = await this.api.post<{ id: string }>('/credit-notes', { customer: this.f.customer, orig: this.f.orig, date: this.f.date, reason: this.f.reason, desc: this.f.desc, qty: Number(this.f.qty), price: Number(this.f.price), vat: this.f.vat });
      this.toast.show('Credit note ' + r.id + ' issued.');
      this.newing.set(false); await this.reload();
    } catch (e) { this.err.set((e as ApiError).message); }
  }
}

// ── Receipts (cust-rcpt port; simple receipt, allocation arrives with cashbook batching) ──
@Component({
  selector: 'app-cust-rcpt', imports: [FormsModule],
  template: `
  <div class="card">
    <div class="card-title">Capture Customer Receipt</div>
    <div class="fr">
      <div class="fg"><label>Customer *</label><select [(ngModel)]="f.customer" (ngModelChange)="pickCust()">
        <option value="">— Select —</option>
        @for (c of custs(); track c.code) { <option [value]="c.code">{{c.name}}</option> }</select></div>
      <div class="fg"><label>Receipt #</label><input value="Auto" disabled></div></div>
    <div class="fr3">
      <div class="fg"><label>Receipt Date *</label><input type="date" [(ngModel)]="f.date"></div>
      <div class="fg"><label>Deposit To *</label><select [(ngModel)]="f.bank">
        <option value="">— Select —</option>
        @for (a of banks(); track a.code) { <option [value]="a.code">{{a.code}} — {{a.name}}</option> }</select></div>
      <div class="fg"><label>Method</label><select [(ngModel)]="f.method">
        <option>EFT</option><option>Cash</option><option>Card</option><option>Cheque</option></select></div></div>
    <div class="fr">
      <div class="fg"><label>Amount Received (ZAR) *</label><input type="number" min="0" step="0.01" [(ngModel)]="f.amount" (ngModelChange)="cd()"></div>
      <div class="fg"><label>Bank Reference</label><input [(ngModel)]="f.bankRef" maxlength="60" placeholder="Reference on bank statement"></div></div>
    @if (f.customer) {
      <hr>
      <div style="font-size:12px;font-weight:700;color:var(--tx2);margin-bottom:10px">Allocate to open invoices</div>
      <table><thead><tr><th>Invoice</th><th>Date</th><th class="tr">Outstanding</th><th class="tr" style="width:160px">Allocate</th></tr></thead>
      <tbody>
        @for (inv of openInv(); track inv.inv) {
          <tr><td>{{inv.inv}}</td><td>{{dayMon(inv.date)}}</td><td class="tr">{{fmtR(inv.outstanding)}}</td>
            <td><input type="number" class="tr" [value]="alloc()[inv.inv] || ''" (input)="setAlloc(inv.inv, $any($event.target).value)" placeholder="0.00"></td></tr>
        } @empty { <tr><td colspan="4" style="color:var(--txm)">No open invoices for this customer.</td></tr> }
        <tr class="tt"><td colspan="3">Unallocated amount</td><td class="tr" [style.color]="unalloc() < 0 ? 'var(--dn)' : (unalloc() === 0 && num(f.amount) > 0 ? 'var(--ok)' : '')">{{fmtR(unalloc())}}</td></tr>
      </tbody></table>
    }
    <div class="form-err" [style.display]="err() ? 'block' : 'none'">{{err()}}</div>
    <div class="btn-grp"><button class="btn btn-p" (click)="save()" [disabled]="busy()"><i class="ti ti-cash"></i> Post Receipt</button></div>
  </div>`,
})
// Receipt allocation (legacy cust-rcpt 1503 + calcAlloc 2000) — a bookkeeping mark stored on
// the receipt; the GL/journal and party_ledger postings are unchanged.
export class CustRcptComponent {
  fmtR = fmtR; dayMon = dayMon; num = (v: unknown): number => Number(v);
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  custs = signal<{ code: string; name: string }[]>([]);
  banks = signal<{ code: string; name: string }[]>([]);
  openInv = signal<{ inv: string; date: string; outstanding: number }[]>([]);
  alloc = signal<Record<string, number>>({});
  busy = signal(false); err = signal('');
  f = { customer: '', date: todayIso(), bank: '', method: 'EFT', amount: 0, bankRef: '' };

  constructor() { void this.reload(); }
  async reload() {
    const [c, accs] = await Promise.all([
      this.api.get<{ code: string; name: string }[]>('/customers'),
      this.api.get<{ code: string; name: string; type: string }[]>('/gl/accounts'),
    ]);
    this.custs.set(c);
    this.banks.set(accs.filter((a) => a.type === 'Bank')); // ponytail: bank list by type, cashbook adds the rest later
    this.cdr.detectChanges();
  }
  async pickCust() {
    this.alloc.set({});
    this.openInv.set(this.f.customer ? await this.api.get<{ inv: string; date: string; outstanding: number }[]>('/open-invoices?cust=' + encodeURIComponent(this.f.customer)).catch(() => []) : []);
    this.cdr.detectChanges();
  }
  cd() { this.cdr.detectChanges(); }
  // calcAlloc (2000): received − Σ allocations
  unalloc = (): number => { const amt = Number(this.f.amount) || 0; let sum = 0; for (const k in this.alloc()) sum += Number(this.alloc()[k]) || 0; return Math.round((amt - sum + Number.EPSILON) * 100) / 100; };
  setAlloc(inv: string, v: unknown) { const a = { ...this.alloc() }; a[inv] = Number(v) || 0; this.alloc.set(a); this.cd(); }
  async save() {
    this.err.set(''); this.busy.set(true);
    try {
      const alloc = Object.entries(this.alloc()).filter(([, v]) => v > 0).map(([inv, amt]) => ({ inv, amt }));
      const r = await this.api.post<{ id: string }>('/receipts', { customer: this.f.customer, date: this.f.date, bank: this.f.bank, method: this.f.method, amount: Number(this.f.amount), bankRef: this.f.bankRef, alloc });
      this.toast.show('Receipt ' + r.id + ' posted.');
      this.f = { customer: '', date: todayIso(), bank: '', method: 'EFT', amount: 0, bankRef: '' };
      this.openInv.set([]); this.alloc.set({});
    } catch (e) { this.err.set((e as ApiError).message); }
    finally { this.busy.set(false); this.cdr.detectChanges(); }
  }
}

// ── Customer Journals (postSubJnl 'cust' + This Period list) ──
@Component({
  selector: 'app-cust-jnl', imports: [FormsModule],
  template: `
  <div class="notice"><i class="ti ti-info-circle"></i> Customer journals adjust a customer account (interest, write-offs, corrections) and post against control account 6100 — Accounts Receivable and the contra account you choose. Bad-debt write-offs may need an output VAT adjustment (s22 VAT Act).</div>
  <div class="card" style="margin-bottom:16px"><div class="card-title">New Customer Journal</div>
    <div class="fr">
      <div class="fg"><label>Customer *</label><select [(ngModel)]="f.party">
        <option value="">— Select —</option>
        @for (c of custs(); track c.code) { <option [value]="c.code">{{c.name}}</option> }</select></div>
      <div class="fg"><label>Journal Date *</label><input type="date" [(ngModel)]="f.date"></div></div>
    <div class="fr">
      <div class="fg"><label>Journal Ref #</label><input value="Auto (CJ-…)" disabled></div>
      <div class="fg"><label>Adjustment Type *</label><select [(ngModel)]="f.type">
        <option value="inc">Increase balance (debit customer)</option>
        <option value="dec">Decrease balance (credit customer)</option></select></div></div>
    <div class="fr">
      <div class="fg"><label>Amount (ZAR) *</label><input type="number" min="0" step="0.01" [(ngModel)]="f.amount" (ngModelChange)="cd()"></div>
      <div class="fg"><label>Contra GL Account *</label><select [(ngModel)]="f.contra">
        <option value="">— Select —</option>
        @for (a of accs(); track a.code) { <option [value]="a.code">{{a.code}} — {{a.name}}</option> }</select></div></div>
    <div class="fr">
      <div class="fg"><label>Narration *</label><input [(ngModel)]="f.narration" maxlength="200" placeholder="Reason for adjustment"></div></div>
    <div class="card-title" style="margin-top:8px">GL posting preview</div>
    @if (num(f.amount) > 0 && f.contra) {
      <table style="max-width:640px"><thead><tr><th>Account</th><th class="tr">Debit</th><th class="tr">Credit</th></tr></thead><tbody>
        <tr><td>6100 — Accounts Receivable</td><td class="tr">{{f.type === 'inc' ? fmtR(num(f.amount)) : ''}}</td><td class="tr">{{f.type === 'dec' ? fmtR(num(f.amount)) : ''}}</td></tr>
        <tr><td>{{contraLabel()}}</td><td class="tr">{{f.type === 'dec' ? fmtR(num(f.amount)) : ''}}</td><td class="tr">{{f.type === 'inc' ? fmtR(num(f.amount)) : ''}}</td></tr>
      </tbody></table>
    } @else { <div style="color:var(--txm)">Enter an amount to preview the posting.</div> }
    <div class="form-err" [style.display]="err() ? 'block' : 'none'">{{err()}}</div>
    <div class="btn-grp"><button class="btn btn-p" (click)="save()" [disabled]="busy()"><i class="ti ti-book"></i> Post Journal</button>
      <button class="btn btn-s" (click)="reset()">Cancel</button></div>
  </div>
  <div class="card"><div class="card-title" style="display:flex;align-items:center;gap:10px">Customer Journals — This Period
    <select [(ngModel)]="per" (ngModelChange)="cd()" style="margin-left:auto;font-size:12px;width:auto">
      @for (m of months(); track m) { <option [value]="m">{{m}}</option> }
      @empty { <option value=""></option> }
    </select></div>
    <table><thead><tr><th>Date</th><th>Ref</th><th>Customer</th><th>Narration</th><th>Type</th><th class="tr">Amount</th></tr></thead>
    <tbody>
      @for (j of view(); track j.ref) {
        <tr><td>{{dayMon(j.date)}}</td><td>{{j.ref}}</td><td>{{j.custName}}</td><td>{{j.description}}</td><td>{{j.type}}</td><td class="tr">{{fmtR(j.amount)}}</td></tr>
      } @empty { <tr><td colspan="6" style="color:var(--txm)">No journals posted this period.</td></tr> }
    </tbody></table></div>`,
})
export class CustJnlComponent {
  num = (v: unknown): number => Number(v);
  fmtR = fmtR; dayMon = dayMon;
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  custs = signal<{ code: string; name: string }[]>([]);
  accs = signal<{ code: string; name: string }[]>([]);
  list = signal<{ ref: string; date: string; custName: string; description: string; type: string; amount: number }[]>([]);
  per = ''; // This Period = a journal month (legacy never implemented the filter — latest month first)
  months = () => [...new Set(this.list().map((j) => (j.date || '').slice(0, 7)))].filter(Boolean).sort().reverse();
  view = () => (this.per ? this.list().filter((j) => (j.date || '').slice(0, 7) === this.per) : this.list());
  busy = signal(false); err = signal('');
  f = { party: '', date: todayIso(), type: 'inc', amount: 0, contra: '', narration: '' };

  constructor() { void this.reload(); }
  async reload() {
    const [c, a, l] = await Promise.all([
      this.api.get<{ code: string; name: string }[]>('/customers'),
      this.api.get<{ code: string; name: string }[]>('/gl/accounts'),
      this.api.get<{ ref: string; date: string; custName: string; description: string; type: string; amount: number }[]>('/cust-journals').catch(() => []),
    ]);
    this.custs.set(c); this.accs.set(a); this.list.set(l); this.per = this.months()[0] || ''; this.cdr.detectChanges();
  }
  contraLabel = () => { const a = this.accs().find((x) => x.code === this.f.contra); return a ? a.code + ' — ' + a.name : ''; };
  cd() { this.cdr.detectChanges(); }
  reset() { this.f = { party: '', date: todayIso(), type: 'inc', amount: 0, contra: '', narration: '' }; this.err.set(''); this.cd(); }
  async save() {
    this.err.set(''); this.busy.set(true);
    try {
      const r = await this.api.post<{ ref: string }>('/cust-journal', { party: this.f.party, type: this.f.type, contra: this.f.contra, amount: Number(this.f.amount), narration: this.f.narration, date: this.f.date });
      this.toast.show('Customer journal ' + r.ref + ' posted.');
      await this.reload();
    } catch (e) { this.err.set((e as ApiError).message); }
    finally { this.busy.set(false); }
  }
}

// ── Customer Account Enquiry (cust-enq port) ──
@Component({
  selector: 'app-cust-enq', imports: [FormsModule],
  template: `
  <div class="card" style="margin-bottom:12px"><div class="card-title">Customer Account Enquiry</div>
    <div class="fr">
      <div class="fg"><label>Customer</label><select [(ngModel)]="code" (ngModelChange)="load()">
        <option value="">— Select —</option>
        @for (c of custs(); track c.code) { <option [value]="c.code">{{c.name}}</option> }</select></div>
      <div class="fg"><label>From date</label><input type="date" [(ngModel)]="from" (ngModelChange)="load()"></div>
      <div class="fg"><label>To date</label><input type="date" [(ngModel)]="to" (ngModelChange)="load()"></div></div></div>
  @if (d()) {
    <div class="st-r3">
      <div class="stat-card"><div class="stat-lbl">Closing Balance</div><div class="stat-val" style="color:var(--wn)">{{fmtR(dd().closing)}}</div><div class="stat-sub">{{dd().code}}</div></div>
      <div class="stat-card"><div class="stat-lbl">Credit Limit</div><div class="stat-val">{{fmtR(dd().limit)}}</div><div class="stat-sub">Approved limit</div></div>
      <div class="stat-card"><div class="stat-lbl">Available Credit</div><div class="stat-val" style="color:var(--ok)">{{fmtR(dd().limit - closing())}}</div><div class="stat-sub">{{pct()}}% utilised</div></div>
    </div>
    <div class="card"><table><thead><tr><th>Date</th><th>Reference</th><th>Description</th><th class="tr">Debit</th><th class="tr">Credit</th><th class="tr">Balance</th></tr></thead>
    <tbody>
      @if (!from) { <tr><td>{{stkDate(first())}}</td><td>Opening Balance</td><td></td><td></td><td></td><td class="tr">{{fmtR(dd().opening)}}</td></tr> }
      @for (r of dd().rows; track $index) {
        <tr><td>{{stkDate(r.date)}}</td><td>{{r.ref}}</td><td>{{r.desc}}</td>
          <td class="tr">{{r.dr ? fmtR(r.dr) : ''}}</td><td class="tr">{{r.cr ? fmtR(r.cr) : ''}}</td><td class="tr">{{fmtR(r.bal)}}</td></tr>
      }
      @if (dd().empty) { <tr><td colspan="6" style="text-align:center;color:var(--txm)">No transactions this period.</td></tr> }
      <tr class="tg"><td colspan="5">Closing Balance</td><td class="tr">{{fmtR(closing())}}</td></tr>
    </tbody></table></div>
  }`,
})
export class CustEnqComponent {
  fmtR = fmtR; stkDate = stkDate;
  private api = inject(ApiService);
  private cdr = inject(ChangeDetectorRef);
  custs = signal<{ code: string; name: string }[]>([]);
  code = ''; from = ''; to = '';
  private r = signal<{ code: string; name: string; limit: number; opening: number; rows: { date: string; ref: string; desc: string; dr: number; cr: number; bal: number }[]; closing: number; empty: boolean } | null>(null);
  d = () => this.r();
  dd = () => this.r()!;

  constructor() { void this.reload(); }
  async reload() { this.custs.set(await this.api.get<{ code: string; name: string }[]>('/customers')); this.cdr.detectChanges(); }
  closing = () => this.r()?.closing ?? 0;
  pct = () => this.r()?.limit ? Math.max(0, Math.round(this.closing() / this.r()!.limit * 100)) : 0;
  first = () => this.r()?.rows?.[0]?.date ?? '';
  async load() {
    if (!this.code) { this.r.set(null); this.cdr.detectChanges(); return; }
    const qs = this.from || this.to ? '?from=' + this.from + '&to=' + this.to : '';
    this.r.set(await this.api.get('/customers/' + this.code + '/ledger' + qs)); this.cdr.detectChanges();
  }
}

type AgeRes = { asAt: string; rows: { code: string; name: string; buckets: number[]; total: number }[]; tot: number[]; grand: number; pct: number; labels: string[] };
const AGE_NOTE = 'Outstanding balances by age. Payments and credit notes are applied to the oldest documents first, and each remaining document is aged from its date to the “as at” date. Current is 0–30 days.';

// ── Aged Debtors / Creditors (renderAge port, 5 buckets; kind from route data) ──
@Component({
  selector: 'app-aged', imports: [],
  template: `
  <div style="display:flex;justify-content:flex-end;margin-bottom:8px">
    <label style="font-size:12px;color:var(--tx2)">As at&nbsp;<input type="date" style="max-width:150px" (change)="load($any($event.target).value)"></label></div>
  <div class="card"><div class="card-title">{{kind === 'cust' ? 'Aged Debtors' : 'Aged Creditors'}} <span style="font-size:12px;font-weight:400;color:var(--txm)">As at {{stkDate(rd()?.asAt || '')}}</span></div>
    <table><thead><tr><th>{{kind === 'cust' ? 'Customer' : 'Supplier'}}
      @for (l of rd()?.labels ?? []; track l) { <th class="tr">{{l}}</th> }
      <th class="tr">Total</th></tr></thead>
    <tbody>
      @for (r of rd()?.rows ?? []; track r.code) {
        <tr><td>{{r.name || r.code}}</td>
          @for (b of r.buckets; track $index) { <td class="tr" [style.color]="b > 0.004 ? 'var(--wn)' : ''">{{b > 0.004 ? fmtR(b) : '—'}}</td> }
          <td class="tr"><strong>{{fmtR(r.total)}}</strong></td></tr>
      }
      <tr class="tg"><td>Total (agrees to GL {{kind === 'cust' ? '6100' : '9000'}})</td>
        @for (t of rd()?.tot ?? []; track $index) { <td class="tr">{{fmtR(t)}}</td> }
        <td class="tr">{{fmtR(rd()?.grand ?? 0)}}</td></tr>
    </tbody></table>
    <div style="margin-top:10px" class="notice"><i class="ti ti-info-circle"></i> {{AGE_NOTE}} <strong>{{rd()?.pct ?? 0}}% of the balance is older than 30 days.</strong></div>
  </div>`,
})
export class AgedComponent {
  fmtR = fmtR; stkDate = stkDate; AGE_NOTE = AGE_NOTE;
  kind: 'cust' | 'sup';
  private api = inject(ApiService);
  private cdr = inject(ChangeDetectorRef);
  private rs = signal<AgeRes | null>(null);
  res = this.rs.asReadonly;
  rd = () => this.rs();

  constructor() { this.kind = (inject(ActivatedRoute).snapshot.data?.['kind'] ?? 'cust') as 'cust' | 'sup'; this.load(); }
  load(asAt?: string) {
    const a = asAt || this.rs()?.asAt || todayIso();
    void this.api.get<AgeRes>('/age/' + this.kind + '?asAt=' + a).then((r) => {
      this.rs.set(r); this.cdr.detectChanges();
    });
  }
}

// ── Customer/Supplier Journal Batches (legacy BATCH cb/sb 2227–2296 + IMP cb/sb 2299–2402, per-line party) ──
interface PjbLine { party: string; type: 'inc' | 'dec'; contra: string; nar: string; amt: number }
interface PjbBatch { id: string; ref: string; date: string; description: string; status: string; lines: number; total: number }

type AcctOpt = { code: string; name: string };

@Component({
  selector: 'app-pjb-import', imports: [FormsModule],
  template: `
  @if (key(); as k) {
    <div class="modal-bg" style="display:block" (click)="close()">
      <div class="modal" style="width:780px" (click)="$event.stopPropagation()">
        <div class="modal-hdr"><div class="modal-ttl">{{k === 'cb' ? 'Import customer journal batch lines' : 'Import supplier journal batch lines'}}</div><button class="modal-close" (click)="close()">✕</button></div>
        <div style="font-size:12px;color:var(--tx2);margin-bottom:12px">{{help()}} Use a header row; comma, semicolon and tab-separated data all work.</div>
        <div class="fg" style="margin-bottom:12px"><label>Choose a CSV file…</label>
          <input type="file" accept=".csv,text/csv" (change)="file($any($event.target))"></div>
        <div class="fg" style="margin-bottom:12px"><label>…or paste rows copied from Excel / CSV</label>
          <textarea [ngModel]="txt()" (ngModelChange)="txt.set($event); preview()" rows="4" style="font-family:monospace;font-size:12px"></textarea></div>
        <label style="display:flex;gap:8px;align-items:center;font-weight:400;margin-bottom:12px"><input type="checkbox" [(ngModel)]="replace" style="width:auto"> Replace existing lines</label>
        @if (prev().length) {
          <div style="font-size:13px;margin-bottom:8px"><strong>{{valid()}}</strong> valid, <strong style="color:var(--dn)">{{prev().length - valid()}}</strong> with errors{{sum()}}
            {{prev().length - valid() ? ' — rows with errors will be skipped.' : ''}}</div>
          <div style="max-height:220px;overflow:auto;margin-bottom:12px"><table><thead><tr><th style="width:36px">#</th><th>Row</th><th>Status</th></tr></thead><tbody>
            @for (p of prev(); track $index) { <tr><td>{{$index + 1}}</td><td>{{p.raw}}</td>
              <td>@if (p.e.length) { <span class="chip c-dn">{{p.e.join('; ')}}</span> } @else { <span class="chip c-ok">OK</span> }</td></tr> }
          </tbody></table></div>
        } @else { <div style="font-size:12px;color:var(--txm);margin-bottom:12px">Choose a file or paste rows to preview them here.</div> }
        <div class="btn-grp"><button class="btn btn-p" (click)="apply()" [disabled]="!valid()">Import {{valid()}} line{{valid() === 1 ? '' : 's'}}</button>
          <button class="btn btn-s" (click)="close()">Cancel</button>
          <button class="btn btn-s" type="button" (click)="template()">Download template</button></div>
      </div></div>
  }`,
})
export class PartyJbImportComponent {
  parties = input<Party[]>([]);
  accs = input<AcctOpt[]>([]);
  replace = false;
  key = signal<'cb' | 'sb' | null>(null);
  txt = signal('');
  done: ((lines: PjbLine[]) => void) | null = null;
  private prevS = signal<{ raw: string; e: string[]; line?: PjbLine }[]>([]);
  prev = this.prevS.asReadonly();
  valid = () => this.okLines().length;
  replaces = () => this.replace;
  private toast = inject(ToastService);

  help = () => this.key() === 'cb'
    ? 'Columns: Customer, Adjustment (Debit = increase balance, Credit = decrease), Contra Account (code or name), Narration, Amount.'
    : 'Columns: Supplier, Adjustment (Credit = increase amount owing, Debit = decrease), Contra Account (code or name), Narration, Amount.';

  open(k: 'cb' | 'sb', onDone: (lines: PjbLine[]) => void) {
    this.key.set(k); this.txt.set(''); this.prevS.set([]); this.replace = false; this.done = onDone;
  }
  close() { this.key.set(null); }
  file(inp: HTMLInputElement) {
    const f = inp.files?.[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => { this.txt.set(String(r.result).replace(/^﻿/, '')); this.preview(); };
    r.readAsText(f);
  }
  template() {
    const q = (c: string) => /[",;\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c;
    const k = this.key() ?? 'cb';
    const cols = k === 'cb' ? ['Customer', 'Adjustment (Debit/Credit)', 'Contra Account', 'Narration', 'Amount'] : ['Supplier', 'Adjustment (Debit/Credit)', 'Contra Account', 'Narration', 'Amount'];
    const sample = k === 'cb'
      ? [['Woolworths Ltd', 'Debit', '3000', 'Interest on overdue account', '1250.00'], ['Shoprite Holdings', 'Credit', '4070 — Rounding / Sundry', 'Rounding correction', '12.50']]
      : [['Bidvest Facilities', 'Credit', '2000', 'Reclassification of invoice', '500.00'], ['Eskom Holdings', 'Debit', '4070 — Rounding / Sundry', 'Settlement discount', '120.00']];
    const csv = '﻿' + [cols, ...sample].map((r) => r.map(String).map(q).join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = k === 'cb' ? 'customer_journal_batch_template.csv' : 'supplier_journal_batch_template.csv';
    document.body.appendChild(a); a.click(); a.remove();
  }
  okLines = (): PjbLine[] => this.prevS().filter((p) => !p.e.length).map((p) => p.line!);
  sum = () => ` · Total ${fmtR(this.okLines().reduce((t, l) => t + l.amt, 0))}`;
  preview() {
    const k = this.key(); if (!k) return;
    let rows = parseDelim(this.txt());
    if (rows.length && rows[0][0].toLowerCase().startsWith(k === 'cb' ? 'customer' : 'supplier')) rows = rows.slice(1);
    const out: { raw: string; e: string[]; line?: PjbLine }[] = [];
    rows.slice(0, 500).forEach((r) => {
      const e: string[] = [];
      // validateRow0 cb/sb (2396–2401) verbatim
      const who = matchParty(r[0], this.parties());
      if (!who) e.push('Unknown ' + (k === 'cb' ? 'customer' : 'supplier') + ' "' + (r[0] || '') + '"');
      const ad = (r[1] || '').toLowerCase(); let type: PjbLine['type'] | null = null;
      if (/^(d|dr|debit)/.test(ad)) type = k === 'cb' ? 'inc' : 'dec';
      else if (/^(c|cr|credit)/.test(ad)) type = k === 'cb' ? 'dec' : 'inc';
      else e.push('Adjustment must be Debit or Credit');
      const contra = matchAcc(r[2], this.accs());
      if (!contra) e.push('Unknown contra account "' + (r[2] || '') + '"');
      const nar = (r[3] || '').trim(); if (!nar) e.push('Narration required');
      const amt = parseNum(r[4]); if (!(amt > 0)) e.push('Amount must be greater than 0');
      const line: PjbLine = { party: who?.code ?? '', type: type ?? 'inc', contra: contra?.code ?? '', nar, amt: amt > 0 ? amt : 0 };
      out.push({ raw: r.join(' | '), e, line: e.length ? undefined : line });
    });
    this.prevS.set(out);
  }
  apply() {
    const lines = this.okLines();
    if (!lines.length) return;
    this.done?.(lines);
    this.toast.show('Imported ' + lines.length + ' line' + (lines.length === 1 ? '' : 's') + '. Review the lines, then post.');
    this.key.set(null);
  }
}

@Component({
  selector: 'app-party-jbatch', imports: [FormsModule, PartyJbImportComponent],
  template: `
  <div class="notice"><i class="ti ti-info-circle"></i> {{kind === 'cust'
    ? 'Post several customer adjustments at once. Each line posts against control account 6100 — Accounts Receivable and the contra account you choose. Bad-debt write-offs may need an output VAT adjustment (s22 VAT Act).'
    : 'Post several supplier adjustments at once. Each line posts against control account 9000 — Accounts Payable and the contra account you choose.'}}</div>
  <div class="card" style="margin-bottom:16px"><div class="card-title">{{kind === 'cust' ? 'New Customer Journal Batch' : 'New Supplier Journal Batch'}}</div>
    <div class="fr3">
      <div class="fg"><label>Batch Ref</label><input value="{{kind === 'cust' ? 'Auto (CJB-…)' : 'Auto (SJB-…)'}}" disabled></div>
      <div class="fg"><label>Batch Date *</label><input type="date" [(ngModel)]="f.date"></div>
      <div class="fg"><label>Description *</label><input [(ngModel)]="f.desc" maxlength="200" placeholder="e.g. March month-end adjustments"></div></div>
    <table style="margin-top:10px"><thead><tr><th>{{kind === 'cust' ? 'Customer' : 'Supplier'}}</th><th>Adjustment</th><th>Contra GL Account</th><th>Narration</th><th class="tr">Amount</th><th style="width:44px"></th></tr></thead>
    <tbody>
      @for (l of lines(); track $index; let i = $index) {
        <tr>
          <td><select style="min-width:200px" [(ngModel)]="l.party" (ngModelChange)="calc()">
            <option value="">— Select —</option>
            @for (p of parties(); track p.code) { <option [value]="p.code">{{p.code}} — {{p.name}}</option> }</select></td>
          <td><select [(ngModel)]="l.type" (ngModelChange)="calc()">
            @if (kind === 'cust') { <option value="inc">Debit customer (increase balance)</option><option value="dec">Credit customer (decrease balance)</option> }
            @else { <option value="inc">Credit supplier (increase owing)</option><option value="dec">Debit supplier (decrease owing)</option> }</select></td>
          <td><select style="min-width:200px" [(ngModel)]="l.contra">
            <option value="">— Select —</option>
            @for (a of accs(); track a.code) { <option [value]="a.code">{{a.code}} — {{a.name}}</option> }</select></td>
          <td><input [(ngModel)]="l.nar" maxlength="200"></td>
          <td><input type="number" style="width:130px" min="0" step="0.01" [(ngModel)]="l.amt" (ngModelChange)="calc()"></td>
          <td><button class="btn btn-s btn-sm" type="button" (click)="rm(i)">✕</button></td></tr>
      }
    </tbody></table>
    <div style="margin:10px 0 16px"><button class="btn btn-s btn-sm" (click)="add()"><i class="ti ti-plus"></i> Add line</button>
      <button class="btn btn-s btn-sm" (click)="import()"><i class="ti ti-file-import"></i> Import lines</button></div>
    <div class="g3" style="margin-bottom:16px">
      @if (kind === 'cust') {
        <div class="stat-card"><div class="stat-lbl">Debits to customers</div><div class="stat-val">{{fmtR(inc())}}</div></div>
        <div class="stat-card"><div class="stat-lbl">Credits to customers</div><div class="stat-val">{{fmtR(dec())}}</div></div>
        <div class="stat-card"><div class="stat-lbl">Net movement on GL 6100</div><div class="stat-val">{{fmtR(Math.abs(net()))}}</div>
          <div class="stat-sub">{{net() >= 0 ? 'Debit' : 'Credit'}} to control account</div></div>
      } @else {
        <div class="stat-card"><div class="stat-lbl">Credits to suppliers</div><div class="stat-val">{{fmtR(inc())}}</div></div>
        <div class="stat-card"><div class="stat-lbl">Debits to suppliers</div><div class="stat-val">{{fmtR(dec())}}</div></div>
        <div class="stat-card"><div class="stat-lbl">Net movement on GL 9000</div><div class="stat-val">{{fmtR(Math.abs(net()))}}</div>
          <div class="stat-sub">{{net() >= 0 ? 'Credit' : 'Debit'}} to control account</div></div>
      }</div>
    <div class="form-err" [style.display]="err() ? 'block' : 'none'">{{err()}}</div>
    <div class="btn-grp"><button class="btn btn-p" (click)="save('Posted')" [disabled]="busy()"><i class="ti ti-check"></i> Post Batch</button>
      <button class="btn btn-s" (click)="save('Open')" [disabled]="busy()"><i class="ti ti-device-floppy"></i> Save as Open</button></div>
  </div>
  <div class="card"><div class="card-title">Batches</div>
    <table><thead><tr><th>Batch Ref</th><th>Date</th><th>Description</th><th class="tr">Lines</th><th class="tr">Batch Total</th><th>Status</th><th>Action</th></tr></thead>
    <tbody>
      @for (b of list(); track b.id) {
        <tr><td>{{b.ref}}</td><td>{{dayMon(b.date)}}</td><td>{{b.description}}</td><td class="tr">{{b.lines}}</td><td class="tr">{{fmtR(b.total)}}</td>
          <td><span class="chip" [class.c-ok]="b.status === 'Posted'" [class.c-wn]="b.status !== 'Posted'">{{b.status}}</span></td>
          <td>@if (b.status === 'Open') { <button class="btn btn-s btn-sm" (click)="post(b)">Post</button> } @else { <span style="color:var(--txm)">—</span> }</td></tr>
      } @empty { <tr><td colspan="7" style="text-align:center;color:var(--txm)">No batches yet.</td></tr> }
    </tbody></table></div>
  <app-pjb-import [parties]="parties()" [accs]="accs()" />`,
})
export class PartyJbatchComponent {
  fmtR = fmtR; dayMon = dayMon; Math = Math;
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  imp = viewChild(PartyJbImportComponent);
  kind: 'cust' | 'sup';
  parties = signal<Party[]>([]);
  accs = signal<AcctOpt[]>([]);
  list = signal<PjbBatch[]>([]);
  busy = signal(false); err = signal('');
  lines = signal<PjbLine[]>([]);
  f = { date: todayIso(), desc: '' };

  constructor() {
    this.kind = (inject(ActivatedRoute).snapshot.data?.['kind'] ?? 'cust') as 'cust' | 'sup';
    this.add(); // legacy initBatches seeds one empty line
    void this.reload();
  }
  async reload() {
    const base = this.kind === 'cust' ? '/cust-jbatches' : '/sup-jbatches';
    const [parties, accs, l] = await Promise.all([
      this.api.get<Party[]>(this.kind === 'cust' ? '/customers' : '/suppliers'),
      this.api.get<AcctOpt[]>('/gl/accounts'),
      this.api.get<PjbBatch[]>(base).catch(() => []),
    ]);
    this.parties.set(parties); this.accs.set(accs); this.list.set(l); this.cdr.detectChanges();
  }
  add() { this.lines.update((x) => [...x, { party: '', type: this.kind === 'cust' ? 'inc' : 'inc', contra: '', nar: '', amt: 0 }]); }
  rm(i: number) { this.lines.update((x) => x.filter((_, j) => j !== i)); this.calc(); }
  calc() { this.cdr.detectChanges(); }
  inc = () => this.lines().filter((l) => l.type === 'inc').reduce((t, l) => t + Number(l.amt), 0);
  dec = () => this.lines().filter((l) => l.type === 'dec').reduce((t, l) => t + Number(l.amt), 0);
  net = () => this.inc() - this.dec();
  import() { this.imp()?.open(this.kind === 'cust' ? 'cb' : 'sb', (lines) => this.applyImported(lines)); }
  applyImported(lines: PjbLine[]) {
    const keep = this.imp()!.replaces() ? [] : this.lines().filter((l) => l.party || l.nar || Number(l.amt) > 0);
    this.lines.set([...keep, ...lines]);
    if (!this.lines().length) this.add();
    this.cdr.detectChanges();
  }
  async save(status: 'Posted' | 'Open') {
    this.err.set(''); this.busy.set(true);
    try {
      const base = this.kind === 'cust' ? '/cust-jbatches' : '/sup-jbatches';
      const r = await this.api.post<{ ref: string }>(base, {
        date: this.f.date, desc: this.f.desc, status,
        lines: this.lines().filter((l) => l.amt > 0).map((l) => ({ party: l.party, type: l.type, contra: l.contra, narration: l.nar, amount: Number(l.amt) || 0 })),
      });
      this.toast.show('Batch ' + r.ref + (status === 'Posted' ? ' posted.' : ' saved open.'));
      this.f = { date: todayIso(), desc: '' }; this.lines.set([]); this.add();
      await this.reload();
    } catch (e) { this.err.set((e as ApiError).message); }
    finally { this.busy.set(false); this.cdr.detectChanges(); }
  }
  async post(b: PjbBatch) {
    this.err.set('');
    try {
      const base = this.kind === 'cust' ? '/cust-jbatches' : '/sup-jbatches';
      await this.api.patch(base + '/' + b.id + '/post', {});
      this.toast.show('Batch ' + b.ref + ' posted.'); await this.reload();
    } catch (e) { this.err.set((e as ApiError).message); }
  }
}
