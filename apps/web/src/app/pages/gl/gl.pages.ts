import { Component, ChangeDetectorRef, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ApiService, ApiError, ToastService } from '../../core/api';
import { fmtR, stkDate, todayIso } from '../../core/fmt';
import { Acct } from './gl-coa.component';

const r2v = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// â”€â”€ line importer (legacy IMP 2306/2309 + parseDelim 2327 + previewImport 2441 + applyBatchLines 2470) â”€â”€
interface ImpLine { acc: string; nar: string; dr: number; cr: number; e: string[] }

const parseDelim = (text: string): string[][] => {
  const ls = text.replace(/\r/g, '').split('\n').filter((l) => l.trim() !== '');
  if (!ls.length) return [];
  const first = ls[0], cnt = (d: string) => first.split(d).length - 1;
  const d = ['\t', ';', ','].sort((a, b) => cnt(b) - cnt(a))[0];
  return ls.map((l) => {
    const out: string[] = []; let cur = '', q = false;
    for (let i = 0; i < l.length; i++) {
      const c = l[i];
      if (q) { if (c === '"') { if (l[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true; else if (c === d) { out.push(cur); cur = ''; } else cur += c;
    }
    out.push(cur); return out.map((x) => x.trim());
  });
};
const parseNum = (v: string): number => {
  let s = String(v ?? '').replace(/R|\s/g, ''); if (s === '') return 0;
  if (s.includes(',') && s.includes('.')) s = s.replace(/,/g, ''); else if (s.includes(',')) s = s.replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
};
// matchList 2341 â€” account column matches on 'code â€” name' strings, code prefix first
const matchAcc = (t: string, accs: Acct[]): Acct | null => {
  t = (t || '').trim(); if (!t) return null; const l = t.toLowerCase();
  const lbl = (a: Acct) => a.code + ' â€” ' + a.name;
  let m = accs.filter((a) => lbl(a).toLowerCase() === l); if (m.length === 1) return m[0];
  const code = t.match(/^\d{4}\b/);
  if (code) {
    m = accs.filter((a) => a.code === code[0]); if (m.length === 1) return m[0];
    const nm = l.replace(/^\d{4}\s*[â€”â€“-]?\s*/, '');
    const m2 = m.filter((a) => a.name.toLowerCase().includes(nm)); if (m2.length === 1) return m2[0];
  }
  m = accs.filter((a) => lbl(a).toLowerCase().includes(l)); return m.length === 1 ? m[0] : null;
};
const importHelp: Record<string, string> = {
  jn: 'Columns: Account (code or name), Narration, Debit, Credit. Each line needs a debit or a credit, not both. Debits must equal credits to post.',
  gj: 'Columns: Account (code or name), Narration, Debit, Credit. Each line needs a debit or a credit, not both. The batch must balance before it can be posted.',
};

@Component({
  selector: 'app-gl-import', imports: [FormsModule],
  template: `
  @if (key(); as k) {
    <div class="modal-bg" style="display:block" (click)="close()">
      <div class="modal" style="width:780px" (click)="$event.stopPropagation()">
        <div class="modal-hdr"><div class="modal-ttl">{{k === 'gj' ? 'Import general ledger journal batch lines' : 'Import journal entry lines'}}</div><button class="modal-close" (click)="close()">âœ•</button></div>
        <div style="font-size:12px;color:var(--tx2);margin-bottom:12px">{{help()}} Use a header row; comma, semicolon and tab-separated data all work.</div>
        <div class="fg" style="margin-bottom:12px"><label>Choose a CSV fileâ€¦</label>
          <input type="file" accept=".csv,text/csv" (change)="file($any($event.target))"></div>
        <div class="fg" style="margin-bottom:12px"><label>â€¦or paste rows copied from Excel / CSV</label>
          <textarea [ngModel]="txt()" (ngModelChange)="txt.set($event); preview()" rows="4" style="font-family:monospace;font-size:12px"></textarea></div>
        <label style="display:flex;gap:8px;align-items:center;font-weight:400;margin-bottom:12px"><input type="checkbox" [(ngModel)]="replace" style="width:auto"> Replace existing lines</label>
        @if (prev().length) {
          <div style="font-size:13px;margin-bottom:8px"><strong>{{valid()}}</strong> valid, <strong style="color:var(--dn)">{{prev().length - valid()}}</strong> with errors{{sum()}}
            {{prev().length - valid() ? ' â€” rows with errors will be skipped.' : ''}}</div>
          <div style="max-height:220px;overflow:auto;margin-bottom:12px"><table><thead><tr><th style="width:36px">#</th><th>Row</th><th>Status</th></tr></thead><tbody>
            @for (p of prev(); track $index) { <tr><td>{{$index + 1}}</td><td>{{p.raw}}</td>
              <td>@if (p.e.length) { <span class="chip c-dn">{{p.e.join('; ')}}</span> } @else { <span class="chip c-ok">OK</span> }</td></tr> }
          </tbody></table></div>
        } @else { <div style="font-size:12px;color:var(--txm);margin-bottom:12px">Choose a file or paste rows to preview them here.</div> }
        <div class="btn-grp"><button class="btn btn-p" (click)="apply()" [disabled]="!valid()">Import {{valid()}} line{{valid() === 1 ? '' : 's'}}</button>
          <button class="btn btn-s" (click)="close()">Cancel</button></div>
      </div></div>
  }`,
})
export class GlImportComponent {
  accs = input.required<Acct[]>();
  replace = false;
  key = signal<'jn' | 'gj' | null>(null);
  txt = signal('');
  done: ((lines: ImpLine[]) => void) | null = null;
  private prevS = signal<{ raw: string; e: string[]; line?: ImpLine }[]>([]);
  prev = this.prevS.asReadonly();
  valid = () => this.okLines().length;
  replaces = () => this.replace;

  help = () => importHelp[this.key() ?? 'jn'];

  open(k: 'jn' | 'gj', onDone: (lines: ImpLine[]) => void) {
    this.key.set(k); this.txt.set(''); this.prevS.set([]); this.replace = false;
    this.done = onDone;
  }
  close() { this.key.set(null); }
  file(inp: HTMLInputElement) {
    const f = inp.files?.[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => { this.txt.set(String(r.result).replace(/^ï»¿/, '')); this.preview(); };
    r.readAsText(f);
  }
  sum = () => {
    const ok = this.okLines(), dr = ok.reduce((t, l) => t + l.dr, 0), cr = ok.reduce((t, l) => t + l.cr, 0);
    return ` Â· Debits ${fmtR(dr)} Â· Credits ${fmtR(cr)} Â· ` + (Math.abs(dr - cr) < 0.005 && dr > 0 ? 'balanced' : 'out of balance by ' + fmtR(Math.abs(dr - cr)));
  };
  okLines = (): ImpLine[] => this.prevS().filter((p) => !p.e.length).map((p) => p.line!);
  preview() {
    const k = this.key(); if (!k) return;
    let rows = parseDelim(this.txt());
    if (rows.length && rows[0][0].toLowerCase().startsWith('account')) rows = rows.slice(1);
    const out: { raw: string; e: string[]; line?: ImpLine }[] = [];
    rows.slice(0, 500).forEach((r) => {
      const acc = matchAcc(r[0], this.accs());
      const e: string[] = [], dr = parseNum(r[2]), cr = parseNum(r[3]);
      if (!acc) e.push('Unknown account "' + (r[0] || '') + '"');
      if (isNaN(dr) || isNaN(cr) || dr < 0 || cr < 0) e.push('Debit/credit must be positive numbers');
      else if (((dr > 0) ? 1 : 0) === ((cr > 0) ? 1 : 0)) e.push('Enter either a debit or a credit');
      const line: ImpLine = { acc: acc?.code ?? '', nar: (r[1] || '').trim(), dr: dr > 0 ? dr : 0, cr: cr > 0 ? cr : 0, e };
      out.push({ raw: r.join(' | '), e, line });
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

  private toast = inject(ToastService);
}

// â”€â”€ General Journal: list + New Journal Entry (postJnl 2018â€“2024) â”€â”€
interface Jnl { id: string; date: string; ref: string; description: string; src: string; by: string; lines: { acc: string; acc_name: string; description: string; dr: number; cr: number }[]; }

@Component({
  selector: 'app-gl-jnl', imports: [FormsModule, GlImportComponent],
  template: `
  @if (!newing()) {
    <div class="card">
      <div class="notice"><i class="ti ti-info-circle"></i> IFRS double-entry. Debits must equal credits before posting.</div>
      <div style="display:flex;justify-content:flex-end;margin-bottom:10px">
        <button class="btn btn-p" (click)="newJnl()"><i class="ti ti-plus"></i> New Journal Entry</button></div>
      <table><thead><tr><th>Date</th><th>Ref</th><th>Description</th><th>Account</th><th class="tr">Debit</th><th class="tr">Credit</th><th>Posted By</th></tr></thead>
      <tbody>
        @for (j of list(); track j.id) { @for (l of j.lines; track $index) {
          <tr>
            <td>{{$index === 0 ? dayMon(j.date) : ''}}</td>
            <td>{{$index === 0 ? j.ref : ''}}</td>
            <td>{{$index === 0 ? j.description : ''}}</td>
            <td>{{l.acc}} â€” {{l.acc_name}}@if (l.description) { Â· {{l.description}} }</td>
            <td class="tr">{{l.dr ? fmtR(l.dr) : ''}}</td><td class="tr">{{l.cr ? fmtR(l.cr) : ''}}</td>
            <td>{{$index === 0 ? j.by : ''}}</td>
          </tr>
        } }
        @empty { <tr><td colspan="7" style="text-align:center;color:var(--txm)">No journals posted yet.</td></tr> }
      </tbody></table>
    </div>
  } @else {
    <div class="card">
      <div class="card-title">New Journal Entry</div>
      <div class="fr">
        <div class="fg"><label>Journal Date *</label><input type="date" [(ngModel)]="f.date"></div>
        <div class="fg"><label>Journal Ref #</label><input value="Auto (JNL-â€¦)" disabled></div></div>
      <div class="fr">
        <div class="fg"><label>Description *</label><input [(ngModel)]="f.desc" maxlength="200"></div></div>
      <table style="margin-top:10px"><thead><tr><th>Account</th><th>Narration</th><th class="tr">Debit</th><th class="tr">Credit</th></tr></thead>
      <tbody>
        @for (l of lines(); track $index; let i = $index) {
          <tr>
            <td><select style="min-width:220px" [(ngModel)]="l.acc">
              <option value="">â€” Select â€”</option>
              @for (a of accs(); track a.code) { <option [value]="a.code">{{a.code}} â€” {{a.name}}</option> }</select></td>
            <td><input [(ngModel)]="l.nar" maxlength="200"></td>
            <td><input type="number" style="width:120px" min="0" step="0.01" [(ngModel)]="l.dr" (ngModelChange)="calc()"></td>
            <td><input type="number" style="width:120px" min="0" step="0.01" [(ngModel)]="l.cr" (ngModelChange)="calc()"></td>
            <td><button class="btn btn-s btn-sm" type="button" (click)="rm(i)">âœ•</button></td></tr>
        }
      </tbody></table>
      <button class="btn btn-s btn-sm" style="margin-top:8px" (click)="add()"><i class="ti ti-plus"></i> Add line</button>
      <button class="btn btn-s btn-sm" style="margin-top:8px" (click)="import()"><i class="ti ti-file-import"></i> Import lines</button>
      <div style="margin-top:8px;display:flex;justify-content:flex-end">
        <table style="max-width:320px"><tbody>
          <tr><td>Totals</td><td class="tr">{{fmtR(dr())}}</td><td class="tr">{{fmtR(cr())}}</td></tr>
        </tbody></table></div>
      <div style="margin-top:6px" [style.color]="balanced() ? 'var(--txm)' : 'var(--dn)'">
        {{balanced() ? 'Enter debit and credit amounts' : 'Cannot post: debits must equal credits and be greater than zero.'}}</div>
      <div class="form-err" [style.display]="err() ? 'block' : 'none'">{{err()}}</div>
      <div class="btn-grp"><button class="btn btn-p" (click)="save()" [disabled]="busy()"><i class="ti ti-check"></i> Post Journal</button>
        <button class="btn btn-s" (click)="cancel()">Cancel</button></div>
      <app-gl-import [accs]="accs()" />
    </div>
  }`,
})
export class GlJnlComponent {
  fmtR = fmtR; dayMon = stkDate;
  private api = inject(ApiService);
  private router = inject(Router);
  private toast = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  imp = viewChild(GlImportComponent);
  import() { this.imp()?.open('jn', (lines) => this.applyImported(lines)); }
  // legacy applyImport 'jn' (2466/2495): drop blank rows first, then append â€” unless Replace is ticked
  applyImported(lines: ImpLine[]) {
    const keep = this.imp()!.replaces() ? [] : this.lines().filter((l) => l.acc || l.nar || Number(l.dr) > 0 || Number(l.cr) > 0);
    this.lines.set([...keep, ...lines.map((l) => ({ acc: l.acc, nar: l.nar, dr: l.dr, cr: l.cr }))]);
    if (!this.lines().length) this.add();
    this.cdr.detectChanges();
  }
  list = signal<Jnl[]>([]);
  accs = signal<Acct[]>([]);
  newing = signal(false); busy = signal(false); err = signal('');
  lines = signal<{ acc: string; nar: string; dr: number; cr: number }[]>([]);
  f = { date: todayIso(), desc: '' };

  constructor() {
    void this.reload();
    if (this.router.url.endsWith('/jnl/new')) this.prepareJnl(); // /gl/jnl/new deep-link = the entry form tab
  }
  async reload() {
    const [l, a] = await Promise.all([this.api.get<Jnl[]>('/gl/journals'), this.api.get<Acct[]>('/gl/accounts')]);
    this.list.set(l); this.accs.set(a); this.cdr.detectChanges();
  }
  add() { this.lines.update((x) => [...x, { acc: '', nar: '', dr: 0, cr: 0 }]); }
  rm(i: number) { this.lines.update((x) => x.filter((_, j) => j !== i)); this.calc(); }
  calc() { this.cdr.detectChanges(); }
  dr = () => this.lines().reduce((s, l) => s + Number(l.dr), 0);
  cr = () => this.lines().reduce((s, l) => s + Number(l.cr), 0);
  balanced = () => Math.abs(this.dr() - this.cr()) < 0.005 && this.dr() > 0;
  prepareJnl() { this.f = { date: todayIso(), desc: '' }; this.lines.set([{ acc: '', nar: '', dr: 0, cr: 0 }, { acc: '', nar: '', dr: 0, cr: 0 }]); this.err.set(''); this.newing.set(true); }
  newJnl() { this.prepareJnl(); this.cdr.detectChanges(); }
  cancel() { this.newing.set(false); this.cdr.detectChanges(); }
  private cd() { this.cdr.detectChanges(); }

  async save() {
    this.err.set('');
    try {
      const r = await this.api.post<{ ref: string }>('/gl/journals', {
        date: this.f.date, desc: this.f.desc,
        lines: this.lines().filter((l) => l.acc).map((l) => ({ acc: l.acc, nar: l.nar, dr: Number(l.dr) || 0, cr: Number(l.cr) || 0 })),
      });
      this.toast.show('Journal ' + r.ref + ' posted.');
      this.newing.set(false); await this.reload();
    } catch (e) { this.err.set((e as ApiError).message); this.cd(); }
  }
}

// â”€â”€ Journal Batches (saveBatch + postOpen, persisted status) â”€â”€
interface Batch { id: string; ref: string; date: string; description: string; status: string; lines: number; dr: number; cr: number; }

@Component({
  selector: 'app-gl-jbatch', imports: [FormsModule, GlImportComponent],
  template: `
  @if (!newing()) {
    <div class="card">
      <div class="notice"><i class="ti ti-info-circle"></i> IFRS double-entry. Debits must equal credits before posting.</div>
      <div style="display:flex;justify-content:flex-end;margin-bottom:10px">
        <button class="btn btn-p" (click)="newBatch()"><i class="ti ti-plus"></i> New Journal Batch</button></div>
      <table><thead><tr><th>Batch Ref</th><th>Date</th><th>Description</th><th class="tr">Lines</th><th class="tr">Total Debits</th><th>Status</th><th style="width:120px">Action</th></tr></thead>
      <tbody>
        @for (b of list(); track b.id) {
          <tr><td>{{b.ref}}</td><td>{{dayMon(b.date)}}</td><td>{{b.description}}</td><td class="tr">{{b.lines}}</td><td class="tr">{{fmtR(b.dr)}}</td>
            <td><span class="chip" [class.c-ok]="b.status === 'Posted'" [class.c-wn]="b.status !== 'Posted'">{{b.status}}</span></td>
            <td>@if (b.status === 'Open') { <button class="btn btn-s btn-sm" (click)="post(b)">Post</button> }</td></tr>
        } @empty { <tr><td colspan="7" style="text-align:center;color:var(--txm)">No batches yet.</td></tr> }
      </tbody></table>
      <div class="form-err" [style.display]="err() ? 'block' : 'none'">{{err()}}</div>
    </div>
  } @else {
    <div class="card">
      <div class="card-title">New General Ledger Journal Batch</div>
      <div class="fr">
        <div class="fg"><label>Batch Ref</label><input value="Auto (GJB-â€¦)" disabled></div>
        <div class="fg"><label>Batch Date *</label><input type="date" [(ngModel)]="f.date"></div></div>
      <div class="fr">
        <div class="fg"><label>Description *</label><input [(ngModel)]="f.desc" maxlength="200" placeholder="e.g. March month-end adjustments"></div></div>
      <table style="margin-top:10px"><thead><tr><th>Account</th><th>Narration</th><th class="tr">Debit</th><th class="tr">Credit</th></tr></thead>
      <tbody>
        @for (l of lines(); track $index; let i = $index) {
          <tr>
            <td><select style="min-width:220px" [(ngModel)]="l.acc">
              <option value="">â€” Select â€”</option>
              @for (a of accs(); track a.code) { <option [value]="a.code">{{a.code}} â€” {{a.name}}</option> }</select></td>
            <td><input [(ngModel)]="l.nar" maxlength="200"></td>
            <td><input type="number" style="width:120px" min="0" step="0.01" [(ngModel)]="l.dr" (ngModelChange)="calc()"></td>
            <td><input type="number" style="width:120px" min="0" step="0.01" [(ngModel)]="l.cr" (ngModelChange)="calc()"></td>
            <td><button class="btn btn-s btn-sm" type="button" (click)="rm(i)">âœ•</button></td></tr>
        }
      </tbody></table>
      <button class="btn btn-s btn-sm" style="margin-top:8px" (click)="add()"><i class="ti ti-plus"></i> Add line</button>
      <button class="btn btn-s btn-sm" style="margin-top:8px" (click)="import()"><i class="ti ti-file-import"></i> Import lines</button>
      <div style="margin-top:8px;display:flex;justify-content:flex-end">
        <table style="max-width:320px"><tbody>
          <tr><td>Totals</td><td class="tr">{{fmtR(dr())}}</td><td class="tr">{{fmtR(cr())}}</td></tr>
        </tbody></table></div>
      <div style="margin-top:6px" [style.color]="balanced() ? 'var(--txm)' : 'var(--dn)'">
        {{balanced() ? 'Ready to post' : 'Debits and credits are out of balance â€” Save as Open to keep working on it.'}}</div>
      <div class="form-err" [style.display]="err() ? 'block' : 'none'">{{err()}}</div>
      <div class="btn-grp"><button class="btn btn-p" (click)="save('Posted')" [disabled]="busy()"><i class="ti ti-check"></i> Post Batch</button>
        <button class="btn btn-s" (click)="save('Open')" [disabled]="busy()"><i class="ti ti-inbox"></i> Save as Open</button>
        <button class="btn btn-s" (click)="cancel()">Cancel</button></div>
      <app-gl-import [accs]="accs()" />
    </div>
  }`,
})
export class GlJbatchComponent {
  fmtR = fmtR; dayMon = stkDate;
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private cdr = inject(ChangeDetectorRef);
  imp = viewChild(GlImportComponent);
  import() { this.imp()?.open('gj', (lines) => this.applyImported(lines)); }
  applyImported(lines: ImpLine[]) {
    const keep = this.imp()!.replaces() ? [] : this.lines().filter((l) => l.acc || l.nar || Number(l.dr) > 0 || Number(l.cr) > 0);
    this.lines.set([...keep, ...lines.map((l) => ({ acc: l.acc, nar: l.nar, dr: l.dr, cr: l.cr }))]);
    if (!this.lines().length) this.add();
    this.cdr.detectChanges();
  }
  list = signal<Batch[]>([]);
  accs = signal<Acct[]>([]);
  newing = signal(false); busy = signal(false); err = signal('');
  lines = signal<{ acc: string; nar: string; dr: number; cr: number }[]>([]);
  f = { date: todayIso(), desc: '' };

  constructor() { void this.reload(); }
  async reload() {
    const [l, a] = await Promise.all([this.api.get<Batch[]>('/gl/batches'), this.api.get<Acct[]>('/gl/accounts')]);
    this.list.set(l); this.accs.set(a); this.cdr.detectChanges();
  }
  add() { this.lines.update((x) => [...x, { acc: '', nar: '', dr: 0, cr: 0 }]); }
  rm(i: number) { this.lines.update((x) => x.filter((_, j) => j !== i)); this.calc(); }
  calc() { this.cdr.detectChanges(); }
  dr = () => this.lines().reduce((s, l) => s + Number(l.dr), 0);
  cr = () => this.lines().reduce((s, l) => s + Number(l.cr), 0);
  balanced = () => Math.abs(this.dr() - this.cr()) < 0.005 && this.dr() > 0;
  newBatch() { this.f = { date: todayIso(), desc: '' }; this.lines.set([{ acc: '', nar: '', dr: 0, cr: 0 }, { acc: '', nar: '', dr: 0, cr: 0 }]); this.err.set(''); this.newing.set(true); this.cdr.detectChanges(); }
  cancel() { this.newing.set(false); this.cdr.detectChanges(); }

  async save(status: 'Posted' | 'Open') {
    this.err.set('');
    try {
      const r = await this.api.post<{ ref: string }>('/gl/batches', {
        date: this.f.date, desc: this.f.desc, status,
        lines: this.lines().filter((l) => l.acc).map((l) => ({ acc: l.acc, nar: l.nar, dr: Number(l.dr) || 0, cr: Number(l.cr) || 0 })),
      });
      this.toast.show('Batch ' + r.ref + (status === 'Posted' ? ' posted.' : ' saved open.'));
      this.newing.set(false); await this.reload();
    } catch (e) { this.err.set((e as ApiError).message); this.cdr.detectChanges(); }
  }
  async post(b: Batch) {
    this.err.set('');
    try { await this.api.patch('/gl/batches/' + b.id + '/post', {}); this.toast.show('Batch ' + b.ref + ' posted.'); await this.reload(); }
    catch (e) { this.err.set((e as ApiError).message); this.cdr.detectChanges(); }
  }
}

// â”€â”€ General Ledger Account Enquiry (glEnqSync + renderEnq) â”€â”€
@Component({
  selector: 'app-gl-enq', imports: [FormsModule],
  template: `
  <div class="card" style="margin-bottom:12px"><div class="card-title">General Ledger Account Enquiry</div>
    <div class="fr">
      <div class="fg"><label>Account</label><select [(ngModel)]="code" (ngModelChange)="load()">
        <option value="">â€” Select â€”</option>
        @for (a of accs(); track a.code) { <option [value]="a.code">{{a.code}} â€” {{a.name}}</option> }</select></div>
      <div class="fg"><label>From date</label><input type="date" [(ngModel)]="from" (ngModelChange)="load()"></div>
      <div class="fg"><label>To date</label><input type="date" [(ngModel)]="to" (ngModelChange)="load()"></div></div></div>
  @if (dateErr()) { <div class="card" style="color:var(--dn)">The To date cannot be before the From date.</div> }
  @if (d() && !dateErr()) {
    <div class="st-r3">
      <div class="stat-card"><div class="stat-lbl">Opening Balance</div><div class="stat-val">{{fmtR(dd().opening)}}</div><div class="stat-sub">Start of period</div></div>
      <div class="stat-card"><div class="stat-lbl">Movement</div><div class="stat-val">{{fmtR(mvAmt())}}</div><div class="stat-sub">{{mvLabel()}}</div></div>
      <div class="stat-card"><div class="stat-lbl">Closing Balance</div><div class="stat-val" style="color:var(--wn)">{{fmtR(closing())}}</div><div class="stat-sub">{{balLabel()}}</div></div>
    </div>
    <div class="card"><table><thead><tr><th>Date</th><th>Reference</th><th>Description</th><th class="tr">Debit</th><th class="tr">Credit</th><th class="tr">Balance</th></tr></thead>
    <tbody>
      @if (!from) { <tr><td>{{stkDate(first())}}</td><td>Opening Balance</td><td></td><td></td><td></td><td class="tr">{{fmtR(dd().opening)}}</td></tr> }
      @for (r of dd().rows; track $index) {
        <tr><td>{{stkDate(r.date)}}</td><td>{{r.ref}}</td><td>{{r.desc}}</td>
          <td class="tr">{{r.dr ? fmtR(r.dr) : ''}}</td><td class="tr">{{r.cr ? fmtR(r.cr) : ''}}</td><td class="tr">{{fmtR(r.bal)}}</td></tr>
      }
      @if (dd().rows.length === 0) { <tr><td colspan="6" style="text-align:center;color:var(--txm)">No transactions this period.</td></tr> }
      <tr class="tg"><td colspan="5">Closing Balance</td><td class="tr">{{fmtR(closing())}}</td></tr>
    </tbody></table></div>
  }`,
})
export class GlEnqComponent {
  fmtR = fmtR; stkDate = stkDate;
  private api = inject(ApiService);
  private cdr = inject(ChangeDetectorRef);
  accs = signal<Acct[]>([]);
  code = ''; from = ''; to = '';
  private r = signal<{ code: string; name: string; open: number; side: string; opening: number; rows: { date: string; ref: string; desc: string; dr: number; cr: number; bal: number }[]; closing: number } | null>(null);
  d = () => this.r();
  dd = () => this.r()!;

  constructor() { void this.reload(); }
  async reload() { this.accs.set(await this.api.get<Acct[]>('/gl/accounts')); this.cdr.detectChanges(); }
  closing = () => this.r()?.closing ?? 0;
  first = () => this.r()?.rows?.[0]?.date ?? '';
  dateErr = () => !!this.from && !!this.to && this.to < this.from;
  diff = () => (this.r() ? this.closing() - this.r()!.opening : 0);
  mvAmt = () => Math.abs(this.closing() - (this.r()?.opening ?? 0));
  mvLabel = () => {
    const s = this.r()?.side === 'dr';
    const pos = this.diff() >= 0;
    return pos ? (s ? 'Net debit movement' : 'Net credit movement') : (s ? 'Net credit movement' : 'Net debit movement');
  };
  balLabel = () => {
    const dr = this.r()?.side === 'dr';
    return this.closing() >= 0 ? (dr ? 'Debit balance' : 'Credit balance') : (dr ? 'Credit balance' : 'Debit balance');
  };
  async load() {
    if (this.dateErr() || !this.code) { this.r.set(null); this.cdr.detectChanges(); return; }
    const qs = this.from || this.to ? '?from=' + this.from + '&to=' + this.to : '';
    this.r.set(await this.api.get('/gl/accounts/' + this.code + '/ledger' + qs)); this.cdr.detectChanges();
  }
}

// â”€â”€ Journal Enquiry (filterJ â€” flat line listing) â”€â”€
@Component({
  selector: 'app-gl-jenq', imports: [FormsModule],
  template: `
  <div class="card">
    <div class="card-title">Journal Enquiry</div>
    <div class="fr">
      <div class="fg"><label>From date</label><input type="date" [(ngModel)]="from" (ngModelChange)="reload()"></div>
      <div class="fg"><label>To date</label><input type="date" [(ngModel)]="to" (ngModelChange)="reload()"></div>
      <div class="fg"><label>Search reference or description</label><input placeholder="e.g. payroll, JNL-088" [(ngModel)]="q"></div></div>
    <table><thead><tr><th>Date</th><th>Ref</th><th>Description</th><th>Account</th><th class="tr">Debit</th><th class="tr">Credit</th></tr></thead>
    <tbody>
      @for (r of filtered(); track $index) {
        <tr><td>{{dayMon(r.date)}}</td><td>{{r.ref}}</td><td>{{r.description}}@if (r.nar) { Â· {{r.nar}} }</td>
          <td>{{r.acc}} â€” {{r.acc_name}}</td><td class="tr">{{r.dr ? fmtR(r.dr) : ''}}</td><td class="tr">{{r.cr ? fmtR(r.cr) : ''}}</td></tr>
      } @empty { <tr><td colspan="6" style="text-align:center;color:var(--txm)">No posted journal lines match.</td></tr> }
    </tbody></table>
  </div>`,
})
export class GlJenqComponent {
  fmtR = fmtR; dayMon = stkDate;
  private api = inject(ApiService);
  private cdr = inject(ChangeDetectorRef);
  rows = signal<{ date: string; ref: string; description: string; nar: string; acc: string; acc_name: string; dr: number; cr: number }[]>([]);
  q = ''; from = ''; to = '';

  constructor() { void this.reload(); }
  async reload() {
    const qs = '?from=' + this.from + '&to=' + this.to;
    this.rows.set(await this.api.get('/gl/journal-lines' + qs)); this.cdr.detectChanges();
  }
  filtered = () => { // ponytail: plain accessor â€” computed would cache on q (untracked plain prop) and never re-filter
    const s = this.q.toLowerCase();
    return this.rows().filter((r) => !s || (r.ref + ' ' + r.description + ' ' + r.nar).toLowerCase().includes(s));
  };
}

