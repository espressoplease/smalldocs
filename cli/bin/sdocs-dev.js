#!/usr/bin/env node
/**
 * sdoc CLI - thin entrypoint.
 *
 * All logic lives in ../lib. This file builds the command router,
 * dispatches on parsed argv, and re-exports the public API for the
 * test suite. Adding a new verb is a one-liner registration in
 * `buildRouter()`; the existing handlers don't move.
 *
 * Usage:
 *   sdoc report.md              # open file in browser
 *   sdoc share report.md        # copy shareable link to clipboard
 *   sdoc new                    # blank document in write mode
 *   cat file.md | sdoc          # pipe markdown to browser
 *   sdoc                        # open studio with empty editor
 */

const SDocYaml    = require('../shared/sdocs-yaml.js');
const SDocSlugify = require('../shared/sdocs-slugify.js');

const constants   = require('../lib/constants');
const router      = require('../lib/router');
const url         = require('../lib/url');
const shortLink   = require('../lib/short-link');
const agentBlock  = require('../lib/agent-block');
const agentFiles  = require('../lib/agent-files');
const updateCheck = require('../lib/update-check');
const setup       = require('../lib/setup');
const styles      = require('../lib/styles');
const io          = require('../lib/io');
const helpText    = require('../lib/help-text');
const commands    = require('../lib/commands');
const cellsVerify = require('../lib/cells-verify');
const slidesVerify = require('../lib/slides-verify');
const cloudCommands = require('../lib/cloud-commands');

// ── Router ────────────────────────────────────────────────
// One place that knows the full set of verbs. New chunks register here.

function buildRouter() {
  const r = new router.CommandRouter({ defaultHelp: helpText.HELP });

  // Help-text verbs print and exit.
  r.register('help',     { handler: () => { console.log(helpText.HELP);          process.exit(0); } });
  r.register('version',  { handler: () => { console.log(constants.VERSION);      process.exit(0); } });
  r.register('schema',   { help: helpText.SCHEMA,        handler: () => { console.log(helpText.SCHEMA);        process.exit(0); } });
  r.register('charts',   { help: helpText.CHARTS_HELP,   handler: () => { console.log(helpText.CHARTS_HELP);   process.exit(0); } });
  r.register('diagrams', { help: helpText.DIAGRAMS_HELP, handler: () => { console.log(helpText.DIAGRAMS_HELP); process.exit(0); } });
  r.register('videos',   { help: helpText.VIDEOS_HELP,   handler: () => { console.log(helpText.VIDEOS_HELP);   process.exit(0); } });
  r.register('video',    { help: helpText.VIDEOS_HELP,   handler: () => { console.log(helpText.VIDEOS_HELP);   process.exit(0); } });
  r.register('apps',     { help: helpText.APPS_HELP,     handler: () => { console.log(helpText.APPS_HELP);     process.exit(0); } });
  r.register('app',      { help: helpText.APPS_HELP,     handler: () => { console.log(helpText.APPS_HELP);     process.exit(0); } });
  // `sdoc cells` prints the reference; `sdoc cells verify <file>` evaluates a
  // document's tabs headlessly and prints the computed values (the handler
  // calls process.exit with the 0/1/2 result code).
  r.register('cells',    { handlesHelp: true, handler: (opts) => {
    if (!opts.helpFlag && (opts.file || '').toLowerCase() === 'verify') return cellsVerify.cellsVerifyCommand(opts);
    console.log(helpText.CELLS_HELP); process.exit(0);
  } });
  r.register('code',     { help: helpText.CODE_HELP,     handler: () => { console.log(helpText.CODE_HELP);     process.exit(0); } });
  r.register('comments', { help: helpText.COMMENTS_HELP, handler: () => { console.log(helpText.COMMENTS_HELP); process.exit(0); } });

  // Setup / refresh / auto-update (Cloud-first unified skill).
  r.register('setup',       { help: setup.SETUP_HELP, handler: async (opts) => {
    await setup.runSetup({
      force: true, yes: !!opts.yesFlag, dryRun: !!opts.dryRunFlag,
      edition: 'cloud', accountId: opts.accountFlag,
    }); process.exit(0); } });
  r.register('refresh',     { handler: async () => { await setup.runRefresh(); process.exit(0); } });
  r.register('auto-update', { handler: (opts) => {
    setup.runAutoUpdateSubcommand((opts.file || '').toLowerCase());
    process.exit(0);
  } });
  r.register('upgrade',     { handler: () => { updateCheck.runUpgrade(); process.exit(0); } });

  // `sdoc color-analysis <file>` - WCAG contrast lint for custom palettes.
  r.register('color-analysis', { handler: (opts) => commands.colorAnalysisCommand(opts) });

  // `sdoc feedback [file.md|DOCUMENT_ID]` - Cloud live feedback handoff + form DSL reference.
  r.register('feedback', { handlesHelp: true, handler: async (opts) => {
    await cloudCommands.feedbackCommand(opts);
  } });

  // `sdoc slides` family - reference text + helper subcommands.
  r.register('slides',  { handlesHelp: true, handler: (opts) => {
    if (!opts.helpFlag && (opts.file || '').toLowerCase() === 'verify') return slidesVerify.slidesVerifyCommand(opts);
    commands.slidesCommand(opts); process.exit(0);
  } });
  // `sdoc present <file>` - save to Cloud and open fullscreen slides (or local with --local).
  r.register('present', { help: helpText.PRESENT_HELP, handler: async (opts) => {
    if (opts.localFlag) return commands.presentCommand(opts);
    const cloudFirst = setup.cloudFirstSettings();
    return cloudCommands.openCloudDocument(opts, {
      accountId: cloudFirst && cloudFirst.accountId,
      hashSuffix: '#present=0',
    });
  } });

  // `sdoc share <file>` - encrypted one-off snapshot link.
  r.register('share',    { handler: (opts) => commands.shareCommand(opts) });

  // `sdoc cloud ...` - Cloud library, search, edit, comments, feedback, wait, billing, sharing.
  r.register('cloud',    { handlesHelp: true, handler: async (opts) => { await cloudCommands.runCloudCommand(opts); } });

  // Tombstones for legacy v1 local-only commands removed in CLI 2.0.
  function removedVerb(name, replacement) {
    console.error(`sdoc: \`sdoc ${name}\` was removed in SmallDocs CLI 2.0 (Cloud-first). ${replacement}`);
    console.error('To keep using legacy v1 local commands, pin v1: npm i -g sdocs-dev@1');
    process.exit(2);
  }
  r.register('library',  { handler: () => removedVerb('library',  'Use `sdoc cloud ls`, `sdoc cloud search`, and `sdoc cloud tags` instead.') });
  r.register('bridge',   { handler: () => removedVerb('bridge',   'Use `sdoc <file.md>` to sync to Cloud, or `sdoc feedback <file.md>` for live review handoff.') });
  r.register('safe',     { handler: () => removedVerb('safe',     'Inspect the open-source repo directly at https://github.com/espressoplease/smalldocs.') });
  r.register('new',      { handler: () => removedVerb('new',      'Create a Markdown file and run `sdoc <file.md> +tag` to open it in Cloud.') });
  r.register('defaults', { handler: () => removedVerb('defaults', 'Put `styles:` in your document YAML front matter (`sdoc schema`).') });

  // Default file-open flow: always Cloud-first (quiet `--local` escape hatch for dev/testing).
  r.register(null,       { handler: async (opts) => {
    if (opts.localFlag) return commands.openCommand(opts);
    const cloudFirst = setup.cloudFirstSettings();
    return cloudCommands.openCloudDocument(opts, { accountId: cloudFirst && cloudFirst.accountId });
  } });

  return r;
}

// ── Main ───────────────────────────────────────────────────

if (require.main === module) {
  (async () => {
    const opts = io.parseArgs();
    const r = buildRouter();
    await r.dispatch(opts);
  })().catch(e => {
    console.error('sdoc:', e.message);
    process.exit(1);
  });
}

// ── Public API for tests ───────────────────────────────────
// `test/test-cli.js` and `test/test-agent-block.js` import these by name.
// Keep the surface intentional — if a test needs something else, add it
// to its source module's exports and re-export it here, don't reach into
// internal modules from the test directly.

module.exports = {
  // YAML + slugify (passed through from shared modules)
  parseFrontMatter:     SDocYaml.parseFrontMatter,
  serializeFrontMatter: SDocYaml.serializeFrontMatter,
  parseSimpleYaml:      SDocYaml.parseSimpleYaml,
  slugify:              SDocSlugify.slugify,

  // URL building / compression
  toBase64Url:                url.toBase64Url,
  fromBase64Url:              url.fromBase64Url,
  compressToBase64Url:        url.compressToBase64Url,
  decompressFromBase64Url:    url.decompressFromBase64Url,
  buildUrl:                   url.buildUrl,

  // Short links
  compressAndEncrypt: shortLink.compressAndEncrypt,
  uploadShortLink:    shortLink.uploadShortLink,
  buildShortUrl:      shortLink.buildShortUrl,
  normalizePlacementId: shortLink.normalizePlacementId,
  buildAttributionQuery: shortLink.buildAttributionQuery,
  assembleShortUrl: shortLink.assembleShortUrl,

  // Default styles
  mergeStyles:        styles.mergeStyles,
  applyDefaultStyles: styles.applyDefaultStyles,

  // CLI parsing
  parseArgs: io.parseArgs,

  // Agent skill (pure functions and constants)
  SKILL_VERSION:         agentBlock.SKILL_VERSION,
  SKILL_NAME:            agentBlock.SKILL_NAME,
  SKILL_DESCRIPTION:     agentBlock.SKILL_DESCRIPTION,
  CLOUD_SKILL_DESCRIPTION: agentBlock.CLOUD_SKILL_DESCRIPTION,
  SKILL_BODY:            agentBlock.SKILL_BODY,
  CLOUD_SKILL_BODY:      agentBlock.CLOUD_SKILL_BODY,
  formatSkill:           agentBlock.formatSkill,
  readSkillVersion:      agentBlock.readSkillVersion,
  readSkillEdition:      agentBlock.readSkillEdition,
  canonicalSkillFile:    agentBlock.canonicalSkillFile,
  canonicalSkillDir:     agentBlock.canonicalSkillDir,
  resolveSkillAgents:    agentBlock.resolveSkillAgents,
  legacyBlockTargets:    agentBlock.legacyBlockTargets,
  removeBlockContent:    agentBlock.removeBlockContent,
  // Legacy block detection (migration + tests). AGENT_BLOCK_VERSION/BODY are
  // back-compat aliases that now point at the skill version/body.
  AGENT_BLOCK_VERSION:   agentBlock.AGENT_BLOCK_VERSION,
  AGENT_BLOCK_BODY:      agentBlock.AGENT_BLOCK_BODY,
  formatAgentBlock:      agentBlock.formatAgentBlock,
  findBookendedBlock:    agentBlock.findBookendedBlock,
  findLegacyBlock:       agentBlock.findLegacyBlock,
  refreshContent:        agentBlock.refreshContent,
  compareVersions:       agentBlock.compareVersions,
  migrateSetupState:     agentBlock.migrateSetupState,
  implicitConsentState:  agentBlock.implicitConsentState,

  // Router (so contract tests can exercise it directly)
  buildRouter,
  CommandRouter: router.CommandRouter,
};
