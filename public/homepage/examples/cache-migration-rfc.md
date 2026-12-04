---
title: RFC - move session storage from Postgres to Redis
styles:
  background: "#F2F4F8"
  color: "#1B2433"
  h2:
    color: "#354D73"
  blocks:
    background: "#E6EBF3"
    color: "#1B2433"
---

# RFC: move session storage from Postgres to Redis

Session lookups account for 38% of primary database reads during weekday peaks. Moving active session tokens to Redis frees Postgres headroom without changing client cookies or sign-in semantics.

This is an illustrative engineering RFC showing a blended SmallDoc: architecture flow, rollout code, editable capacity estimates and a team sign-off form.

## Rollout sequence

~~~mermaid
flowchart LR
  A[Request with cookie] --> B{SESSION_STORE_MODE}
  B -->|dual| C[Read Redis first]
  C -->|miss| D[Fallback to Postgres]
  C -->|hit| E[Return session]
  D --> F[Backfill Redis with TTL]
  B -->|redis| G[Redis only]
~~~

During the two-week `dual` phase, writes go to both stores and reads fall back to Postgres on a cold miss. Rolling back is a single environment variable flip back to `postgres`.

## Dual-read helper

~~~javascript
export async function loadSession(id, { redis, db, mode = 'dual' }) {
  if (mode === 'postgres') return db.findSession(id);

  const cached = await redis.get(`sess:${id}`);
  if (cached) return JSON.parse(cached);
  if (mode === 'redis') return null;

  const row = await db.findSession(id);
  if (row) {
    await redis.set(`sess:${id}`, JSON.stringify(row), { EX: row.ttlSeconds });
  }
  return row;
}
~~~

## Expected load impact

Edit the peak QPS or session read share below to test the headroom under higher traffic.

~~~cells Capacity
format: B=#,##0 C=#,##0 D=#,##0
Metric,Current (Postgres),Dual-write phase,Redis-only
Peak app QPS,12000,12000,12000
Session reads per second,=B2*0.38,=C2*0.38,=D2*0.38
Postgres session reads/s,=B3,=C3*0.04,0
Postgres session writes/s,420,420,0
Total Postgres session ops/s,=B4+B5,=C4+C5,=D4+D5
Ops freed on primary DB,0,=B6-C6,=B6-D6
~~~

## Team sign-off

Review the rollout plan above and record your decision. In a Cloud document or `sdoc feedback` session, your answers write straight back into this file for your agent or team to read.

~~~form
id: cache-rfc-signoff
fields:
  - name: decision
    type: radio
    label: Decision
    options: [Approve for staging, Approve with changes, Hold for discussion]
    required: true
    default: Approve for staging

  - name: prerequisites
    type: checkbox
    label: Required before cutover
    options: [Redis failover drill, Eviction alert on memory > 70%, 48h shadow-read diff check, Updated on-call runbook]
    default: [Redis failover drill, Updated on-call runbook]

  - name: cutover_date
    type: date
    label: Proposed production cutover
    default: "2026-05-18"

  - name: notes
    type: textarea
    label: Review notes or risks
    rows: 3
    placeholder: "Call out edge cases, metrics to watch, or rollback concerns..."

buttons:
  - name: submit_signoff
    label: Send sign-off
    help: "Records your decision and checklist directly in this document."
~~~
