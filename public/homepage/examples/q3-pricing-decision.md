---
title: Pricing proposal - moving from per-seat to team tiers
cells-tabs: tabbed
styles:
  background: "#F9F6EE"
  color: "#2D2519"
  h2:
    color: "#6B5226"
  blocks:
    background: "#F0EAD9"
    color: "#2D2519"
  chart:
    accent: "#B0731A"
---

# Pricing proposal: moving from per-seat to team tiers

Per-seat billing creates friction every time a team invites an occasional reviewer. Switching to flat team tiers removes seat-counting while lifting net recurring revenue under conservative upgrade assumptions.

All numbers below are illustrative for demonstrating a blended finance decision brief with an editable multi-tab model, scenario chart and a form to direct your agent's next modeling pass.

## Scenario comparison

~~~chart
{
  "type": "bar",
  "title": "Projected monthly recurring revenue ($k)",
  "labels": ["Current", "Conservative", "Base", "Upside"],
  "datasets": [
    {"label": "MRR ($k)", "values": [96.0, 121.2, 136.8, 148.2]}
  ],
  "format": "currency",
  "min": 0,
  "max": 160
}
~~~

## Editable revenue model

Adjust active teams, the proposed team price, or expected upgrade and churn rates on the first tab. The second tab recalculates all three scenarios live.

~~~cells Pricing/Assumptions
format: B=#,##0.00
Input,Value
Active paying teams,1200
Current average MRR per team ($),80
Proposed Team tier price ($/mo),99
Proposed Scale tier price ($/mo),189
Base upgrade share to Scale (%),22
Base incremental churn (%),4
~~~

~~~cells Pricing/Scenarios
format: B=#,##0 C=#,##0 D=#,##0 E=#,##0
Metric,Current,Conservative,Base,Upside
Retained paying teams,=Assumptions!B2,=Assumptions!B2*(1-(Assumptions!B7+4)/100),=Assumptions!B2*(1-Assumptions!B7/100),=Assumptions!B2*(1-(Assumptions!B7-2)/100)
Scale-tier teams,0,"=ROUND(C2*(Assumptions!B6-10)/100,0)","=ROUND(D2*Assumptions!B6/100,0)","=ROUND(E2*(Assumptions!B6+8)/100,0)"
Team-tier teams,=B2,=C2-C3,=D2-D3,=E2-E3
Monthly recurring revenue ($),=B2*Assumptions!B3,=C4*Assumptions!B4+C3*Assumptions!B5,=D4*Assumptions!B4+D3*Assumptions!B5,=E4*Assumptions!B4+E3*Assumptions!B5
Net ARR change vs current ($),0,=(C5-B5)*12,=(D5-B5)*12,=(E5-B5)*12
~~~

Under the base assumptions, losing 4% of accounts to price sensitivity is offset by moving remaining accounts from $80 average MRR to $99 (Team) and $189 (Scale), adding roughly $490k in annual recurring revenue.

## Choose what to model next

Select which pricing structure and follow-up tabs your agent should build out next. In SmallDocs Cloud or `sdoc feedback`, your selections stay attached to the model that informed them.

~~~form
id: pricing-next-pass
fields:
  - name: structure
    type: radio
    label: Which pricing structure should I model in detail next?
    options: ["Flat team tiers ($99 / $189)", "Hybrid base + seat blocks", "Usage-based overage tiers"]
    required: true
    default: "Flat team tiers ($99 / $189)"

  - name: followup_tabs
    type: checkbox
    label: Follow-up tabs to add to the workbook
    options: [12-month cohort retention forecast, Grandfathering revenue bridge, Enterprise migration impact, Annual prepay cash-flow boost]
    default: [12-month cohort retention forecast, Grandfathering revenue bridge]

  - name: stress_band
    type: select
    label: Churn sensitivity band to stress-test
    options: ["+/- 2% churn", "+/- 5% churn", "+/- 10% churn"]
    default: "+/- 5% churn"

  - name: notes
    type: textarea
    label: Constraints or assumptions for the agent
    rows: 3
    placeholder: "For example: keep existing accounts grandfathered for 12 months, or cap annual discount at 15%..."

buttons:
  - name: send_pricing_pass
    label: Send to agent
    help: "Saves your chosen structure and follow-up tabs inside this document."
~~~
