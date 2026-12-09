module.exports = function (h) {
  const { assert, testAsync } = h;
  const { runCloudCommand } = require('../cli/lib/cloud-commands');
  const io = require('../cli/lib/io');
  return async function () {
    const setup = require('../cli/lib/agent-block');
    const readSetup = setup.readSetupState, writeSetup = setup.writeSetupState;
    let localState = { skillEdition: 'cloud', cloudAccountId: 'previous-library', autoInstallUpdates: false };
    setup.readSetupState = () => ({ ...localState });
    setup.writeSetupState = value => { localState = value; };
    try {
    const calls = [];
    const client = { origin: 'https://smalldocs.org', loadCredential: () => ({ credential_id: 'computer-a', user_id: 'user-a' }),
      authenticated: async (endpoint, options) => {
        calls.push({ endpoint, options });
        if (endpoint === '/api/cloud/v1/library-settings') return { libraries: [{ id: 'library-b', name: 'Engineering' }] };
        if (endpoint === '/api/cloud/v1/workspaces' && options && options.method === 'POST') {
          const body = JSON.parse(options.body);
          return { workspace: { workspaceId: 'library-new', projectId: 'project-new', kind: body.kind, name: body.name } };
        }
        if (endpoint === '/api/cloud/v1/cli/library-default') return { workspace_id: 'library-b' };
        if (endpoint.includes('/library-default')) return { workspace_id: JSON.parse(options.body).workspace_id };
        if (endpoint === '/api/cloud/v1/documents/document-a') return { document: { id: 'document-a', title: 'A document', current_revision_id: 'revision-a' }, permission: { can_manage: true } };
        if (endpoint.endsWith('/library')) return { document: { id: 'document-a', workspace_id: 'library-b' }, permission: { mode: 'custom' } };
        throw new Error('Unexpected endpoint: ' + endpoint);
      } };
    async function run(opts) {
      let out = ''; const write = process.stdout.write;
      process.stdout.write = function (chunk) { out += chunk; return true; };
      try { await runCloudCommand({ jsonFlag: true, ...opts }, { client }); return JSON.parse(out); }
      finally { process.stdout.write = write; }
    }
    await testAsync('library CLI lists accessible libraries without selecting a browser default', async () => {
      assert.strictEqual((await run({ file: 'libraries' })).libraries[0].id, 'library-b');
      assert.strictEqual(calls.at(-1).endpoint, '/api/cloud/v1/library-settings');
    });
    await testAsync('create-library creates a team library from positional or --name input and rejects empty names', async () => {
      const created = await run(io.parseArgs(['cloud', 'create-library', 'Product Design', '--json']));
      assert.strictEqual(created.ok, true);
      assert.strictEqual(created.command, 'cloud.create-library');
      assert.strictEqual(created.workspace_id, 'library-new');
      assert.deepStrictEqual(created.library, { id: 'library-new', name: 'Product Design', kind: 'team', role: 'owner' });
      assert.strictEqual(created.url, 'https://smalldocs.org/library?scope=cloud&workspace=library-new');
      assert.deepStrictEqual(JSON.parse(calls.at(-1).options.body), { kind: 'team', name: 'Product Design' });

      const unquoted = await run(io.parseArgs(['cloud', 'create-library', 'Q4', 'Roadmap', '--json']));
      assert.strictEqual(unquoted.library.name, 'Q4 Roadmap');

      const withFlag = await run(io.parseArgs(['cloud', 'create-library', '--name', 'Research Ops', '--json']));
      assert.strictEqual(withFlag.library.name, 'Research Ops');

      const beforeCount = calls.length;
      const missing = await run(io.parseArgs(['cloud', 'create-library', '--json']));
      assert.strictEqual(missing.ok, false);
      assert.strictEqual(missing.error, 'invalid_request');
      assert.strictEqual(calls.length, beforeCount);
    });
    await testAsync('library default reads and updates the authenticated computer only', async () => {
      assert.strictEqual((await run({ file: 'library-default' })).workspace_id, 'library-b');
      await run({ file: 'library-default', extra: 'library-b' });
      assert.strictEqual(calls.at(-1).endpoint, '/api/cloud/v1/cli/credentials/computer-a/library-default');
      assert.strictEqual(localState.cloudAccountId, 'library-b');
      assert.strictEqual(localState.autoInstallUpdates, false);
      await run({ file: 'library-default', extra: 'clear' });
      assert.strictEqual(JSON.parse(calls.at(-1).options.body).workspace_id, null);
      assert.strictEqual(localState.cloudAccountId, null);
    });
    await testAsync('move dry-run returns a Cloud URL and permission consequence without mutation', async () => {
      calls.length = 0;
      const result = await run({ file: 'move', extra: 'document-a', accountFlag: 'library-b', dryRunFlag: true });
      assert.strictEqual(result.url, 'https://smalldocs.org/docs?cloud-document=document-a');
      assert.strictEqual(result.access_after_move, 'only_you');
      assert.ok(calls.every(call => !call.options));
    });
    await testAsync('move submits the current revision and retains the canonical document URL', async () => {
      const result = await run({ file: 'move', extra: 'document-a', accountFlag: 'library-b' });
      assert.strictEqual(JSON.parse(calls.at(-1).options.body).expected_head_revision_id, 'revision-a');
      assert.strictEqual(result.url, 'https://smalldocs.org/docs?cloud-document=document-a');
      assert.strictEqual(result.workspace_id, 'library-b');
    });
    } finally { setup.readSetupState = readSetup; setup.writeSetupState = writeSetup; }
  };
};
