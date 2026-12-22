'use strict';

// In-memory watch/handoff coordinator for live Cloud feedback sessions.
// Keeps track of active `sdoc cloud wait` / `sdoc feedback` watchers per document,
// broadcasts live waiting status to open Cloud browser tabs, and delivers explicit
// handoff signals (form submit or "Send to agent") with a monotonic sequence cursor
// so brief SSE reconnects never miss a click.

const crypto = require('crypto');

const DEFAULT_TTL_MS = 60 * 60 * 1000;
const MAX_TTL_MS = 4 * 60 * 60 * 1000;
const DISCONNECT_GRACE_MS = 5 * 1000;
const MAX_BUFFERED_EVENTS = 50;
const SWEEP_INTERVAL_MS = 30 * 1000;
const MAX_MESSAGE_CHARS = 280;

function createCloudWatchHub(options) {
  const opts = options || {};
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const disconnectGraceMs = typeof opts.disconnectGraceMs === 'number'
    ? opts.disconnectGraceMs : DISCONNECT_GRACE_MS;

  // Map<documentId, { seq, events[], watches: Map<watchId, watch>, browserListeners: Set<fn> }>
  const docs = new Map();

  function getOrCreateDoc(documentId) {
    let entry = docs.get(documentId);
    if (!entry) {
      entry = {
        seq: 0,
        events: [],
        watches: new Map(),
        browserListeners: new Set(),
      };
      docs.set(documentId, entry);
    }
    return entry;
  }

  function sanitizeMessage(message) {
    if (typeof message !== 'string') return null;
    const trimmed = message.trim().replace(/\s+/g, ' ');
    if (!trimmed) return null;
    return trimmed.slice(0, MAX_MESSAGE_CHARS);
  }

  function pruneDoc(documentId, entry) {
    const t = now();
    let changed = false;
    for (const [watchId, watch] of entry.watches.entries()) {
      if (watch.expires_at <= t) {
        if (watch.graceTimer) clearTimeout(watch.graceTimer);
        entry.watches.delete(watchId);
        changed = true;
      }
    }
    // Drop buffered events older than 1 hour.
    const cutoff = t - DEFAULT_TTL_MS;
    if (entry.events.length && entry.events[0].at_ms < cutoff) {
      entry.events = entry.events.filter((e) => e.at_ms >= cutoff);
    }
    if (changed) notifyBrowserStatus(documentId, entry);
    if (!entry.watches.size && !entry.browserListeners.size && !entry.events.length) {
      docs.delete(documentId);
    }
  }

  function statusFor(entry) {
    if (!entry || !entry.watches.size) {
      return { waiting: false, watch_count: 0, message: null };
    }
    let latest = null;
    for (const watch of entry.watches.values()) {
      if (!latest || watch.created_at >= latest.created_at) latest = watch;
    }
    return {
      waiting: true,
      watch_count: entry.watches.size,
      message: latest ? latest.message : null,
    };
  }

  function notifyBrowserStatus(documentId, entry) {
    if (!entry || !entry.browserListeners.size) return;
    const snapshot = statusFor(entry);
    for (const fn of Array.from(entry.browserListeners)) {
      try { fn(snapshot); } catch (_) {}
    }
  }

  function createWatch({ documentId, userId, message, baselineRevisionId, ttlMs }) {
    const entry = getOrCreateDoc(documentId);
    pruneDoc(documentId, entry);
    const t = now();
    const clampedTtl = Math.max(10 * 1000, Math.min(Number(ttlMs) || DEFAULT_TTL_MS, MAX_TTL_MS));
    const watchId = 'w_' + crypto.randomUUID().replace(/-/g, '');
    const watch = {
      watch_id: watchId,
      user_id: userId,
      message: sanitizeMessage(message),
      baseline_revision_id: typeof baselineRevisionId === 'string' && baselineRevisionId ? baselineRevisionId : null,
      created_at: t,
      expires_at: t + clampedTtl,
      ttl_ms: clampedTtl,
      listeners: new Set(),
      graceTimer: null,
    };
    entry.watches.set(watchId, watch);
    notifyBrowserStatus(documentId, entry);
    return {
      watch_id: watchId,
      current_seq: entry.seq,
      expires_at: new Date(watch.expires_at).toISOString(),
    };
  }

  function deleteWatch(documentId, watchId, userId) {
    const entry = docs.get(documentId);
    if (!entry) return false;
    const watch = entry.watches.get(watchId);
    if (!watch) return false;
    if (userId && watch.user_id !== userId) return false;
    if (watch.graceTimer) clearTimeout(watch.graceTimer);
    entry.watches.delete(watchId);
    notifyBrowserStatus(documentId, entry);
    pruneDoc(documentId, entry);
    return true;
  }

  function getWatchStatus(documentId) {
    const entry = docs.get(documentId);
    if (!entry) return { waiting: false, watch_count: 0, message: null };
    pruneDoc(documentId, entry);
    return statusFor(docs.get(documentId));
  }

  function subscribeAgent({ documentId, watchId, userId, sinceSeq, onEvent }) {
    const entry = docs.get(documentId);
    if (!entry) return null;
    const watch = entry.watches.get(watchId);
    if (!watch || (userId && watch.user_id !== userId)) return null;

    if (watch.graceTimer) {
      clearTimeout(watch.graceTimer);
      watch.graceTimer = null;
    }
    watch.expires_at = now() + watch.ttl_ms;
    watch.listeners.add(onEvent);

    const cursor = Number.isFinite(Number(sinceSeq)) ? Number(sinceSeq) : 0;
    for (const ev of entry.events) {
      if (ev.seq > cursor) {
        try { onEvent(ev); } catch (_) {}
      }
    }

    return function unsubscribe() {
      watch.listeners.delete(onEvent);
      if (watch.listeners.size === 0 && entry.watches.has(watchId)) {
        if (watch.graceTimer) clearTimeout(watch.graceTimer);
        watch.graceTimer = setTimeout(() => {
          watch.graceTimer = null;
          if (watch.listeners.size === 0 && entry.watches.has(watchId)) {
            entry.watches.delete(watchId);
            notifyBrowserStatus(documentId, entry);
            pruneDoc(documentId, entry);
          }
        }, disconnectGraceMs);
        if (watch.graceTimer.unref) watch.graceTimer.unref();
      }
    };
  }

  function touchWatch(documentId, watchId) {
    const entry = docs.get(documentId);
    const watch = entry && entry.watches.get(watchId);
    if (!watch) return false;
    watch.expires_at = now() + watch.ttl_ms;
    return true;
  }

  function subscribeBrowser(documentId, onStatus) {
    const entry = getOrCreateDoc(documentId);
    entry.browserListeners.add(onStatus);
    pruneDoc(documentId, entry);
    try { onStatus(statusFor(entry)); } catch (_) {}
    return function unsubscribe() {
      entry.browserListeners.delete(onStatus);
      pruneDoc(documentId, entry);
    };
  }

  function recordHandoff(documentId, payload) {
    const entry = getOrCreateDoc(documentId);
    pruneDoc(documentId, entry);
    const t = now();
    const type = payload && payload.type === 'form_submit' ? 'form_submit' : 'done';
    const event = {
      seq: ++entry.seq,
      type,
      document_id: documentId,
      revision_id: payload && typeof payload.revision_id === 'string' ? payload.revision_id : null,
      form_id: payload && typeof payload.form_id === 'string' ? payload.form_id : null,
      button: payload && typeof payload.button === 'string' ? payload.button : null,
      actor_user_id: payload && typeof payload.actor_user_id === 'string' ? payload.actor_user_id : null,
      at: new Date(t).toISOString(),
      at_ms: t,
    };
    entry.events.push(event);
    if (entry.events.length > MAX_BUFFERED_EVENTS) {
      entry.events.splice(0, entry.events.length - MAX_BUFFERED_EVENTS);
    }

    let notified = 0;
    for (const watch of entry.watches.values()) {
      for (const fn of Array.from(watch.listeners)) {
        notified++;
        try { fn(event); } catch (_) {}
      }
    }
    return {
      seq: event.seq,
      notified_watchers: notified,
      active_watchers: entry.watches.size,
      event,
    };
  }

  const sweepTimer = setInterval(() => {
    for (const [docId, entry] of Array.from(docs.entries())) {
      pruneDoc(docId, entry);
    }
  }, SWEEP_INTERVAL_MS);
  if (sweepTimer.unref) sweepTimer.unref();

  function close() {
    clearInterval(sweepTimer);
    for (const entry of docs.values()) {
      for (const watch of entry.watches.values()) {
        if (watch.graceTimer) clearTimeout(watch.graceTimer);
      }
    }
    docs.clear();
  }

  return {
    createWatch,
    deleteWatch,
    touchWatch,
    getWatchStatus,
    subscribeAgent,
    subscribeBrowser,
    recordHandoff,
    close,
  };
}

module.exports = { createCloudWatchHub };
