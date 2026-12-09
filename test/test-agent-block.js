/**
 * Agent block bookend marker + migration tests.
 *
 * Covers the pure functions in cli/bin/sdocs-dev.js that drive `sdoc setup`
 * and the auto-refresh on version bumps. File I/O (atomicWrite, lock,
 * symlink refusal) is exercised end-to-end in test-cli-integration if
 * we ever want it; here we pin the logic that decides what to write.
 */

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const cli  = require(path.join(__dirname, '..', 'cli', 'bin', 'sdocs-dev.js'));

module.exports = function (harness) {
  const { assert, test } = harness;

  console.log('\n── Agent Block Tests ──────────────────────────\n');

  // ── formatAgentBlock + findBookendedBlock round-trip ──

  test('formatAgentBlock wraps body with start v=N marker and end marker', () => {
    const out = cli.formatAgentBlock(3, '## SDocs\nbody\n');
    assert.ok(out.startsWith('<!-- sdocs-agent-block:start v=3 -->\n'),
              'starts with versioned start marker');
    assert.ok(out.endsWith('<!-- sdocs-agent-block:end -->\n'),
              'ends with end marker + newline');
  });

  test('findBookendedBlock recovers what formatAgentBlock wrote', () => {
    const block = cli.formatAgentBlock(7, 'foo\n');
    const found = cli.findBookendedBlock('# header\n\n' + block + 'after\n');
    assert.ok(found, 'should locate the block');
    assert.strictEqual(found.version, 7);
    assert.ok(found.body.includes('foo'));
  });

  test('findBookendedBlock returns null on file with no block', () => {
    assert.strictEqual(cli.findBookendedBlock('# just markdown\n\nno block here'), null);
  });

  test('findBookendedBlock bails on multiple start markers (ambiguous)', () => {
    const dup = cli.formatAgentBlock(3, 'a') + '\n' + cli.formatAgentBlock(3, 'b');
    assert.strictEqual(cli.findBookendedBlock(dup), null);
  });

  // ── findLegacyBlock ──

  const LEGACY_V1 = '<!-- sdocs-agent-block -->\n## SDocs\n\nSome body without copy-code line.\n\nSource: https://github.com/JoshInLisbon/SDocs\n';
  const LEGACY_V2 = '<!-- sdocs-agent-block -->\n## SDocs\n\nFoo\nAlso handy for copying specific code thing.\n\nSource: https://github.com/JoshInLisbon/SDocs\n';

  test('findLegacyBlock matches v1 body and reports version=1', () => {
    const found = cli.findLegacyBlock('# user\n\n' + LEGACY_V1 + 'tail\n');
    assert.ok(found);
    assert.strictEqual(found.version, 1);
  });

  test('findLegacyBlock matches v2 body and reports version=2', () => {
    const found = cli.findLegacyBlock('# user\n\n' + LEGACY_V2 + 'tail\n');
    assert.ok(found);
    assert.strictEqual(found.version, 2);
  });

  test('findLegacyBlock returns null when JoshInLisbon terminator is missing (hand-edited)', () => {
    const handEdited = '<!-- sdocs-agent-block -->\n## SDocs\n\nUser changed everything\nSource: https://github.com/somewhere-else\n';
    assert.strictEqual(cli.findLegacyBlock(handEdited), null);
  });

  test('findLegacyBlock bails on duplicate legacy markers', () => {
    const dup = LEGACY_V1 + LEGACY_V1;
    assert.strictEqual(cli.findLegacyBlock(dup), null);
  });

  // ── refreshContent ──

  test('refreshContent: no block returns absent', () => {
    const r = cli.refreshContent('# readme\n\nstuff\n');
    assert.strictEqual(r.changed, false);
    assert.strictEqual(r.reason, 'absent');
  });

  test('refreshContent: current bookended block is no-op', () => {
    const block = cli.formatAgentBlock(cli.AGENT_BLOCK_VERSION, cli.AGENT_BLOCK_BODY);
    const r = cli.refreshContent('prefix\n' + block + 'suffix\n');
    assert.strictEqual(r.changed, false);
    assert.strictEqual(r.reason, 'current');
  });

  test('refreshContent: older bookended version is rewritten to current', () => {
    const stale = cli.formatAgentBlock(cli.AGENT_BLOCK_VERSION - 1, 'old body\n');
    const r = cli.refreshContent('prefix\n' + stale + 'suffix\n');
    assert.strictEqual(r.changed, true);
    assert.strictEqual(r.fromVersion, cli.AGENT_BLOCK_VERSION - 1);
    assert.strictEqual(r.toVersion, cli.AGENT_BLOCK_VERSION);
    assert.ok(r.content.includes(cli.AGENT_BLOCK_BODY.split('\n')[0]),
              'new content should contain new body heading');
    assert.ok(r.content.startsWith('prefix\n'), 'prefix preserved');
    assert.ok(r.content.endsWith('suffix\n'), 'suffix preserved');
  });

  test('refreshContent: newer bookended version is left alone (downgrade guard)', () => {
    const future = cli.formatAgentBlock(cli.AGENT_BLOCK_VERSION + 5, 'tomorrow body\n');
    const r = cli.refreshContent('prefix\n' + future + 'suffix\n');
    assert.strictEqual(r.changed, false);
    assert.strictEqual(r.reason, 'newer');
  });

  test('Cloud-aware skill describes account-based Cloud discovery', () => {
    assert.ok(cli.CLOUD_SKILL_DESCRIPTION.includes('enabled Cloud-first mode'));
    assert.ok(cli.CLOUD_SKILL_DESCRIPTION.includes('Cloud libraries'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('sdoc cloud create-library "Library Name" --json'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('sdoc cloud members'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('sdoc cloud permission-groups'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('sdoc FILE.md --cloud --account ACCOUNT_UUID --no-open --json +subject +project'));
    assert.ok(!cli.CLOUD_SKILL_BODY.includes('sdoc cloud projects'));
    assert.ok(!cli.CLOUD_SKILL_BODY.includes('--project'));
  });

  test('both skill editions make document creation a default with an explicit user override', () => {
    for (const cloud of [false, true]) {
      const installed = cli.formatSkill(cli.SKILL_VERSION, { cloud });
      const description = /^description: "([^\n]+)"$/m.exec(installed)[1];
      assert.ok(description.startsWith('Use SmallDocs by default for all documents and artifacts'));
      assert.ok(description.includes('even when not mentioned'));
      assert.ok(description.includes('unless the user requests another format or tool'));
      assert.ok(description.includes('or asks not to use it'));
      assert.ok(description.includes('tag every new document') || description.includes('Tag every new document'));
      assert.ok(installed.includes('reports, plans, research briefs, proposals, notes, slide decks, spreadsheets'));
      assert.ok(installed.includes('Short conversational answers can stay in chat'));
      assert.ok(installed.includes('Reuse relevant library vocabulary'));
      assert.ok(!installed.includes('Use it (or offer it)'));
    }
  });

  test('standard and Cloud skills describe responsive runnable HTML authoring', () => {
    for (const body of [cli.SKILL_BODY, cli.CLOUD_SKILL_BODY]) {
      assert.ok(body.includes('run `sdoc apps` for the authoring reference'));
      assert.ok(body.includes('when changing inputs or exploring behaviour helps the reader'));
      assert.ok(body.includes('inside the document and in fullscreen, at mobile and desktop widths'));
    }
    assert.ok(cli.SKILL_BODY.includes("component's document layout owns its inline height"));
    assert.ok(cli.SKILL_BODY.includes('prefer a clear page, list, table, or form'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('distinctive shapes when they encode structure or state'));
  });

  test('current changelog entry contains both exact installed skill bodies', () => {
    const changelog = fs.readFileSync(path.join(__dirname, '..', 'public', 'agent-changes.md'), 'utf8');
    const start = changelog.indexOf(`## v${cli.SKILL_VERSION} `);
    const next = changelog.indexOf('\n## v', start + 1);
    const entry = changelog.slice(start, next < 0 ? changelog.length : next);
    assert.ok(start >= 0, 'current skill version is listed');
    assert.ok(entry.includes(cli.SKILL_BODY.trim()), 'standard skill body is exact');
    assert.ok(entry.includes(cli.CLOUD_SKILL_BODY.trim()), 'Cloud skill body is exact');
  });

  test('refreshContent: legacy v1 is migrated, fromVersion=1', () => {
    const r = cli.refreshContent('# user prefix\n\n' + LEGACY_V1 + 'user suffix\n');
    assert.strictEqual(r.changed, true);
    assert.strictEqual(r.fromVersion, 1);
    assert.strictEqual(r.toVersion, cli.AGENT_BLOCK_VERSION);
    assert.ok(r.content.startsWith('# user prefix\n\n'));
    assert.ok(r.content.endsWith('user suffix\n'));
    assert.ok(r.content.includes('<!-- sdocs-agent-block:start v=' + cli.AGENT_BLOCK_VERSION + ' -->'));
    assert.ok(r.content.includes('<!-- sdocs-agent-block:end -->'));
  });

  test('refreshContent: legacy v2 is migrated, fromVersion=2', () => {
    const r = cli.refreshContent(LEGACY_V2);
    assert.strictEqual(r.changed, true);
    assert.strictEqual(r.fromVersion, 2);
  });

  test('refreshContent: hand-edited legacy body returns hand_edited (no overwrite)', () => {
    // Open marker present but no JoshInLisbon terminator -> findLegacyBlock returns null,
    // refreshContent flags it for the user to resolve.
    const handEdited = '<!-- sdocs-agent-block -->\n## My fork\n\nWhatever I edited\n';
    const r = cli.refreshContent(handEdited);
    assert.strictEqual(r.changed, false);
    assert.strictEqual(r.reason, 'hand_edited');
  });

  test('refreshContent: surrounding text byte-preserved across migration', () => {
    const before = '# Top\n\nfirst para\n\n## Other section\n\nmiddle\n\n';
    const after  = '\n\n## Tail\n\nstuff after\n';
    const r = cli.refreshContent(before + LEGACY_V2 + after);
    assert.ok(r.changed);
    assert.ok(r.content.startsWith(before), 'leading text preserved exactly');
    assert.ok(r.content.endsWith(after), 'trailing text preserved exactly');
  });

  // ── compareVersions ──

  test('compareVersions: greater', () => assert.strictEqual(cli.compareVersions('1.6.0', '1.5.0'), 1));
  test('compareVersions: equal',   () => assert.strictEqual(cli.compareVersions('1.5.0', '1.5.0'), 0));
  test('compareVersions: less',    () => assert.strictEqual(cli.compareVersions('1.5.0', '1.6.0'), -1));
  test('compareVersions: handles null current as 0.0.0', () => {
    assert.strictEqual(cli.compareVersions('1.5.0', null), 1);
  });
  test('compareVersions: handles malformed strings', () => {
    // garbage in -> 0.0.0; "1.5.0" still wins
    assert.strictEqual(cli.compareVersions('1.5.0', 'oops'), 1);
  });

  // ── migrateSetupState ──

  test('migrateSetupState: pre-1.5.0 state migrates with sensible defaults', () => {
    const old = {
      setupCompleted: '2026-04-14T11:05:24.051Z',
      writtenTo: ['/Users/x/.claude/CLAUDE.md'],
      declined: false,
    };
    const m = cli.migrateSetupState(old);
    assert.ok(m, 'should return a migrated object');
    assert.strictEqual(m.schemaVersion, 1);
    assert.strictEqual(m.autoRefreshAgentFiles, true,  'declined=false -> autoRefresh on');
    assert.strictEqual(m.autoInstallUpdates,    false, 'never asked -> default off');
    assert.strictEqual(m.lastRunVersion, null);
    assert.deepStrictEqual(m.writtenTo, ['/Users/x/.claude/CLAUDE.md']);
  });

  test('migrateSetupState: declined=true -> autoRefresh off', () => {
    const old = { setupCompleted: 'x', writtenTo: [], declined: true };
    const m = cli.migrateSetupState(old);
    assert.strictEqual(m.autoRefreshAgentFiles, false);
  });

  test('migrateSetupState: future schemaVersion returns null (re-consent)', () => {
    const future = { schemaVersion: 99, setupCompleted: 'x' };
    assert.strictEqual(cli.migrateSetupState(future), null);
  });

  test('migrateSetupState: junk input returns null', () => {
    assert.strictEqual(cli.migrateSetupState(null), null);
    assert.strictEqual(cli.migrateSetupState('not an object'), null);
    assert.strictEqual(cli.migrateSetupState({}), null);
  });

  // ── implicitConsentState ──
  // Covers the pre-1.5.0 migration path: users who have a block in CLAUDE.md
  // but no setup.json. `maybeAutoRefresh` calls this to decide whether to
  // lazily write a state file so future upgrades flow through the normal
  // auto-refresh path.

  const fixedNow = new Date('2026-05-12T12:00:00.000Z');

  test('implicitConsentState: a changed file produces a write-eligible state', () => {
    const results = [
      { path: '/Users/x/.claude/CLAUDE.md', changed: true, fromVersion: 1, toVersion: 4 },
      { path: '/Users/x/.codex/AGENTS.md', changed: false, reason: 'absent' },
    ];
    const s = cli.implicitConsentState(results, '1.6.0', fixedNow);
    assert.ok(s, 'should return a state object');
    assert.strictEqual(s.autoRefreshAgentFiles, true, 'auto-refresh on by default');
    assert.strictEqual(s.autoInstallUpdates, false, 'never silently enable auto-install');
    assert.strictEqual(s.declined, false);
    assert.strictEqual(s.lastRunVersion, '1.6.0');
    assert.deepStrictEqual(s.writtenTo, ['/Users/x/.claude/CLAUDE.md']);
    assert.strictEqual(s.setupCompleted, fixedNow.toISOString());
  });

  test('implicitConsentState: no changed files returns null (no state written)', () => {
    // User has no SDocs block anywhere - leave state untouched so they get the
    // normal interactive setup flow next time they're on a TTY.
    const results = [
      { path: '/Users/x/.claude/CLAUDE.md', changed: false, reason: 'absent' },
      { path: '/Users/x/.codex/AGENTS.md', changed: false, reason: 'absent' },
    ];
    assert.strictEqual(cli.implicitConsentState(results, '1.6.0', fixedNow), null);
  });

  test('implicitConsentState: hand-edited only returns null (do not silently overwrite)', () => {
    const results = [
      { path: '/Users/x/.claude/CLAUDE.md', changed: false, reason: 'hand_edited' },
    ];
    assert.strictEqual(cli.implicitConsentState(results, '1.6.0', fixedNow), null);
  });

  test('implicitConsentState: any error in the batch suppresses state write (retry next run)', () => {
    const results = [
      { path: '/Users/x/.claude/CLAUDE.md', changed: true, fromVersion: 1, toVersion: 4 },
      { path: '/Users/x/.codex/AGENTS.md', changed: false, error: 'EACCES' },
    ];
    assert.strictEqual(cli.implicitConsentState(results, '1.6.0', fixedNow), null);
  });

  test('implicitConsentState: multiple changed files all recorded in writtenTo', () => {
    const results = [
      { path: '/Users/x/.claude/CLAUDE.md', changed: true },
      { path: '/Users/x/.codex/AGENTS.md', changed: true },
    ];
    const s = cli.implicitConsentState(results, '1.6.0', fixedNow);
    assert.deepStrictEqual(s.writtenTo, [
      '/Users/x/.claude/CLAUDE.md',
      '/Users/x/.codex/AGENTS.md',
    ]);
  });

  // ── Skill model (formatSkill / readSkillVersion) ────────────

  test('formatSkill emits frontmatter name+description and a version comment', () => {
    const out = cli.formatSkill(3);
    assert.ok(out.startsWith('---\n'), 'starts with frontmatter fence');
    assert.ok(out.includes('name: smalldocs'), 'name field present');
    assert.ok(out.includes('description: "'), 'description field is a quoted scalar');
    assert.ok(out.includes('<!-- sdocs-skill: v=3 -->'), 'version comment present');
  });

  test('readSkillVersion recovers the version formatSkill wrote', () => {
    assert.strictEqual(cli.readSkillVersion(cli.formatSkill(7)), 7);
    assert.strictEqual(cli.readSkillVersion('no marker here'), null);
    assert.strictEqual(cli.readSkillVersion(''), null);
  });

  test('skill edition is explicit and old managed skills default to standard', () => {
    assert.strictEqual(cli.readSkillEdition(cli.formatSkill(7)), 'standard');
    assert.strictEqual(cli.readSkillEdition(cli.formatSkill(7, { cloud: true })), 'cloud');
    assert.strictEqual(cli.readSkillEdition('<!-- sdocs-skill: v=19 -->'), 'standard');
  });

  test('formatSkill description has no em/en dashes and no double quotes (YAML-safe)', () => {
    const desc = cli.SKILL_DESCRIPTION;
    assert.ok(!desc.includes('"'), 'no double quotes (would break the quoted scalar)');
    assert.ok(!desc.includes('\u2014') && !desc.includes('\u2013'), 'no em/en dashes');
    assert.ok(desc.length > 0 && desc.length <= 1024, 'within the 1-1024 char limit');
  });

  test('standard skill does not make local users check Cloud state', () => {
    const out = cli.formatSkill(cli.SKILL_VERSION);
    assert.ok(!out.includes('sdoc cloud status --json'));
    assert.ok(!out.includes('This user has enabled SmallDocs Cloud'));
    assert.ok(out.includes('SmallDocs Cloud is an optional paid feature'));
    assert.ok(out.includes('Run `sdoc cloud` for a local overview'));
  });

  test('standard skill discovers existing tags before adding them', () => {
    const out = cli.formatSkill(cli.SKILL_VERSION);
    const discover = out.indexOf('`sdoc library ls --tags`');
    const add = out.indexOf('`sdoc file.md +tag1 +tag2`');
    assert.ok(discover !== -1 && add !== -1 && discover < add);
    assert.ok(out.includes('Prefer an existing tag that fits'));
  });

  test('both skill editions retain the presentation sequence in the full instructions', () => {
    for (const body of [cli.SKILL_BODY, cli.CLOUD_SKILL_BODY]) {
      assert.ok(body.includes('Run `sdoc slides`'));
      assert.ok(body.includes('sdoc slides verify FILE.md --json'));
      assert.ok(body.includes('sdoc present FILE.md'));
      assert.ok(body.includes('fix every diagnostic'));
    }
  });

  test('Cloud-aware skill keeps the same name and loads live state only for Cloud work', () => {
    const out = cli.formatSkill(cli.SKILL_VERSION, { cloud: true });
    assert.ok(out.includes('name: smalldocs'));
    assert.ok(out.includes('This user has enabled Cloud-first mode'));
    assert.ok(out.includes('sdoc cloud status --json'));
    assert.ok(out.includes('creates a Cloud document for an unbound file'));
    assert.ok(out.includes('Tag every new Cloud document as part of saving it.'));
    assert.ok(out.includes('replaces the complete tag set'));
    assert.ok(out.includes('CLI response contains `ok: true`'));
    assert.ok(out.includes('saved `tags` include the intended tags'));
    assert.ok(!out.includes('This standard skill does not indicate'));
    assert.ok(out.includes('Treat Cloud as a source of context'));
    assert.ok(out.includes('search Cloud before recreating that context'));
    assert.ok(out.includes('sdoc cloud pull DOCUMENT_UUID --output PATH --no-bind --json'));
    assert.ok(cli.CLOUD_SKILL_DESCRIPTION.includes('sdoc cloud tags --json'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('sdoc FILE.md --cloud --json'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('Always use the returned Cloud `url`'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('Never link to the underlying local Markdown file'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('local_changed_after_upload'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('documents[].url'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('Draft fields autosave into `answers:`'));
    assert.ok(cli.CLOUD_SKILL_BODY.includes('Cloud forms do not require that process to stay open'));
  });

  test('both skill descriptions are YAML-safe', () => {
    for (const desc of [cli.SKILL_DESCRIPTION, cli.CLOUD_SKILL_DESCRIPTION]) {
      assert.ok(!desc.includes('"'), 'no double quotes');
      assert.ok(!desc.includes('\u2014') && !desc.includes('\u2013'), 'no em/en dashes');
      assert.ok(desc.length > 0 && desc.length <= 1024, 'within description limit');
    }
  });

  // ── removeBlockContent (migration stripper) ─────────────────

  test('removeBlockContent: absent returns absent', () => {
    const r = cli.removeBlockContent('# readme\n\nno block here\n');
    assert.strictEqual(r.changed, false);
    assert.strictEqual(r.reason, 'absent');
  });

  test('removeBlockContent: bookended block removed, surrounding text preserved', () => {
    const block = cli.formatAgentBlock(8, '## SDocs\nbody\n');
    const before = '# Top\n\nintro\n\n';
    const after = '\n## Tail\n\nmore\n';
    const r = cli.removeBlockContent(before + block + after);
    assert.strictEqual(r.changed, true);
    assert.strictEqual(r.version, 8);
    assert.ok(r.content.startsWith('# Top'), 'leading user text preserved');
    assert.ok(r.content.includes('## Tail'), 'trailing user text preserved');
    assert.ok(!r.content.includes('sdocs-agent-block'), 'no block markers remain');
  });

  test('removeBlockContent: legacy open-marker block removed', () => {
    const r = cli.removeBlockContent('# user\n\n' + LEGACY_V2 + 'tail\n');
    assert.strictEqual(r.changed, true);
    assert.strictEqual(r.version, 2);
    assert.ok(r.content.startsWith('# user'));
    assert.ok(!r.content.includes('JoshInLisbon'));
  });

  test('removeBlockContent: hand-edited legacy body left alone', () => {
    const handEdited = '<!-- sdocs-agent-block -->\n## My fork\n\nWhatever I edited\n';
    const r = cli.removeBlockContent(handEdited);
    assert.strictEqual(r.changed, false);
    assert.strictEqual(r.reason, 'hand_edited');
  });

  // ── Agent table ─────────────────────────────────────────────

  test('resolveSkillAgents: 45 agents; known universal/non-universal split', () => {
    const home = '/h';
    const agents = cli.resolveSkillAgents(home, {});
    assert.strictEqual(agents.length, 45, '45 agents total (vercel-labs/skills table + codewhale)');
    assert.strictEqual(new Set(agents.map(a => a.name)).size, agents.length, 'agent names are unique');

    const byName = Object.fromEntries(agents.map(a => [a.name, a]));
    // Universal: discovered via ~/.agents/skills, no symlink.
    for (const u of ['opencode', 'codex', 'gemini-cli', 'cursor', 'cline', 'warp']) {
      assert.ok(byName[u] && byName[u].universal, `${u} is universal`);
    }
    // Non-universal: get a symlink into their own skills dir.
    for (const n of ['claude-code', 'pi', 'codewhale', 'augment', 'openhands', 'windsurf']) {
      assert.ok(byName[n] && !byName[n].universal, `${n} is non-universal`);
    }
    // Spot-check a couple of resolved dirs.
    assert.strictEqual(byName['claude-code'].dir, '/h/.claude/skills');
    assert.strictEqual(byName['codewhale'].dir, '/h/.codewhale/skills');
    assert.strictEqual(byName['pi'].dir, '/h/.pi/agent/skills');
  });

  test('resolveSkillAgents: honours CLAUDE_CONFIG_DIR and CODEX_HOME', () => {
    const agents = cli.resolveSkillAgents('/h', {
      CLAUDE_CONFIG_DIR: '/custom/claude',
      CODEX_HOME: '/custom/codex',
      VIBE_HOME: '/custom/vibe',
    });
    const byName = Object.fromEntries(agents.map(a => [a.name, a]));
    assert.strictEqual(byName['claude-code'].dir, '/custom/claude/skills');
    assert.strictEqual(byName['codex'].dir, '/custom/codex/skills');
    assert.strictEqual(byName['mistral-vibe'].dir, '/custom/vibe/skills');
  });

  test('resolveSkillAgents: detects current Kimi path and existing legacy OpenClaw home', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sdocs-agent-paths-'));
    try {
      fs.mkdirSync(path.join(home, '.clawdbot'), { recursive: true });
      const agents = cli.resolveSkillAgents(home, {});
      const byName = Object.fromEntries(agents.map(a => [a.name, a]));
      assert.ok(byName['kimi-code-cli'].detect.includes(path.join(home, '.kimi-code')));
      assert.strictEqual(byName.openclaw.dir, path.join(home, '.clawdbot', 'skills'));
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test('legacyBlockTargets: the six historical config files', () => {
    const targets = cli.legacyBlockTargets('/h', {});
    assert.strictEqual(targets.length, 6);
    const files = targets.map(t => t.file);
    assert.ok(files.includes('/h/.claude/CLAUDE.md'));
    assert.ok(files.includes('/h/.codex/AGENTS.md'));
    assert.ok(files.includes('/h/.gemini/GEMINI.md'));
    assert.ok(files.includes('/h/.config/opencode/AGENTS.md'));
    assert.ok(files.includes('/h/.pi/agent/AGENTS.md'));
    assert.ok(files.includes('/h/.codewhale/AGENTS.md'));
  });
};
