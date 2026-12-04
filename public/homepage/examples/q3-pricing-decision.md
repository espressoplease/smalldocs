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

All numbers below are illustrative for demonstrating a blended finance decision brief with an editable multi-tab model, scenario chart and leadership sign-off form.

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

## Leadership sign-off

Choose the rollout option and safeguards below. In SmallDocs Cloud or `sdoc feedback`, responses stay attached to the model that informed the decision.

~~~form
id: pricing-approval
fields:
  - name: option
    type: radio
    label: Recommended pricing path
    options: [Launch Base tiers ($99 / $189), Pilot with new signups only, Keep per-seat pricing]
    required: true
    default: Launch Base tiers ($99 / $189)

  - name: safeguards
    type: checkbox
    label: Required customer safeguards
    options: [Grandfather existing accounts for 12 months, 30-day advance billing notice, One-click downgrade in billing settings, Sales concession cap at 15%]
    default: [Grandfather existing accounts for 12 months, 30-day advance billing notice]

  - name: effective_date
    type: date
    label: Target effective date
    default: "2026-07-01"

  - name: notes
    type: textarea
    label: Finance and sales notes
    rows: 3
    placeholder: "Add margin guardrails, enterprise migration notes, or messaging concerns..."

buttons:
  - name: submit_pricing
    label: Submit decision
    help: "Records the chosen pricing path and safeguards inside this document."
~~~
