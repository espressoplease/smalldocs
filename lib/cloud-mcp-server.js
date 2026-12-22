'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const SDocYaml = require('../cli/shared/sdocs-yaml');
const textEdit = require('../cli/shared/sdocs-text-edit');
const cloudSearchQuery = require('../cli/shared/sdocs-search-query');
const cloudComments = require('./cloud-comments');
const cloudEditResponse = require('./cloud-edit-response');
const feedbackDiff = require('../cli/shared/sdocs-feedback-diff');

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const AUTHORING_DIR = path.join(__dirname, '..', 'public', 'authoring');

const AUTHORING_TOPICS = [
  'markdown', 'charts', 'diagrams', 'cells', 'slides', 'slide-shapes',
  'apps', 'forms', 'math', 'styles', 'code', 'video', 'walkthroughs',
];

const SERVER_INSTRUCTIONS = [
  'SmallDocs lets you create, search, read, and update rich Markdown documents in the user\'s SmallDocs Cloud libraries.',
  'Always link finished or referenced documents using the exact Cloud `url` returned by the tool.',
  'Use `list_libraries` to inspect existing libraries and `create_library` to create a new Team library when the user asks for a separate or shared library.',
  'Tag every new document with meaningful subject or project tags. Call `list_tags` first to reuse existing library tag names when relevant.',
  'Before writing rich blocks (charts, Mermaid diagrams, computed spreadsheets/cells, slide decks, interactive HTML/JS apps, forms, math, or custom styles), call `get_authoring_guide` for the matching topic so your syntax is exact.',
  'When updating an existing document with `edit_document` or `update_tags`, pass `base_revision_id` from `fetch` and a concise `reason` explaining why the change is needed.',
].join(' ');

function mergeTagsIntoMarkdown(markdown, tags) {
  const source = typeof markdown === 'string' ? markdown : '';
  if (!Array.isArray(tags) || tags.length === 0) return source;
  const cleaned = [];
  for (const raw of tags) {
    const tag = String(raw || '').trim().replace(/^#+/, '');
    if (tag && !cleaned.includes(tag)) cleaned.push(tag);
  }
  if (!cleaned.length) return source;
  const parsed = SDocYaml.parseFrontMatter(source);
  const meta = parsed.meta ? Object.assign({}, parsed.meta) : {};
  const existing = Array.isArray(meta.tags) ? meta.tags.map(String) : [];
  meta.tags = [...new Set([...existing, ...cleaned])];
  const header = SDocYaml.serializeFrontMatter(meta);
  const body = parsed.body != null ? parsed.body : source;
  return header + '\n' + body.replace(/^\n+/, '');
}

function slugFilename(title, markdown) {
  let base = typeof title === 'string' && title.trim() ? title.trim() : '';
  if (!base && typeof markdown === 'string') {
    const heading = /^#\s+(.+)$/m.exec(markdown);
    if (heading) base = heading[1].trim();
  }
  const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return (slug || 'document') + '.md';
}

function readAuthoringGuide(topic) {
  const normalized = String(topic || 'overview').trim().toLowerCase();
  if (normalized === 'overview') {
    return [
      '# SmallDocs Authoring Overview',
      '',
      'SmallDocs renders standard Markdown plus rich fenced blocks in the browser:',
      '- `charts`: interactive Chart.js charts (```chart blocks)',
      '- `diagrams`: Mermaid flowcharts, sequence, architecture, and ER diagrams (```mermaid blocks)',
      '- `cells`: live spreadsheets with CSV rows and Excel-style `=SUM(...)` formulas (```cells blocks)',
      '- `slides` & `slide-shapes`: presentation decks (```slide blocks)',
      '- `apps`: runnable interactive HTML/CSS/JS widgets and calculators (```sdoc-app blocks)',
      '- `forms`: structured forms that save responses back into the document (```form blocks)',
      '- `math`: KaTeX inline `$...$` and display `$$...$$` equations',
      '- `styles`: YAML front matter styling (fonts, colors, spacing)',
      '- `code`, `video`, `walkthroughs`: syntax-highlighted code, embedded video, and guided walkthroughs',
      '',
      'Call `get_authoring_guide` with any of these topic names before writing a rich block:',
      AUTHORING_TOPICS.join(', '),
    ].join('\n');
  }
  if (!AUTHORING_TOPICS.includes(normalized)) {
    throw Object.assign(new Error('Unknown authoring topic. Available topics: overview, ' + AUTHORING_TOPICS.join(', ')), { code: 'invalid_request' });
  }
  return fs.readFileSync(path.join(AUTHORING_DIR, normalized + '.md'), 'utf8');
}

function buildToolDefinitions() {
  return [
    {
      name: 'list_libraries',
      description: 'List the user\'s SmallDocs Cloud libraries (Personal and Team), their IDs, roles, and write availability.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'create_library',
      description: 'Create a new Team library in SmallDocs Cloud and return its library ID and URL. Use this when the user asks for a new library or needs a shared library for a team or project. Creating another library keeps the user\'s existing billing account and trial deadline.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Name of the new Team library (e.g. "Engineering" or "Q3 Launch").' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
      name: 'list_tags',
      description: 'List existing tags and document counts in the user\'s SmallDocs libraries so new documents reuse existing tag vocabulary.',
      inputSchema: {
        type: 'object',
        properties: {
          library_id: { type: 'string', description: 'Optional library UUID to scope tags to one library.' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'get_authoring_guide',
      description: 'Read the SmallDocs Markdown authoring reference for rich blocks (charts, diagrams, cells/spreadsheets, slides, slide-shapes, apps, forms, math, styles, code, video, walkthroughs) before authoring them.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: {
            type: 'string',
            enum: ['overview', ...AUTHORING_TOPICS],
            description: 'Authoring topic to read. Use "overview" for a summary of available features.',
          },
        },
        required: ['topic'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'create_document',
      description: 'Create a new SmallDocs Cloud document and return its clickable Cloud URL. Always supply meaningful tags (check list_tags first) and always share the returned url with the user.',
      inputSchema: {
        type: 'object',
        properties: {
          markdown: { type: 'string', description: 'Full Markdown content of the SmallDoc (may include YAML front matter, Mermaid diagrams, charts, cells spreadsheets, slides, or sdoc-app components).' },
          title: { type: 'string', description: 'Optional human-readable document title used to derive a clean filename if filename is omitted.' },
          filename: { type: 'string', description: 'Optional filename ending in .md (e.g. mortgage-breakdown.md).' },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Subject, project, or purpose tags to organize this document in the user\'s library.',
          },
          library_id: { type: 'string', description: 'Optional destination library UUID from list_libraries. Defaults to the user\'s single library or Personal library.' },
        },
        required: ['markdown'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
      name: 'search',
      description: 'Search the user\'s SmallDocs Cloud documents by keywords, phrases, tags, or library. Returns matching document IDs, titles, URLs, tags, and text snippets.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query (words, "quoted phrase", OR, prefix*, or title:term).' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags that matching documents must include.' },
          library_id: { type: 'string', description: 'Optional library UUID to narrow search scope.' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum results to return (default 15).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'list_documents',
      description: 'List recent SmallDocs Cloud documents across the user\'s accessible libraries, optionally filtered by library or tag.',
      inputSchema: {
        type: 'object',
        properties: {
          library_id: { type: 'string', description: 'Optional library UUID to filter by.' },
          tag: { type: 'string', description: 'Optional tag to filter by.' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum documents to return (default 20).' },
          cursor: { type: 'string', description: 'Optional pagination cursor from a previous call.' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'fetch',
      description: 'Read a SmallDocs Cloud document by ID. Returns its Markdown content (or outline/section/line range), revision ID, tags, and Cloud URL.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Cloud document UUID.' },
          outline: { type: 'boolean', description: 'If true, return only the heading outline and line ranges instead of full Markdown.' },
          section: { type: 'string', description: 'Optional heading title to read only that section.' },
          lines: { type: 'string', description: 'Optional line range in "start:end" format (e.g. "1:60").' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'edit_document',
      description: 'Update an existing SmallDocs Cloud document using targeted exact text replacements or full Markdown replacement. Requires base_revision_id from fetch and a concise reason.',
      inputSchema: {
        type: 'object',
        properties: {
          document_id: { type: 'string', description: 'Cloud document UUID.' },
          base_revision_id: { type: 'string', description: 'Revision ID read from fetch so concurrent edits can merge safely.' },
          reason: { type: 'string', description: 'Concise explanation of why this update is being made.' },
          edits: {
            type: 'array',
            description: 'Targeted exact text replacements (preferred for small edits). Provide either edits or markdown.',
            items: {
              type: 'object',
              properties: {
                old_text: { type: 'string', description: 'Exact existing text to replace.' },
                new_text: { type: 'string', description: 'Replacement text.' },
                section: { type: 'string', description: 'Optional heading name to disambiguate repeated text.' },
              },
              required: ['old_text', 'new_text'],
              additionalProperties: false,
            },
          },
          markdown: { type: 'string', description: 'Full replacement Markdown. Provide either markdown or edits.' },
        },
        required: ['document_id', 'base_revision_id', 'reason'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
      name: 'update_tags',
      description: 'Replace the complete tag set on an existing SmallDocs Cloud document. Include existing tags you want to keep.',
      inputSchema: {
        type: 'object',
        properties: {
          document_id: { type: 'string', description: 'Cloud document UUID.' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Complete list of tags to save on the document.' },
          base_revision_id: { type: 'string', description: 'Current revision ID from fetch.' },
          reason: { type: 'string', description: 'Concise explanation for the tag change.' },
        },
        required: ['document_id', 'tags', 'base_revision_id', 'reason'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
      name: 'list_comments',
      description: 'List reviewer comments and replies on a SmallDocs Cloud document.',
      inputSchema: {
        type: 'object',
        properties: {
          document_id: { type: 'string', description: 'Cloud document UUID.' },
          status: { type: 'string', enum: ['open', 'resolved', 'all'], description: 'Comment status filter (default "open").' },
        },
        required: ['document_id'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: 'get_feedback',
      description: 'Read form answers, form submissions, and reviewer comments on a SmallDocs Cloud document. Pass since_revision_id to get only changes since an earlier revision.',
      inputSchema: {
        type: 'object',
        properties: {
          document_id: { type: 'string', description: 'Cloud document UUID.' },
          since_revision_id: { type: 'string', description: 'Optional earlier revision ID to diff against.' },
        },
        required: ['document_id'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
  ];
}

const WRITE_TOOLS = new Set(['create_library', 'create_document', 'edit_document', 'update_tags']);

function jsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: err };
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function toolSuccess(payload) {
  return {
    content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }],
    ...(payload && typeof payload === 'object' ? { structuredContent: payload } : {}),
  };
}

function toolFailure(error) {
  const code = (error && error.code) || 'tool_error';
  const message = (error && error.message) || 'The operation could not be completed.';
  const payload = { ok: false, error: code, message };
  if (error && error.details) payload.details = error.details;
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  };
}

class CloudMcpServer {
  constructor(deps) {
    this.origin = String(deps.origin || '').replace(/\/+$/, '');
    this.version = deps.version || '1.0.0';
    this.cloudAuth = deps.cloudAuth;
    this.cloudStore = deps.cloudStore;
    this.cloudBilling = deps.cloudBilling;
    this.cloudReferrals = deps.cloudReferrals;
    this.cloudCursor = deps.cloudCursor;
    this.cloudAccountContext = deps.cloudAccountContext;
    this.createCloudTeamLibrary = deps.createCloudTeamLibrary;
    this.requireCloudEntitlement = deps.requireCloudEntitlement;
    this.cloudRequireDocumentRead = deps.cloudRequireDocumentRead;
    this.cloudMarkdownBytes = deps.cloudMarkdownBytes;
    this.scheduleRevisionPrune = deps.scheduleRevisionPrune;
    this.cloudDocumentMaxBytes = deps.cloudDocumentMaxBytes;
    this.tools = buildToolDefinitions();
  }

  _docUrl(documentId) {
    return this.origin + '/docs?cloud-document=' + encodeURIComponent(documentId);
  }

  async _selectDestinationLibrary(userId, requestedLibraryId) {
    if (requestedLibraryId) {
      const ctx = await this.cloudAccountContext(userId, requestedLibraryId);
      return { selected: ctx.selected, otherLibraries: ctx.accounts.filter((a) => a.id !== ctx.selected.workspace.id) };
    }
    const workspaces = await this.cloudStore.listWorkspaces(userId);
    if (!workspaces.length) {
      throw Object.assign(new Error('No SmallDocs Cloud library is set up for this account yet. Open ' + this.origin + '/cloud/start to finish setup.'), { code: 'account_required' });
    }
    const preferred = workspaces.length === 1
      ? workspaces[0]
      : (workspaces.find((w) => w.kind === 'personal') || workspaces[0]);
    const ctx = await this.cloudAccountContext(userId, preferred.id);
    return {
      selected: ctx.selected,
      otherLibraries: ctx.accounts.filter((a) => a.id !== ctx.selected.workspace.id),
    };
  }

  async _callTool(name, args, principal, clientIp) {
    const user = principal.user;
    const credentialId = principal.credential && principal.credential.id;
    const scopes = principal.scopes || new Set();
    if (WRITE_TOOLS.has(name) && !scopes.has('smalldocs:write')) {
      throw Object.assign(new Error('This connection does not have smalldocs:write permission.'), { code: 'insufficient_scope' });
    }
    if (!WRITE_TOOLS.has(name) && !scopes.has('smalldocs:read') && !scopes.has('smalldocs:write')) {
      throw Object.assign(new Error('This connection does not have smalldocs:read permission.'), { code: 'insufficient_scope' });
    }

    args = args && typeof args === 'object' ? args : {};

    if (name === 'get_authoring_guide') {
      return toolSuccess(readAuthoringGuide(args.topic));
    }

    if (name === 'list_libraries') {
      const workspaces = await this.cloudStore.listWorkspaces(user.id);
      const libraries = [];
      for (const ws of workspaces) {
        let canRead = true;
        let canWrite = true;
        try { this.requireCloudEntitlement(user.id, ws.id, 'read'); } catch (_) { canRead = false; }
        try { this.requireCloudEntitlement(user.id, ws.id, 'store_revision'); } catch (_) { canWrite = false; }
        libraries.push({ id: ws.id, name: ws.name, kind: ws.kind, role: ws.role, can_read: canRead, can_write: canWrite });
      }
      return toolSuccess({ ok: true, libraries });
    }

    if (name === 'create_library') {
      const libraryName = typeof args.name === 'string' ? args.name.trim() : '';
      if (!libraryName) {
        throw Object.assign(new Error('name must be a non-empty string.'), { code: 'invalid_request' });
      }
      if (libraryName.length > 512) {
        throw Object.assign(new Error('name must be 512 characters or fewer.'), { code: 'invalid_request' });
      }
      if (!this.createCloudTeamLibrary) {
        throw Object.assign(new Error('Library creation is unavailable on this server.'), { code: 'resource_unavailable' });
      }
      const workspace = await this.createCloudTeamLibrary({ user, name: libraryName, clientIp });
      let canRead = true;
      let canWrite = true;
      try { this.requireCloudEntitlement(user.id, workspace.workspaceId, 'read'); } catch (_) { canRead = false; }
      try { this.requireCloudEntitlement(user.id, workspace.workspaceId, 'store_revision'); } catch (_) { canWrite = false; }
      return toolSuccess({
        ok: true,
        library: {
          id: workspace.workspaceId,
          name: libraryName,
          kind: 'team',
          role: 'owner',
          can_read: canRead,
          can_write: canWrite,
        },
        url: this.origin + '/library?scope=cloud&workspace=' + encodeURIComponent(workspace.workspaceId),
      });
    }

    if (name === 'list_tags') {
      if (args.library_id) {
        const ctx = await this.cloudAccountContext(user.id, args.library_id);
        const tags = await this.cloudStore.listTags({
          userId: user.id,
          workspaceId: ctx.selected.workspace.id,
          beforeReturn: () => this.requireCloudEntitlement(user.id, ctx.selected.workspace.id, 'read'),
        });
        return toolSuccess({ ok: true, library_id: ctx.selected.workspace.id, tags });
      }
      const workspaces = await this.cloudStore.listWorkspaces(user.id);
      const workspaceIds = [];
      for (const ws of workspaces) {
        try { this.requireCloudEntitlement(user.id, ws.id, 'read'); workspaceIds.push(ws.id); } catch (_) {}
      }
      const tags = await this.cloudStore.listTags({
        userId: user.id,
        workspaceIds,
        beforeReturn: () => { for (const id of workspaceIds) this.requireCloudEntitlement(user.id, id, 'read'); },
      });
      return toolSuccess({ ok: true, tags });
    }

    if (name === 'create_document') {
      if (typeof args.markdown !== 'string' || !args.markdown.trim()) {
        throw Object.assign(new Error('markdown must be a non-empty string.'), { code: 'invalid_request' });
      }
      const markdown = mergeTagsIntoMarkdown(args.markdown, args.tags);
      const filename = typeof args.filename === 'string' && args.filename.trim()
        ? args.filename.trim() : slugFilename(args.title, markdown);
      const { selected, otherLibraries } = await this._selectDestinationLibrary(user.id, args.library_id || null);
      if (!selected.defaultProject) {
        throw Object.assign(new Error('Selected library has no default project.'), { code: 'resource_unavailable' });
      }
      const entitlements = this.requireCloudEntitlement(user.id, selected.workspace.id, 'store_revision', {
        fileBytes: this.cloudMarkdownBytes(markdown),
      });
      const document = await this.cloudStore.createDocument({
        userId: user.id,
        projectId: selected.defaultProject.id,
        filename,
        markdown,
        idempotencyKey: crypto.randomUUID(),
        credentialId,
        beforeCommit: () => this.requireCloudEntitlement(user.id, selected.workspace.id, 'store_revision', {
          fileBytes: this.cloudMarkdownBytes(markdown),
        }),
      });
      if (this.cloudReferrals) this.cloudReferrals.recordActivity(user.id);
      this.scheduleRevisionPrune(document, entitlements);
      return toolSuccess({
        ok: true,
        document_id: document.id,
        revision_id: document.current_revision_id,
        title: document.title,
        filename: document.filename,
        tags: document.tags || [],
        library: { id: selected.workspace.id, name: selected.workspace.name, kind: selected.workspace.kind },
        other_libraries: otherLibraries.map((lib) => ({ id: lib.id, name: lib.name, kind: lib.kind })),
        url: this._docUrl(document.id),
      });
    }

    if (name === 'list_documents') {
      const workspaceId = args.library_id || undefined;
      const limit = Math.min(Math.max(parseInt(args.limit, 10) || 20, 1), 50);
      const workspaces = await this.cloudStore.listWorkspaces(user.id);
      const libraryNames = new Map(workspaces.map((w) => [w.id, w.name]));
      const cursorScope = JSON.stringify({ endpoint: 'mcp-documents', user_id: user.id, workspace_id: workspaceId || null, tag: args.tag || null });
      const after = args.cursor ? this.cloudCursor.decode(args.cursor, cursorScope) : null;
      let documents = await this.cloudStore.listDocuments({ userId: user.id, workspaceId });
      if (args.tag) {
        const wanted = String(args.tag).trim().toLowerCase();
        documents = documents.filter((doc) => Array.isArray(doc.tags) && doc.tags.some((t) => String(t).toLowerCase() === wanted));
      }
      documents = documents.filter((doc) => {
        try {
          this.cloudRequireDocumentRead(user.id, doc, { workspaceId });
          return true;
        } catch (_) { return false; }
      });
      const page = this.cloudStore.pageDocuments(documents, { limit, after });
      return toolSuccess({
        ok: true,
        documents: page.documents.map((doc) => ({
          id: doc.id,
          title: doc.title,
          filename: doc.filename,
          tags: doc.tags || [],
          library: { id: doc.workspace_id, name: libraryNames.get(doc.workspace_id) || null },
          updated_at: doc.updated_at,
          url: this._docUrl(doc.id),
        })),
        next_cursor: page.nextPosition ? this.cloudCursor.encode(cursorScope, page.nextPosition) : null,
      });
    }

    if (name === 'search') {
      const limit = Math.min(Math.max(parseInt(args.limit, 10) || 15, 1), 50);
      const requestBody = {
        query: typeof args.query === 'string' ? args.query : '',
        limit,
        ...(args.library_id ? { workspace_id: args.library_id } : {}),
        ...(Array.isArray(args.tags) && args.tags.length ? { tags: args.tags } : {}),
      };
      const search = cloudSearchQuery.normalizeSearchRequest(requestBody, { userId: user.id });
      const visibleWorkspaces = await this.cloudStore.listWorkspaces(user.id);
      let workspaceIds;
      if (search.workspaceId) {
        if (!visibleWorkspaces.some((w) => w.id === search.workspaceId)) {
          throw Object.assign(new Error('Library was not found.'), { code: 'resource_unavailable' });
        }
        workspaceIds = [search.workspaceId];
      } else {
        workspaceIds = visibleWorkspaces.map((w) => w.id);
      }
      const sourceRate = this.cloudAuth.consumeRateLimit({
        action: 'cloud_search_source',
        key: clientIp || user.id,
        limit: Number(process.env.CLOUD_SEARCH_SOURCE_LIMIT) || 60,
        windowMs: Number(process.env.CLOUD_SEARCH_SOURCE_WINDOW_MS) || 60000,
      });
      if (!sourceRate.allowed) {
        throw Object.assign(new Error('Search rate limit reached. Try again shortly.'), { code: 'rate_limited' });
      }
      const searchable = [];
      let entitlementFailure = null;
      for (const wsId of workspaceIds) {
        try {
          const entitlements = this.requireCloudEntitlement(user.id, wsId, 'search');
          const limits = entitlements && entitlements.limits && entitlements.limits.search;
          if (limits && limits.maxRequests && limits.windowMs) {
            const budget = this.cloudAuth.consumeRateLimit({
              action: 'cloud_search_workspace',
              key: user.id + ':' + wsId,
              limit: limits.maxRequests,
              windowMs: limits.windowMs,
            });
            if (!budget.allowed) throw Object.assign(new Error('Search allowance reached.'), { code: 'search_limit_reached' });
          }
          searchable.push(wsId);
        } catch (err) { entitlementFailure = entitlementFailure || err; }
      }
      if (entitlementFailure) throw entitlementFailure;
      searchable.sort();
      const beforeReturn = () => {
        for (const wsId of searchable) this.requireCloudEntitlement(user.id, wsId, 'read');
      };
      const page = searchable.length
        ? await this.cloudStore.searchPage({ ...search, userId: user.id, workspaceIds: searchable, after: null, beforeReturn })
        : { documents: [], total_count: 0, has_more: false };
      const libraries = new Map(visibleWorkspaces.map((w) => [w.id, w.name]));
      const results = page.documents.map((doc) => ({
        id: doc.id,
        title: doc.title,
        url: this._docUrl(doc.id),
        tags: doc.tags || [],
        library: { id: doc.workspace_id, name: libraries.get(doc.workspace_id) || null },
        updated_at: doc.updated_at,
        matches: doc.matches || [],
      }));
      return toolSuccess({ ok: true, total_count: page.total_count, has_more: Boolean(page.nextPosition), results });
    }

    if (name === 'fetch') {
      const documentId = String(args.id || '').trim();
      if (!documentId) throw Object.assign(new Error('id is required.'), { code: 'invalid_request' });
      const context = this.cloudStore.getDocumentContext({ userId: user.id, documentId });
      this.requireCloudEntitlement(user.id, context.workspaceId, 'read');
      const document = await this.cloudStore.getDocument({ userId: user.id, documentId });
      this.cloudRequireDocumentRead(user.id, document, { source: context });
      const selector = {};
      if (args.outline === true) selector.outline = true;
      if (typeof args.section === 'string' && args.section.trim()) selector.section = args.section;
      if (typeof args.lines === 'string' && args.lines.trim()) selector.lines = args.lines;
      const selected = textEdit.select(document.markdown, selector);
      const head = this.cloudStore.getDocumentHead({ userId: user.id, documentId });
      const permission = this.cloudStore.getDocumentPermission({ userId: user.id, documentId });
      return toolSuccess({
        ok: true,
        id: document.id,
        title: document.title,
        filename: document.filename,
        tags: document.tags || [],
        url: this._docUrl(document.id),
        revision_id: document.current_revision_id,
        current_revision_id: head.current_revision_id,
        permission: { can_edit: Boolean(permission && permission.can_edit), can_manage: Boolean(permission && permission.can_manage) },
        ...(selector.outline ? { outline: selected.outline } : { markdown: selected.markdown }),
        selection: { start_line: selected.start_line, end_line: selected.end_line, total_lines: selected.total_lines },
      });
    }

    if (name === 'edit_document') {
      const documentId = String(args.document_id || '').trim();
      const baseRevisionId = String(args.base_revision_id || '').trim();
      const reason = String(args.reason || '').trim();
      if (!documentId || !baseRevisionId || !reason) {
        throw Object.assign(new Error('document_id, base_revision_id, and reason are required.'), { code: 'invalid_request' });
      }
      const hasEdits = Array.isArray(args.edits) && args.edits.length > 0;
      const hasMarkdown = typeof args.markdown === 'string';
      if (hasEdits === hasMarkdown) {
        throw Object.assign(new Error('Provide either edits or markdown (not both).'), { code: 'invalid_request' });
      }
      const context = this.cloudStore.getDocumentContext({ userId: user.id, documentId, requiredRole: 'editor' });
      const entitlements = this.requireCloudEntitlement(user.id, context.workspaceId, 'store_revision');
      const input = {
        userId: user.id,
        documentId,
        targetRevisionId: baseRevisionId,
        idempotencyKey: crypto.randomUUID(),
        credentialId,
        editReason: reason,
        maxMarkdownBytes: this.cloudDocumentMaxBytes,
        beforeCommit: (detail) => this.requireCloudEntitlement(user.id, context.workspaceId, 'store_revision', {
          fileBytes: detail.markdownBytes,
        }),
      };
      if (hasEdits) {
        input.editRequest = {
          edits: args.edits.map((item) => ({
            old_text: item.old_text,
            new_text: item.new_text,
            ...(item.section ? { section: item.section } : {}),
          })),
        };
      } else {
        input.targetMarkdown = args.markdown;
      }
      const saved = await this.cloudStore.saveTargetRevision(input);
      if (this.cloudReferrals) this.cloudReferrals.recordActivity(user.id);
      this.scheduleRevisionPrune(saved, entitlements);
      const receipt = hasEdits
        ? cloudEditResponse.editReceipt(saved, this.origin)
        : {
          id: saved.id,
          title: saved.title,
          filename: saved.filename,
          tags: saved.tags || [],
          current_revision_id: saved.current_revision_id,
          revision_number: saved.revision_number,
          url: this._docUrl(saved.id),
          combined: Boolean(saved.combined),
          overlapping_edits_preserved: Boolean(saved.overlapping_edits_preserved),
        };
      return toolSuccess({ ok: true, document: receipt, url: this._docUrl(saved.id) });
    }

    if (name === 'update_tags') {
      const documentId = String(args.document_id || '').trim();
      const baseRevisionId = String(args.base_revision_id || '').trim();
      const reason = String(args.reason || '').trim();
      if (!documentId || !baseRevisionId || !reason || !Array.isArray(args.tags)) {
        throw Object.assign(new Error('document_id, tags, base_revision_id, and reason are required.'), { code: 'invalid_request' });
      }
      const context = this.cloudStore.getDocumentContext({ userId: user.id, documentId, requiredRole: 'editor' });
      const entitlements = this.requireCloudEntitlement(user.id, context.workspaceId, 'store_revision');
      const saved = await this.cloudStore.updateDocumentTags({
        userId: user.id,
        documentId,
        tags: args.tags,
        targetRevisionId: baseRevisionId,
        idempotencyKey: crypto.randomUUID(),
        credentialId,
        editReason: reason,
        maxMarkdownBytes: this.cloudDocumentMaxBytes,
        beforeCommit: (detail) => this.requireCloudEntitlement(user.id, context.workspaceId, 'store_revision', detail && {
          fileBytes: detail.markdownBytes,
        }),
      });
      if (this.cloudReferrals) this.cloudReferrals.recordActivity(user.id);
      this.scheduleRevisionPrune(saved, entitlements);
      return toolSuccess({
        ok: true,
        document_id: saved.id,
        revision_id: saved.current_revision_id,
        tags: saved.tags || [],
        url: this._docUrl(saved.id),
      });
    }

    if (name === 'list_comments') {
      const documentId = String(args.document_id || '').trim();
      const status = args.status || 'open';
      if (!documentId || !['open', 'resolved', 'all'].includes(status)) {
        throw Object.assign(new Error('Provide document_id and status (open, resolved, or all).'), { code: 'invalid_request' });
      }
      const context = this.cloudStore.getDocumentContext({ userId: user.id, documentId });
      this.requireCloudEntitlement(user.id, context.workspaceId, 'read');
      const head = this.cloudStore.getDocumentHead({ userId: user.id, documentId });
      const document = await this.cloudStore.getDocument({ userId: user.id, documentId, revisionId: head.current_revision_id });
      this.cloudRequireDocumentRead(user.id, document, { source: context, revisionId: head.current_revision_id });
      const state = cloudComments.snapshot(document.markdown);
      const matches = state.comments.filter((note) =>
        status === 'all' || (note.resolved === true || note.resolved === 'true' ? 'resolved' : 'open') === status);
      const projected = cloudComments.project(document, this.origin, { context: 'snippet', comments: matches.slice(0, 50) });
      return toolSuccess({ ok: true, ...projected });
    }

    if (name === 'get_feedback') {
      const documentId = String(args.document_id || '').trim();
      const sinceRevisionId = args.since_revision_id ? String(args.since_revision_id).trim() : null;
      if (!documentId) {
        throw Object.assign(new Error('document_id is required.'), { code: 'invalid_request' });
      }
      const context = this.cloudStore.getDocumentContext({ userId: user.id, documentId });
      this.requireCloudEntitlement(user.id, context.workspaceId, 'read');
      const head = this.cloudStore.getDocumentHead({ userId: user.id, documentId });
      const current = await this.cloudStore.getDocument({ userId: user.id, documentId, revisionId: head.current_revision_id });
      this.cloudRequireDocumentRead(user.id, current, { source: context, revisionId: head.current_revision_id });
      let baseMarkdown = null;
      if (sinceRevisionId) {
        if (sinceRevisionId === head.current_revision_id) {
          baseMarkdown = current.markdown;
        } else {
          const baseDoc = await this.cloudStore.getDocument({ userId: user.id, documentId, revisionId: sinceRevisionId });
          this.cloudRequireDocumentRead(user.id, baseDoc, { source: context, revisionId: sinceRevisionId });
          baseMarkdown = baseDoc.markdown;
        }
      }
      const diff = feedbackDiff.diffFeedback(baseMarkdown, current.markdown);
      return toolSuccess({
        ok: true,
        document_id: documentId,
        url: this._docUrl(documentId),
        revision_id: head.current_revision_id,
        since_revision_id: sinceRevisionId,
        ...diff,
      });
    }

    throw Object.assign(new Error('Unknown tool: ' + name), { code: 'method_not_found' });
  }

  async _handleOneMessage(message, principal, clientIp) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return jsonRpcError(message && message.id, -32600, 'Invalid JSON-RPC request.');
    }
    const isNotification = message.id === undefined;
    const { id, method, params } = message;

    if (method === 'notifications/initialized' || method === 'notifications/cancelled' || method === 'notifications/roots/list_changed') {
      return null;
    }

    if (method === 'initialize') {
      const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
      return jsonRpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo: { name: 'smalldocs', title: 'SmallDocs Cloud', version: this.version },
        instructions: SERVER_INSTRUCTIONS,
      });
    }

    if (method === 'ping') {
      return jsonRpcResult(id, {});
    }

    if (method === 'tools/list') {
      return jsonRpcResult(id, { tools: this.tools });
    }

    if (method === 'tools/call') {
      const toolName = params && typeof params.name === 'string' ? params.name : '';
      if (!toolName || !this.tools.some((t) => t.name === toolName)) {
        return jsonRpcError(id, -32602, 'Unknown tool: ' + toolName);
      }
      try {
        const result = await this._callTool(toolName, params.arguments, principal, clientIp);
        return jsonRpcResult(id, result);
      } catch (err) {
        return jsonRpcResult(id, toolFailure(err));
      }
    }

    if (method === 'prompts/list') {
      return jsonRpcResult(id, { prompts: [] });
    }

    if (method === 'resources/list') {
      return jsonRpcResult(id, {
        resources: ['overview', ...AUTHORING_TOPICS].map((topic) => ({
          uri: 'smalldocs://authoring/' + topic,
          name: 'SmallDocs authoring: ' + topic,
          mimeType: 'text/markdown',
          description: topic === 'overview'
            ? 'Summary of SmallDocs rich Markdown capabilities.'
            : 'Authoring reference for SmallDocs ' + topic + ' blocks.',
        })),
      });
    }

    if (method === 'resources/read') {
      const uri = params && typeof params.uri === 'string' ? params.uri : '';
      const match = /^smalldocs:\/\/authoring\/([a-z-]+)$/.exec(uri);
      if (!match) return jsonRpcError(id, -32602, 'Unknown resource URI.');
      try {
        const text = readAuthoringGuide(match[1]);
        return jsonRpcResult(id, { contents: [{ uri, mimeType: 'text/markdown', text }] });
      } catch (err) {
        return jsonRpcError(id, -32602, err.message);
      }
    }

    if (isNotification) return null;
    return jsonRpcError(id, -32601, 'Method not found: ' + method);
  }

  async handleRpcPayload(payload, principal, clientIp) {
    if (Array.isArray(payload)) {
      if (!payload.length) return { status: 400, body: jsonRpcError(null, -32600, 'Empty JSON-RPC batch.') };
      const responses = [];
      for (const msg of payload) {
        const reply = await this._handleOneMessage(msg, principal, clientIp);
        if (reply !== null) responses.push(reply);
      }
      if (!responses.length) return { status: 202, body: null };
      return { status: 200, body: responses };
    }
    const reply = await this._handleOneMessage(payload, principal, clientIp);
    if (reply === null) return { status: 202, body: null };
    return { status: 200, body: reply };
  }
}

module.exports = { CloudMcpServer, AUTHORING_TOPICS, mergeTagsIntoMarkdown };
