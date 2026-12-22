'use strict';

// Tests for Cloud feedback diffing, live watch/handoff coordinator,
// MCP get_feedback tool, and CLI 2.0 Cloud-first tombstones.

const assert = require('assert');
const { execFileSync } = require('child_process');
const path = require('path');

const feedbackDiff = require('../cli/shared/sdocs-feedback-diff');
const { createCloudWatchHub } = require('../lib/cloud-watch');
const { parseDurationMs, looksLikeCloudDocumentRef } = require('../cli/lib/cloud-feedback');
const agentBlock = require('../cli/lib/agent-block');

const CLI_BIN = path.join(__dirname, '..', 'cli', 'bin', 'sdocs-dev.js');

module.exports = function ({ test }) {

  test('diffFeedback extracts form answers, new submissions, and comments', () => {
    const base = [
      '---',
      'title: Launch Review',
      '---',
      '',
      '# Launch Review',
      '',
      '```form',
      'id: launch',
      'fields:',
      '  - name: decision',
      '    type: radio',
      '    options: [Ship, Delay]',
      '  - name: notes',
      '    type: textarea',
      'buttons:',
      '  - name: approve',
      '    label: Approve',
      '```',
      '',
    ].join('\n');

    const updated = [
      '---',
      'title: Launch Review',
      'comments:',
      '  - id: c1',
      '    text: Tighten section 2.',
      '    author: Alice',
      '---',
      '',
      '# Launch Review',
      '',
      '```form',
      'id: launch',
      'fields:',
      '  - name: decision',
      '    type: radio',
      '    options: [Ship, Delay]',
      '  - name: notes',
      '    type: textarea',
      'buttons:',
      '  - name: approve',
      '    label: Approve',
      'answers:',
      '  decision: Ship',
      '  notes: Looks solid.',
      'submissions:',
      '  - by: approve',
      '    at: "2026-12-19T10:00:00.000Z"',
      '    scope: all',
      '    values:',
      '      decision: Ship',
      '      notes: Looks solid.',
      '```',
      '',
    ].join('\n');

    const diff = feedbackDiff.diffFeedback(base, updated);
    assert.strictEqual(diff.has_changes, true);
    assert.strictEqual(diff.forms.length, 1);
    assert.strictEqual(diff.forms[0].id, 'launch');
    assert.deepStrictEqual(diff.forms[0].changed_fields.sort(), ['decision', 'notes']);
    assert.strictEqual(diff.forms[0].new_submissions.length, 1);
    assert.strictEqual(diff.forms[0].new_submissions[0].by, 'approve');
    assert.strictEqual(diff.new_comments.length, 1);
    assert.strictEqual(diff.new_comments[0].id, 'c1');
    assert.strictEqual(diff.new_comments[0].text, 'Tighten section 2.');
    assert.strictEqual(diff.open_comment_count, 1);

    // No-baseline snapshot returns open comments + current form state.
    const snap = feedbackDiff.diffFeedback(null, updated);
    assert.strictEqual(snap.has_changes, true);
    assert.strictEqual(snap.forms[0].answers.decision, 'Ship');
    assert.strictEqual(snap.new_comments.length, 1);

    // Identical revision reports no changes.
    const same = feedbackDiff.diffFeedback(updated, updated);
    assert.strictEqual(same.has_changes, false);
    assert.strictEqual(same.forms[0].changed_fields.length, 0);
    assert.strictEqual(same.forms[0].new_submissions.length, 0);
    assert.strictEqual(same.new_comments.length, 0);
  });

  test('cloud watch hub tracks status, replays missed handoffs by seq, and cleans up', () => {
    const hub = createCloudWatchHub({ disconnectGraceMs: 50 });
    try {
      const browserStatuses = [];
      const unsubBrowser = hub.subscribeBrowser('doc-1', (s) => browserStatuses.push(s));
      assert.strictEqual(browserStatuses[0].waiting, false);

      const w = hub.createWatch({
        documentId: 'doc-1',
        userId: 'u1',
        message: 'Pick an option',
        baselineRevisionId: 'rev-1',
      });
      assert.strictEqual(browserStatuses[browserStatuses.length - 1].waiting, true);
      assert.strictEqual(browserStatuses[browserStatuses.length - 1].message, 'Pick an option');

      // Record a handoff BEFORE agent connects SSE -> must replay when subscribing with sinceSeq=0.
      const h1 = hub.recordHandoff('doc-1', {
        type: 'form_submit',
        revision_id: 'rev-2',
        form_id: 'launch',
        button: 'approve',
        actor_user_id: 'u1',
      });
      assert.strictEqual(h1.seq, 1);

      const received = [];
      const unsubAgent = hub.subscribeAgent({
        documentId: 'doc-1',
        watchId: w.watch_id,
        userId: 'u1',
        sinceSeq: 0,
        onEvent: (ev) => received.push(ev),
      });
      assert.strictEqual(received.length, 1);
      assert.strictEqual(received[0].type, 'form_submit');
      assert.strictEqual(received[0].seq, 1);

      // Live handoff while subscribed.
      hub.recordHandoff('doc-1', { type: 'done', revision_id: 'rev-3', actor_user_id: 'u1' });
      assert.strictEqual(received.length, 2);
      assert.strictEqual(received[1].type, 'done');
      assert.strictEqual(received[1].seq, 2);

      unsubAgent();
      hub.deleteWatch('doc-1', w.watch_id, 'u1');
      assert.strictEqual(hub.getWatchStatus('doc-1').waiting, false);
      assert.strictEqual(browserStatuses[browserStatuses.length - 1].waiting, false);
      unsubBrowser();
    } finally {
      hub.close();
    }
  });

  test('parseDurationMs and looksLikeCloudDocumentRef parse inputs accurately', () => {
    assert.strictEqual(parseDurationMs('30m', 1000), 1800000);
    assert.strictEqual(parseDurationMs('45s', 1000), 45000);
    assert.strictEqual(parseDurationMs('2h', 1000), 7200000);
    assert.strictEqual(parseDurationMs('bad', 1000), null);
    assert.strictEqual(looksLikeCloudDocumentRef('11111111-2222-3333-4444-555555555555', 'https://smalldocs.org'), true);
    assert.strictEqual(looksLikeCloudDocumentRef('https://smalldocs.org/docs?cloud-document=abc', 'https://smalldocs.org'), true);
    assert.strictEqual(looksLikeCloudDocumentRef('report.md', 'https://smalldocs.org'), false);
  });

  test('CLI 2.0 unifies on Cloud skill and returns clean tombstones for removed local commands', () => {
    const formatted = agentBlock.formatSkill(agentBlock.SKILL_VERSION);
    assert.ok(formatted.includes('<!-- sdocs-skill-edition: cloud -->'));
    assert.ok(formatted.includes('sdoc feedback'));
    assert.ok(formatted.includes('sdoc cloud wait'));
    assert.strictEqual(agentBlock.SKILL_BODY, agentBlock.CLOUD_SKILL_BODY);

    for (const verb of ['library', 'bridge', 'safe', 'new', 'defaults']) {
      let failed = null;
      try {
        execFileSync(process.execPath, [CLI_BIN, verb], { encoding: 'utf8', stdio: 'pipe' });
      } catch (err) {
        failed = err;
      }
      assert.ok(failed, `expected ${verb} to exit non-zero`);
      assert.strictEqual(failed.status, 2);
      assert.ok((failed.stderr || '').includes('removed in SmallDocs CLI 2.0'), `tombstone missing for ${verb}`);
    }
  });
};
