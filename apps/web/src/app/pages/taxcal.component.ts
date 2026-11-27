import { Component } from '@angular/core';

// Tax Calendar — verbatim port of legacy page-taxcal (1239-1265) demo content.
@Component({
  selector: 'app-taxcal',
  template: `
  <div class="page-title">Tax Calendar 2025</div>
  <div class="page-sub">SARS key submission &amp; payment dates</div>
  <div class="g2">
    <div class="card"><div class="card-title">April 2025 <span class="cbdg bdg-dn">2 Urgent</span></div>
      <div class="cal-i"><div class="cal-d"><div class="cal-dd" style="color:var(--dn)">7</div><div class="cal-mm">Apr</div></div><div><div style="font-weight:700;font-size:13px">EMP201 — PAYE/UIF/SDL</div><div style="font-size:12px;color:var(--txm)">Monthly payroll via eFiling</div></div><span class="chip c-dn" style="margin-left:auto">Urgent</span></div>
      <div class="cal-i"><div class="cal-d"><div class="cal-dd" style="color:var(--wn)">30</div><div class="cal-mm">Apr</div></div><div><div style="font-weight:700;font-size:13px">VAT Return (Feb/Mar 2025)</div><div style="font-size:12px;color:var(--txm)">Category B — 2-month period</div></div><span class="chip c-wn" style="margin-left:auto">Due</span></div>
    </div>
    <div class="card"><div class="card-title">May – Aug 2025</div>
      <div class="cal-i"><div class="cal-d"><div class="cal-dd">7</div><div class="cal-mm">May</div></div><div><div style="font-weight:700;font-size:13px">EMP201 — April PAYE</div><div style="font-size:12px;color:var(--txm)">Monthly payroll submission</div></div><span class="chip c-gr" style="margin-left:auto">Upcoming</span></div>
      <div class="cal-i"><div class="cal-d"><div class="cal-dd">30</div><div class="cal-mm">Jun</div></div><div><div style="font-weight:700;font-size:13px">EMP501 Annual Recon</div><div style="font-size:12px;color:var(--txm)">IRP5 / IT3(a) reconciliation</div></div><span class="chip c-gr" style="margin-left:auto">Upcoming</span></div>
      <div class="cal-i"><div class="cal-d"><div class="cal-dd">31</div><div class="cal-mm">Aug</div></div><div><div style="font-weight:700;font-size:13px">Provisional Tax IRP6 (2nd)</div><div style="font-size:12px;color:var(--txm)">2nd provisional payment</div></div><span class="chip c-gr" style="margin-left:auto">Future</span></div>
    </div>
  </div>
  <div class="card"><div class="card-title">Annual Compliance Reference</div>
    <table><thead><tr><th>Return / Form</th><th>Deadline</th><th>Frequency</th><th>Late Penalty</th></tr></thead>
    <tbody>
      <tr><td>EMP201 — PAYE/UIF/SDL</td><td>7th of following month</td><td>Monthly</td><td>10% + interest</td></tr>
      <tr><td>VAT201 Return (Cat B)</td><td>Last day of month after period</td><td>Bi-monthly</td><td>10% + interest</td></tr>
      <tr><td>Corporate Income Tax (ITR14)</td><td>12 months after year-end</td><td>Annual</td><td>R 250/month</td></tr>
      <tr><td>Provisional Tax IRP6 (1st)</td><td>6 months into tax year</td><td>Bi-annual</td><td>20% if &lt;80% of correct</td></tr>
      <tr><td>Provisional Tax IRP6 (2nd)</td><td>Financial year-end</td><td>Bi-annual</td><td>20% if &lt;80% of correct</td></tr>
      <tr><td>EMP501 Annual Recon</td><td>31 May</td><td>Annual</td><td>R 100/emp/month</td></tr>
      <tr><td>Dividends Tax (DT02)</td><td>Last day of month after payment</td><td>Per dividend</td><td>10% + interest</td></tr>
    </tbody></table>
  </div>`,
})
export class TaxcalComponent {}
