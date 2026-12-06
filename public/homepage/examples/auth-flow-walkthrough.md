---
title: How our OAuth token refresh works
styles:
  background: "#F5F3FA"
  color: "#221D33"
  h2:
    color: "#523B8A"
  blocks:
    background: "#EAE4F6"
    color: "#221D33"
---

# How our OAuth token refresh works

When two browser tabs hit an expired access token at the same millisecond, both tried to rotate the refresh token. The second request failed with `invalid_grant` and logged the user out.

Below is the visual walkthrough we put together for the team: four presentation slides, the exact sequence diagram and the single-flight lock we shipped.

## Visual walkthrough in four slides

~~~slide
grid 16 9 bg=#161128
c 13.8 2.0 2.5 fill=#2E1F5E opacity=0.75 bleed=allow
c 14.5 7.0 1.7 fill=#1E3A8A opacity=0.55 bleed=allow
r 1 0.9 4.5 0.65 fill=#2B2054 radius=0.32 text=caption align=center color=#DDD6FE | AUTH ARCHITECTURE  -  4 SLIDES
icon 12.6 1.55 1.5 1.5 name=shield-check color=#A78BFA
r 1 1.95 10.6 2.3 text=title align=left color=#FFFFFF | Why concurrent token refreshes logged users out
r 1 4.45 11.4 1.4 text=body align=left color=#C4B5FD | Two browser tabs collided on a rotating refresh token. Here is the 9-line client lock and 30-second grace window that stopped accidental logouts.
r 1 6.55 4.3 1.45 fill=#231B42 radius=0.22 padding=0.25 align=left color=#F5F3FF | **2 tabs racing**\nSame expired token
r 5.7 6.55 4.6 1.45 fill=#231B42 radius=0.22 padding=0.25 align=left color=#F5F3FF | **1 shared promise**\nSingle-flight client lock
r 10.7 6.55 4.3 1.45 fill=#16382C radius=0.22 padding=0.25 align=left color=#D1FAE5 | **30s grace window**\nSafe for mobile retries
~~~

~~~slide
grid 16 9 bg=#F7F5FC
r 1 0.55 14 0.9 text=subtitle align=left color=#1E1633 | The bug: two tabs raced to rotate the same token
r 1 1.95 3.6 1.8 #tabA fill=#E0E7FF radius=0.24 padding=0.25 align=left color=#1E1B4B | **Tab A**\nSends `refresh_1`
icon 3.85 2.2 0.52 0.52 name=monitor color=#4F46E5
r 1 4.3 3.6 1.8 #tabB fill=#E0E7FF radius=0.24 padding=0.25 align=left color=#1E1B4B | **Tab B** (+2ms)\nSends `refresh_1`
icon 3.85 4.55 0.52 0.52 name=monitor color=#4F46E5
cyl 6.35 2.45 2.7 3.1 #srv fill=#2E2354 color=#FFFFFF padding=0.22 align=center | **OAuth**\nServer
a @tabA.right 6.2 3.3 color=#4F46E5
a @tabB.right 6.2 4.75 color=#DC2626
r 10.65 1.9 4.35 1.8 #ok fill=#DCFCE7 radius=0.24 padding=0.25 align=left color=#14532D | **1st request wins**\nRotates to `refresh_2`
icon 14.2 2.15 0.52 0.52 name=shield-check color=#16A34A
r 10.65 4.25 4.35 1.9 #boom fill=#FEE2E2 radius=0.24 padding=0.25 align=left color=#7F1D1D | **2nd request fails**\n`invalid_grant` revokes family
icon 14.2 4.5 0.52 0.52 name=shield-alert color=#DC2626
a 9.2 3.3 @ok.left color=#16A34A
a 9.2 4.85 @boom.left color=#DC2626
r 1 6.85 14 1.35 fill=#FFE4E6 radius=0.22 padding=0.28 text=body align=left color=#881337 | **Result:** Replay detection treated a normal multi-tab refresh as token theft and logged out every open tab.
~~~

~~~slide
grid 16 9 bg=#F7F5FC
r 1 0.55 14 0.9 text=subtitle align=left color=#1E1633 | The fix: coalesce concurrent refreshes behind one lock
r 1 2.0 3.0 1.6 #t1 fill=#E0E7FF radius=0.24 padding=0.22 align=left color=#1E1B4B | **Tab A**\nHTTP 401
r 1 4.15 3.0 1.6 #t2 fill=#E0E7FF radius=0.24 padding=0.22 align=left color=#1E1B4B | **Tab B**\nHTTP 401
r 5.05 2.25 3.6 3.25 #lock fill=#4F46E5 color=#FFFFFF radius=0.28 padding=0.25 valign=bottom align=center | **refreshOnce()**\nShared in-flight promise
icon 6.5 2.55 0.7 0.7 name=lock color=#E0E7FF
a @t1.right 4.9 3.25 color=#4F46E5
a @t2.right 4.9 4.55 color=#4F46E5
cyl 9.7 2.45 2.25 2.85 #oauth fill=#2E2354 color=#FFFFFF padding=0.2 align=center | **OAuth**\n1 call
a @lock.right @oauth.left color=#4F46E5
r 12.65 2.25 2.35 3.25 #grace fill=#DCFCE7 radius=0.24 padding=0.22 valign=bottom align=center color=#14532D | **30s grace**\nOld token stays valid
icon 13.5 2.55 0.65 0.65 name=clock color=#16A34A
a @oauth.right @grace.left color=#16A34A
r 1 6.75 14 1.45 fill=#DCFCE7 radius=0.22 padding=0.28 text=body align=left color=#14532D | **Result:** Both tabs await the same promise and receive the fresh access token. Zero accidental logouts across tabs or flaky networks.
~~~

~~~slide
grid 16 9 bg=#F7F5FC
r 1 0.55 14 0.9 text=subtitle align=left color=#1E1633 | Three rules to keep multi-tab auth reliable
r 1 1.95 4.35 4.95 fill=#FFFFFF stroke=#DDD6FE strokeWidth=0.04 radius=0.26
r 1.35 2.3 0.95 0.95 fill=#EEF2FF radius=0.22
icon 1.55 2.5 0.55 0.55 name=lock color=#4F46E5
r 1.25 3.55 3.85 3.1 align=left valign=top color=#1E1633 | **1. Use one lock**\n\nRoute every refresh call through `refreshOnce()`. Never call `/oauth/token` directly.
r 5.82 1.95 4.35 4.95 fill=#FFFFFF stroke=#BAE6FD strokeWidth=0.04 radius=0.26
r 6.17 2.3 0.95 0.95 fill=#E0F2FE radius=0.22
icon 6.37 2.5 0.55 0.55 name=refresh-cw color=#0284C7
r 6.07 3.55 3.85 3.1 align=left valign=top color=#1E1633 | **2. Release in finally**\n\nAlways clear the cached promise in `finally` so network errors recover cleanly.
r 10.65 1.95 4.35 4.95 fill=#FFFFFF stroke=#BBF7D0 strokeWidth=0.04 radius=0.26
r 11.0 2.3 0.95 0.95 fill=#DCFCE7 radius=0.22
icon 11.2 2.5 0.55 0.55 name=clock color=#16A34A
r 10.9 3.55 3.85 3.1 align=left valign=top color=#1E1633 | **3. Keep 30s grace**\n\nClient locking stops browser races; the 30-second server grace window covers mobile retries.
r 1 7.45 14 0.8 text=caption align=left color=#5B5270 | See the sequence diagram and 9-line single-flight helper below.
~~~

## Request sequence with shared lock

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

## The single-flight helper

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
