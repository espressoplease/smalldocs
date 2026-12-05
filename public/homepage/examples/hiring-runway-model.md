---
title: Hiring two engineers - runway and burn scenarios
cells-tabs: tabbed
styles:
  background: "#F7F5EE"
  color: "#28231B"
  h2:
    color: "#6A5328"
  blocks:
    background: "#EDE8DA"
    color: "#28231B"
  chart:
    accent: "#B87518"
---

# Hiring two senior engineers: runway and burn scenarios

Adding two senior engineers immediately raises monthly burn by $34,000, cutting simple runway from 19 months to 12.4 months and leaving $301k in the bank at month 12 under 6% monthly MRR growth. Waiting six months preserves $505k at month 12 while still adding both hires inside the year.

All numbers below are illustrative. Drag the sliders in the interactive simulator below or edit the **Assumptions** tab in the spreadsheet to test different cash, growth, or compensation levels.

## Interactive runway simulator

~~~sdoc-app
<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Hiring runway simulator</title>
  <style>
    body { padding: 14px; background: #ffffff; color: #28231b; font-family: Inter, system-ui, sans-serif; }
    .controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 14px; }
    .ctrl { background: #faf8f3; border: 1px solid #e7e0d2; border-radius: 10px; padding: 10px 12px; }
    .ctrl-head { display: flex; justify-content: space-between; align-items: baseline; font-size: 12.5px; color: #5c5142; margin-bottom: 6px; }
    .ctrl-head strong { font-size: 14px; color: #28231b; }
    input[type="range"] { width: 100%; accent-color: #b87518; cursor: pointer; }
    .timing { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
    .pill {
      border: 1px solid #ddd3c2; background: #faf8f3; color: #5c5142;
      border-radius: 999px; padding: 5px 12px; font-size: 12.5px; font-weight: 500; cursor: pointer;
    }
    .pill[aria-pressed="true"] { background: #b87518; border-color: #b87518; color: #ffffff; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin-bottom: 14px; }
    .stat { background: #faf8f3; border: 1px solid #e7e0d2; border-radius: 10px; padding: 10px 12px; }
    .stat span { display: block; font-size: 11.5px; color: #6e6252; margin-bottom: 3px; }
    .stat strong { font-size: 17px; color: #28231b; }
    .stat strong.warn { color: #b91c1c; }
    .stat strong.ok { color: #15803d; }
    .chart-wrap { border: 1px solid #e7e0d2; border-radius: 10px; padding: 10px 12px 6px; background: #ffffff; }
    svg { width: 100%; height: 150px; display: block; }
    .axis { font-size: 10px; fill: #7c7161; }
  </style>
</head>
<body>
  <div class="controls">
    <div class="ctrl">
      <div class="ctrl-head"><span>Starting cash</span><strong id="cashVal">$1,200k</strong></div>
      <input id="cash" type="range" min="500" max="2400" step="50" value="1200">
    </div>
    <div class="ctrl">
      <div class="ctrl-head"><span>Monthly MRR growth</span><strong id="growthVal">6%</strong></div>
      <input id="growth" type="range" min="0" max="14" step="1" value="6">
    </div>
    <div class="ctrl">
      <div class="ctrl-head"><span>Base monthly opex</span><strong id="opexVal">$108k</strong></div>
      <input id="opex" type="range" min="80" max="150" step="2" value="108">
    </div>
  </div>

  <div class="timing" role="group" aria-label="Hiring timing">
    <button type="button" class="pill" data-hire="0" aria-pressed="false">Hire now (+$34k/mo)</button>
    <button type="button" class="pill" data-hire="6" aria-pressed="true">Hire at month 6</button>
    <button type="button" class="pill" data-hire="99" aria-pressed="false">No new hires</button>
  </div>

  <div class="stats">
    <div class="stat"><span>Month 12 cash</span><strong id="endCash">$505k</strong></div>
    <div class="stat"><span>Month 12 MRR</span><strong id="endMrr">$91k</strong></div>
    <div class="stat"><span>18-month status</span><strong id="runwayStatus">Safe</strong></div>
  </div>

  <div class="chart-wrap">
    <svg id="svg" viewBox="0 0 520 150" preserveAspectRatio="none" aria-label="18-month cash curve"></svg>
  </div>

  <script>
    const cashIn = document.getElementById('cash');
    const growthIn = document.getElementById('growth');
    const opexIn = document.getElementById('opex');
    const pills = Array.from(document.querySelectorAll('.pill'));
    const svg = document.getElementById('svg');
    let hireMonth = 6;

    function simulate() {
      const startCash = Number(cashIn.value);
      const growth = Number(growthIn.value) / 100;
      const opex = Number(opexIn.value);
      document.getElementById('cashVal').textContent = '$' + startCash.toLocaleString() + 'k';
      document.getElementById('growthVal').textContent = Math.round(growth * 100) + '%';
      document.getElementById('opexVal').textContent = '$' + opex + 'k';

      let bal = startCash;
      let mrr = 45;
      let cashOutMonth = null;
      let m12Cash = startCash;
      let m12Mrr = mrr;
      const pts = [bal];

      for (let m = 1; m <= 18; m++) {
        mrr = mrr * (1 + growth);
        const hireCost = m > hireMonth ? 34 : 0;
        bal = bal - (opex + hireCost - mrr);
        if (m === 12) { m12Cash = bal; m12Mrr = mrr; }
        if (bal <= 0 && cashOutMonth === null) cashOutMonth = m;
        pts.push(Math.max(0, bal));
      }

      const endCashEl = document.getElementById('endCash');
      endCashEl.textContent = m12Cash <= 0 ? '$0' : '$' + Math.round(m12Cash).toLocaleString() + 'k';
      endCashEl.className = m12Cash < 250 ? 'warn' : 'ok';
      document.getElementById('endMrr').textContent = '$' + Math.round(m12Mrr).toLocaleString() + 'k';

      const statusEl = document.getElementById('runwayStatus');
      if (cashOutMonth !== null) {
        statusEl.textContent = 'Out in M' + cashOutMonth;
        statusEl.className = 'warn';
      } else {
        const end18 = Math.round(pts[18]);
        statusEl.textContent = '$' + end18.toLocaleString() + 'k at M18';
        statusEl.className = end18 < 200 ? 'warn' : 'ok';
      }

      const maxVal = Math.max(startCash, ...pts, 400);
      const padL = 38, padR = 12, padT = 12, padB = 24;
      const w = 520 - padL - padR;
      const h = 150 - padT - padB;
      const coords = pts.map((v, i) => [
        padL + (i / 18) * w,
        padT + h - (v / maxVal) * h
      ]);
      const lineD = coords.map((c, i) => (i === 0 ? 'M' : 'L') + c[0].toFixed(1) + ',' + c[1].toFixed(1)).join(' ');
      const areaD = lineD + ' L' + (padL + w) + ',' + (padT + h) + ' L' + padL + ',' + (padT + h) + ' Z';
      const stroke = cashOutMonth !== null ? '#dc2626' : '#b87518';
      const fill = cashOutMonth !== null ? 'rgba(220,38,38,0.10)' : 'rgba(184,117,24,0.14)';

      svg.innerHTML = ''
        + '<line x1="' + padL + '" y1="' + (padT + h) + '" x2="' + (padL + w) + '" y2="' + (padT + h) + '" stroke="#e5dfd3"/>'
        + '<line x1="' + padL + '" y1="' + padT + '" x2="' + (padL + w) + '" y2="' + padT + '" stroke="#f1ece1"/>'
        + '<path d="' + areaD + '" fill="' + fill + '"/>'
        + '<path d="' + lineD + '" fill="none" stroke="' + stroke + '" stroke-width="2.5" stroke-linejoin="round"/>'
        + '<text x="2" y="' + (padT + 6) + '" class="axis">$' + Math.round(maxVal) + 'k</text>'
        + '<text x="2" y="' + (padT + h) + '" class="axis">$0</text>'
        + '<text x="' + padL + '" y="144" class="axis">Now</text>'
        + '<text x="' + (padL + w / 3 - 8) + '" y="144" class="axis">M6</text>'
        + '<text x="' + (padL + (2 * w) / 3 - 10) + '" y="144" class="axis">M12</text>'
        + '<text x="' + (padL + w - 20) + '" y="144" class="axis">M18</text>';
    }

    pills.forEach(p => p.addEventListener('click', () => {
      hireMonth = Number(p.dataset.hire);
      pills.forEach(x => x.setAttribute('aria-pressed', String(x === p)));
      simulate();
    }));
    [cashIn, growthIn, opexIn].forEach(el => el.addEventListener('input', simulate));
    simulate();
  </script>
</body>
</html>
~~~

## Cash balance over the next 12 months

~~~chart
{
  "type": "line",
  "title": "Projected cash balance ($k) across hiring timing",
  "labels": ["Now", "M3", "M6", "M9", "M12"],
  "datasets": [
    {"label": "No new hires", "values": [1200, 1028, 885, 776, 709]},
    {"label": "Hire at M6", "values": [1200, 1028, 885, 674, 505]},
    {"label": "Hire now", "values": [1200, 926, 681, 470, 301]}
  ],
  "format": "currency",
  "min": 0,
  "max": 1300
}
~~~

## Editable runway model

Change starting cash, current MRR, monthly growth rate, or fully loaded engineer cost on the first tab. The second tab updates monthly burn, net runway and 12-month ending cash immediately.

~~~cells Runway/Assumptions
format: B=#,##0.00
Input,Value
Starting cash ($),1200000
Current MRR ($),45000
Monthly MRR growth (%),6.0
Current monthly operating expenses ($),108000
Loaded monthly cost per senior engineer ($),17000
Engineers to hire,2
~~~

~~~cells Runway/Summary
format: B=#,##0 C=#,##0 D=#,##0
Metric,No new hires,Hire at month 6,Hire now
Starting monthly burn ($),=Assumptions!B5-Assumptions!B3,=Assumptions!B5-Assumptions!B3,=Assumptions!B5+Assumptions!B6*Assumptions!B7-Assumptions!B3
Month 6 MRR ($),"=ROUND(Assumptions!B3*(1+Assumptions!B4/100)^6,0)","=ROUND(Assumptions!B3*(1+Assumptions!B4/100)^6,0)","=ROUND(Assumptions!B3*(1+Assumptions!B4/100)^6,0)"
Month 12 MRR ($),"=ROUND(Assumptions!B3*(1+Assumptions!B4/100)^12,0)","=ROUND(Assumptions!B3*(1+Assumptions!B4/100)^12,0)","=ROUND(Assumptions!B3*(1+Assumptions!B4/100)^12,0)"
Month 12 net burn ($),=Assumptions!B5-B4,=Assumptions!B5+Assumptions!B6*Assumptions!B7-C4,=Assumptions!B5+Assumptions!B6*Assumptions!B7-D4
Simple runway at starting burn (months),"=ROUND(Assumptions!B2/B2,1)","=ROUND(Assumptions!B2/C2,1)","=ROUND(Assumptions!B2/D2,1)"
Additional annual payroll ($),0,=Assumptions!B6*Assumptions!B7*6,=Assumptions!B6*Assumptions!B7*12
~~~

## Key takeaway

At 6% monthly MRR growth, month-6 MRR reaches roughly $63.8k and month-12 MRR reaches $90.5k. Waiting six months before adding $34k/mo of payroll keeps $204k more cash on the balance sheet at the one-year mark without stalling product delivery for the second half of the year.
