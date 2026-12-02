/**
 * Unit tests for the zero-install agent try flow:
 *  - lib/agent-try.js (sealMarkdown/unsealMarkdown, formatTryGuide)
 *  - public/sdocs-cli-setup.js (tryWithoutInstallPrompt)
 *  - analytics/db.js + analytics/query.js (agent_try_events funnel)
 */
const path = require('path');

module.exports = function (harness) {
  const { assert, test } = harness;

  console.log('\n── Agent Try Flow Tests ───────────────────────\n');

  const agentTry = require(path.join(__dirname, '..', 'lib', 'agent-try'));
  const cliSetup = require(path.join(__dirname, '..', 'public', 'sdocs-cli-setup'));
  const analytics = require(path.join(__dirname, '..', 'analytics', 'db'));
  const { readAgentTryFunnel } = require(path.join(__dirname, '..', 'analytics', 'query'));

  test('agent-try: sealMarkdown and unsealMarkdown round-trip rich UTF-8 markdown', () => {
    const md = [
      '# Operating Model (£m)',
      '',
      '```cells',
      'Metric,Q1,Q2,Delta',
      'ARR,10,12.5,=C2-B2',
      '```',
      '',
      'Emoji and math: ∑ x_i = 42 🚀',
    ].join('\n');
    const sealed = agentTry.sealMarkdown(md);
    assert.ok(/^[A-Za-z0-9_-]+$/.test(sealed.ciphertext));
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(sealed.key));
    assert.strictEqual(agentTry.unsealMarkdown(sealed.ciphertext, sealed.key), md);
  });

  test('agent-try: sealMarkdown rejects empty and oversized payloads', () => {
    assert.throws(() => agentTry.sealMarkdown('   \n\t  '), (err) => err && err.code === 'missing_markdown');
    assert.throws(() => agentTry.sealMarkdown(''), (err) => err && err.code === 'missing_markdown');
    const huge = 'a'.repeat(agentTry.MAX_RAW_BYTES + 1);
    assert.throws(() => agentTry.sealMarkdown(huge), (err) => err && err.code === 'payload_too_large');
  });

  test('agent-try: formatTryGuide includes upload command, open instructions, core fences, and topic links', () => {
    const guide = agentTry.formatTryGuide('https://smalldocs.org/');
    assert.ok(guide.includes('https://smalldocs.org/api/try?format=url'));
    assert.ok(guide.includes('https://smalldocs.org/developers/authoring/cells.md'));
    assert.ok(guide.includes('open "$URL"'));
    assert.ok(guide.includes('Start-Process'));
    assert.ok(guide.includes('```cells'));
    assert.ok(guide.includes('```chart'));
    assert.ok(guide.includes('```mermaid'));
    assert.ok(guide.includes('~~~slide'));
    assert.strictEqual(/[\u2013\u2014]/.test(guide), false, 'guide must not use em or en dashes');
  });

  test('agent-try: homepage prompt is concise and references origin guide and upload endpoint', () => {
    const prompt = cliSetup.tryWithoutInstallPrompt({ origin: 'https://smalldocs.org', windows: false });
    assert.ok(prompt.includes('https://smalldocs.org/api/try/guide'));
    assert.ok(prompt.includes('https://smalldocs.org/api/try?format=url'));
    assert.ok(prompt.includes('no secrets'));
    assert.ok(prompt.length < 260, 'homepage prompt should stay short and scannable');
    assert.strictEqual(/[\u2013\u2014]/.test(prompt), false, 'prompt must not use em or en dashes');

    const localPrompt = cliSetup.tryWithoutInstallPrompt({ origin: 'http://localhost:3129/', windows: true });
    assert.ok(localPrompt.includes('http://localhost:3129/api/try/guide'));
    assert.ok(localPrompt.includes('http://localhost:3129/api/try?format=url'));
  });

  test('agent-try analytics: records funnel events and aggregates totals, 14-day, and weekly buckets', () => {
    analytics.init(':memory:');
    try {
      assert.strictEqual(analytics.recordAgentTryEvent('bogus'), false);
      const dayA = new Date('2026-12-01T10:00:00Z');
      const dayB = new Date('2026-11-29T10:00:00Z');
      const oldDay = new Date('2026-10-01T10:00:00Z');

      assert.strictEqual(analytics.recordAgentTryEvent('prompt_copy', dayA), true);
      assert.strictEqual(analytics.recordAgentTryEvent('prompt_copy', dayA), true);
      assert.strictEqual(analytics.recordAgentTryEvent('guide_fetch', dayA), true);
      assert.strictEqual(analytics.recordAgentTryEvent('doc_created', dayA), true);
      assert.strictEqual(analytics.recordAgentTryEvent('doc_opened', dayA), true);
      assert.strictEqual(analytics.recordAgentTryEvent('prompt_copy', dayB), true);
      assert.strictEqual(analytics.recordAgentTryEvent('doc_created', oldDay), true);

      const funnel = readAgentTryFunnel(analytics.getDB(), dayA);
      assert.deepStrictEqual(funnel.totals, {
        prompt_copy: 3,
        guide_fetch: 1,
        doc_created: 2,
        doc_opened: 1,
      });
      assert.deepStrictEqual(funnel.last14Days.totals, {
        prompt_copy: 3,
        guide_fetch: 1,
        doc_created: 1,
        doc_opened: 1,
      });
      assert.strictEqual(funnel.last14Days.days.length, 14);
      const latest = funnel.last14Days.days[13];
      assert.strictEqual(latest.day, '2026-12-01');
      assert.strictEqual(latest.prompt_copy, 2);
      assert.strictEqual(latest.doc_opened, 1);
      assert.ok(funnel.weekly.length >= 2);
    } finally {
      analytics.close();
    }
  });
};
