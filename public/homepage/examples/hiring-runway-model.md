---
title: Hiring two engineers - runway and burn scenarios
cells-tabs: tabbed
---

# Hiring two senior engineers: runway and burn scenarios

With **$1.2M in cash**, **$45k/mo in revenue** growing 6% per month, and **$108k/mo in existing costs**, hiring two senior engineers immediately ($204k/yr loaded each, or +$34k/mo combined) leaves **$301k** in the bank at month 12. Waiting until month 6 leaves **$505k** at month 12 while still adding both engineers inside the year.

All numbers below are illustrative. Adjust existing finances or set each new hire's loaded annual salary independently in the simulator below (drag Engineer 2 to `$0` to model a single hire).

## Interactive runway simulator

~~~sdoc-app
<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Hiring runway simulator</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 14px; background: #ffffff; color: #1b1815; font-family: Inter, system-ui, sans-serif; }
    .controls { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-bottom: 12px; }
    @media (max-width: 560px) { .controls { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .ctrl { background: #f8f7f5; border: 1px solid #e7e2da; border-radius: 10px; padding: 9px 11px; }
    .ctrl-head { display: flex; justify-content: space-between; align-items: baseline; font-size: 12px; color: #56504a; margin-bottom: 5px; gap: 6px; }
    .ctrl-head strong { font-size: 13.5px; color: #1b1815; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .ctrl-sub { font-size: 11px; color: #6b645c; margin-top: 2px; font-variant-numeric: tabular-nums; }
    input[type="range"] { width: 100%; accent-color: #2563eb; cursor: pointer; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 10px; margin-bottom: 12px; }
    .stat { border: 1px solid #e7e2da; border-radius: 10px; padding: 10px 12px; background: #ffffff; }
    .stat-label { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #56504a; margin-bottom: 4px; }
    .dot { width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0; }
    .stat strong { font-size: 17px; color: #1b1815; font-variant-numeric: tabular-nums; display: block; }
    .stat strong span { font-size: 12px; font-weight: 400; color: #6b645c; }
    .stat small { font-size: 11.5px; color: #6b645c; }
    .chart-wrap { border: 1px solid #e7e2da; border-radius: 10px; padding: 10px 12px 6px; background: #ffffff; }
    .chart-note { font-size: 12px; color: #56504a; margin-bottom: 6px; }
    svg { width: 100%; height: 170px; display: block; }
    .axis { font-size: 10px; fill: #6b645c; }
  </style>
</head>
<body>
  <div class="controls">
    <div class="ctrl">
      <div class="ctrl-head"><span>Cash in bank</span><strong id="cashVal">$1,200k</strong></div>
      <input id="cash" type="range" min="500" max="2400" step="50" value="1200">
    </div>
    <div class="ctrl">
      <div class="ctrl-head"><span>Monthly revenue</span><strong id="revVal">$45k</strong></div>
      <input id="rev" type="range" min="15" max="120" step="5" value="45">
    </div>
    <div class="ctrl">
      <div class="ctrl-head"><span>Existing monthly costs</span><strong id="costVal">$108k</strong></div>
      <input id="cost" type="range" min="70" max="180" step="2" value="108">
    </div>
    <div class="ctrl">
      <div class="ctrl-head"><span>Revenue growth / mo</span><strong id="growthVal">6%</strong></div>
      <input id="growth" type="range" min="0" max="14" step="1" value="6">
    </div>
    <div class="ctrl">
      <div class="ctrl-head"><span>Hire 1 salary / yr</span><strong id="h1Val">$204k</strong></div>
      <input id="hire1" type="range" min="0" max="324" step="12" value="204">
      <div class="ctrl-sub" id="h1Sub">$17k/mo loaded</div>
    </div>
    <div class="ctrl">
      <div class="ctrl-head"><span>Hire 2 salary / yr</span><strong id="h2Val">$204k</strong></div>
      <input id="hire2" type="range" min="0" max="324" step="12" value="204">
      <div class="ctrl-sub" id="h2Sub">$17k/mo loaded</div>
    </div>
  </div>

  <div class="stats">
    <div class="stat">
      <div class="stat-label"><span class="dot" style="background:#64748b"></span>No new hires</div>
      <strong id="m12None">$709k <span>at M12</span></strong>
      <small id="sNone">Month 18 cash</small>
    </div>
    <div class="stat">
      <div class="stat-label"><span class="dot" style="background:#2563eb"></span><span id="waitLabel">Hire at M6 (+$34k/mo)</span></div>
      <strong id="m12Wait">$505k <span>at M12</span></strong>
      <small id="sWait">Month 18 cash</small>
    </div>
    <div class="stat">
      <div class="stat-label"><span class="dot" style="background:#dc2626"></span><span id="nowLabel">Hire now (+$34k/mo)</span></div>
      <strong id="m12Now">$301k <span>at M12</span></strong>
      <small id="sNow">Month 18 cash</small>
    </div>
  </div>

  <div class="chart-wrap">
    <div class="chart-note" id="chartNote">18-month cash trajectories across hiring timing (combined new payroll: +$34k/mo).</div>
    <svg id="svg" viewBox="0 0 540 170" preserveAspectRatio="none" aria-label="18-month cash comparison"></svg>
  </div>

  <script>
    const cashIn = document.getElementById('cash');
    const revIn = document.getElementById('rev');
    const costIn = document.getElementById('cost');
    const growthIn = document.getElementById('growth');
    const hire1In = document.getElementById('hire1');
    const hire2In = document.getElementById('hire2');
    const svg = document.getElementById('svg');

    function runCurve(startCash, startRev, existingCost, growth, hireMonthly, hireAfterMonth) {
      let bal = startCash;
      let rev = startRev;
      let outMonth = null;
      const pts = [bal];
      for (let m = 1; m <= 18; m++) {
        rev = rev * (1 + growth);
        const added = m > hireAfterMonth ? hireMonthly : 0;
        bal = bal - (existingCost + added - rev);
        if (bal <= 0 && outMonth === null) outMonth = m;
        pts.push(Math.max(0, bal));
      }
      return { pts, m12: pts[12], outMonth };
    }

    function fmtK(v) {
      return v <= 0 ? '$0' : '$' + Math.round(v).toLocaleString() + 'k';
    }

    function updateCard(valId, subId, res) {
      document.getElementById(valId).innerHTML = fmtK(res.m12) + ' <span>at M12</span>';
      document.getElementById(subId).textContent = res.outMonth
        ? 'Runs out in month ' + res.outMonth
        : fmtK(res.pts[18]) + ' left at M18';
    }

    function simulate() {
      const startCash = Number(cashIn.value);
      const startRev = Number(revIn.value);
      const existingCost = Number(costIn.value);
      const growth = Number(growthIn.value) / 100;
      const h1Yr = Number(hire1In.value);
      const h2Yr = Number(hire2In.value);
      const h1Mo = h1Yr / 12;
      const h2Mo = h2Yr / 12;
      const hireMonthly = h1Mo + h2Mo;

      document.getElementById('cashVal').textContent = '$' + startCash.toLocaleString() + 'k';
      document.getElementById('revVal').textContent = '$' + startRev + 'k';
      document.getElementById('costVal').textContent = '$' + existingCost + 'k';
      document.getElementById('growthVal').textContent = Math.round(growth * 100) + '%';
      document.getElementById('h1Val').textContent = h1Yr === 0 ? '$0' : '$' + h1Yr + 'k';
      document.getElementById('h2Val').textContent = h2Yr === 0 ? '$0' : '$' + h2Yr + 'k';
      document.getElementById('h1Sub').textContent = h1Yr === 0 ? 'Not hiring' : '$' + h1Mo + 'k/mo loaded';
      document.getElementById('h2Sub').textContent = h2Yr === 0 ? 'Not hiring' : '$' + h2Mo + 'k/mo loaded';

      const addedLabel = '+$' + hireMonthly + 'k/mo';
      document.getElementById('waitLabel').textContent = 'Hire at M6 (' + addedLabel + ')';
      document.getElementById('nowLabel').textContent = 'Hire now (' + addedLabel + ')';
      document.getElementById('chartNote').textContent =
        '18-month cash trajectories across hiring timing (combined new payroll: ' + addedLabel + ').';

      const cNone = runCurve(startCash, startRev, existingCost, growth, 0, 99);
      const cWait = runCurve(startCash, startRev, existingCost, growth, hireMonthly, 6);
      const cNow  = runCurve(startCash, startRev, existingCost, growth, hireMonthly, 0);

      updateCard('m12None', 'sNone', cNone);
      updateCard('m12Wait', 'sWait', cWait);
      updateCard('m12Now', 'sNow', cNow);

      const maxVal = Math.max(startCash, ...cNone.pts, ...cWait.pts, ...cNow.pts, 400);
      const padL = 44, padR = 12, padT = 12, padB = 24;
      const w = 540 - padL - padR;
      const h = 170 - padT - padB;

      function pathFor(pts) {
        return pts.map((v, i) => {
          const x = padL + (i / 18) * w;
          const y = padT + h - (v / maxVal) * h;
          return (i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1);
        }).join(' ');
      }

      const midY = padT + h / 2;
      svg.innerHTML = ''
        + '<line x1="' + padL + '" y1="' + (padT + h) + '" x2="' + (padL + w) + '" y2="' + (padT + h) + '" stroke="#e7e2da"/>'
        + '<line x1="' + padL + '" y1="' + midY + '" x2="' + (padL + w) + '" y2="' + midY + '" stroke="#f1eee9" stroke-dasharray="3 3"/>'
        + '<line x1="' + padL + '" y1="' + padT + '" x2="' + (padL + w) + '" y2="' + padT + '" stroke="#f1eee9"/>'
        + '<path d="' + pathFor(cNone.pts) + '" fill="none" stroke="#64748b" stroke-width="2" stroke-dasharray="5 4"/>'
        + '<path d="' + pathFor(cWait.pts) + '" fill="none" stroke="#2563eb" stroke-width="2.6" stroke-linejoin="round"/>'
        + '<path d="' + pathFor(cNow.pts) + '" fill="none" stroke="#dc2626" stroke-width="2.2" stroke-linejoin="round"/>'
        + '<text x="2" y="' + (padT + 6) + '" class="axis">$' + Math.round(maxVal).toLocaleString() + 'k</text>'
        + '<text x="2" y="' + (midY + 3) + '" class="axis">$' + Math.round(maxVal / 2).toLocaleString() + 'k</text>'
        + '<text x="2" y="' + (padT + h) + '" class="axis">$0</text>'
        + '<text x="' + padL + '" y="162" class="axis">Now</text>'
        + '<text x="' + (padL + w / 3 - 8) + '" y="162" class="axis">M6</text>'
        + '<text x="' + (padL + (2 * w) / 3 - 10) + '" y="162" class="axis">M12</text>'
        + '<text x="' + (padL + w - 20) + '" y="162" class="axis">M18</text>';
    }

    [cashIn, revIn, costIn, growthIn, hire1In, hire2In].forEach(el => el.addEventListener('input', simulate));
    simulate();
  </script>
</body>
</html>
~~~

## Monthly revenue vs. total monthly costs (hire at month 6)

Waiting six months lets monthly revenue grow from $45k to $64k before adding $34k/mo of new engineering payroll on top of $108k/mo in existing costs. Monthly net burn peaks at $78k in month 7 and narrows to $51k by month 12.

~~~chart
{
  "type": "bar",
  "title": "Monthly revenue vs. total costs under Hire at Month 6 ($k)",
  "labels": ["M1", "M3", "M6", "M7 (hires start)", "M9", "M12"],
  "datasets": [
    {"label": "Monthly revenue ($k)", "values": [48, 54, 64, 68, 76, 91]},
    {"label": "Total monthly costs ($k)", "values": [108, 108, 108, 142, 142, 142]}
  ],
  "format": "currency",
  "min": 0
}
~~~

## Month-by-month cash flow model

Every number in **CashFlow** pulls live from the **Assumptions** tab. Click **Assumptions** to edit existing costs or either hire's annual salary, then switch back to see the updated 12-month numbers.

~~~cells Runway/CashFlow
format: B=#,##0 C=#,##0 D=#,##0 E=#,##0
Month,Revenue ($),Total Costs ($),Net Cash Flow ($),Ending Cash ($)
Month 1,"=ROUND(Assumptions!B3*(1+Assumptions!B4/100),0)",=Assumptions!B5,=B2-C2,=Assumptions!B2+D2
Month 2,"=ROUND(B2*(1+Assumptions!B4/100),0)",=Assumptions!B5,=B3-C3,=E2+D3
Month 3,"=ROUND(B3*(1+Assumptions!B4/100),0)",=Assumptions!B5,=B4-C4,=E3+D4
Month 4,"=ROUND(B4*(1+Assumptions!B4/100),0)",=Assumptions!B5,=B5-C5,=E4+D5
Month 5,"=ROUND(B5*(1+Assumptions!B4/100),0)",=Assumptions!B5,=B6-C6,=E5+D6
Month 6,"=ROUND(B6*(1+Assumptions!B4/100),0)",=Assumptions!B5,=B7-C7,=E6+D7
Month 7 (hires start),"=ROUND(B7*(1+Assumptions!B4/100),0)","=ROUND(Assumptions!B5+(Assumptions!B6+Assumptions!B7)/12,0)",=B8-C8,=E7+D8
Month 8,"=ROUND(B8*(1+Assumptions!B4/100),0)","=ROUND(Assumptions!B5+(Assumptions!B6+Assumptions!B7)/12,0)",=B9-C9,=E8+D9
Month 9,"=ROUND(B9*(1+Assumptions!B4/100),0)","=ROUND(Assumptions!B5+(Assumptions!B6+Assumptions!B7)/12,0)",=B10-C10,=E9+D10
Month 10,"=ROUND(B10*(1+Assumptions!B4/100),0)","=ROUND(Assumptions!B5+(Assumptions!B6+Assumptions!B7)/12,0)",=B11-C11,=E10+D11
Month 11,"=ROUND(B11*(1+Assumptions!B4/100),0)","=ROUND(Assumptions!B5+(Assumptions!B6+Assumptions!B7)/12,0)",=B12-C12,=E11+D12
Month 12,"=ROUND(B12*(1+Assumptions!B4/100),0)","=ROUND(Assumptions!B5+(Assumptions!B6+Assumptions!B7)/12,0)",=B13-C13,=E12+D13
~~~

~~~cells Runway/Assumptions
format: B=#,##0
Input,Value,Unit
Starting cash,1200000,USD
Starting monthly revenue,45000,USD / month
Monthly revenue growth,6,percent / month
Existing monthly costs,108000,USD / month
Hire 1 loaded salary,204000,USD / year
Hire 2 loaded salary,204000,USD / year
~~~

## Key takeaway

Waiting six months keeps **$204k more cash** on the balance sheet at month 12 ($505k vs. $301k). If monthly revenue growth stays at or above 8%, hiring immediately still leaves a healthy cushion; below 5%, wait for the milestone first.
