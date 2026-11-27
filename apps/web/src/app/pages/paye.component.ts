import { Component, inject } from '@angular/core';
import { AuthStore } from '../core/auth.store';

// PAYE & Payroll — verbatim port of legacy page-paye (1214-1236) demo content.
@Component({
  selector: 'app-paye',
  template: `
  <div class="page-title">PAYE &amp; Payroll</div>
  <div class="page-sub">Income Tax Act 58/1962 — Fourth Schedule</div>
  @if (auth.company()?.seed === 'demo') {
  <div class="notice n-wn"><i class="ti ti-alert-triangle"></i> EMP201 March 2025 due <strong>7 April 2025</strong>. PAYE: R 38,240 · UIF: R 4,120 · SDL: R 924</div>
  <div class="card" style="margin-bottom:16px">
    <div class="card-title">Payroll Summary — March 2025</div>
    <div class="pe"><div class="av" style="background:#e3f2fd;color:#1a5276">TM</div><div style="flex:1"><div style="font-size:13px;font-weight:700">Thabo Mokoena</div><div style="font-size:12px;color:var(--txm)">Senior Developer</div></div><div style="text-align:right"><div style="font-weight:700">R 35,000</div><div style="font-size:11px;color:var(--txm)">PAYE: R 7,425 · UIF: R 175</div></div><span class="chip c-ok" style="margin-left:12px">Paid</span></div>
    <div class="pe"><div class="av" style="background:#fce4ec;color:#880e4f">NS</div><div style="flex:1"><div style="font-size:13px;font-weight:700">Nomsa Sithole</div><div style="font-size:12px;color:var(--txm)">Finance Manager</div></div><div style="text-align:right"><div style="font-weight:700">R 28,500</div><div style="font-size:11px;color:var(--txm)">PAYE: R 5,100 · UIF: R 143</div></div><span class="chip c-ok" style="margin-left:12px">Paid</span></div>
    <div class="pe"><div class="av" style="background:#e8f5e9;color:#1b5e20">PD</div><div style="flex:1"><div style="font-weight:700;font-size:13px">Pieter de Wet</div><div style="font-size:12px;color:var(--txm)">Sales Director</div></div><div style="text-align:right"><div style="font-weight:700">R 42,000</div><div style="font-size:11px;color:var(--txm)">PAYE: R 10,290 · UIF: R 210</div></div><span class="chip c-wn" style="margin-left:12px">Pending</span></div>
  </div>
  }
  <div class="card"><div class="card-title">2025 Tax Brackets</div>
    <table><thead><tr><th>Taxable Income (annual)</th><th>Rate</th><th>Rebates</th><th>Threshold</th></tr></thead>
    <tbody>
      <tr><td>R 1 – R 237,100</td><td>18%</td><td>Primary: R 17,235</td><td>R 95,750 (&lt;65)</td></tr>
      <tr><td>R 237,101 – R 370,500</td><td>26%</td><td>+Secondary: R 9,444</td><td>R 148,217 (65–74)</td></tr>
      <tr><td>R 370,501 – R 512,800</td><td>31%</td><td>+Tertiary: R 3,145</td><td>R 165,689 (75+)</td></tr>
      <tr><td>R 512,801 – R 673,000</td><td>36%</td><td>—</td><td>—</td></tr>
      <tr><td>R 673,001 – R 857,900</td><td>39%</td><td>—</td><td>—</td></tr>
      <tr><td>R 857,901 – R 1,817,000</td><td>41%</td><td>—</td><td>—</td></tr>
      <tr><td>R 1,817,001+</td><td>45%</td><td>—</td><td>—</td></tr>
    </tbody></table>
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--bl);font-size:12px;color:var(--txm)">UIF: 1% employee + 1% employer (max R 177.12/month) · SDL: 1% of leviable remuneration · ETI available for qualifying employers</div>
  </div>`,
})
export class PayeComponent {
  auth = inject(AuthStore);
}
