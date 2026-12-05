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

Below is the short visual walkthrough we put together to explain the fix to the team: three summary slides, the exact sequence diagram and the single-flight lock we shipped.

## Walkthrough in three slides

~~~slide
@extends cover
#eyebrow: Auth architecture note
#title: Why concurrent token refreshes logged users out
#subtitle: Single-flight refresh locking and a 30-second grace window
#meta: Engineering walkthrough
~~~

~~~slide
@extends two-column
#title: Before vs after the single-flight lock
#left-header: Before (race condition)
#left:
- Tab A and Tab B both receive HTTP 401
- Both send the same rotating refresh token
- Auth server revokes the token family on reuse
- Both tabs get logged out unexpectedly
#right-header: After (shared refresh lock)
#right:
- First caller acquires an in-flight promise lock
- Concurrent 401 callers await the same promise
- Auth server keeps the prior token valid for 30s
- Zero accidental logouts across multi-tab sessions
~~~

~~~slide
@extends title-body
#title: Three rules to keep in mind
#body:
- Never call `/oauth/token` directly outside `refreshOnce()`
- Always clear the cached promise in `finally` so network errors recover
- Keep the server-side 30-second rotation grace window for mobile retries
#footer: See the sequence diagram and helper below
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
