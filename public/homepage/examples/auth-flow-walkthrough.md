---
title: How our OAuth token refresh works
---

# How our OAuth token refresh works

When two browser tabs hit an expired access token at the same millisecond, both tried to rotate the refresh token. The second request failed with `invalid_grant` and logged the user out.

Below is the walkthrough we put together for the team: three concise slides covering the bug and fix, the exact request sequence diagram, and the single-flight lock we shipped.

## Visual walkthrough in three slides

~~~slide
grid 16 9 bg=#FFFFFF
r 1 0.65 14 0.85 text=subtitle align=left color=#111827 | The bug: two tabs raced to rotate the same token
r 1 2.0 3.5 1.75 #tabA fill=#F8FAFC stroke=#CBD5E1 strokeWidth=0.04 radius=0.22 padding=0.26 align=left color=#0F172A | **Tab A**\nSends `refresh_1`
r 1 4.25 3.5 1.75 #tabB fill=#F8FAFC stroke=#CBD5E1 strokeWidth=0.04 radius=0.22 padding=0.26 align=left color=#0F172A | **Tab B** (+2ms)\nSends `refresh_1`
r 6.2 2.45 2.8 3.1 #srv fill=#111827 radius=0.26 color=#FFFFFF padding=0.24 align=center | **OAuth**\nServer
a @tabA.right 6.05 3.35 color=#2563EB
a @tabB.right 6.05 4.75 color=#DC2626
r 10.7 2.0 4.3 1.75 #ok fill=#ECFDF5 stroke=#A7F3D0 strokeWidth=0.04 radius=0.22 padding=0.26 align=left color=#065F46 | **1st request wins**\nRotates to `refresh_2`
r 10.7 4.25 4.3 1.75 #boom fill=#FEF2F2 stroke=#FECACA strokeWidth=0.04 radius=0.22 padding=0.26 align=left color=#991B1B | **2nd request fails**\n`invalid_grant` revokes family
a 9.15 3.35 @ok.left color=#16A34A
a 9.15 4.75 @boom.left color=#DC2626
r 1 6.75 14 1.35 fill=#FEF2F2 stroke=#FECACA strokeWidth=0.04 radius=0.22 padding=0.28 text=body align=left color=#991B1B | **Result:** Replay detection treated a normal multi-tab refresh as token theft and logged out every open tab.
~~~

~~~slide
grid 16 9 bg=#FFFFFF
r 1 0.65 14 0.85 text=subtitle align=left color=#111827 | The fix: coalesce concurrent refreshes behind one lock
r 1 2.05 2.9 1.65 #t1 fill=#F8FAFC stroke=#CBD5E1 strokeWidth=0.04 radius=0.22 padding=0.22 align=left color=#0F172A | **Tab A**\nHTTP 401
r 1 4.2 2.9 1.65 #t2 fill=#F8FAFC stroke=#CBD5E1 strokeWidth=0.04 radius=0.22 padding=0.22 align=left color=#0F172A | **Tab B**\nHTTP 401
r 5.0 2.35 3.55 3.1 #lock fill=#2563EB color=#FFFFFF radius=0.24 padding=0.26 align=center | **refreshOnce()**\nShared in-flight promise
a @t1.right 4.85 3.35 color=#2563EB
a @t2.right 4.85 4.65 color=#2563EB
r 9.6 2.35 2.3 3.1 #oauth fill=#111827 color=#FFFFFF radius=0.24 padding=0.22 align=center | **OAuth**\n1 call
a @lock.right @oauth.left color=#2563EB
r 12.75 2.35 2.25 3.1 #grace fill=#ECFDF5 stroke=#A7F3D0 strokeWidth=0.04 radius=0.24 padding=0.22 align=center color=#065F46 | **30s grace**\nOld token valid
a @oauth.right @grace.left color=#16A34A
r 1 6.75 14 1.35 fill=#ECFDF5 stroke=#A7F3D0 strokeWidth=0.04 radius=0.22 padding=0.28 text=body align=left color=#065F46 | **Result:** Both tabs await the same promise and receive the fresh access token. Zero accidental logouts across tabs or flaky networks.
~~~

~~~slide
grid 16 9 bg=#FFFFFF
r 1 0.65 14 0.85 text=subtitle align=left color=#111827 | Three rules to keep multi-tab auth reliable
r 1 2.0 4.35 4.85 fill=#F9FAFB stroke=#E5E7EB strokeWidth=0.04 radius=0.24 padding=0.35 align=left valign=top color=#111827 | **1. Use one lock**\n\nRoute every refresh call through `refreshOnce()`. Never call `/oauth/token` directly from feature code.
r 5.82 2.0 4.35 4.85 fill=#F9FAFB stroke=#E5E7EB strokeWidth=0.04 radius=0.24 padding=0.35 align=left valign=top color=#111827 | **2. Release in finally**\n\nAlways clear the cached promise inside `finally` so transient network failures recover on the next retry.
r 10.65 2.0 4.35 4.85 fill=#F9FAFB stroke=#E5E7EB strokeWidth=0.04 radius=0.24 padding=0.35 align=left valign=top color=#111827 | **3. Keep 30s grace**\n\nClient locking stops browser races; the 30-second server grace window covers dropped mobile responses.
r 1 7.45 14 0.7 text=caption align=left color=#6B7280 | See the sequence diagram and single-flight helper below for implementation details.
~~~

## Request sequence with shared lock

Instead of letting every failing API request call `/oauth/token` independently, all `401` handlers pass through one shared coordinator (`refreshOnce()`). The first caller kicks off the network request and stores the pending promise; any concurrent caller receives that exact same promise and replays its original API request once the new access token resolves.

~~~mermaid
sequenceDiagram
  participant T1 as Tab A
  participant T2 as Tab B
  participant L as refreshOnce()
  participant Auth as OAuth Server
  T1->>L: 401 expired token
  T2->>L: 401 expired token (2ms later)
  L->>Auth: POST /oauth/token (1 request)
  Auth-->>L: New access + refresh token
  L-->>T1: Resolves with new access token
  L-->>T2: Resolves with same new access token
~~~

On the server side, we keep the previous refresh token valid for a **30-second grace window** and return the already-rotated token pair if the same token arrives twice inside that window. That covers two cases an in-memory browser lock cannot see: two separate browser tabs waking up from sleep at the same time, and mobile clients whose first refresh response dropped on a tunnel handoff. Any replay *after* the 30-second window still revokes the token family as expected.

## The single-flight helper

The client lock stays intentionally small so every HTTP wrapper can call it without introducing a state machine:

~~~javascript
let inflightRefresh = null;

export function refreshOnce(refreshToken, fetchToken) {
  if (!inflightRefresh) {
    inflightRefresh = fetchToken(refreshToken).finally(() => {
      inflightRefresh = null;
    });
  }
  return inflightRefresh;
}
~~~

Two details matter in production:

- **Always reset inside `finally`**: if `fetchToken` rejects because the user went offline, clearing `inflightRefresh` ensures the next request can try again instead of awaiting a permanently rejected promise.
- **Coordinate across tabs when needed**: `inflightRefresh` deduplicates requests within one JavaScript realm (for example, parallel dashboard queries firing together on page load). For multi-tab coordination without relying on the server grace window, wrap the same function in `navigator.locks.request('oauth-refresh', ...)` so only one tab hits `/oauth/token` at a time and broadcasts the fresh token back to sibling tabs.
