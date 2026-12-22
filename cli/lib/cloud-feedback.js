'use strict';

// Cloud feedback reading and live watch/handoff for `sdoc feedback`,
// `sdoc cloud wait`, and `sdoc cloud feedback`.

const fs = require('fs');
const constants = require('./constants');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HELP = `SmallDocs Cloud feedback and live wait

WAIT FOR FEEDBACK ON A FILE (creates/updates Cloud doc, opens browser, blocks until handoff)

  sdoc feedback review.md --json
  sdoc feedback review.md --message "Pick one option or leave comments" --json
  sdoc feedback review.md --keep-open --json
  sdoc feedback review.md --timeout 30m --json

WAIT FOR FEEDBACK ON AN EXISTING CLOUD DOCUMENT

  sdoc cloud wait DOCUMENT_ID --json
  sdoc cloud wait DOCUMENT_ID --since REVISION_ID --message "Review section 2" --json
  sdoc cloud wait DOCUMENT_ID --keep-open --json

READ CURRENT FEEDBACK WITHOUT WAITING (forms + comments)

  sdoc cloud feedback DOCUMENT_ID --json
  sdoc cloud feedback DOCUMENT_ID --since REVISION_ID --json

While waiting, the Cloud reader shows a live "Agent waiting" bar with a
"Send to agent" button. The command wakes up when the reviewer clicks
"Send to agent" or submits any form block, then outputs structured JSON
containing form answers, new form submissions, and new or updated comments.

Options:
  --since REVISION_ID   Compare feedback against an earlier revision
  --message TEXT        Prompt shown in the Cloud "Agent waiting" bar
  --keep-open           Keep waiting after each handoff (NDJSON stream)
  --timeout DURATION    Stop waiting after duration (e.g. 15m, 1h, 120s; default 30m)
  --log-file PATH       Append each JSON handoff line to a file
  --no-open             Do not open the document in the browser
  --json                Emit structured JSON (NDJSON with --keep-open)
`;

function parseDurationMs(raw, fallbackMs) {
  if (raw == null || raw === '') return fallbackMs;
  const text = String(raw).trim().toLowerCase();
  const match = text.match(/^(\d+(?:\.\d+)?)(ms|s|m|h)?$/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2] || 's';
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const mult = unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60000 : 3600000;
  return Math.round(amount * mult);
}

function resolveDocumentId(reference, cloudOrigin, CloudCommandError) {
  if (typeof reference !== 'string' || !reference.trim()) {
    throw new CloudCommandError('invalid_request', 'Provide a Cloud document ID or URL.');
  }
  const value = reference.trim();
  if (!/^[a-z][a-z\d+.-]*:/i.test(value)) return value;
  let parsed;
  try { parsed = new URL(value); } catch (_) {
    throw new CloudCommandError('invalid_request', 'Provide a document ID or a valid Cloud document URL.');
  }
  if (parsed.origin !== new URL(cloudOrigin).origin || parsed.pathname !== '/docs') {
    throw new CloudCommandError('invalid_request', 'The document URL must belong to the connected Cloud origin.');
  }
  const id = parsed.searchParams.get('cloud-document');
  if (!id || !id.trim()) {
    throw new CloudCommandError('invalid_request', 'The Cloud document URL requires a cloud-document ID.');
  }
  return id.trim();
}

function looksLikeCloudDocumentRef(value, cloudOrigin) {
  if (typeof value !== 'string' || !value.trim()) return false;
  const v = value.trim();
  if (UUID_RE.test(v)) return true;
  if (/^https?:\/\//i.test(v)) {
    try {
      const parsed = new URL(v);
      return (!cloudOrigin || parsed.origin === new URL(cloudOrigin).origin) &&
        parsed.pathname === '/docs' && Boolean(parsed.searchParams.get('cloud-document'));
    } catch (_) {
      return false;
    }
  }
  return false;
}

function formatFeedbackHuman(data) {
  const lines = [];
  lines.push('Document: ' + data.url);
  lines.push('Revision: ' + data.revision_id);
  const forms = Array.isArray(data.forms) ? data.forms : [];
  for (const form of forms) {
    const subs = Array.isArray(form.new_submissions) ? form.new_submissions : [];
    const changed = Array.isArray(form.changed_fields) ? form.changed_fields : [];
    if (subs.length) {
      lines.push('Form ' + form.id + ': ' + subs.length + ' new submission(s)');
      for (const s of subs) {
        lines.push('  - submitted by button "' + (s.by || 'submit') + '": ' + JSON.stringify(s.values || {}));
      }
    } else if (changed.length) {
      lines.push('Form ' + form.id + ' updated fields: ' + changed.join(', '));
    }
  }
  const newComments = Array.isArray(data.new_comments) ? data.new_comments : [];
  const updatedComments = Array.isArray(data.updated_comments) ? data.updated_comments : [];
  if (newComments.length) {
    lines.push('New comments (' + newComments.length + '):');
    for (const c of newComments) lines.push('  [' + c.id + '] ' + c.author + ': ' + c.text);
  }
  if (updatedComments.length) {
    lines.push('Updated comments (' + updatedComments.length + '):');
    for (const c of updatedComments) lines.push('  [' + c.id + '] ' + c.author + ': ' + c.text);
  }
  if (!data.has_changes) lines.push('No new feedback.');
  return lines.join('\n');
}

async function fetchFeedback(client, documentId, sinceRevisionId) {
  const query = sinceRevisionId ? '?since_revision_id=' + encodeURIComponent(sinceRevisionId) : '';
  return client.authenticated('/api/cloud/v1/documents/' + encodeURIComponent(documentId) + '/feedback' + query);
}

async function runCloudFeedback(opts, client, helpers) {
  const documentId = resolveDocumentId(opts.extra, client.origin, helpers.CloudCommandError);
  const since = opts.sinceFlag || null;
  const data = await fetchFeedback(client, documentId, since);
  return helpers.emit(opts, 'cloud.feedback', {
    document_id: data.document_id,
    url: data.url,
    revision_id: data.revision_id,
    since_revision_id: data.since_revision_id,
    has_changes: data.has_changes,
    body_changed: data.body_changed,
    forms: data.forms,
    new_comments: data.new_comments,
    updated_comments: data.updated_comments,
    open_comment_count: data.open_comment_count,
    total_comment_count: data.total_comment_count,
  }, formatFeedbackHuman(data));
}

function appendLog(logFile, payload) {
  if (!logFile) return;
  try { fs.appendFileSync(logFile, JSON.stringify(payload) + '\n'); } catch (_) {}
}

function parseSseFrames(buffer, onFrame) {
  let remaining = buffer;
  while (true) {
    const idx = remaining.indexOf('\n\n');
    if (idx < 0) break;
    const raw = remaining.slice(0, idx);
    remaining = remaining.slice(idx + 2);
    let eventName = 'message';
    const dataLines = [];
    for (const line of raw.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length) {
      onFrame(eventName, dataLines.join('\n'));
    }
  }
  return remaining;
}

async function waitForCloudDocument({ opts, client, helpers, documentId, baselineRevisionId, docUrl }) {
  const timeoutMs = parseDurationMs(opts.timeoutFlag, 30 * 60 * 1000);
  if (timeoutMs == null) {
    throw new helpers.CloudCommandError('invalid_request', '--timeout must be a positive duration like 15m, 120s, or 1h.');
  }

  let sinceRev = baselineRevisionId || opts.sinceFlag || null;
  if (!sinceRev) {
    const head = await client.authenticated('/api/cloud/v1/documents/' + encodeURIComponent(documentId) + '/head');
    sinceRev = head && head.document ? head.document.current_revision_id : null;
  }

  const watch = await client.authenticated('/api/cloud/v1/documents/' + encodeURIComponent(documentId) + '/watch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: opts.messageText || null,
      baseline_revision_id: sinceRev,
      ttl_ms: Math.max(timeoutMs + 60 * 1000, 10 * 60 * 1000),
    }),
  });

  const watchId = watch.watch_id;
  let cursorSeq = Number(watch.current_seq) || 0;
  let stopped = false;
  let activeController = null;
  let cleanedUp = false;

  async function cleanupWatch() {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      await client.authenticated(
        '/api/cloud/v1/documents/' + encodeURIComponent(documentId) + '/watch/' + encodeURIComponent(watchId),
        { method: 'DELETE' }
      );
    } catch (_) {}
  }

  const onSigInt = () => {
    stopped = true;
    if (activeController) activeController.abort();
    cleanupWatch().finally(() => process.exit(130));
  };
  const onSigTerm = () => {
    stopped = true;
    if (activeController) activeController.abort();
    cleanupWatch().finally(() => process.exit(143));
  };
  process.on('SIGINT', onSigInt);
  process.on('SIGTERM', onSigTerm);

  const deadline = Date.now() + timeoutMs;
  const stderrLog = helpers.stderr || ((msg) => process.stderr.write(msg + '\n'));
  stderrLog('Waiting for feedback on ' + docUrl + ' (Ctrl-C to cancel)...');

  let received = null;
  try {
    while (!stopped && Date.now() < deadline) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;

      activeController = new AbortController();
      const timer = setTimeout(() => activeController.abort(), remainingMs);
      if (timer.unref) timer.unref();

      const endpoint = '/api/cloud/v1/documents/' + encodeURIComponent(documentId)
        + '/events?mode=agent&watch_id=' + encodeURIComponent(watchId)
        + '&since_seq=' + encodeURIComponent(String(cursorSeq));

      let response;
      try {
        response = await client.authenticatedStream(endpoint, { signal: activeController.signal });
      } catch (err) {
        clearTimeout(timer);
        if (stopped || Date.now() >= deadline) break;
        if (err && err.code === 'login_required') throw err;
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }

      if (!response.ok) {
        clearTimeout(timer);
        if (response.status === 404) {
          throw new helpers.CloudCommandError('watch_expired', 'Watch session expired on Cloud.');
        }
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }

      const pendingEvents = [];
      let buffer = '';
      const decoder = new TextDecoder();
      const reader = response.body && response.body.getReader ? response.body.getReader() : null;
      try {
        while (reader && !stopped) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, '\n');
          buffer = parseSseFrames(buffer, (eventName, dataStr) => {
            if (eventName !== 'handoff') return;
            try {
              const parsed = JSON.parse(dataStr);
              if (parsed && Number(parsed.seq) > cursorSeq) {
                cursorSeq = Number(parsed.seq);
                pendingEvents.push(parsed);
              }
            } catch (_) {}
          });

          while (pendingEvents.length) {
            const ev = pendingEvents.shift();
            const feedback = await fetchFeedback(client, documentId, sinceRev);
            const payload = {
              ok: true,
              event: ev.type || 'done',
              document_id: documentId,
              url: feedback.url || docUrl,
              revision_id: feedback.revision_id,
              since_revision_id: sinceRev,
              form_id: ev.form_id || null,
              button: ev.button || null,
              at: ev.at || new Date().toISOString(),
              has_changes: feedback.has_changes,
              body_changed: feedback.body_changed,
              forms: feedback.forms,
              new_comments: feedback.new_comments,
              updated_comments: feedback.updated_comments,
              open_comment_count: feedback.open_comment_count,
              total_comment_count: feedback.total_comment_count,
            };
            appendLog(opts.logFile, payload);
            if (opts.keepOpenFlag) {
              sinceRev = feedback.revision_id;
              process.stdout.write((opts.jsonFlag ? JSON.stringify(payload) : formatFeedbackHuman(payload)) + '\n');
            } else {
              received = payload;
              stopped = true;
              break;
            }
          }
          if (stopped) {
            try { await reader.cancel(); } catch (_) {}
            break;
          }
        }
      } catch (_) {
        // Abort or transient stream drop; loop checks stopped / deadline.
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
    await cleanupWatch();
  }

  if (received) {
    return helpers.emit(opts, 'cloud.wait', received, formatFeedbackHuman(received));
  }
  if (opts.keepOpenFlag) {
    return null;
  }

  // Timeout without a handoff event -> exit 2 so agents distinguish timeout from error.
  const timeoutPayload = {
    ok: false,
    error: 'timeout',
    message: 'Timed out waiting for feedback.',
    document_id: documentId,
    url: docUrl,
    since_revision_id: sinceRev,
  };
  if (opts.jsonFlag) process.stdout.write(JSON.stringify(timeoutPayload, null, 2) + '\n');
  else process.stderr.write('sdoc: timed out waiting for feedback on ' + docUrl + '\n');
  process.exit(2);
}

async function runCloudWait(opts, client, helpers) {
  const documentId = resolveDocumentId(opts.extra, client.origin, helpers.CloudCommandError);
  const docUrl = helpers.documentUrl(client, documentId);
  return waitForCloudDocument({
    opts,
    client,
    helpers,
    documentId,
    baselineRevisionId: opts.sinceFlag || null,
    docUrl,
  });
}

async function runFeedbackCommand(opts, helpers) {
  if (opts.helpFlag || !opts.file) {
    console.log(constants.FORM_DSL_REFERENCE);
    process.exit(0);
  }
  const client = helpers.createClient(opts);
  if (looksLikeCloudDocumentRef(opts.file, client.origin)) {
    const documentId = resolveDocumentId(opts.file, client.origin, helpers.CloudCommandError);
    const docUrl = helpers.documentUrl(client, documentId);
    if (!opts.noOpenFlag) {
      helpers.openBrowser(docUrl, (message) => process.stderr.write(message + '\n'));
    }
    return waitForCloudDocument({
      opts,
      client,
      helpers,
      documentId,
      baselineRevisionId: opts.sinceFlag || null,
      docUrl,
    });
  }

  // Local Markdown file: upload/sync to Cloud, open in browser, then wait for feedback.
  const saved = await helpers.autoSyncOpen(opts, { client, silent: true });
  if (!saved || !saved.synced) {
    throw new helpers.CloudCommandError('invalid_request', 'sdoc feedback requires a Markdown file or Cloud document ID.');
  }
  const docUrl = helpers.documentUrl(client, saved.documentId);
  if (!opts.noOpenFlag) {
    helpers.openBrowser(docUrl, (message) => process.stderr.write(message + '\n'));
  }
  return waitForCloudDocument({
    opts,
    client,
    helpers,
    documentId: saved.documentId,
    baselineRevisionId: saved.revisionId,
    docUrl,
  });
}

module.exports = {
  HELP,
  parseDurationMs,
  resolveDocumentId,
  looksLikeCloudDocumentRef,
  runCloudFeedback,
  runCloudWait,
  runFeedbackCommand,
};
