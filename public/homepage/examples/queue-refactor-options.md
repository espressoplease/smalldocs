---
title: Webhook timeouts - three refactor options
styles:
  background: "#F1F5FA"
  color: "#17253B"
  h2:
    color: "#2F5082"
  blocks:
    background: "#E4ECF6"
    color: "#17253B"
---

# Webhook timeouts: three refactor options

Outbound webhooks currently run inline inside the HTTP request handler. When a customer endpoint stalls for 8 seconds, it holds a web worker open and triggers client retries.

Below are three concrete ways to decouple delivery, with trade-offs and a short form at the end so you can tell me which path and endpoints to migrate in the first PR.

## How the three architectures compare

~~~mermaid
flowchart LR
  subgraph A["Option 1: Postgres outbox"]
    A1[API handler] --> A2[(outbox table)]
    A2 --> A3[Cron worker]
  end
  subgraph B["Option 2: Redis queue"]
    B1[API handler] --> B2[(Redis stream)]
    B2 --> B3[Worker pool]
  end
  subgraph C["Option 3: Managed SQS"]
    C1[API handler] --> C2[(SQS + DLQ)]
    C2 --> C3[Lambda consumer]
  end
~~~

- **Option 1 (Postgres outbox):** Zero new infrastructure and transactional with the order write, but polling adds 1-2s latency and shares DB connections.
- **Option 2 (Redis stream + worker pool):** Sub-200ms delivery using our existing Redis cluster, needs consumer-group monitoring and explicit dead-letter handling.
- **Option 3 (Managed SQS + DLQ):** Built-in retries, visibility timeouts and dead-letter queues, but adds IAM setup and local dev emulator overhead.

## Enqueue interface sketch

All three options keep the handler thin by swapping only the queue adapter behind `enqueueWebhook`:

~~~javascript
export async function recordOrder(order, { db, queue }) {
  await db.insertOrder(order);
  await queue.enqueueWebhook({
    event: 'order.created',
    endpointId: order.webhookId,
    payload: { orderId: order.id, totalCents: order.totalCents },
    idempotencyKey: `wh_${order.id}`,
  });
  return { ok: true, orderId: order.id };
}
~~~

## Cost and effort trade-offs

Edit the monthly webhook volume (millions) or engineering day rate below to recalculate the 12-month cost comparison.

~~~cells Comparison
format: B=#,##0 C=#,##0 D=#,##0
Factor,Postgres outbox,Redis stream,Managed SQS
Monthly webhook volume (millions),12,12,12
Initial build effort (days),2,4,5
Engineering day cost ($),900,900,900
Build cost ($),=B3*B4,=C3*C4,=D3*D4
Monthly infra cost ($),=B2*1.5,=C2*4+45,=D2*0.8+15
12-month total cost ($),=B5+B6*12,=C5+C6*12,=D5+D6*12
~~~

## Tell me what to build first

Select the approach, first batch of endpoints and retry cap below. In SmallDocs Cloud or `sdoc feedback`, your answers write directly back into this file so I can start the exact PR you want.

~~~form
id: webhook-refactor-choice
fields:
  - name: approach
    type: radio
    label: Which architecture should I implement?
    options: ["Option 1: Postgres outbox (fastest PR)", "Option 2: Redis stream (low latency)", "Option 3: Managed SQS + DLQ"]
    required: true
    default: "Option 1: Postgres outbox (fastest PR)"

  - name: endpoints
    type: checkbox
    label: Which webhook endpoints should I migrate in the first PR?
    options: [Billing invoice events, Slack alert notifications, CRM contact sync, Audit log exports]
    default: [Slack alert notifications, CRM contact sync]

  - name: max_retries
    type: number
    label: Max retry attempts before dead-lettering
    min: 1
    max: 15
    step: 1
    default: 5

  - name: notes
    type: textarea
    label: Constraints or preferences before I write code
    rows: 3
    placeholder: "For example: keep payload signing headers identical, or skip adding new Terraform modules..."

buttons:
  - name: start_pr
    label: Send instructions to agent
    help: "Saves your selected approach and scope directly into this document."
~~~
