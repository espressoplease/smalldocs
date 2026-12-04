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

All protocol figures below are illustrative for demonstrating a blended scientific review document combining trial flow, editable power calculations, a power curve and a committee review form.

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

## Ethics and protocol review

Record your committee feedback below. In SmallDocs Cloud or a local `sdoc feedback` session, answers save directly into the protocol document.

~~~form
id: protocol-ethics-review
fields:
  - name: determination
    type: radio
    label: Committee determination
    options: [Approve protocol, Approve with minor revisions, Defer to full board]
    required: true
    default: Approve with minor revisions

  - name: checks
    type: checkbox
    label: Protocol checks completed
    options: [Participant consent wording verified, Interim futility boundary documented, Adverse-event reporting window set, De-identified actigraphy export confirmed]
    default: [Participant consent wording verified, Interim futility boundary documented]

  - name: min_power
    type: number
    label: Minimum acceptable power (%)
    min: 70
    max: 99
    step: 1
    default: 85

  - name: comments
    type: textarea
    label: Reviewer comments for investigators
    rows: 3
    placeholder: "Note any wording revisions, endpoint clarifications, or safety conditions..."

buttons:
  - name: record_review
    label: Record review
    help: "Saves committee feedback directly into this document."
~~~
