'use strict';

/**
 * Zero-install agent try flow helpers:
 *  - sealMarkdown / unsealMarkdown: Node-side counterpart of the browser's
 *    /s/<id>#k=<key> format (Brotli compress + AES-256-GCM with 12-byte nonce).
 *    Only ciphertext is persisted in short_links.db; the key is returned in the
 *    URL fragment and never stored on disk.
 *  - formatTryGuide(origin): concise plain-Markdown authoring reference served
 *    at GET /api/try/guide for agents using curl without installing the CLI.
 */
const crypto = require('crypto');
const zlib = require('zlib');

const MAX_RAW_BYTES = 256 * 1024; // 256 KB raw Markdown cap

function sealMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) {
    const err = new Error('missing_markdown');
    err.code = 'missing_markdown';
    throw err;
  }
  const rawBytes = Buffer.from(markdown, 'utf8');
  if (rawBytes.length > MAX_RAW_BYTES) {
    const err = new Error('payload_too_large');
    err.code = 'payload_too_large';
    throw err;
  }
  const compressed = zlib.brotliCompressSync(rawBytes, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 },
  });
  const keyBytes = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBytes, nonce);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();
  const blob = Buffer.concat([nonce, encrypted, tag]);
  return {
    ciphertext: blob.toString('base64url'),
    key: keyBytes.toString('base64url'),
  };
}

function unsealMarkdown(ciphertextB64, keyB64) {
  const blob = Buffer.from(ciphertextB64, 'base64url');
  if (blob.length < 12 + 16) throw new Error('ciphertext_too_short');
  const nonce = blob.subarray(0, 12);
  const tag = blob.subarray(blob.length - 16);
  const body = blob.subarray(12, blob.length - 16);
  const keyBytes = Buffer.from(keyB64, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBytes, nonce);
  decipher.setAuthTag(tag);
  const compressed = Buffer.concat([decipher.update(body), decipher.final()]);
  return zlib.brotliDecompressSync(compressed).toString('utf8');
}

function formatTryGuide(origin) {
  const base = String(origin || 'https://smalldocs.org').replace(/\/+$/, '');
  return [
    '# SmallDocs - Agent Authoring Guide (No-Install Try Endpoint)',
    '',
    'SmallDocs renders a single Markdown file as a styled interactive document in the browser, including live spreadsheets, charts, Mermaid diagrams, slide decks, math, and syntax-highlighted code.',
    '',
    '## Quick workflow',
    '',
    '1. Pick something useful from the user\'s current project or conversation (such as an architecture overview, a decision memo, or a data model). If there is no project context yet, ask what topic they want or write a concise worked technical example.',
    '2. Write one Markdown file (for example, `/tmp/smalldocs-try.md`) using rich SmallDocs blocks (`cells`, `chart`, `mermaid`, or `~~~slide`) where they genuinely help. Do not include secrets, API keys, or private credentials.',
    '3. Upload the file to `' + base + '/api/try?format=url` and open the returned link in the user\'s browser.',
    '',
    '## 1. Publish a Markdown file and get a shareable URL',
    '',
    'Send your Markdown file directly with `curl` (no account or CLI install needed):',
    '',
    '```sh',
    "URL=$(curl -fsS -X POST '" + base + "/api/try?format=url' \\",
    "  -H 'Content-Type: text/markdown; charset=utf-8' \\",
    '  --data-binary @/tmp/smalldocs-try.md)',
    'echo "$URL"',
    '```',
    '',
    '- Default response (without `?format=url`) is JSON: `{"id":"...","url":"' + base + '/s/<id>?src=try#k=<key>","expires_in_days":365}`.',
    '- JSON request bodies are also accepted: `-H "Content-Type: application/json" -d \'{"markdown":"# Title\\n..."}\'`.',
    '- Size limit: 256 KB raw Markdown. Links expire after 365 days without access.',
    '- The server encrypts the Markdown in memory, stores only ciphertext, and puts the decryption key in `#k=...`. Because the HTTP POST sends plaintext Markdown to ' + base + ' first, do not include secrets, API keys, or private credentials.',
    '',
    '## 2. Open the document in the user\'s browser',
    '',
    '- macOS: `open "$URL"`',
    '- Linux: `xdg-open "$URL"`',
    '- Windows (PowerShell): `Start-Process "$URL"`',
    '- Also print the URL in chat so the user can open or share it even in headless environments.',
    '',
    '## 3. SmallDocs Markdown features (quick reference)',
    '',
    'Start with a single `# Title` heading and clear `##` sections (SmallDocs generates automatic navigation from headings).',
    '',
    '### Interactive spreadsheets (`cells`)',
    '',
    'CSV with Excel-style `=` formulas, live recalculation, range selection, sorting, and `.xlsx` export. Quote any formula containing commas.',
    '',
    '````md',
    '```cells',
    'format: B:currency($), C:percent, D:currency($)',
    'Scenario,Base Revenue,Growth Rate,Year 5 Revenue',
    'Conservative,1200000,0.12,=B2*(1+C2)^5',
    'Base Case,1200000,0.22,=B3*(1+C3)^5',
    'Upside,1200000,0.35,=B4*(1+C4)^5',
    'Average,"=AVERAGE(B2:B4)","=AVERAGE(C2:C4)","=AVERAGE(D2:D4)"',
    '```',
    '````',
    '',
    '### Charts (`chart`)',
    '',
    'One JSON object inside a `chart` fence. Types: `bar`, `horizontal_bar`, `stacked_bar`, `line`, `area`, `pie`, `doughnut`, `scatter`, `radar`, `mixed`.',
    '',
    '````md',
    '```chart',
    '{',
    '  "type": "line",',
    '  "title": "Monthly active teams",',
    '  "labels": ["Jan", "Feb", "Mar", "Apr"],',
    '  "datasets": [',
    '    {"label": "2026", "values": [42, 58, 79, 104]},',
    '    {"label": "2025", "values": [24, 29, 35, 41]}',
    '  ],',
    '  "format": "number"',
    '}',
    '```',
    '````',
    '',
    '### Diagrams (`mermaid`)',
    '',
    'Supports `flowchart`, `sequenceDiagram`, `stateDiagram-v2`, `classDiagram`, `erDiagram`, `gantt`, `timeline`, and `mindmap`. Omit Mermaid `init` directives.',
    '',
    '````md',
    '```mermaid',
    'flowchart LR',
    '  A[Agent context] --> B[Markdown with cells, charts, diagrams]',
    '  B --> C[POST /api/try]',
    '  C --> D[Encrypted browser document]',
    '```',
    '````',
    '',
    '### Slides (`~~~slide`)',
    '',
    'Use tilde fences with `@extends` (`cover`, `title-body`, `two-column`, `exhibit`, `metric`, `quote`, `closing`).',
    '',
    '````md',
    '~~~slide',
    '@extends title-body',
    '#title: Why this architecture scales',
    '#body:',
    '- Stateless read path with edge caching',
    '- Idempotent writes keyed by request ID',
    '- Automated rollback on health-check failure',
    '~~~',
    '````',
    '',
    '### Optional front matter styling',
    '',
    '```yaml',
    '---',
    'title: Architecture Decision Record',
    'styles:',
    '  accentColor: "#2563EB"',
    '---',
    '```',
    '',
    '## 4. Full topic references (plain Markdown)',
    '',
    'Fetch any of these with `curl` when you need deeper syntax details:',
    '',
    '- Markdown and tables: ' + base + '/developers/authoring/markdown.md',
    '- Spreadsheets (`cells`): ' + base + '/developers/authoring/cells.md',
    '- Charts (`chart`): ' + base + '/developers/authoring/charts.md',
    '- Diagrams (`mermaid`): ' + base + '/developers/authoring/diagrams.md',
    '- Slides (`~~~slide`): ' + base + '/developers/authoring/slides.md',
    '- Custom slide shapes: ' + base + '/developers/authoring/slide-shapes.md',
    '- Interactive HTML/JS apps: ' + base + '/developers/authoring/apps.md',
    '- Code blocks and walkthroughs: ' + base + '/developers/authoring/code.md',
    '- Math (`$$...$$`): ' + base + '/developers/authoring/math.md',
    '- Document styling: ' + base + '/developers/authoring/styles.md',
    '',
    '## 5. Installing SmallDocs permanently',
    '',
    'If the user likes the document and wants local viewing, encrypted Cloud libraries, tagging, search, comments, and revision history, they can sign up or install the CLI at ' + base + '.',
    '',
  ].join('\n');
}

module.exports = {
  MAX_RAW_BYTES,
  sealMarkdown,
  unsealMarkdown,
  formatTryGuide,
};
