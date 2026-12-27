// CLI I/O helpers: argv parsing, content reading, browser opening.

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { transcludeCells } = require('./cells-transclude');
const { isWrappedFile, wrapForDisplay } = require('./file-wrap');
const codeLangs = require('./code-langs');

const SUBCOMMANDS = new Set([
  'new', 'share', 'schema', 'defaults', 'help', 'version',
  'charts', 'diagrams', 'videos', 'video', 'apps', 'app', 'cells', 'code', 'comments',
  'setup', 'safe', 'auto-update', 'refresh', 'upgrade',
  'bridge', 'feedback',
  'slides', 'present',
  'library',
  'cloud',
  'color-analysis',
]);

// CLI tag arguments are `+tag` (shell-safe, no quoting). Tags written
// this way are injected into the file's YAML front matter at open time;
// front matter is the only place SDocs stores tags.
const TAG_ARG = /^\+[A-Za-z][\w-]{0,63}$/;

// Agent annotation arguments: `N:"text"` or `N-M:"text"` (the shell removes the
// quotes, so the token arrives as `22:this is the bug`). Line numbers are
// 1-based, matching what the reader sees in the gutter. Collected into an
// annotations list and written into the opened file's front matter so they
// travel with the link. The part before the colon must be digits (an optional
// range), so file paths like `app.py` never match.
const ANNOTATION_ARG = /^(\d+)(?:-(\d+))?:([\s\S]+)$/;

function parseArgs(argv) {
  const args = argv || process.argv.slice(2);
  let file = null;
  let extra = null;
  let mode = null;
  let url = null;
  let subcommand = null;
  let section = null;
  let sourceFlag = null;
  let placementFlag = null;
  let theme = null;
  let resetFlag = false;
  let shortFlag = false;
  let jsonFlag = false;
  let auditFlag = false;
  let waitFlag = false;
  let messageText = null;
  let connectTimeoutS = null;
  let idleTimeoutS = null;
  let reconnectGraceMs = null;
  let keepOpenFlag = false;
  let logFile = null;
  let sinceFlag = null;
  let timeoutFlag = null;
  let localFlag = false;
  let tagsFlag = false;
  let helpFlag = false;
  let yesFlag = false;
  let dryRunFlag = false;
  let diffsFlag = false;
  let skillEdition = null;
  let sheetName = null;
  let projectFlag = null;
  let accountFlag = null;
  let outputPath = null;
  let revisionFlag = null;
  let documentFlag = null;
  let baseRevisionFlag = null;
  let ifCurrentFlag = null;
  let rejectConflictsFlag = false;
  let fromRevisionFlag = null;
  let toRevisionFlag = null;
  let limitFlag = null;
  let noOpenFlag = false;
  let noBindFlag = false;
  let forceFlag = false;
  let everyoneFlag = false;
  let onlyYouFlag = false;
  let sharedWithMeFlag = false;
  let starredOnlyFlag = false;
  let noteText = null;
  let reasonText = null;
  let referralCode = null;
  let roleFlag = null;
  let ratingFlag = null;
  const memberFlags = [];
  const documentFlags = [];
  const tagFilters = [];
  const addTags = [];
  const annotations = [];
  const discovery = { searchArgumentErrors: [] };
  const cloudContent = { cloudContentArgumentErrors: [] };
  const cloudComments = { cloudCommentsArgumentErrors: [] };
  const searchQueryParts = [];
  let searchEndOfOptions = false;
  // Multi-file code walkthrough: every source-code positional is collected
  // into `files`, in command order. `currentFile` is the cursor an annotation
  // binds to, so `file1.py 4:"x" file2.py 13:"y"` ties line 4 to file1 and
  // line 13 to file2. The first code file also fills the single-file `file`
  // slot, so a one-file `sdoc app.py` is unchanged.
  const files = [];
  let currentFile = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--reason' || arg.startsWith('--reason=')) {
      if (arg.startsWith('--reason=')) reasonText = arg.slice(9);
      else if (args[i + 1] != null && !args[i + 1].startsWith('--')) reasonText = args[++i];
      else reasonText = '';
      continue;
    }

    if (subcommand === 'cloud' && file === 'comments') {
      const scalarOptions = { '--status': 'commentStatusFlag', '--id': 'commentIdFlag',
        '--limit': 'commentLimitFlag', '--cursor': 'commentCursorFlag', '--revision': 'revisionFlag',
        '--context': 'commentContextFlag', '--reply': 'commentReplyFlag', '--note': 'noteText',
        '--base-revision': 'baseRevisionFlag', '--text': 'commentTextFlag', '--quote': 'commentQuoteFlag',
        '--section': 'section', '--lines': 'linesFlag', '--author': 'commentAuthorFlag', '--pages': 'commentPagesFlag' };
      const booleanOptions = { '--json': 'jsonFlag', '--resolve': 'commentResolveFlag',
        '--reopen': 'commentReopenFlag', '--delete': 'commentDeleteFlag', '--add': 'commentAddFlag', '--reattach': 'commentReattachFlag', '--dry-run': 'dryRunFlag',
        '--all': 'commentAllFlag', '--help': 'helpFlag', '-h': 'helpFlag' };
      const equals = arg.indexOf('=');
      const option = equals > 0 ? arg.slice(0, equals) : arg;
      if (scalarOptions[option]) {
        const value = equals > 0 ? arg.slice(equals + 1) : args[i + 1];
        if (value == null || (equals < 0 && value.startsWith('--'))) {
          cloudComments.cloudCommentsArgumentErrors.push(option + ' requires a value');
        } else {
          cloudComments[scalarOptions[option]] = value;
          if (equals < 0) i++;
        }
        continue;
      }
      if (booleanOptions[arg]) { cloudComments[booleanOptions[arg]] = true; continue; }
      if (arg.startsWith('-')) {
        cloudComments.cloudCommentsArgumentErrors.push('unknown option: ' + arg + '. Run sdoc cloud comments --help.');
        continue;
      }
      if (extra === null) extra = arg;
      else cloudComments.cloudCommentsArgumentErrors.push('unexpected argument: ' + arg);
      continue;
    }

    // Read and edit use literal text and one document positional. In
    // particular, an empty --new value means deletion, and +text is text.
    if (subcommand === 'cloud' && (file === 'read' || file === 'edit')) {
      const scalarOptions = file === 'read'
        ? { '--revision': 'revisionFlag', '--lines': 'linesFlag', '--section': 'section',
          '-s': 'section', '--output': 'outputPath', '-o': 'outputPath' }
        : { '--old': 'oldTextFlag', '--new': 'newTextFlag', '--edits-file': 'editsFileFlag', '--edits': 'editsJsonFlag',
          '--patch-file': 'patchFileFlag', '--section': 'section', '--lines': 'linesFlag',
          '--occurrence': 'occurrenceFlag', '--base-revision': 'baseRevisionFlag',
          '--if-current': 'ifCurrentFlag' };
      const booleanOptions = file === 'read'
        ? { '--json': 'jsonFlag', '--outline': 'outlineFlag', '--help': 'helpFlag',
          '-h': 'helpFlag', '--dry-run': 'dryRunFlag', '--no-bind': 'noBindFlag' }
        : { '--json': 'jsonFlag', '--all-matches': 'allMatchesFlag', '--dry-run': 'dryRunFlag',
          '--reject-conflicts': 'rejectConflictsFlag', '--help': 'helpFlag', '-h': 'helpFlag' };
      const equals = arg.indexOf('=');
      const option = equals > 0 ? arg.slice(0, equals) : arg;
      if (scalarOptions[option]) {
        const value = equals > 0 ? arg.slice(equals + 1) : args[i + 1];
        if (value == null || (equals < 0 && value.startsWith('--'))) {
          cloudContent.cloudContentArgumentErrors.push(option + ' requires a value');
        } else {
          cloudContent[scalarOptions[option]] = value;
          if (equals < 0) i++;
        }
        continue;
      }
      if (booleanOptions[arg]) { cloudContent[booleanOptions[arg]] = true; continue; }
      if (arg.startsWith('-')) {
        cloudContent.cloudContentArgumentErrors.push('unknown option: ' + arg + '. Run sdoc cloud ' + file + ' --help.');
        continue;
      }
      if (extra === null) extra = arg;
      else cloudContent.cloudContentArgumentErrors.push('unexpected argument: ' + arg);
      continue;
    }

    if (subcommand === 'cloud' && file === 'create-library') {
      if (arg === '--help' || arg === '-h') { helpFlag = true; continue; }
      if (arg === '--json') { jsonFlag = true; continue; }
      if (arg === '--dry-run') { dryRunFlag = true; continue; }
      if (arg === '--url') {
        const value = args[i + 1];
        if (value == null || value.startsWith('--')) cloudContent.cloudContentArgumentErrors.push('--url requires a value');
        else { url = value; i++; }
        continue;
      }
      if (arg === '--name' || arg.startsWith('--name=')) {
        const equals = arg.indexOf('=');
        const value = equals > 0 ? arg.slice(equals + 1) : args[i + 1];
        if (value == null || (equals < 0 && value.startsWith('--'))) {
          cloudContent.cloudContentArgumentErrors.push('--name requires a value');
        } else {
          searchQueryParts.push(value);
          if (equals < 0) i++;
        }
        continue;
      }
      if (arg.startsWith('-')) {
        cloudContent.cloudContentArgumentErrors.push('unknown option: ' + arg + '. Run sdoc cloud create-library --help.');
        continue;
      }
      searchQueryParts.push(arg);
      continue;
    }

    // Cloud discovery has its own option grammar. Preserve every query token
    // and report misspelled options through the command's JSON error envelope.
    if (subcommand === 'cloud' && (file === 'search' || file === 'ls')) {
      if (!searchEndOfOptions && arg === '--') { searchEndOfOptions = true; continue; }
      if (!searchEndOfOptions && (arg === '--help' || arg === '-h')) { helpFlag = true; continue; }
      if (!searchEndOfOptions && arg === '--json') { jsonFlag = true; continue; }
      if (!searchEndOfOptions && arg === '--literal') { discovery.literalFlag = true; continue; }
      if (!searchEndOfOptions && arg === '--compact') { discovery.compactFlag = true; continue; }
      if (!searchEndOfOptions && arg === '--word-forms') { discovery.wordFormsFlag = true; continue; }
      if (!searchEndOfOptions && arg === '--all') { discovery.allFlag = true; continue; }
      if (!searchEndOfOptions && arg === '--mine') { discovery.mineFlag = true; continue; }
      if (!searchEndOfOptions && arg === '--starred') { starredOnlyFlag = true; continue; }
      if (!searchEndOfOptions && arg === '--shared-with-me') { sharedWithMeFlag = true; continue; }
      if (!searchEndOfOptions && arg === '--facets') {
        const next = args[i + 1];
        if (next && /^(tags|authors|libraries)(,(tags|authors|libraries))*$/.test(next)) {
          discovery.facetsFlag = next.split(','); i++;
        } else discovery.facetsFlag = ['tags', 'authors', 'libraries'];
        continue;
      }
      const scalarOptions = {
        '--account': 'accountFlag', '--project': 'projectFlag', '--url': 'url',
        '--cursor': 'cursorFlag', '--sort': 'sortFlag', '--query-file': 'queryFile',
        '--documents-file': 'documentsFile', '--created-after': 'createdAfterFlag',
        '--created-before': 'createdBeforeFlag', '--updated-after': 'updatedAfterFlag',
        '--updated-before': 'updatedBeforeFlag', '--limit': 'limitFlag',
        '--facet-limit': 'facetLimitFlag', '--match-limit': 'matchLimitFlag',
        '--pages': 'pagesFlag', '--max-results': 'maxResultsFlag',
      };
      const arrayOptions = { '--tag': tagFilters, '--document': documentFlags };
      const additionalArrays = { '--any-tag': 'anyTagFilters', '--exclude-tag': 'excludeTagFilters',
        '--author': 'authorFlags', '--updated-by': 'updatedByFlags', '--field': 'fieldFlags' };
      if (!searchEndOfOptions && (scalarOptions[arg] || arrayOptions[arg] || additionalArrays[arg])) {
        const next = args[i + 1];
        if (next == null || next.startsWith('--')) {
          discovery.searchArgumentErrors.push(arg + ' requires a value'); continue;
        }
        i++;
        if (scalarOptions[arg]) discovery[scalarOptions[arg]] =
          ['--limit', '--facet-limit', '--match-limit', '--pages', '--max-results'].includes(arg) ? Number(next) : next;
        else if (arrayOptions[arg]) arrayOptions[arg].push(next);
        else (discovery[additionalArrays[arg]] || (discovery[additionalArrays[arg]] = [])).push(next);
        continue;
      }
      if (!searchEndOfOptions && arg.startsWith('-')) {
        discovery.searchArgumentErrors.push('unknown option: ' + arg + '. Run sdoc cloud ' + file + ' --help.');
        continue;
      }
      searchQueryParts.push(arg);
      continue;
    }

    // `--help` before a subcommand prints the global help. After a
    // subcommand, it is a flag the subcommand handler reads (library
    // uses this to print its own help).
    if (arg === '--help' || arg === '-h') {
      if (subcommand) helpFlag = true; else subcommand = 'help';
      continue;
    }
    if (arg === '--schema')               { subcommand = 'schema'; continue; }
    if (arg === '--version' || arg === '-v' || arg === '-V') { subcommand = 'version'; continue; }

    if (arg === '--write')   { mode = 'write'; continue; }
    if (arg === '--style')   { mode = 'style'; continue; }
    if (arg === '--raw')     { mode = 'raw';   continue; }
    if (arg === '--read')    { mode = 'read';  continue; }
    if (arg === '--comment') { mode = 'comment'; continue; }
    if (arg === '--light')   { theme = 'light'; continue; }
    if (arg === '--dark')    { theme = 'dark';  continue; }

    if (arg === '--mode' || arg === '-m') {
      mode = args[++i];
      if (!['read', 'write', 'style', 'raw', 'comment'].includes(mode)) {
        console.error(`sdoc: unknown mode "${mode}" — use read, write, style, raw, or comment`);
        process.exit(1);
      }
      continue;
    }

    if (arg === '--role') { roleFlag = args[++i]; continue; }
    if (subcommand === 'cloud' && file === 'referrals' && arg === '--cursor') {
      const value = args[i + 1];
      if (!value || value.startsWith('--')) discovery.searchArgumentErrors.push('--cursor requires a value');
      else { discovery.cursorFlag = value; i++; }
      continue;
    }
    if (arg === '--rating') { ratingFlag = Number(args[++i]); continue; }
    if (arg === '--url') { url = args[++i]; continue; }
    if (arg === '--section' || arg === '-s') { section = args[++i]; continue; }
    if (arg === '--source') { sourceFlag = args[++i]; continue; }
    if (arg === '--placement') { placementFlag = args[++i]; continue; }
    if (arg === '--reset') { resetFlag = true; continue; }
    if (arg === '--short') { shortFlag = true; continue; }
    if (arg === '--json')  { jsonFlag  = true; continue; }
    if (arg === '--audit') { auditFlag = true; continue; }
    if (arg === '--wait')  { waitFlag  = true; continue; }

    // Note: `--mode` already owns `-m` for editor-mode selection, so the
    // bridge message flag is `--message` with no short alias.
    if (arg === '--message')                         { messageText      = args[++i]; continue; }
    if (arg === '--connect-timeout')                 { connectTimeoutS  = Number(args[++i]); continue; }
    if (arg === '--idle-timeout')                    { idleTimeoutS     = Number(args[++i]); continue; }
    if (arg === '--reconnect-grace')                 { reconnectGraceMs = Number(args[++i]); continue; }
    if (arg === '--keep-open')                       { keepOpenFlag     = true; continue; }
    if (arg === '--log-file')                        { logFile          = args[++i]; continue; }
    if (arg === '--since')                           { sinceFlag        = args[++i]; continue; }
    if (arg === '--timeout')                         { timeoutFlag      = args[++i]; continue; }
    if (arg === '--local')                           { localFlag        = true; continue; }
    if (arg === '--tags')                            { tagsFlag         = true; continue; }
    if (arg === '--yes' || arg === '-y')             { yesFlag          = true; continue; }
    if (arg === '--diffs') { diffsFlag = true; continue; }
    if (arg === '--dry-run')                         { dryRunFlag       = true; continue; }
    if (arg === '--cloud')                           { skillEdition     = 'cloud'; continue; }
    if (arg === '--standard')                        { skillEdition     = 'standard'; continue; }
    if (arg === '--sheet')                           { sheetName        = args[++i]; continue; }
    if (arg === '--project')                         { projectFlag      = args[++i]; continue; }
    if (arg === '--referral-code' && subcommand === 'cloud' && file === 'login') {
      referralCode = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : ''; continue;
    }
    if (arg === '--account')                         { accountFlag      = args[++i]; continue; }
    if (arg === '--member')                          { memberFlags.push(args[++i]); continue; }
    if (arg === '--everyone')                        { everyoneFlag     = true; continue; }
    if (arg === '--only-you')                        { onlyYouFlag      = true; continue; }
    if (arg === '--shared-with-me')                  { sharedWithMeFlag = true; continue; }
    if (arg === '--note')                            { noteText = args[++i]; continue; }
    if (arg === '--output' || arg === '-o')          { outputPath       = args[++i]; continue; }
    if (['--if-current', '--from', '--to'].includes(arg)) {
      const value = args[i + 1];
      if (!value || value.startsWith('--')) discovery.searchArgumentErrors.push(arg + ' requires a revision ID');
      else {
        i += 1;
        if (arg === '--if-current') ifCurrentFlag = value;
        if (arg === '--from') fromRevisionFlag = value;
        if (arg === '--to') toRevisionFlag = value;
      }
      continue;
    }
    if (arg === '--reject-conflicts') { rejectConflictsFlag = true; continue; }
    if (arg === '--revision')                        { revisionFlag     = args[++i]; continue; }
    if (arg === '--document') {
      documentFlag = args[++i];
      documentFlags.push(documentFlag);
      continue;
    }
    if (arg === '--base-revision')                   { baseRevisionFlag = args[++i]; continue; }
    if (arg === '--limit')                           { limitFlag        = Number(args[++i]); continue; }
    if (arg === '--tag')                             { tagFilters.push(args[++i]); continue; }
    if (arg === '--no-open')                         { noOpenFlag       = true; continue; }
    if (arg === '--no-bind')                         { noBindFlag       = true; continue; }
    if (arg === '--force')                           { forceFlag        = true; continue; }

    if (!subcommand && SUBCOMMANDS.has(arg)) {
      subcommand = arg;
      continue;
    }

    // Tag arguments anywhere on the command line: collected into
    // addTags, used by the library tap to inject tags into the file's
    // front matter at open time.
    if (TAG_ARG.test(arg)) { addTags.push(arg.slice(1).toLowerCase()); continue; }

    // Agent annotation: `N:"text"` / `N-M:"text"`. Captured before the file /
    // extra slots so a `22:...` token is never mistaken for a path.
    const ann = ANNOTATION_ARG.exec(arg);
    if (ann) {
      const start = parseInt(ann[1], 10);
      const end = ann[2] ? parseInt(ann[2], 10) : start;
      // Strip one layer of surrounding quotes if a shell preserved them.
      const text = ann[3].replace(/^"([\s\S]*)"$/, '$1').replace(/^'([\s\S]*)'$/, '$1');
      if (start >= 1 && end >= start && text.trim()) {
        // `file` binds the annotation to the most-recently-named code file
        // (null if none yet — resolved to the only/first file downstream).
        annotations.push({ line: start, endLine: end, text, file: currentFile });
      }
      continue;
    }

    // A source-code positional (in the default flow, not under a subcommand):
    // collect it as a walkthrough file and move the annotation cursor onto it.
    // Subcommand sub-args (e.g. `slides icons`) are never code files, so they
    // fall through to the file/extra slots below as before.
    if (!subcommand && codeLangs.isCodeFile(arg)) {
      files.push(arg);
      currentFile = arg;
      if (!file) file = arg;
      continue;
    }

    if (!file) { file = arg; continue; }
    // Second positional is captured as `extra` so `sdoc slides icons heart`
    // gets {subcommand: 'slides', file: 'icons', extra: 'heart'}.
    if (extra === null) { extra = arg; continue; }
  }

  if (searchQueryParts.length) extra = searchQueryParts.join(' ');
  return Object.assign({
    file, extra, mode, url, subcommand, section, sourceFlag, placementFlag, theme,
    resetFlag, shortFlag, jsonFlag, auditFlag, waitFlag,
    messageText, connectTimeoutS, idleTimeoutS, reconnectGraceMs,
    keepOpenFlag, logFile, sinceFlag, timeoutFlag, localFlag,
    tagsFlag, helpFlag, yesFlag, dryRunFlag, diffsFlag, skillEdition, sheetName,
    projectFlag, accountFlag, outputPath, revisionFlag, documentFlag, baseRevisionFlag,
    ifCurrentFlag, rejectConflictsFlag, fromRevisionFlag, toRevisionFlag,
    limitFlag, noOpenFlag, noBindFlag, forceFlag, tagFilters,
    everyoneFlag, onlyYouFlag, sharedWithMeFlag, starredOnlyFlag, noteText, reasonText, referralCode, roleFlag, ratingFlag, memberFlags, documentFlags,
    addTags, annotations, files,
  }, discovery, cloudContent, cloudComments);
}

async function readContent(file) {
  if (file) {
    const resolved = path.resolve(file);
    if (!fs.existsSync(resolved)) {
      console.error(`sdoc: file not found: ${file}`);
      process.exit(1);
    }
    let raw = fs.readFileSync(resolved, 'utf-8');
    // .csv / .mmd / .mermaid files are wrapped in their fenced block so the
    // renderer picks them up (a standalone .csv opens directly as a sheet).
    // The same transform runs in the bridge for live sessions - if you change
    // one, change the other (both call wrapForDisplay).
    if (isWrappedFile(file)) {
      raw = wrapForDisplay(raw, file);
    } else {
      // Bake any {{path/to/file.csv}} cells references into the doc, resolving
      // paths relative to the markdown file. Self-contained docs share safely.
      raw = transcludeCells(raw, path.dirname(resolved));
    }
    return raw;
  }

  if (!process.stdin.isTTY) {
    return new Promise((resolve, reject) => {
      let data = '';
      process.stdin.setEncoding('utf-8');
      process.stdin.on('data', chunk => data += chunk);
      process.stdin.on('end', () => resolve(data));
      process.stdin.on('error', reject);
    });
  }

  return null; // no content — just open studio
}

// Read N source files into one code-walkthrough body: each unique file wrapped
// in a ```<lang> <basename> fence, joined in command order. Returns the body
// plus the de-duplicated basename list (the tab order). Tabs are keyed by
// basename — a file named twice on the command line is one tab; two DIFFERENT
// files sharing a basename is an error rather than a silent merge (and keeps
// the shared front matter to safe basenames, matching the single-file `file:`).
function readCodewalkContent(files) {
  const parts = [];
  const tabs = [];
  const byBase = Object.create(null);
  for (const f of files) {
    const resolved = path.resolve(f);
    const base = path.basename(f);
    if (byBase[base]) {
      if (byBase[base] !== resolved) {
        console.error(`sdoc: a code walkthrough needs distinct file names — two files named "${base}"`);
        process.exit(1);
      }
      continue; // same file referenced again → one tab
    }
    if (!fs.existsSync(resolved)) {
      console.error(`sdoc: file not found: ${f}`);
      process.exit(1);
    }
    byBase[base] = resolved;
    tabs.push(base);
    const raw = fs.readFileSync(resolved, 'utf-8');
    parts.push(codeLangs.wrapCodeFile(raw, f, base));
  }
  return { body: parts.join('\n'), files: tabs };
}

// A URL goes to the browser as one command-line argument, and that argument has
// a size limit. A Chromium-based browser that is already running accepts at most
// 32 KiB from the launching process (working directory and flags included) and
// cuts off the rest, so a long `#md=` payload arrives truncated and the document
// does not load. On Windows, `cmd /c start` stops at 8191 characters.
const MAX_ARG_URL_LENGTH = process.platform === 'win32' ? 7000 : 24000;
const LAUNCH_DIR = path.join(os.homedir(), '.sdocs', 'open');
const LAUNCH_FILE_MAX_AGE_MS = 10 * 60 * 1000;

function needsLaunchFile(url) {
  return /^https?:/i.test(url) && url.length > MAX_ARG_URL_LENGTH;
}

// A small local page that sends the browser to `url`. The full URL is in the
// file, so the command line only carries the short file path.
function launchPageHtml(url) {
  const target = JSON.stringify(url).replace(/</g, '\\u003c');
  return '<!doctype html>\n<meta charset="utf-8">\n<title>SmallDocs</title>\n'
    + '<script>location.replace(' + target + ');</script>\n';
}

// The launch file holds the document (compressed in the URL), so it is private
// to the user and short-lived: each run deletes the files older runs left.
function writeLaunchFile(url) {
  fs.mkdirSync(LAUNCH_DIR, { recursive: true, mode: 0o700 });
  const now = Date.now();
  for (const name of fs.readdirSync(LAUNCH_DIR)) {
    const file = path.join(LAUNCH_DIR, name);
    try {
      if (now - fs.statSync(file).mtimeMs > LAUNCH_FILE_MAX_AGE_MS) fs.unlinkSync(file);
    } catch { /* another run removed it */ }
  }
  const file = path.join(LAUNCH_DIR, `${now}-${process.pid}.html`);
  fs.writeFileSync(file, launchPageHtml(url), { mode: 0o600 });
  return file;
}

function openBrowser(url, fallback) {
  try {
    const target = needsLaunchFile(url) ? writeLaunchFile(url) : url;
    if (process.platform === 'darwin')      execFileSync('open', [target]);
    else if (process.platform === 'win32')  execFileSync('cmd', ['/c', 'start', '', target]);
    else                                    execFileSync('xdg-open', [target]);
  } catch {
    (fallback || console.log)(`Open in browser: ${url}`);
  }
}

module.exports = {
  SUBCOMMANDS,
  parseArgs,
  readContent,
  readCodewalkContent,
  openBrowser,
  needsLaunchFile,
  launchPageHtml,
  writeLaunchFile,
  MAX_ARG_URL_LENGTH,
};
