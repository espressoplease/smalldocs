---
title: Inbox triage - 48 unread emails and 3 qualified leads
styles:
  background: "#F9F5F0"
  color: "#261E18"
  h2:
    color: "#8C4A1C"
  blocks:
    background: "#F1E9DF"
    color: "#261E18"
  chart:
    accent: "#D97706"
---

# Inbox triage: 48 unread emails and 3 qualified leads

I scanned the 48 unread threads from the past seven days. Six are inbound sales inquiries, and three look ready for a direct reply today (roughly $26,400 in estimated annual value).

All contacts and figures below are illustrative for demonstrating a blended inbox-triage SmallDoc: a breakdown chart, lead funnel, editable pipeline table and pre-filled reply drafts you can edit right inside the form.

## Inbox breakdown (last 7 days)

~~~chart
{
  "type": "bar",
  "title": "48 unread emails by category",
  "labels": ["Sales leads", "Support", "Feedback", "Newsletters", "Ops & billing"],
  "datasets": [
    {"label": "Threads", "values": [6, 11, 7, 18, 6]}
  ],
  "format": "number",
  "beginAtZero": true
}
~~~

## Lead triage funnel

~~~mermaid
flowchart LR
  A[48 unread emails] --> B[6 inbound leads]
  B --> C[3 ready for reply today]
  B --> D[2 send self-serve docs]
  B --> E[1 out of scope]
~~~

## Qualified leads pipeline

Edit estimated team size or annual seat price below to update total pipeline value.

~~~cells Leads
format: B=#,##0 C=#,##0 D=#,##0
Lead,Seats,Annual price/seat ($),Est. ARR ($)
Maya Lin (Northwind Bio),25,360,=B2*C2
Tomasz Kowalski (Kestrel Fin),40,360,=B3*C3
Hannah Osei (Harbor Labs),10,300,=B4*C4
Total qualified pipeline,=SUM(B2:B4),,=SUM(D2:D4)
~~~

## Edit and approve draft replies

Edit any draft below directly in the box, uncheck anyone you want to skip, and choose whether I should send them or save them as Gmail drafts.

~~~form
id: inbox-lead-replies
fields:
  - name: approved_leads
    type: checkbox
    label: Which leads should I reply to?
    options: ["Maya Lin (Northwind Bio)", "Tomasz Kowalski (Kestrel Fin)", "Hannah Osei (Harbor Labs)"]
    default: ["Maya Lin (Northwind Bio)", "Tomasz Kowalski (Kestrel Fin)", "Hannah Osei (Harbor Labs)"]

  - name: draft_maya
    type: textarea
    label: Draft to Maya Lin (Northwind Bio - 25 seats, security review)
    rows: 6
    default: |
      Hi Maya,

      Thanks for reaching out. Yes, SmallDocs Cloud encrypts documents end to end and we have a short security summary plus DPA ready to share. Happy to jump on a 20-minute call Thursday afternoon if helpful.

  - name: draft_tomasz
    type: textarea
    label: Draft to Tomasz Kowalski (Kestrel Fin - 40 seats, Excel export & MCP)
    rows: 6
    default: |
      Hi Tomasz,

      Great to hear your analysts are already testing the CLI. Multi-tab spreadsheets export cleanly to .xlsx with formulas intact, and MCP connects directly to Claude Code and Codex. Want me to set up a 40-seat trial workspace for next week?

  - name: draft_hannah
    type: textarea
    label: Draft to Hannah Osei (Harbor Labs - 10 seats, team library)
    rows: 6
    default: |
      Hi Hannah,

      For a 10-person research team, everyone shares one tagged Cloud library and can comment directly on charts, cells, and prose. I can send over an invite link today if you want to try it on a live project.

  - name: delivery_mode
    type: radio
    label: What should I do when you submit?
    options: [Save as Gmail drafts for final check, Send approved replies now, Keep edits here without sending]
    required: true
    default: Save as Gmail drafts for final check

buttons:
  - name: send_replies
    label: Hand replies back to agent
    help: "Saves your edited drafts and chosen delivery action inside this document."
~~~
