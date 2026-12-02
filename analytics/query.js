/**
 * Analytics queries — reads raw visit counts from the visits table.
 *
 * No unique-user math: every metric is COUNT(*) of page-load visits.
 * The cohort table answers "how much activity did the W-N cohort
 * generate in week W-M", not "how many people". Same person revisiting
 * 50 times = 50 visits.
 *
 * Legacy merge: the project moved from sdocs.dev to smalldocs.org in
 * June 2026 and each deployment keeps its own SQLite files. When
 * ANALYTICS_LEGACY_DB (and optionally ANALYTICS_LEGACY_SHORT_LINKS_DB)
 * point at the old deployment's files, every count below is the sum of
 * both databases, so the dashboard shows the project's full history.
 * Both apps run on the same box as the same user, so this is a direct
 * read-only file open, not an HTTP fetch. A missing or unreadable
 * legacy file degrades to current-site-only data.
 */
const fs = require('fs');
const { getDB } = require('./db');
const { isISOWeek } = require('./week');
const shortLinks = require('../short-links/db');
const githubStars = require('./github-stars');
const npmDownloads = require('./npm-downloads');

// All visit-table reads for one database handle. `sources` is returned
// un-truncated here; the top-10 cut happens after any merge so the
// combined ranking is exact.
function readVisitPayload(db) {
  var weeks = db.prepare(
    "SELECT DISTINCT visit_week FROM visits ORDER BY visit_week"
  ).all().map(function (r) { return r.visit_week; }).filter(isISOWeek);

  // Cohort "size" = visits the cohort generated in its birth week.
  // Defined this way so the diagonal of the table is always the baseline
  // each later week is compared against.
  var sizeRows = db.prepare(
    "SELECT cohort_week, COUNT(*) as cohort_size FROM visits WHERE cohort_week != '' AND cohort_week = visit_week GROUP BY cohort_week ORDER BY cohort_week"
  ).all().filter(function (r) { return isISOWeek(r.cohort_week); });

  var cellRows = db.prepare(
    "SELECT cohort_week, visit_week, COUNT(*) as visits FROM visits WHERE cohort_week != '' GROUP BY cohort_week, visit_week ORDER BY cohort_week, visit_week"
  ).all().filter(function (r) { return isISOWeek(r.cohort_week) && isISOWeek(r.visit_week); });

  var cohortMap = {};
  sizeRows.forEach(function (r) {
    cohortMap[r.cohort_week] = { cohort_week: r.cohort_week, cohort_size: r.cohort_size, visits: {} };
  });
  // Cohorts with zero birth-week visits (e.g. cohort set in browser but server
  // only saw later weeks): include them so they still show up in the table.
  cellRows.forEach(function (r) {
    if (!cohortMap[r.cohort_week]) {
      cohortMap[r.cohort_week] = { cohort_week: r.cohort_week, cohort_size: 0, visits: {} };
    }
    cohortMap[r.cohort_week].visits[r.visit_week] = r.visits;
  });

  var cohorts = Object.keys(cohortMap).sort().map(function (k) { return cohortMap[k]; });

  // Unattributed visits (no cohort reported — opt-out / private browsing)
  var unattributed = {};
  db.prepare(
    "SELECT cohort_week, visit_week, COUNT(*) as visits FROM visits GROUP BY cohort_week, visit_week ORDER BY visit_week"
  ).all().forEach(function (r) {
    if (!isISOWeek(r.cohort_week) && isISOWeek(r.visit_week)) {
      unattributed[r.visit_week] = (unattributed[r.visit_week] || 0) + r.visits;
    }
  });

  var devices = db.prepare(
    "SELECT device, COUNT(*) as count FROM visits WHERE device != '' GROUP BY device ORDER BY count DESC"
  ).all();

  var browsers = db.prepare(
    "SELECT browser, COUNT(*) as count FROM visits WHERE browser != '' GROUP BY browser ORDER BY count DESC"
  ).all();

  var sources = db.prepare(
    "SELECT referer, COUNT(*) as count FROM visits WHERE referer != '' GROUP BY referer ORDER BY count DESC"
  ).all();

  var volume = db.prepare(
    "SELECT visit_week, COUNT(*) as visits FROM visits GROUP BY visit_week ORDER BY visit_week"
  ).all();

  // Local time-of-day and weekday, reported by the browser. Wrapped because a
  // legacy database predates these columns: a missing column throws, and we
  // want that to degrade to "no local data" rather than break the whole read.
  var byHour = [];
  try {
    byHour = db.prepare(
      "SELECT local_hour AS hour, COUNT(*) as count FROM visits WHERE local_hour IS NOT NULL GROUP BY local_hour ORDER BY local_hour"
    ).all();
  } catch (e) { byHour = []; }

  var byDow = [];
  try {
    byDow = db.prepare(
      "SELECT local_dow AS dow, COUNT(*) as count FROM visits WHERE local_dow IS NOT NULL GROUP BY local_dow ORDER BY local_dow"
    ).all();
  } catch (e) { byDow = []; }

  // How each visit opened (short link vs full link vs local file vs app).
  // Wrapped for the same legacy-db-missing-column reason as the two above.
  var loadTypes = [];
  try {
    loadTypes = db.prepare(
      "SELECT load_type AS type, COUNT(*) as count FROM visits WHERE load_type != '' GROUP BY load_type ORDER BY count DESC"
    ).all();
  } catch (e) { loadTypes = []; }

  // Every lowercase ?src= label becomes its own weekly series. Keep homepage
  // and short-link data separate so each Sources link describes its channel.
  function readSourceCampaigns(loadType) {
    var sourceMap = Object.create(null);
    var where = "traffic_source != '' AND load_type IN ('short', 'home')";
    var args = [];
    if (loadType) {
      where = "traffic_source != '' AND load_type = ?";
      args.push(loadType);
    }
    var sourceRows = db.prepare(
      'SELECT LOWER(traffic_source) AS source, visit_week, COUNT(*) AS visits FROM visits WHERE ' + where + ' GROUP BY LOWER(traffic_source), visit_week ORDER BY LOWER(traffic_source), visit_week'
    );
    var rows = args.length ? sourceRows.all(args[0]) : sourceRows.all();
    rows.forEach(function (row) {
      var campaign = sourceMap[row.source];
      if (!campaign) campaign = sourceMap[row.source] = { source: row.source, total: 0, visits: {} };
      campaign.visits[row.visit_week] = row.visits;
      campaign.total += row.visits;
    });
    return Object.keys(sourceMap).map(function (source) { return sourceMap[source]; })
      .sort(function (a, b) { return b.total - a.total || a.source.localeCompare(b.source); });
  }
  var sourceCampaigns = [];
  var sourceCampaignsByType = { short: [], home: [] };
  try {
    sourceCampaigns = readSourceCampaigns();
    sourceCampaignsByType.short = readSourceCampaigns('short');
    sourceCampaignsByType.home = readSourceCampaigns('home');
  } catch (e) {
    sourceCampaigns = [];
    sourceCampaignsByType = { short: [], home: [] };
  }

  return { weeks: weeks, cohorts: cohorts, unattributed: unattributed,
           devices: devices, browsers: browsers, sources: sources, volume: volume,
           byHour: byHour, byDow: byDow, loadTypes: loadTypes,
           sourceCampaigns: sourceCampaigns, sourceCampaignsByType: sourceCampaignsByType };
}

// Sum two keyed count lists ([{key, count}]) into one, sorted by count desc.
function sumCounts(a, b, key, valKey) {
  var map = {};
  (a || []).concat(b || []).forEach(function (r) {
    map[r[key]] = (map[r[key]] || 0) + r[valKey];
  });
  return Object.keys(map).map(function (k) {
    var row = {}; row[key] = k; row[valKey] = map[k]; return row;
  }).sort(function (x, y) { return y[valKey] - x[valKey]; });
}

// Sum two {week: count} objects.
function sumWeekObjects(a, b) {
  var out = {};
  [a || {}, b || {}].forEach(function (obj) {
    Object.keys(obj).forEach(function (w) { out[w] = (out[w] || 0) + obj[w]; });
  });
  return out;
}

function mergeSourceCampaigns(a, b) {
  var map = Object.create(null);
  (a || []).concat(b || []).forEach(function (campaign) {
    var source = String(campaign.source || '').trim().toLowerCase();
    if (!source) return;
    var merged = map[source];
    if (!merged) merged = map[source] = { source: source, total: 0, visits: {} };
    Object.keys(campaign.visits || {}).forEach(function (week) {
      merged.visits[week] = (merged.visits[week] || 0) + campaign.visits[week];
      merged.total += campaign.visits[week];
    });
  });
  return Object.keys(map).map(function (source) { return map[source]; })
    .sort(function (x, y) { return y.total - x.total || x.source.localeCompare(y.source); });
}

function mergeSourceCampaignsByType(a, b) {
  return {
    short: mergeSourceCampaigns(a && a.short, b && b.short),
    home: mergeSourceCampaigns(a && a.home, b && b.home)
  };
}

function mergeVisitPayloads(a, b) {
  var weeks = Array.from(new Set((a.weeks || []).concat(b.weeks || []))).sort();

  var cohortMap = {};
  (a.cohorts || []).concat(b.cohorts || []).forEach(function (c) {
    var m = cohortMap[c.cohort_week];
    if (!m) {
      m = cohortMap[c.cohort_week] = { cohort_week: c.cohort_week, cohort_size: 0, visits: {} };
    }
    m.cohort_size += c.cohort_size;
    Object.keys(c.visits).forEach(function (w) {
      m.visits[w] = (m.visits[w] || 0) + c.visits[w];
    });
  });
  var cohorts = Object.keys(cohortMap).sort().map(function (k) { return cohortMap[k]; });

  var volumeMap = {};
  (a.volume || []).concat(b.volume || []).forEach(function (r) {
    volumeMap[r.visit_week] = (volumeMap[r.visit_week] || 0) + r.visits;
  });
  var volume = Object.keys(volumeMap).sort().map(function (w) {
    return { visit_week: w, visits: volumeMap[w] };
  });

  // Hour/weekday buckets sum by key; re-sort numerically so the dashboard gets
  // them in clock/week order (sumCounts sorts by count, which we don't want here).
  var byHour = sumCounts(a.byHour, b.byHour, 'hour', 'count')
    .sort(function (x, y) { return x.hour - y.hour; });
  var byDow = sumCounts(a.byDow, b.byDow, 'dow', 'count')
    .sort(function (x, y) { return x.dow - y.dow; });
  return {
    weeks: weeks,
    cohorts: cohorts,
    unattributed: sumWeekObjects(a.unattributed, b.unattributed),
    devices: sumCounts(a.devices, b.devices, 'device', 'count'),
    browsers: sumCounts(a.browsers, b.browsers, 'browser', 'count'),
    sources: sumCounts(a.sources, b.sources, 'referer', 'count'),
    volume: volume,
    byHour: byHour,
    byDow: byDow,
    loadTypes: sumCounts(a.loadTypes, b.loadTypes, 'type', 'count'),
    sourceCampaigns: mergeSourceCampaigns(a.sourceCampaigns, b.sourceCampaigns),
    sourceCampaignsByType: mergeSourceCampaignsByType(a.sourceCampaignsByType, b.sourceCampaignsByType),
  };
}

function readLegacyVisitPayload(dbPath) {
  var Database = require('better-sqlite3');
  var db = new Database(dbPath, { readonly: true });
  try { return readVisitPayload(db); } finally { db.close(); }
}

// Same weekly bucketing as short-links/db.js getWeeklyCreationCounts, run
// against the legacy short_links.db.
function readLegacyShortLinkCounts(dbPath) {
  var Database = require('better-sqlite3');
  var { getISOWeek } = require('./week');
  var db = new Database(dbPath, { readonly: true });
  try {
    var counts = {};
    db.prepare('SELECT created_at FROM short_links').all().forEach(function (r) {
      var p = r.created_at.slice(0, 10).split('-').map(Number);
      var week = getISOWeek(new Date(p[0], p[1] - 1, p[2]));
      counts[week] = (counts[week] || 0) + 1;
    });
    return Object.keys(counts).sort().map(function (w) { return { week: w, count: counts[w] }; });
  } finally { db.close(); }
}

// Segments that exist only in the current DB (load_type + local hour/dow are
// collected going forward; the legacy DB predates them). Sourced from the
// current DB alone, so no legacy merge applies. Every query is wrapped so a DB
// missing the columns degrades to empty rather than throwing.
//
//   cohortsByType[type] -> the same cohort array shape as the aggregate table,
//                          but built only from visits of that load_type.
//   dowByWeek[week][dow] / hourByWeek[week][hour] -> per-week local buckets that
//                          drive the compact per-week small-multiples.
function readSegments(db) {
  var cohortsByType = {};
  try {
    var sizeRows = db.prepare(
      "SELECT load_type, cohort_week, COUNT(*) cohort_size FROM visits WHERE cohort_week != '' AND load_type != '' AND cohort_week = visit_week GROUP BY load_type, cohort_week"
    ).all().filter(function (r) { return isISOWeek(r.cohort_week); });
    var cellRows = db.prepare(
      "SELECT load_type, cohort_week, visit_week, COUNT(*) visits FROM visits WHERE cohort_week != '' AND load_type != '' GROUP BY load_type, cohort_week, visit_week"
    ).all().filter(function (r) { return isISOWeek(r.cohort_week) && isISOWeek(r.visit_week); });
    var maps = {};
    sizeRows.forEach(function (r) {
      (maps[r.load_type] = maps[r.load_type] || {})[r.cohort_week] =
        { cohort_week: r.cohort_week, cohort_size: r.cohort_size, visits: {} };
    });
    cellRows.forEach(function (r) {
      var m = (maps[r.load_type] = maps[r.load_type] || {});
      if (!m[r.cohort_week]) m[r.cohort_week] = { cohort_week: r.cohort_week, cohort_size: 0, visits: {} };
      m[r.cohort_week].visits[r.visit_week] = r.visits;
    });
    Object.keys(maps).forEach(function (t) {
      cohortsByType[t] = Object.keys(maps[t]).sort().map(function (k) { return maps[t][k]; });
    });
  } catch (e) { cohortsByType = {}; }

  var dowByWeek = {};
  try {
    db.prepare("SELECT visit_week, local_dow AS dow, COUNT(*) count FROM visits WHERE local_dow IS NOT NULL GROUP BY visit_week, local_dow").all()
      .forEach(function (r) { (dowByWeek[r.visit_week] = dowByWeek[r.visit_week] || {})[r.dow] = r.count; });
  } catch (e) { dowByWeek = {}; }

  var hourByWeek = {};
  try {
    db.prepare("SELECT visit_week, local_hour AS hour, COUNT(*) count FROM visits WHERE local_hour IS NOT NULL GROUP BY visit_week, local_hour").all()
      .forEach(function (r) { (hourByWeek[r.visit_week] = hourByWeek[r.visit_week] || {})[r.hour] = r.count; });
  } catch (e) { hourByWeek = {}; }

  return { cohortsByType: cohortsByType, dowByWeek: dowByWeek, hourByWeek: hourByWeek };
}

function readTargetedPlacements(db) {
  var map = Object.create(null);
  try {
    db.prepare(
      "SELECT placement_id, short_link_id, LOWER(traffic_source) AS source, visit_week, " +
      "COUNT(*) AS visits, MIN(timestamp) AS first_seen, MAX(timestamp) AS last_seen " +
      "FROM visits WHERE load_type = 'short' AND placement_id != '' AND short_link_id != '' " +
      'GROUP BY placement_id, short_link_id, LOWER(traffic_source), visit_week ' +
      'ORDER BY placement_id, visit_week'
    ).all().forEach(function (row) {
      var key = row.placement_id + '|' + row.short_link_id + '|' + row.source;
      var placement = map[key];
      if (!placement) {
        placement = map[key] = {
          placementId: row.placement_id,
          shortLinkId: row.short_link_id,
          source: row.source,
          total: 0,
          firstSeen: row.first_seen,
          lastSeen: row.last_seen,
          visits: {}
        };
      }
      placement.visits[row.visit_week] = row.visits;
      placement.total += row.visits;
      if (row.first_seen < placement.firstSeen) placement.firstSeen = row.first_seen;
      if (row.last_seen > placement.lastSeen) placement.lastSeen = row.last_seen;
    });
  } catch (e) { return []; }
  return Object.keys(map).map(function (key) { return map[key]; })
    .sort(function (a, b) { return b.total - a.total || a.placementId.localeCompare(b.placementId); });
}

function readAgentTryFunnel(db, nowDate) {
  var emptyTotals = { prompt_copy: 0, guide_fetch: 0, doc_created: 0, doc_opened: 0 };
  var now = nowDate instanceof Date ? nowDate : new Date();
  var days = [];
  var dayMap = Object.create(null);
  for (var i = 13; i >= 0; i--) {
    var d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    var key = d.toISOString().slice(0, 10);
    var entry = { day: key, prompt_copy: 0, guide_fetch: 0, doc_created: 0, doc_opened: 0 };
    days.push(entry);
    dayMap[key] = entry;
  }
  var startDay = days[0].day;
  var totals = Object.assign({}, emptyTotals);
  var last14Totals = Object.assign({}, emptyTotals);
  var weeklyMap = Object.create(null);

  try {
    db.prepare(
      'SELECT event, COUNT(*) AS count FROM agent_try_events GROUP BY event'
    ).all().forEach(function (row) {
      if (Object.prototype.hasOwnProperty.call(totals, row.event)) {
        totals[row.event] = row.count;
      }
    });

    db.prepare(
      'SELECT day, event, COUNT(*) AS count FROM agent_try_events WHERE day >= ? GROUP BY day, event'
    ).all(startDay).forEach(function (row) {
      var bucket = dayMap[row.day];
      if (bucket && Object.prototype.hasOwnProperty.call(bucket, row.event)) {
        bucket[row.event] = row.count;
        last14Totals[row.event] += row.count;
      }
    });

    db.prepare(
      'SELECT visit_week, event, COUNT(*) AS count FROM agent_try_events GROUP BY visit_week, event ORDER BY visit_week'
    ).all().forEach(function (row) {
      if (!isISOWeek(row.visit_week) || !Object.prototype.hasOwnProperty.call(emptyTotals, row.event)) return;
      var w = weeklyMap[row.visit_week];
      if (!w) w = weeklyMap[row.visit_week] = { week: row.visit_week, prompt_copy: 0, guide_fetch: 0, doc_created: 0, doc_opened: 0 };
      w[row.event] = row.count;
    });
  } catch (e) {
    // Table absent on an older database; degrade to zeroes.
  }

  var weekly = Object.keys(weeklyMap).sort().map(function (w) { return weeklyMap[w]; });
  return {
    totals: totals,
    last14Days: { totals: last14Totals, days: days },
    weekly: weekly,
  };
}

function readMergedVisitPayload() {
  var payload = readVisitPayload(getDB());
  var legacyDbPath = process.env.ANALYTICS_LEGACY_DB;
  if (legacyDbPath && fs.existsSync(legacyDbPath)) {
    try {
      payload = mergeVisitPayloads(payload, readLegacyVisitPayload(legacyDbPath));
    } catch (e) {
      console.log('[analytics] legacy db unreadable, serving current-site data only: ' + e.message);
    }
  }
  return payload;
}

function getSourceData(type) {
  var pageType = type === 'short' || type === 'home' ? type : '';
  var payload = readMergedVisitPayload();
  return {
    generated: new Date().toISOString(),
    weeks: payload.weeks,
    sourceCampaigns: pageType
      ? (payload.sourceCampaignsByType[pageType] || [])
      : payload.sourceCampaigns,
    targetedPlacements: pageType === 'short' ? readTargetedPlacements(getDB()) : []
  };
}

function getRetentionData() {
  var payload = readMergedVisitPayload();
  var segments = readSegments(getDB());

  var shortLinkWeekly = [];
  try { shortLinkWeekly = shortLinks.getWeeklyCreationCounts(); } catch (e) { /* short_links DB missing */ }
  var legacyLinksPath = process.env.ANALYTICS_LEGACY_SHORT_LINKS_DB;
  if (legacyLinksPath && fs.existsSync(legacyLinksPath)) {
    try {
      shortLinkWeekly = sumCounts(shortLinkWeekly, readLegacyShortLinkCounts(legacyLinksPath), 'week', 'count')
        .sort(function (x, y) { return x.week < y.week ? -1 : 1; });
    } catch (e) {
      console.log('[analytics] legacy short-links db unreadable: ' + e.message);
    }
  }

  // Stars come from the GitHub API for the one consolidated repo; the legacy
  // deployment tracked the same repo, so there is nothing to sum.
  var stars = [];
  try { stars = githubStars.getWeeklyStars(); } catch (e) { /* network unavailable */ }

  // npm downloads for the CLI package, weekly. Same one-package story as stars:
  // a single public API, nothing to merge across deployments.
  var downloads = [];
  try { downloads = npmDownloads.getWeeklyDownloads(); } catch (e) { /* network unavailable */ }

  return {
    generated: new Date().toISOString(),
    weeks: payload.weeks,
    cohorts: payload.cohorts,
    unattributed: payload.unattributed,
    devices: payload.devices,
    browsers: payload.browsers,
    sources: payload.sources.slice(0, 10),
    volume: payload.volume,
    byHour: payload.byHour,
    byDow: payload.byDow,
    loadTypes: payload.loadTypes,
    sourceCampaigns: payload.sourceCampaigns,
    sourceCampaignsByType: payload.sourceCampaignsByType,
    cohortsByType: segments.cohortsByType,
    dowByWeek: segments.dowByWeek,
    hourByWeek: segments.hourByWeek,
    shortLinks: shortLinkWeekly,
    stars: stars,
    downloads: downloads,
    agentTry: readAgentTryFunnel(getDB())
  };
}

module.exports = { getRetentionData, getSourceData, readVisitPayload, readTargetedPlacements, mergeVisitPayloads, mergeSourceCampaigns, mergeSourceCampaignsByType, readSegments, readAgentTryFunnel };
