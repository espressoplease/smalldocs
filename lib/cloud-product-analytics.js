'use strict';

const Database = require('better-sqlite3');
const { CURRENT_TERMS_VERSION } = require('./cloud-terms');
const DAY_MS = 86400000;
const HISTORY_DAYS = 90;
const RECENT_DOCUMENT_DAYS = 14;
const CACHE_MS = 60000;

function calendar(now) {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  return { now, today, week: today - 6 * DAY_MS, month: today - 29 * DAY_MS,
    start: today - (HISTORY_DAYS - 1) * DAY_MS };
}

function recentDocumentDays(now) {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const start = today - (RECENT_DOCUMENT_DAYS - 1) * DAY_MS;
  const days = [];
  for (let time = start; time <= today; time += DAY_MS) {
    days.push(new Date(time).toISOString().slice(0, 10));
  }
  return { start, days };
}

function dailySeries(rows, dates, fields) {
  const byDay = new Map(rows.map(row => [row.date, row]));
  const days = [];
  for (let time = dates.start; time <= dates.today; time += DAY_MS) {
    const date = new Date(time).toISOString().slice(0, 10);
    const row = { date };
    for (const field of fields) row[field] = (byDay.get(date) || {})[field] || 0;
    days.push(row);
  }
  return days;
}

// Public reports contain aggregates only. Identified account rows require
// administrator access and use a separate, uncached, paginated method.
class CloudProductAnalytics {
  constructor({ auth, store, billing, singlePlan, adminUserIds = '', now = Date.now }) {
    this.admins = new Set(String(adminUserIds).split(/[\s,]+/).filter(Boolean));
    this.now = now;
    this.db = new Database(auth.db.name, { readonly: true, fileMustExist: true });
    this.db.pragma('query_only = ON');
    try {
      if (store) this.db.prepare('ATTACH DATABASE ? AS content').run(store.db.name);
      if (billing) this.db.prepare('ATTACH DATABASE ? AS billing').run(billing.db.name);
    } catch (error) { this.db.close(); throw error; }
    this.hasContent = Boolean(store);
    this.hasBilling = Boolean(singlePlan && billing && store);
    this.publicCache = null;
    this.privateCache = null;
  }

  isAdmin(userId) { return this.admins.has(userId); }

  requireAdmin(userId) {
    if (!this.isAdmin(userId)) throw Object.assign(new Error('resource_unavailable'), { code: 'resource_unavailable' });
  }

  users(userId, after) {
    this.requireAdmin(userId);
    return this.db.transaction(() => {
      let position = null;
      if (after != null) {
        if (typeof after !== 'string' || !after || after.length > 128) throw Object.assign(new Error('invalid_request'), { code: 'invalid_request' });
        position = this.db.prepare('SELECT id,created_at_ms FROM cloud_auth_users WHERE id=?').get(after);
        if (!position) throw Object.assign(new Error('invalid_request'), { code: 'invalid_request' });
      }
      const now = this.now();
      const fields = `SELECT id,first_name,created_at_ms,disabled_at_ms,
        (TRIM(COALESCE(first_name,''))!='' AND TRIM(COALESCE(last_name,''))!='') AS profile_complete
        FROM cloud_auth_users WHERE created_at_ms<=@now`;
      const rows = position
        ? this.db.prepare(fields + ` AND (created_at_ms<@created_at_ms OR (created_at_ms=@created_at_ms AND id<@id))
          ORDER BY created_at_ms DESC,id DESC LIMIT 51`).all({ now, ...position })
        : this.db.prepare(fields + ' ORDER BY created_at_ms DESC,id DESC LIMIT 51').all({ now });
      const ids = JSON.stringify(rows.slice(0, 50).map(row => row.id));
      const emails = this.db.prepare(`SELECT DISTINCT user_id,verified_email FROM cloud_auth_identities
        WHERE user_id IN (SELECT value FROM json_each(?))
        AND verified_email IS NOT NULL AND TRIM(verified_email)!='' ORDER BY user_id,verified_email`).all(ids);
      const emailsById = new Map();
      for (const identity of emails) {
        if (!emailsById.has(identity.user_id)) emailsById.set(identity.user_id, []);
        emailsById.get(identity.user_id).push(identity.verified_email);
      }
      const progress = this.db.prepare(this.progressQuery() + ` SELECT id,agent,document,paid,subscribed,manual,enabled
        FROM progress WHERE id IN (SELECT value FROM json_each(@ids))`).all({
        now, terms: CURRENT_TERMS_VERSION, ids,
      });
      const byId = new Map(progress.map(row => [row.id, row]));
      const recent = recentDocumentDays(now);
      const dayIndex = new Map(recent.days.map((date, index) => [date, index]));
      const totalsById = new Map();
      const recentTotalsById = new Map();
      const dailyById = new Map();
      if (this.hasContent) {
        const docRows = this.db.prepare(`SELECT created_by_user_id AS user_id,
            CASE WHEN created_at_ms >= @recent_start THEN date(created_at_ms/1000,'unixepoch') ELSE NULL END AS day,
            COUNT(*) AS count
          FROM content.cloud_documents
          WHERE created_by_user_id IN (SELECT value FROM json_each(@ids))
            AND created_at_ms <= @now
          GROUP BY created_by_user_id, day`).all({ ids, now, recent_start: recent.start });
        for (const row of docRows) {
          totalsById.set(row.user_id, (totalsById.get(row.user_id) || 0) + row.count);
          if (row.day != null && dayIndex.has(row.day)) {
            if (!dailyById.has(row.user_id)) dailyById.set(row.user_id, new Array(RECENT_DOCUMENT_DAYS).fill(0));
            dailyById.get(row.user_id)[dayIndex.get(row.day)] = row.count;
            recentTotalsById.set(row.user_id, (recentTotalsById.get(row.user_id) || 0) + row.count);
          }
        }
      }
      const items = rows.slice(0, 50).map(row => {
        const firstName = row.first_name != null ? String(row.first_name).trim() : '';
        return {
          id: row.id, first_name: firstName || null, emails: emailsById.get(row.id) || [],
          created_at: new Date(row.created_at_ms).toISOString(), disabled: row.disabled_at_ms != null,
          profile_complete: Boolean(row.profile_complete),
          agent_connected: Boolean(byId.get(row.id).agent), document_created: Boolean(byId.get(row.id).document),
          documents_total: this.hasContent ? (totalsById.get(row.id) || 0) : null,
          documents_last_14_days: this.hasContent ? (recentTotalsById.get(row.id) || 0) : null,
          documents_daily: this.hasContent ? (dailyById.get(row.id) || new Array(RECENT_DOCUMENT_DAYS).fill(0)) : null,
          subscribed: this.hasBilling ? Boolean(byId.get(row.id).subscribed && byId.get(row.id).enabled) : null,
          paid_coverage: this.hasBilling ? Boolean(byId.get(row.id).paid && byId.get(row.id).enabled) : null,
          manual_access: this.hasBilling ? Boolean(byId.get(row.id).manual && byId.get(row.id).enabled) : null,
        };
      });
      return { items, document_days: recent.days, next_cursor: rows.length > 50 ? items[items.length - 1].id : null };
    })();
  }

  cached(key, build) {
    const now = this.now();
    const previous = this[key];
    const day = Math.floor(now / DAY_MS);
    if (previous && previous.day === day && now >= previous.at && now - previous.at < CACHE_MS) return previous.data;
    const data = this.db.transaction(() => build(calendar(now)))();
    this[key] = { at: now, day, data };
    return data;
  }

  signups() {
    return this.cached('publicCache', dates => this.readSignups(dates));
  }

  readSignups(dates) {
    const summary = this.db.prepare(`SELECT COUNT(*) AS total,
        COALESCE(SUM(created_at_ms >= @today),0) AS today,
        COALESCE(SUM(created_at_ms >= @week),0) AS last_7_days,
        COALESCE(SUM(created_at_ms >= @month),0) AS last_30_days
        FROM cloud_auth_users WHERE created_at_ms <= @now`).get(dates);
    const rows = this.db.prepare(`SELECT date(created_at_ms/1000,'unixepoch') AS date, COUNT(*) AS accounts
        FROM cloud_auth_users WHERE created_at_ms >= @start AND created_at_ms <= @now
        GROUP BY date ORDER BY date`).all(dates);
    // Explicit projection: never return identities, source rows or private metrics.
    return { available: true, generated_at: new Date(dates.now).toISOString(), timezone: 'UTC',
      summary, daily: dailySeries(rows, dates, ['accounts']) };
  }

  progressQuery() {
    const libraryUsers = this.hasContent ? `SELECT DISTINCT m.user_id FROM content.cloud_workspace_memberships m
      JOIN content.cloud_workspaces w ON w.id=m.workspace_id AND w.deleted_at_ms IS NULL
      JOIN content.cloud_projects p ON p.workspace_id=w.id AND p.deleted_at_ms IS NULL
      WHERE m.status='active'` : 'SELECT NULL AS user_id WHERE 0';
    const authors = this.hasContent ? `SELECT user_id FROM content.cloud_document_activation_events
      UNION SELECT created_by_user_id AS user_id FROM content.cloud_documents` : 'SELECT NULL AS user_id WHERE 0';
    const coverage = (provider, sponsored = true) => {
      if (!this.hasBilling) return 'SELECT NULL AS user_id WHERE 0';
      const active = provider === 'stripe'
        ? "s.provider='stripe' AND s.status='active' AND s.initial_payment_pending=0 AND s.access_activated_at_ms IS NOT NULL"
        : "s.provider='manual' AND s.status='active' AND s.initial_payment_pending=0";
      const owners = `SELECT a.owner_user_id AS user_id FROM billing.cloud_single_accounts a
        JOIN billing.cloud_billing_subscriptions s ON s.workspace_id=a.id WHERE ${active}`;
      return sponsored ? owners + ` UNION SELECT sp.user_id FROM billing.cloud_single_sponsors sp
        JOIN billing.cloud_billing_subscriptions s ON s.workspace_id=sp.account_id WHERE ${active}
        AND EXISTS (SELECT 1 FROM billing.cloud_single_libraries l
          JOIN content.cloud_workspace_memberships m ON m.workspace_id=l.workspace_id AND m.user_id=sp.user_id AND m.status='active'
          JOIN content.cloud_workspaces w ON w.id=m.workspace_id AND w.deleted_at_ms IS NULL
          WHERE l.account_id=sp.account_id)` : owners;
    };
    return `WITH library_users AS (${libraryUsers}), authors AS (${authors}), paid_people AS (${coverage('stripe')}),
      paid_owners AS (${coverage('stripe', false)}), manual_people AS (${coverage('manual')}),
      accounts AS (SELECT u.id, u.created_at_ms,
        CASE WHEN u.disabled_at_ms IS NULL THEN 1 ELSE 0 END AS enabled,
        CASE WHEN TRIM(COALESCE(u.first_name,''))!='' AND TRIM(COALESCE(u.last_name,''))!='' THEN 1 ELSE 0 END AS profile,
        EXISTS (SELECT 1 FROM cloud_auth_terms_acceptances t WHERE t.user_id=u.id AND t.terms_version=@terms) AS terms,
        EXISTS (SELECT 1 FROM library_users l WHERE l.user_id=u.id) AS library,
        EXISTS (SELECT 1 FROM cloud_cli_credentials c WHERE c.user_id=u.id AND c.created_at_ms<=@now) AS agent,
        EXISTS (SELECT 1 FROM authors a WHERE a.user_id=u.id) AS document,
        EXISTS (SELECT 1 FROM paid_people p WHERE p.user_id=u.id) AS paid,
        EXISTS (SELECT 1 FROM paid_owners p WHERE p.user_id=u.id) AS subscribed,
        EXISTS (SELECT 1 FROM manual_people m WHERE m.user_id=u.id) AS manual
        FROM cloud_auth_users u WHERE u.created_at_ms<=@now),
      progress AS (SELECT *, (enabled AND profile AND terms AND library) AS ready FROM accounts)`;
  }

  overview(userId) {
    // Check even on a cache hit. Library roles never confer product admin access.
    this.requireAdmin(userId);
    return this.cached('privateCache', dates => {
      const flags = this.progressQuery();
      const parameters = { ...dates, terms: CURRENT_TERMS_VERSION };
      const totals = this.db.prepare(flags + ` SELECT COUNT(*) AS accounts,
        COALESCE(SUM(enabled),0) AS enabled, COALESCE(SUM(profile),0) AS profile_complete,
        COALESCE(SUM(ready),0) AS ready, COALESCE(SUM(agent),0) AS agent_connected,
        COALESCE(SUM(document),0) AS document_created, COALESCE(SUM(paid AND enabled),0) AS paid_people FROM progress`).get(parameters);
      const rows = this.db.prepare(flags + ` SELECT date(created_at_ms/1000,'unixepoch') AS date,
        COUNT(*) AS accounts, SUM(profile) AS profile_complete, SUM(ready) AS ready,
        SUM(agent) AS agent_connected, SUM(document) AS document_created, SUM(paid AND enabled) AS paid_people
        FROM progress WHERE created_at_ms>=@start GROUP BY date ORDER BY date`).all(parameters);
      const libraries = this.hasContent ? this.db.prepare(`SELECT
        COALESCE(SUM(kind='personal'),0) AS personal, COALESCE(SUM(kind='team'),0) AS team
        FROM content.cloud_workspaces WHERE deleted_at_ms IS NULL`).get() : null;
      const billing = this.hasBilling ? this.db.prepare(`SELECT
        (SELECT COUNT(*) FROM billing.cloud_billing_personal_trials) AS trials_started,
        COALESCE(SUM(status='active' AND initial_payment_pending=0 AND access_activated_at_ms IS NOT NULL),0) AS active_subscriptions,
        COALESCE(SUM(status='past_due'),0) AS past_due_subscriptions,
        COALESCE(SUM(initial_payment_pending=1 AND status!='canceled'),0) AS pending_subscriptions,
        COALESCE(SUM(status='canceled'),0) AS canceled_subscriptions,
        COALESCE(SUM(CASE WHEN status='active' AND initial_payment_pending=0 AND access_activated_at_ms IS NOT NULL THEN seat_quantity ELSE 0 END),0) AS billed_seats
        FROM billing.cloud_billing_subscriptions WHERE provider='stripe'`).get() : null;
      return { generated_at: new Date(dates.now).toISOString(), timezone: 'UTC',
        signups: this.readSignups(dates).summary, totals, libraries, billing,
        cohorts: dailySeries(rows, dates, ['accounts', 'profile_complete', 'ready', 'agent_connected', 'document_created', 'paid_people']) };
    });
  }

  close() { this.db.close(); }
}

module.exports = { CloudProductAnalytics, DAY_MS, RECENT_DOCUMENT_DAYS, CACHE_MS };
