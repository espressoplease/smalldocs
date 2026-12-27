/**
 * CLI parseArgs/buildUrl + style merging + compression tests
 */
const path = require('path');
const cli = require(path.join(__dirname, '..', 'cli', 'bin', 'sdocs-dev.js'));
const io = require(path.join(__dirname, '..', 'cli', 'lib', 'io.js'));
const commands = require(path.join(__dirname, '..', 'cli', 'lib', 'commands.js'));
const SDocYaml = require(path.join(__dirname, '..', 'cli', 'shared', 'sdocs-yaml.js'));
const S = require(path.join(__dirname, '..', 'cli', 'shared', 'sdocs-styles.js'));

module.exports = function(harness) {
  const { assert, test } = harness;

  console.log('\n── CLI Reference Tests ─────────────────────\n');
  test('Cloud login parses a referral code without changing its action or opening preference', () => {
    const opts = cli.parseArgs(['cloud', 'login', '--referral-code', 'abcdefghijklmnopqrstuvwx', '--no-open', '--json']);
    assert.strictEqual(opts.file, 'login');
    assert.strictEqual(opts.referralCode, 'abcdefghijklmnopqrstuvwx');
    assert.strictEqual(opts.noOpenFlag, true);
    assert.strictEqual(cli.parseArgs(['cloud', 'login', '--referral-code', '--json']).referralCode, '');
  });

  test('slides list reads the registry from the published CLI package', () => {
    const lines = [];
    const originalLog = console.log;
    console.log = (...parts) => lines.push(parts.join(' '));
    try {
      commands.slidesCommand({ file: 'list' });
    } finally {
      console.log = originalLog;
    }
    assert.ok(lines.includes('Built-in slide templates'));
    assert.ok(lines.some(line => line.includes('@extends cover')));
    assert.ok(lines.some(line => line.includes('@extends three-column')));
  });

  console.log('\n── Style Merging Tests ────────────────────────\n');

  test('mergeStyles: defaults applied when no file styles', () => {
    const defaults = { fontFamily: 'Lora', baseFontSize: 17 };
    const result = cli.mergeStyles(defaults, null);
    assert.strictEqual(result.fontFamily, 'Lora');
    assert.strictEqual(result.baseFontSize, 17);
  });

  test('mergeStyles: file styles override defaults', () => {
    const defaults = { fontFamily: 'Lora', baseFontSize: 17, color: '#000' };
    const fileStyles = { fontFamily: 'Inter', baseFontSize: 16 };
    const result = cli.mergeStyles(defaults, fileStyles);
    assert.strictEqual(result.fontFamily, 'Inter');
    assert.strictEqual(result.baseFontSize, 16);
    assert.strictEqual(result.color, '#000');
  });

  test('mergeStyles: nested objects merge at property level', () => {
    const defaults = { h1: { fontSize: 2.3, color: '#c0392b', fontWeight: 700 } };
    const fileStyles = { h1: { color: '#111' } };
    const result = cli.mergeStyles(defaults, fileStyles);
    assert.strictEqual(result.h1.fontSize, 2.3);
    assert.strictEqual(result.h1.color, '#111');
    assert.strictEqual(result.h1.fontWeight, 700);
  });

  test('mergeStyles: no defaults returns file styles', () => {
    const fileStyles = { fontFamily: 'Inter' };
    const result = cli.mergeStyles(null, fileStyles);
    assert.strictEqual(result.fontFamily, 'Inter');
  });

  test('mergeStyles: both null returns empty object', () => {
    const result = cli.mergeStyles(null, null);
    assert.deepStrictEqual(result, {});
  });

  test('applyDefaultStyles: injects styles into content with no front matter', () => {
    const defaults = { fontFamily: 'Lora', baseFontSize: 17 };
    const content = '# Hello\nWorld';
    const { meta, body } = cli.parseFrontMatter(content);
    const merged = cli.mergeStyles(defaults, meta.styles);
    const newMeta = { ...meta, styles: merged };
    const output = cli.serializeFrontMatter(newMeta) + '\n' + body;
    const reparsed = cli.parseFrontMatter(output);
    assert.strictEqual(reparsed.meta.styles.fontFamily, 'Lora');
    assert.strictEqual(reparsed.meta.styles.baseFontSize, 17);
    assert.ok(reparsed.body.includes('# Hello'));
  });

  test('applyDefaultStyles: file styles win over defaults in roundtrip', () => {
    const defaults = { fontFamily: 'Lora', baseFontSize: 17, h1: { fontSize: 2.5 } };
    const content = '---\nstyles:\n  fontFamily: Inter\n  h1: { color: "#fff" }\n---\n# Doc';
    const { meta, body } = cli.parseFrontMatter(content);
    const merged = cli.mergeStyles(defaults, meta.styles);
    assert.strictEqual(merged.fontFamily, 'Inter');
    assert.strictEqual(merged.baseFontSize, 17);
    assert.strictEqual(merged.h1.fontSize, 2.5);
    assert.strictEqual(merged.h1.color, '#fff');
  });

  console.log('\n── Compression Tests ──────────────────────────\n');

  test('compressToBase64Url: roundtrips ASCII content', () => {
    const content = '# Hello World\n\nSome plain ASCII text.';
    const compressed = cli.compressToBase64Url(content);
    const decompressed = cli.decompressFromBase64Url(compressed);
    assert.strictEqual(decompressed, content);
  });

  test('compressToBase64Url: roundtrips Unicode (em-dash, curly quotes)', () => {
    const content = '## Why the 500 happened \u2014 \u201cthe failure\u201d';
    const compressed = cli.compressToBase64Url(content);
    const decompressed = cli.decompressFromBase64Url(compressed);
    assert.strictEqual(decompressed, content);
  });

  test('compressToBase64Url: output contains only base64url chars', () => {
    const compressed = cli.compressToBase64Url('# Test\n\nHello world!');
    assert.ok(/^[A-Za-z0-9_-]+$/.test(compressed), 'should only contain base64url characters');
  });

  test('compressToBase64Url: compresses repeated content smaller than raw base64', () => {
    const content = '# Hello\n\n' + 'word '.repeat(500);
    const compressed = cli.compressToBase64Url(content);
    const rawB64 = Buffer.from(content).toString('base64');
    assert.ok(compressed.length < rawB64.length, 'deflate should compress repeated content');
  });

  console.log('\n── Slugify Tests ─────────────────────────────\n');

  test('slugify: basic heading text', () => {
    assert.strictEqual(cli.slugify('Getting Started'), 'getting-started');
  });

  test('slugify: strips special characters', () => {
    assert.strictEqual(cli.slugify("What's New?"), 'whats-new');
  });

  test('slugify: preserves numbers', () => {
    assert.strictEqual(cli.slugify('Step 1: Install'), 'step-1-install');
  });

  console.log('\n── CLI parseArgs Tests ────────────────────────\n');

  test('parseArgs: file and mode (legacy --mode flag)', () => {
    const result = cli.parseArgs(['report.md', '--mode', 'read']);
    assert.strictEqual(result.file, 'report.md');
    assert.strictEqual(result.mode, 'read');
    assert.strictEqual(result.url, null);
    assert.strictEqual(result.subcommand, null);
    assert.strictEqual(result.section, null);
    assert.strictEqual(result.resetFlag, false);
  });

  test('parseArgs: --version routes to the version subcommand', () => {
    for (const flag of ['--version', '-v', '-V']) {
      const result = cli.parseArgs([flag]);
      assert.strictEqual(result.subcommand, 'version', flag);
    }
    const result = cli.parseArgs(['version']);
    assert.strictEqual(result.subcommand, 'version');
  });

  test('parseArgs: --url flag', () => {
    const result = cli.parseArgs(['doc.md', '--url', 'http://localhost:3000']);
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.url, 'http://localhost:3000');
  });

  test('parseArgs: all flags combined', () => {
    const result = cli.parseArgs(['doc.md', '--mode', 'style', '--url', 'http://localhost:8080']);
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.mode, 'style');
    assert.strictEqual(result.url, 'http://localhost:8080');
  });

  test('parseArgs: no args', () => {
    const result = cli.parseArgs([]);
    assert.strictEqual(result.file, null);
    assert.strictEqual(result.mode, null);
    assert.strictEqual(result.url, null);
    assert.strictEqual(result.subcommand, null);
    assert.strictEqual(result.section, null);
    assert.strictEqual(result.resetFlag, false);
  });

  test('parseArgs: --write shorthand', () => {
    const result = cli.parseArgs(['doc.md', '--write']);
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.mode, 'write');
  });

  test('parseArgs: --style shorthand', () => {
    const result = cli.parseArgs(['doc.md', '--style']);
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.mode, 'style');
  });

  test('parseArgs: --raw shorthand', () => {
    const result = cli.parseArgs(['doc.md', '--raw']);
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.mode, 'raw');
  });

  test('parseArgs: --read shorthand', () => {
    const result = cli.parseArgs(['doc.md', '--read']);
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.mode, 'read');
  });

  test('parseArgs: --dark theme flag', () => {
    const result = cli.parseArgs(['doc.md', '--dark']);
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.theme, 'dark');
  });

  test('parseArgs: --light theme flag', () => {
    const result = cli.parseArgs(['doc.md', '--light']);
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.theme, 'light');
  });

  test('parseArgs: share subcommand with file', () => {
    const result = cli.parseArgs(['share', 'report.md']);
    assert.strictEqual(result.subcommand, 'share');
    assert.strictEqual(result.file, 'report.md');
  });

  test('parseArgs: share with --write mode', () => {
    const result = cli.parseArgs(['share', 'doc.md', '--write']);
    assert.strictEqual(result.subcommand, 'share');
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.mode, 'write');
  });

  test('parseArgs: share with --section', () => {
    const result = cli.parseArgs(['share', 'doc.md', '--section', 'Usage']);
    assert.strictEqual(result.subcommand, 'share');
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.section, 'Usage');
  });

  test('parseArgs: share with a traffic source', () => {
    const result = cli.parseArgs(['share', 'doc.md', '--short', '--source', 'x']);
    assert.strictEqual(result.subcommand, 'share');
    assert.strictEqual(result.shortFlag, true);
    assert.strictEqual(result.sourceFlag, 'x');
  });

  test('parseArgs: share accepts arbitrary campaign source labels', () => {
    assert.strictEqual(cli.parseArgs(['share', 'doc.md', '--short', '--source', 'email-launch']).sourceFlag, 'email-launch');
    assert.strictEqual(cli.parseArgs(['share', 'doc.md', '--short', '--source', 'partner newsletter']).sourceFlag, 'partner newsletter');
  });

  test('parseArgs: share accepts an explicit placement id', () => {
    const result = cli.parseArgs(['share', 'doc.md', '--short', '--source', 'x', '--placement', 'Reply_07']);
    assert.strictEqual(result.placementFlag, 'Reply_07');
  });

  test('placement ids trim surrounding spaces and preserve case', () => {
    assert.strictEqual(cli.normalizePlacementId('  Reply_07  '), 'Reply_07');
  });

  test('placement ids reject unsafe or oversized values', () => {
    ['', 'abc', 'has space', '../reply', 'a'.repeat(33)].forEach((value) => {
      if (value === '') {
        assert.strictEqual(cli.normalizePlacementId(value), '');
      } else {
        assert.throws(() => cli.normalizePlacementId(value));
      }
    });
  });

  test('placement query requires a social source', () => {
    assert.strictEqual(cli.buildAttributionQuery('X', 'Reply_07'), 'src=x&pid=Reply_07');
    assert.strictEqual(cli.buildAttributionQuery('youtube', 'Video_01'), 'src=youtube&pid=Video_01');
    assert.strictEqual(cli.buildAttributionQuery('email-launch', ''), 'src=email-launch');
    assert.throws(() => cli.buildAttributionQuery('email-launch', 'Reply_07'));
    assert.throws(() => cli.buildAttributionQuery('linkedin', 'Post_01'));
    assert.throws(() => cli.buildAttributionQuery('', 'Reply_07'));
  });

  test('targeted short URL keeps attribution before the encryption-key fragment', () => {
    const fragment = new URLSearchParams();
    fragment.set('k', 'secret-key');
    const url = cli.assembleShortUrl('https://smalldocs.org', 'Short_01', 'src=x&pid=Reply_07', fragment);
    assert.strictEqual(url, 'https://smalldocs.org/s/Short_01?src=x&pid=Reply_07#k=secret-key');
    assert.ok(!url.slice(0, url.indexOf('#')).includes('secret-key'));
  });

  test('parseArgs: new subcommand', () => {
    const result = cli.parseArgs(['new']);
    assert.strictEqual(result.subcommand, 'new');
    assert.strictEqual(result.file, null);
  });

  test('parseArgs: schema subcommand', () => {
    const result = cli.parseArgs(['schema']);
    assert.strictEqual(result.subcommand, 'schema');
  });

  test('parseArgs: --schema legacy flag maps to subcommand', () => {
    const result = cli.parseArgs(['--schema']);
    assert.strictEqual(result.subcommand, 'schema');
  });

  test('parseArgs: defaults subcommand', () => {
    const result = cli.parseArgs(['defaults']);
    assert.strictEqual(result.subcommand, 'defaults');
    assert.strictEqual(result.resetFlag, false);
  });

  test('parseArgs: defaults --reset', () => {
    const result = cli.parseArgs(['defaults', '--reset']);
    assert.strictEqual(result.subcommand, 'defaults');
    assert.strictEqual(result.resetFlag, true);
  });

  test('parseArgs: help subcommand', () => {
    const result = cli.parseArgs(['help']);
    assert.strictEqual(result.subcommand, 'help');
  });

  test('parseArgs: --help legacy flag maps to subcommand', () => {
    const result = cli.parseArgs(['--help']);
    assert.strictEqual(result.subcommand, 'help');
  });

  test('parseArgs: -h shorthand maps to help', () => {
    const result = cli.parseArgs(['-h']);
    assert.strictEqual(result.subcommand, 'help');
  });

  test('parseArgs: --section with -s shorthand', () => {
    const result = cli.parseArgs(['doc.md', '-s', 'Getting Started']);
    assert.strictEqual(result.file, 'doc.md');
    assert.strictEqual(result.section, 'Getting Started');
  });

  test('parseArgs: library subcommand with ls positional', () => {
    const result = cli.parseArgs(['library', 'ls']);
    assert.strictEqual(result.subcommand, 'library');
    assert.strictEqual(result.file, 'ls');
    assert.strictEqual(result.tagsFlag, false);
  });

  test('parseArgs: library ls --tags sets tagsFlag', () => {
    const result = cli.parseArgs(['library', 'ls', '--tags']);
    assert.strictEqual(result.subcommand, 'library');
    assert.strictEqual(result.file, 'ls');
    assert.strictEqual(result.tagsFlag, true);
  });

  test('parseArgs: library ls with explicit path lands in opts.extra', () => {
    const result = cli.parseArgs(['library', 'ls', '/some/path']);
    assert.strictEqual(result.subcommand, 'library');
    assert.strictEqual(result.file, 'ls');
    assert.strictEqual(result.extra, '/some/path');
  });

  test('parseArgs: library --help sets helpFlag, leaves subcommand at library', () => {
    const result = cli.parseArgs(['library', '--help']);
    assert.strictEqual(result.subcommand, 'library');
    assert.strictEqual(result.helpFlag, true);
  });

  test('parseArgs: bare --help still maps to help subcommand', () => {
    const result = cli.parseArgs(['--help']);
    assert.strictEqual(result.subcommand, 'help');
    assert.strictEqual(result.helpFlag, false);
  });

  test('parseArgs: +tag args accumulate into addTags', () => {
    const result = cli.parseArgs(['plan.md', '+planning', '+q2']);
    assert.strictEqual(result.file, 'plan.md');
    assert.deepStrictEqual(result.addTags, ['planning', 'q2']);
  });

  console.log('\n── Long URL launch Tests ──────────────────────\n');

  test('needsLaunchFile: short URLs go to the browser as an argument', () => {
    assert.strictEqual(io.needsLaunchFile('https://smalldocs.org/#md=abc'), false);
  });

  test('needsLaunchFile: a URL above the argument limit uses a launch file', () => {
    const url = 'https://smalldocs.org/#md=' + 'a'.repeat(io.MAX_ARG_URL_LENGTH);
    assert.strictEqual(io.needsLaunchFile(url), true);
  });

  test('launchPageHtml: redirects to the exact URL and cannot close the script tag', () => {
    const url = 'https://smalldocs.org/#md=' + 'a'.repeat(40000) + '</script>"\'';
    const html = io.launchPageHtml(url);
    assert.ok(!html.includes('</script>"'));
    const literal = html.match(/location\.replace\((.*)\);<\/script>/)[1];
    assert.strictEqual(JSON.parse(literal), url);
  });

  console.log('\n── buildUrl Tests ─────────────────────────────\n');

  test('buildUrl: defaults to smalldocs.org with style mode when no content', () => {
    const url = cli.buildUrl(null, {});
    assert.ok(url.startsWith('https://smalldocs.org/'));
    assert.ok(url.includes('mode=style'));
    assert.ok(!url.includes('md='));
  });

  test('buildUrl: --url flag overrides base', () => {
    const url = cli.buildUrl(null, { url: 'http://localhost:3000' });
    assert.ok(url.startsWith('http://localhost:3000/'));
  });

  test('buildUrl: content produces md= param, omits mode=read (default)', () => {
    const url = cli.buildUrl('# Hello', {});
    assert.ok(url.includes('md='));
    assert.ok(!url.includes('mode='), 'read mode should be omitted from URL (it is the default)');
  });

  test('buildUrl: explicit mode overrides default', () => {
    const url = cli.buildUrl('# Hello', { mode: 'style' });
    assert.ok(url.includes('mode=style'));
  });

  test('buildUrl: content roundtrips through deflate + base64url', () => {
    const content = '---\nstyles:\n  fontFamily: Lora\n---\n# Test';
    const url = cli.buildUrl(content, {});
    const hash = url.split('#')[1];
    const params = new URLSearchParams(hash);
    const decoded = cli.decompressFromBase64Url(params.get('md'));
    // buildUrl strips default styles and re-serializes YAML, so compare semantically
    const orig = cli.parseFrontMatter(content);
    const rt = cli.parseFrontMatter(decoded);
    assert.strictEqual(rt.body, orig.body);
    assert.strictEqual(rt.meta.styles.fontFamily, 'Lora');
  });

  test('buildUrl: section adds sec= param with slugified text', () => {
    const url = cli.buildUrl('# Hello', { section: 'Getting Started' });
    assert.ok(url.includes('sec=getting-started'));
  });

  console.log('\n── Annotation arg Tests ───────────────────────\n');

  // parseArgs binds each annotation to its file (the cursor). The single-file
  // front-matter path strips `file` back out so the serialized shape is
  // unchanged (see the round-trip test below); multi-file keeps it.
  test('parseArgs: single-line annotation, file preserved', () => {
    const r = cli.parseArgs(['app.py', '22:this is the bug']);
    assert.strictEqual(r.file, 'app.py');
    assert.deepStrictEqual(r.annotations, [{ line: 22, endLine: 22, text: 'this is the bug', file: 'app.py' }]);
  });

  test('parseArgs: range annotation', () => {
    const r = cli.parseArgs(['app.py', '25-28:the whole block']);
    assert.deepStrictEqual(r.annotations, [{ line: 25, endLine: 28, text: 'the whole block', file: 'app.py' }]);
  });

  test('parseArgs: multiple annotations, surviving shell quotes stripped', () => {
    const r = cli.parseArgs(['app.py', '3:"first note"', "7:'second'"]);
    assert.deepStrictEqual(r.annotations, [
      { line: 3, endLine: 3, text: 'first note', file: 'app.py' },
      { line: 7, endLine: 7, text: 'second', file: 'app.py' },
    ]);
  });

  test('parseArgs: malformed / empty annotations are ignored', () => {
    assert.deepStrictEqual(cli.parseArgs(['app.py', 'abc:hi']).annotations, []); // non-numeric prefix
    assert.deepStrictEqual(cli.parseArgs(['app.py', '5:   ']).annotations, []);  // whitespace-only text
  });

  test('annotations ride in md= so they survive share (which strips local)', () => {
    const meta = { file: 'app.py', annotations: [
      { line: 5, endLine: 5, text: 'note A' },
      { line: 8, endLine: 10, text: 'note **B**' },
    ] };
    const content = SDocYaml.serializeFrontMatter(meta) + '\n```python\nx = 1\n```\n';
    const url = cli.buildUrl(content, {}); // no `local` => the share-style URL
    assert.ok(!url.includes('local='), 'share-style URL carries no local payload');
    const params = new URLSearchParams(url.split('#')[1]);
    const decoded = cli.decompressFromBase64Url(params.get('md'));
    const rt = cli.parseFrontMatter(decoded);
    assert.deepStrictEqual(rt.meta.annotations, meta.annotations);
  });

  test('buildUrl: section with special chars', () => {
    const url = cli.buildUrl('# Hello', { section: "What's New?" });
    assert.ok(url.includes('sec=whats-new'));
  });

  test('buildUrl: theme adds theme= param', () => {
    const url = cli.buildUrl('# Hello', { theme: 'dark' });
    assert.ok(url.includes('theme=dark'));
  });

  test('buildUrl: md= param contains only URL-safe characters', () => {
    const url = cli.buildUrl('# Hello World\n\nSome content with special chars: é à ü', {});
    const hash = url.split('#')[1];
    const params = new URLSearchParams(hash);
    const md = params.get('md');
    assert.ok(/^[A-Za-z0-9_-]+$/.test(md), 'md param should only contain base64url characters');
  });

  console.log('\n── Dark Override Tests ─────────────────────────\n');

  test('mergeStyles: recursive merge for dark sub-object', () => {
    const defaults = {
      fontFamily: 'Lora',
      color: '#111',
      dark: { color: '#eee', h1: { color: '#f00' } },
    };
    const fileStyles = {
      dark: { h1: { color: '#b00' } },
    };
    const result = cli.mergeStyles(defaults, fileStyles);
    assert.strictEqual(result.fontFamily, 'Lora');
    assert.strictEqual(result.color, '#111');
    assert.strictEqual(result.dark.color, '#eee');
    assert.strictEqual(result.dark.h1.color, '#b00');
  });

  test('dark block YAML roundtrip: dark: survives serialize → parse', () => {
    const styles = {
      fontFamily: 'Lora',
      baseFontSize: 17,
      color: '#1a1a2e',
      dark: { background: '#2c2a26', color: '#e7e5e2', h1: { color: '#ef6f5e' } },
    };
    const fm = SDocYaml.serializeFrontMatter({ styles });
    const { meta } = SDocYaml.parseFrontMatter(fm + '\n# Doc');
    const parsed = meta.styles;
    assert.strictEqual(parsed.fontFamily, 'Lora');
    assert.strictEqual(parsed.color, '#1a1a2e');
    assert.strictEqual(parsed.dark.background, '#2c2a26');
    assert.strictEqual(parsed.dark.color, '#e7e5e2');
    assert.strictEqual(parsed.dark.h1.color, '#ef6f5e');
  });

  test('parseDarkBlock extracts dark override colors', () => {
    const dark = { color: '#e7e5e2', blocks: { background: '#1a1520' } };
    const result = S.parseDarkBlock(dark);
    assert.strictEqual(result['_sd_ctrl-color'], '#e7e5e2');
    assert.strictEqual(result['_sd_ctrl-block-bg'], '#1a1520');
  });

  test('every setting survives full YAML serialize → parse → stylesToControls roundtrip', () => {
    const styles = {
      fontFamily: 'Lora', baseFontSize: 18, lineHeight: 1.8, color: '#111111',
      headers: { fontFamily: 'Playfair Display', scale: 1.2, marginBottom: 0.6, color: '#222222' },
      h1: { fontSize: 2.5, fontWeight: 800, color: '#aa0000' },
      h2: { fontSize: 1.8, fontWeight: 700, color: '#bb0000' },
      h3: { fontSize: 1.4, fontWeight: 600, color: '#cc0000' },
      h4: { fontSize: 1.1, fontWeight: 500, color: '#dd0000' },
      p: { lineHeight: 1.9, marginBottom: 1.3, color: '#333333' },
      link: { color: '#e11d48', decoration: 'none' },
      code: { font: 'Fira Code', background: '#282c34', color: '#abb2bf' },
      blockquote: { borderColor: '#e11d48', borderWidth: 5, background: '#eee8e0', fontSize: 0.95, color: '#555555' },
      list: { spacing: 0.5, indent: 1.5, color: '#444444' },
    };
    const fm = SDocYaml.serializeFrontMatter({ styles });
    const { meta } = SDocYaml.parseFrontMatter(fm + '\n# Doc');
    const parsed = meta.styles;

    assert.strictEqual(parsed.fontFamily, 'Lora');
    assert.strictEqual(parsed.baseFontSize, 18);
    assert.strictEqual(parsed.lineHeight, 1.8);
    assert.strictEqual(parsed.color, '#111111');
    assert.strictEqual(parsed.headers.fontFamily, 'Playfair Display');
    assert.strictEqual(parsed.headers.scale, 1.2);
    assert.strictEqual(parsed.headers.marginBottom, 0.6);
    assert.strictEqual(parsed.headers.color, '#222222');
    assert.strictEqual(parsed.h1.fontSize, 2.5);
    assert.strictEqual(parsed.h1.fontWeight, 800);
    assert.strictEqual(parsed.h1.color, '#aa0000');
    assert.strictEqual(parsed.h2.fontSize, 1.8);
    assert.strictEqual(parsed.h2.fontWeight, 700);
    assert.strictEqual(parsed.h2.color, '#bb0000');
    assert.strictEqual(parsed.h3.fontSize, 1.4);
    assert.strictEqual(parsed.h3.fontWeight, 600);
    assert.strictEqual(parsed.h3.color, '#cc0000');
    assert.strictEqual(parsed.h4.fontSize, 1.1);
    assert.strictEqual(parsed.h4.fontWeight, 500);
    assert.strictEqual(parsed.h4.color, '#dd0000');
    assert.strictEqual(parsed.p.lineHeight, 1.9);
    assert.strictEqual(parsed.p.marginBottom, 1.3);
    assert.strictEqual(parsed.p.color, '#333333');
    assert.strictEqual(parsed.link.color, '#e11d48');
    assert.strictEqual(parsed.link.decoration, 'none');
    assert.strictEqual(parsed.code.font, 'Fira Code');
    assert.strictEqual(parsed.code.background, '#282c34');
    assert.strictEqual(parsed.code.color, '#abb2bf');
    assert.strictEqual(parsed.blockquote.borderColor, '#e11d48');
    assert.strictEqual(parsed.blockquote.borderWidth, 5);
    assert.strictEqual(parsed.blockquote.background, '#eee8e0');
    assert.strictEqual(parsed.blockquote.fontSize, 0.95);
    assert.strictEqual(parsed.blockquote.color, '#555555');
    assert.strictEqual(parsed.list.spacing, 0.5);
    assert.strictEqual(parsed.list.indent, 1.5);
    assert.strictEqual(parsed.list.color, '#444444');

    const { controls, overriddenColors } = S.stylesToControls(parsed);
    assert.strictEqual(controls['_sd_ctrl-font-family'], 'Lora');
    assert.strictEqual(controls['_sd_ctrl-base-size-num'], 18);
    assert.strictEqual(controls['_sd_ctrl-line-height-num'], 1.8);
    assert.strictEqual(controls['_sd_ctrl-h-font-family'], 'Playfair Display');
    assert.strictEqual(controls['_sd_ctrl-h-scale-num'], 1.2);
    assert.strictEqual(controls['_sd_ctrl-h-mb-num'], 0.6);
    assert.strictEqual(controls['_sd_ctrl-h1-size-num'], 2.5);
    assert.strictEqual(controls['_sd_ctrl-h1-weight'], '800');
    assert.strictEqual(controls['_sd_ctrl-h2-size-num'], 1.8);
    assert.strictEqual(controls['_sd_ctrl-h2-weight'], '700');
    assert.strictEqual(controls['_sd_ctrl-h3-size-num'], 1.4);
    assert.strictEqual(controls['_sd_ctrl-h3-weight'], '600');
    assert.strictEqual(controls['_sd_ctrl-h4-size-num'], 1.1);
    assert.strictEqual(controls['_sd_ctrl-h4-weight'], '500');
    assert.strictEqual(controls['_sd_ctrl-p-lh-num'], 1.9);
    assert.strictEqual(controls['_sd_ctrl-p-mb-num'], 1.3);
    assert.strictEqual(controls['_sd_ctrl-link-color'], '#e11d48');
    assert.strictEqual(controls['_sd_ctrl-link-decoration'], 'none');
    assert.strictEqual(controls['_sd_ctrl-code-font'], 'Fira Code');
    assert.strictEqual(controls['_sd_ctrl-code-bg'], '#282c34');
    assert.strictEqual(controls['_sd_ctrl-code-color'], '#abb2bf');
    assert.strictEqual(controls['_sd_ctrl-bq-border-color'], '#e11d48');
    assert.strictEqual(controls['_sd_ctrl-bq-bw-num'], 5);
    assert.strictEqual(controls['_sd_ctrl-bq-bg'], '#eee8e0');
    assert.strictEqual(controls['_sd_ctrl-bq-size-num'], 0.95);
    assert.strictEqual(controls['_sd_ctrl-bq-color'], '#555555');
    assert.strictEqual(controls['_sd_ctrl-list-spacing-num'], 0.5);
    assert.strictEqual(controls['_sd_ctrl-list-indent-num'], 1.5);

    assert.ok(overriddenColors.has('_sd_ctrl-color'));
    assert.ok(overriddenColors.has('_sd_ctrl-h-color'));
    assert.ok(overriddenColors.has('_sd_ctrl-h1-color'));
    assert.ok(overriddenColors.has('_sd_ctrl-h2-color'));
    assert.ok(overriddenColors.has('_sd_ctrl-h3-color'));
    assert.ok(overriddenColors.has('_sd_ctrl-h4-color'));
    assert.ok(overriddenColors.has('_sd_ctrl-p-color'));
    assert.ok(overriddenColors.has('_sd_ctrl-list-color'));
  });

  test('CommandRouter: helpFlag prints verb help or defaultHelp without invoking handler', () => {
    let called = false;
    const printed = [];
    const origLog = console.log;
    console.log = (msg) => printed.push(String(msg));
    try {
      const r = new cli.CommandRouter({ defaultHelp: 'GLOBAL_HELP' });
      r.register('present', { help: 'PRESENT_HELP_TEXT', handler: () => { called = true; } });
      r.register('new', { handler: () => { called = true; } });
      r.dispatch({ subcommand: 'present', helpFlag: true });
      r.dispatch({ subcommand: 'new', helpFlag: true });
    } finally {
      console.log = origLog;
    }
    assert.strictEqual(called, false, 'helpFlag must not execute the command handler');
    assert.deepStrictEqual(printed, ['PRESENT_HELP_TEXT', 'GLOBAL_HELP']);
  });

  test('CLI subcommand --help prints help and never launches a browser', () => {
    const { execFileSync } = require('child_process');
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const cliBin = path.join(__dirname, '..', 'cli', 'bin', 'sdocs-dev.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sdocs-help-test-'));
    const marker = path.join(tmp, 'browser-opened');
    for (const opener of ['open', 'xdg-open']) {
      fs.writeFileSync(path.join(tmp, opener), `#!/bin/sh\necho "$*" > "${marker}"\n`, { mode: 0o755 });
    }
    const env = { ...process.env, PATH: tmp + ':' + process.env.PATH };
    try {
      for (const args of [
        ['present', '--help'],
        ['present', '-h'],
        ['new', '--help'],
        ['share', '--help'],
        ['slides', 'verify', '--help'],
        ['cells', 'verify', '--help'],
      ]) {
        const out = execFileSync(process.execPath, [cliBin, ...args], { env, encoding: 'utf8' });
        assert.ok(out.length > 40, `expected help output for sdoc ${args.join(' ')}`);
        if (args[0] === 'present') {
          assert.ok(out.includes('sdoc present <file.md>'), 'present --help should document usage');
          assert.ok(out.includes('sdoc slides'), 'present --help should point to sdoc slides');
        }
      }
      assert.strictEqual(fs.existsSync(marker), false, 'subcommand --help must never open a browser');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
};
