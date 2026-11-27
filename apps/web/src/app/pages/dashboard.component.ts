import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService, ToastService } from '../core/api';
import { AuthStore } from '../core/auth.store';
import { fmtR, fmtD, fmtN } from '../core/fmt';

// Dashboard — port of dashFin (5287) figures (server), renderDash (5299) + renderRatios (5271).
interface Ratio { v: number | null; ok: boolean | null }
interface Dash {
  fys: { id: string; name: string; current: boolean }[];
  fy: { id: string; name: string; start: string; end: string } | null;
  mode: string; from: string; to: string;
  kpi: { revenue: number; expAll: number; net: number; vat: number; expPct: number | null; marginPct: number | null };
  bars: { label: string; amt: number }[];
  pos: { cash: number; ar: number; ap: number; vat: number; eq: number };
  topCust: { code: string; name: string; bal: number }[];
  topExp: { code: string; name: string; amt: number }[];
  ratios: {
    days: number | null; basis: string;
    current: Ratio; quick: Ratio; cashRatio: Ratio;
    dso: Ratio; dpo: Ratio; dio: Ratio; ccc: Ratio;
    gm: Ratio; om: Ratio; nm: Ratio; roe: Ratio;
    de: Ratio; er: Ratio; wc: number;
  };
}
type RatioRow = { name: string; val: string; hint: string; ok?: boolean | null };

@Component({
  selector: 'app-dashboard',
  imports: [FormsModule],
  template: `
  <div class="page-title">Dashboard</div>
  <div class="page-sub"><span class="co-name">{{auth.company()?.name}}</span> — {{lbl() || 'No financial year'}}</div>
  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:4px 0 16px">
    <button class="btn btn-s btn-sm" (click)="step(-1)" title="Previous financial year"><i class="ti ti-chevron-left"></i></button>
    <select [ngModel]="fyId()" (ngModelChange)="setFy($event)" style="width:190px">
      @for (f of F()?.fys ?? []; track f.id) { <option [value]="f.id">{{f.name}}@if (f.current) { (current) }</option> }
    </select>
    <button class="btn btn-s btn-sm" (click)="step(1)" title="Next financial year"><i class="ti ti-chevron-right"></i></button>
    <select [ngModel]="mode()" (ngModelChange)="setMode($event)" style="width:180px">
      <option value="ytd">Year to date</option><option value="fy">Full financial year</option>
    </select>
    <button class="btn btn-s btn-sm" (click)="current()"><i class="ti ti-calendar"></i> Current FY</button>
  </div>
  @if (F(); as F2) {
  <div class="g4">
    <div class="kpi"><div class="kpi-lbl">Revenue ({{F2.mode==='ytd'?'YTD':'FY'}})</div><div class="kpi-val">{{f(F2.kpi.revenue)}}</div><div class="kpi-sub"></div></div>
    <div class="kpi"><div class="kpi-lbl">Expenses ({{F2.mode==='ytd'?'YTD':'FY'}})</div><div class="kpi-val">{{f(F2.kpi.expAll)}}</div><div class="kpi-sub">{{expPct() !== null ? expPct() + '% of revenue' : ''}}</div></div>
    <div class="kpi"><div class="kpi-lbl">Net Profit ({{F2.mode==='ytd'?'YTD':'FY'}})</div>
      <div class="kpi-val" [style.color]="F2.kpi.net >= 0 ? 'var(--ok)' : 'var(--dn)'">{{f(F2.kpi.net)}}</div>
      <div class="kpi-sub">{{F2.kpi.revenue ? 'Margin ' + marginPct() + '% (after 27% tax)' : ''}}</div></div>
    <div class="kpi"><div class="kpi-lbl">VAT Liability</div>
      <div class="kpi-val" [style.color]="F2.kpi.vat > 0 ? 'var(--wn)' : ''">{{f(F2.kpi.vat)}}</div>
      <div class="kpi-sub">{{F2.kpi.vat > 0 ? 'Output − input VAT, payable' : F2.kpi.vat < 0 ? 'Refundable' : ''}}</div></div>
  </div>
  <div class="g2">
    <div class="card"><div class="card-title">Revenue by Month</div>
      <div class="mc">
        @for (b of F2.bars; track $index) {
          <div class="bar" [title]="b.label + ': ' + f(b.amt)" [style.height.%]="barH(b.amt, F2)"></div>
        }
      </div>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--txm);margin-top:6px">
        @for (b of F2.bars; track $index) { <span>{{b.label}}</span> }
      </div></div>
    <div class="card"><div class="card-title">Financial Position <span style="font-weight:400;font-size:12px;color:var(--txm)">as at {{fmtD(F2.to, true)}}</span></div>
      <div class="rr"><div class="rr-name">Cash at bank</div><div class="rr-val">{{f(F2.pos.cash)}}</div></div>
      <div class="rr"><div class="rr-name">Debtors (receivables)</div><div class="rr-val">{{f(F2.pos.ar)}}</div></div>
      <div class="rr"><div class="rr-name">Creditors (payables)</div><div class="rr-val">{{f(F2.pos.ap)}}</div></div>
      <div class="rr"><div class="rr-name">VAT payable / (refundable)</div><div class="rr-val" [style.color]="F2.pos.vat > 0 ? 'var(--wn)' : ''">{{f(F2.pos.vat)}}</div></div>
      <div class="rr" style="border:none"><div class="rr-name" style="font-weight:700">Equity</div><div class="rr-val">{{f(F2.pos.eq)}}</div></div></div>
  </div>
  <div class="g2">
    <div class="card"><div class="card-title">Outstanding Customer Balances</div>
      <table><thead><tr><th>Client</th><th class="tr">Balance</th></tr></thead><tbody>
        @if (F2.topCust.length) { @for (c of F2.topCust; track c.code) {
          <tr><td>{{c.name}}</td><td class="tr">{{f(c.bal)}}</td></tr> } }
        @else { <tr><td colspan="2" style="text-align:center;color:var(--txm)">No outstanding balances.</td></tr> }
      </tbody></table></div>
    <div class="card"><div class="card-title">Top Expenses <span style="font-weight:400;font-size:12px;color:var(--txm)">{{fyName()}}</span></div>
      <table><thead><tr><th>Account</th><th class="tr">Amount</th></tr></thead><tbody>
        @if (F2.topExp.length) { @for (x of F2.topExp; track x.code) {
          <tr><td>{{x.code}} — {{x.name}}</td><td class="tr">{{f(x.amt)}}</td></tr> } }
        @else { <tr><td colspan="2" style="text-align:center;color:var(--txm)">No expenses in this period.</td></tr> }
      </tbody></table></div>
  </div>
  <div class="card-title" style="margin:8px 0 10px;font-size:15px">Key Ratios <span style="font-weight:400;font-size:12px;color:var(--txm)">Based on {{F2.ratios.basis}} ({{days()}} days)</span></div>
  <div class="g2">
    @for (card of ratioCards(F2.ratios); track card.title) {
      <div class="card" style="margin:0"><div class="card-title">{{card.title}}
        @for (r of card.rows; track r.name) {
          <div class="rr"><div><div class="rr-name">{{r.name}}</div><div class="rr-desc">{{r.hint}}</div></div>
            <div style="text-align:right"><div class="rr-val">{{r.val}}</div>
              @if (r.ok !== undefined && r.ok !== null) {
                <span class="chip" [class.c-ok]="r.ok" [class.c-wn]="!r.ok" style="margin-top:2px">{{r.ok ? 'Healthy' : 'Watch'}}</span>
              }
            </div></div>
        }
      </div></div>
    }
  </div>
  }`,
})
export class DashboardComponent {
  auth = inject(AuthStore);
  api = inject(ApiService);
  toast = inject(ToastService);
  Math = Math;
  fmtD = fmtD;
  // legacy renderDash (5300): tiny values read as zero
  f = (n: number) => fmtR(Math.abs(n) < 0.005 ? 0 : n);

  F = signal<Dash | null>(null);
  fyId = signal('');
  mode = signal<'ytd' | 'fy'>('ytd');

  ngOnInit() { void this.load(); }

  setFy(id: string) { this.fyId.set(id); void this.load(); }
  setMode(m: 'ytd' | 'fy') { this.mode.set(m); void this.load(); }
  current() { const f0 = this.F()?.fys?.find((x) => x.current); if (f0) this.fyId.set(f0.id); this.mode.set('ytd'); void this.load(); }

  async step(n: number) {
    const fys = this.F()?.fys ?? [];
    const i = fys.findIndex((x) => x.id === this.fyId()), j = i + n;
    if (j < 0 || j >= fys.length) { this.toast.show(n < 0 ? 'This is the earliest financial year.' : 'This is the latest financial year.'); return; }
    this.fyId.set(fys[j].id); void this.load();
  }

  async load() {
    try {
      const q = `?${this.fyId() ? 'fy=' + this.fyId() + '&' : ''}mode=${this.mode()}`;
      const F2 = await this.api.get<Dash>(`/dash${q}`);
      if (!this.fyId() && F2.fy) this.fyId.set(F2.fy.id); // first load: reflect the server-picked FY
      this.F.set(F2);
    } catch { /* 401 handled by the interceptor */ }
  }

  lbl() {
    const F2 = this.F(); if (!F2?.fy) return '';
    return (F2.mode === 'ytd' ? 'Year to date · ' : '') + F2.fy.name + ' (' + fmtD(F2.from, true) + ' – ' + fmtD(F2.to, true) + ')';
  }
  fyName = () => this.F()?.fy?.name ?? '';
  expPct = () => this.F()?.kpi.expPct ?? 0;
  marginPct = () => this.F()?.kpi.marginPct ?? 0;
  days = () => this.F()?.ratios.days ?? 365;
  barH = (amt: number, F2: Dash) => { const mx = Math.max(1, ...F2.bars.map((b) => b.amt)); return Math.max(2, Math.round(amt / mx * 100)); };

  // renderRatios (5272-5282)
  private rr = (name: string, val: string, hint: string, ok?: boolean | null): RatioRow => ({ name, val, hint, ok });
  private ratioRow = (r: Ratio | undefined, fmt: (v: number) => string) => {
    const v = r?.v;
    return v == null ? '—' : fmt(v);
  };
  ratioCards(r: Dash['ratios']) {
    const d2 = (v: number) => v.toFixed(2), d1 = (v: number) => v.toFixed(1) + ' days';
    const pc = (v: number) => (v * 100).toFixed(1) + '%';
    const card = (title: string, rows: RatioRow[]) => ({ title, rows });
    return [
      card('Liquidity', [
        this.rr('Current ratio', this.ratioRow(r.current, d2), 'Current assets ÷ current liabilities', r.current?.ok),
        this.rr('Quick ratio', this.ratioRow(r.quick, d2), '(Current assets − inventory) ÷ current liabilities', r.quick?.ok),
        this.rr('Cash ratio', this.ratioRow(r.cashRatio, d2), 'Cash ÷ current liabilities', r.cashRatio?.ok),
      ]),
      card('Working capital efficiency', [
        this.rr('Debtors days', this.ratioRow(r.dso, d1), 'Receivables ÷ revenue × days', r.dso?.ok),
        this.rr('Creditors days', this.ratioRow(r.dpo, d1), 'Payables ÷ cost of sales × days', undefined),
        this.rr('Stock days', this.ratioRow(r.dio, d1), 'Inventory ÷ cost of sales × days', undefined),
        this.rr('Cash conversion cycle', this.ratioRow(r.ccc, d1), 'Debtors days + stock days − creditors days', r.ccc?.ok),
      ]),
      card('Profitability', [
        this.rr('Gross profit margin', this.ratioRow(r.gm, pc), 'Gross profit ÷ revenue', r.gm?.ok),
        this.rr('Operating profit margin', this.ratioRow(r.om, pc), 'Operating profit ÷ revenue', r.om?.ok),
        this.rr('Net profit margin', this.ratioRow(r.nm, pc), 'Profit after tax ÷ revenue', r.nm?.ok),
        this.rr('Return on equity', this.ratioRow(r.roe, pc), 'Profit after tax ÷ equity (for the period)', undefined),
      ]),
      card('Solvency', [
        this.rr('Debt-to-equity', this.ratioRow(r.de, d2), 'Total liabilities ÷ equity', r.de?.ok),
        this.rr('Equity ratio', this.ratioRow(r.er, pc), 'Equity ÷ total assets', r.er?.ok),
        this.rr('Working capital', fmtN(r.wc), 'Current assets − current liabilities', r.wc > 0),
      ]),
    ];
  }
}
