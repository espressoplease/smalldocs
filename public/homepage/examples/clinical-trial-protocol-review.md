---
title: Protocol review - adaptive sample size for a Phase II sleep trial
styles:
  background: "#F3F7F4"
  color: "#1F3026"
  h2:
    color: "#335943"
  blocks:
    background: "#E6EFE9"
    color: "#1F3026"
  chart:
    accent: "#2E7D52"
---

# Protocol review: adaptive sample size for a Phase II sleep trial

This briefing summarizes a proposed two-arm randomized trial testing whether an evening blue-light filter reduces sleep-onset latency by at least 15 minutes over eight weeks.

All protocol figures below are illustrative for demonstrating a blended scientific review document combining trial flow, editable power calculations, a power curve and a form to steer the next simulation pass.

## Trial design and interim gate

~~~mermaid
flowchart LR
  A[Screening] --> B[Randomize 1:1]
  B --> C[Control arm]
  B --> D[Filter arm]
  C --> E[Week 4 interim check]
  D --> E
  E -->|futile| F[Stop early]
  E -->|promising| G[Week 8 primary endpoint]
~~~

## Sample size and recruitment model

Edit the expected effect size, standard deviation, or attrition rate to update the required recruitment target.

~~~cells Design
format: B=#,##0.0
Parameter,Value
Target effect size (minutes),15.0
Within-arm SD (minutes),28.0
Two-sided alpha Z-score,1.96
Target power Z-score (85%),1.036
Completers needed per arm,"=ROUND(2*((B4+B5)*B3/B2)^2,0)"
Expected dropout rate (%),15.0
Enrolled per arm,"=ROUND(B6/(1-B7/100),0)"
Total participants to enroll,=B8*2
~~~

## Power across per-arm sample sizes

~~~chart
{
  "type": "line",
  "title": "Statistical power (%) vs completers per arm (SD = 28 min, alpha = 0.05)",
  "labels": ["20", "35", "50", "65", "80", "95"],
  "datasets": [
    {"label": "15-min effect", "values": [40, 61, 76, 86, 92, 96]},
    {"label": "20-min effect", "values": [62, 85, 95, 98, 99, 100]}
  ],
  "format": "number",
  "min": 0,
  "max": 100
}
~~~

At 63 completers per arm (148 total enrolled allowing for 15% attrition), the study clears 85% power for a 15-minute effect and exceeds 97% power if the true reduction reaches 20 minutes.

## Steer the next simulation pass

Choose which assumptions and sensitivity checks your agent should model next. In SmallDocs Cloud or a local `sdoc feedback` session, your choices save directly into the document.

~~~form
id: protocol-simulation-choices
fields:
  - name: assumption_branch
    type: radio
    label: Which effect-size model should I simulate next?
    options: ["Conservative 15-min reduction", "Pilot 20-min reduction", "Subgroup split by baseline severity"]
    required: true
    default: "Conservative 15-min reduction"

  - name: sensitivity_checks
    type: checkbox
    label: Sensitivity analyses to add
    options: [25% dropout stress test, Week-4 futility boundary sweep, Non-parametric Wilcoxon power check, Age-adjusted covariate model]
    default: [25% dropout stress test, Week-4 futility boundary sweep]

  - name: target_power
    type: number
    label: Target power floor (%)
    min: 70
    max: 99
    step: 1
    default: 85

  - name: comments
    type: textarea
    label: Notes for the next analysis pass
    rows: 3
    placeholder: "Call out exclusion criteria, secondary endpoints, or prior studies to compare against..."

buttons:
  - name: run_next_pass
    label: Send choices to agent
    help: "Saves your simulation parameters directly into this document."
~~~
