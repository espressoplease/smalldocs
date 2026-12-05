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

This is an illustrative engineering RFC showing a blended SmallDoc: architecture flow, rollout code, editable capacity estimates and a form to tell your agent what to build next.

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

## Tell the agent what to migrate first

Pick the first service, rollout strategy and guardrails below. In a Cloud document or `sdoc feedback` session, your choices write straight back into this file so your agent can scaffold the exact PR you want.

~~~form
id: cache-migration-plan
fields:
  - name: first_service
    type: radio
    label: Which service should I migrate to Redis first?
    options: [Auth API (highest read QPS), Checkout API (lowest blast radius), Background workers]
    required: true
    default: Checkout API (lowest blast radius)

  - name: rollout_mode
    type: radio
    label: Rollout strategy for the first PR
    options: [Shadow reads only first, Dual-write with Postgres fallback, Direct Redis cutover in staging]
    required: true
    default: Dual-write with Postgres fallback

  - name: guardrails
    type: checkbox
    label: Guardrails to include in the PR
    options: [Automatic fallback circuit breaker, Shadow-read mismatch logger, Eviction alert at 70% memory, Local failover load test]
    default: [Automatic fallback circuit breaker, Shadow-read mismatch logger]

  - name: notes
    type: textarea
    label: Extra constraints before I start coding
    rows: 3
    placeholder: "For example: keep cookie format untouched, or cap Redis TTL at 24h..."

buttons:
  - name: send_plan
    label: Send plan to agent
    help: "Saves your rollout choices directly into this document for the agent."
~~~
