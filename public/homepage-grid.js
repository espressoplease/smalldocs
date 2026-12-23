(function () {
  'use strict';

  // Handle legacy deep-link query params (?view=..., ?ref=..., ?install=google) and hashes
  const params = new URLSearchParams(location.search);
  const viewParam = params.get('view');
  const tryDetails = document.getElementById('try');

  function scrollToId(id) {
    const target = document.getElementById(id);
    if (!target) return;
    target.scrollIntoView({
      block: 'start',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }

  const samplesToggle = document.getElementById('all-samples-toggle');
  if (samplesToggle) {
    samplesToggle.addEventListener('click', event => {
      event.preventDefault();
      if (location.hash !== '#learn') history.pushState(null, '', '#learn');
      scrollToId('learn');
    });
  }

  if (viewParam === 'learn-samples' || location.hash === '#learn') {
    scrollToId('learn');
  } else if (viewParam === 'learn-try' || location.hash === '#try') {
    if (tryDetails) tryDetails.open = true;
    scrollToId('try');
  } else if (viewParam === 'learn-video') {
    scrollToId('homepage-video');
  } else if (viewParam === 'learn-praise') {
    scrollToId('praise');
  } else if (viewParam === 'sales' || location.hash === '#teams') {
    scrollToId('talk-to-sales');
  } else if (viewParam === 'install' || params.get('install') === 'google') {
    scrollToId('start');
  }

  // Smooth scroll for Talk to Sales links
  document.querySelectorAll('.homepage-sales-link a[href="#talk-to-sales"]').forEach(link => {
    link.addEventListener('click', event => {
      event.preventDefault();
      if (location.hash !== '#talk-to-sales') history.pushState(null, '', '#talk-to-sales');
      scrollToId('talk-to-sales');
    });
  });

  // Referral code forwarding & signup handlers
  const referralCode = params.get('ref');
  if (referralCode && /^[A-Za-z0-9_-]{24}$/.test(referralCode)) {
    document.querySelectorAll('.homepage-google').forEach(link => {
      const target = new URL(link.href);
      target.searchParams.set('ref', referralCode);
      link.href = target.href;
    });
  }

  document.querySelectorAll('.homepage-google').forEach(link => link.addEventListener('click', event => {
    if (document.body.dataset.googleEnabled === 'true') return;
    event.preventDefault();
    const status = link.parentElement && link.parentElement.querySelector('.start-status');
    if (status) status.textContent = 'Google sign-in is unavailable right now. Use email to continue.';
  }));

  document.querySelectorAll('[data-install-form]').forEach(form => form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const button = form.querySelector('button');
    const status = form.parentElement.querySelector('.start-status');
    const email = form.elements.email.value.trim();
    button.disabled = true;
    status.textContent = 'Sending code...';
    try {
      const response = await fetch('/api/cloud/auth/email/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, return_to: '/cloud/profile', referral_code: referralCode }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error();
      location.assign('/cloud/sign-in?return=%2Fcloud%2Fprofile&email=' + encodeURIComponent(email) + '&challenge=' + encodeURIComponent(data.challenge_id)
        + (referralCode ? '&ref=' + encodeURIComponent(referralCode) : ''));
    } catch (_) {
      status.textContent = document.body.dataset.googleEnabled === 'true'
        ? 'The code could not be sent. Try again, or continue with Google.'
        : 'The code could not be sent. Try again.';
      button.disabled = false;
    }
  }));

  // Hydrate Install Directly, Install MCP, and Try Without Installing blocks
  document.querySelectorAll('[data-home-install]').forEach(card => {
    card.outerHTML = window.SDocCliSetup.cloudInstallMarkup({
      origin: location.origin,
      windows: window.SDocCliSetup.isWindows(),
      referralCode: document.body.dataset.referralCode,
    });
  });
  document.querySelectorAll('[data-home-install]').forEach(window.SDocCliSetup.bindInstallCopy);

  document.querySelectorAll('[data-home-mcp]').forEach(card => {
    card.outerHTML = window.SDocCliSetup.cloudMcpMarkup({
      origin: location.origin,
      windows: window.SDocCliSetup.isWindows(),
    });
  });
  document.querySelectorAll('[data-home-mcp]').forEach(window.SDocCliSetup.bindInstallCopy);

  document.querySelectorAll('[data-home-try]').forEach(slot => {
    slot.outerHTML = window.SDocCliSetup.tryWithoutInstallMarkup({
      origin: location.origin,
      windows: window.SDocCliSetup.isWindows(),
    });
  });
  document.querySelectorAll('[data-home-try]').forEach(box => {
    window.SDocCliSetup.bindInstallCopy(box, () => {
      fetch('/api/try/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'prompt_copy' }),
        keepalive: true,
      }).catch(() => {});
    });
  });

  // Teams / Talk to Sales CRM form
  const form = document.getElementById('teamsForm');
  if (form) {
    const email = document.getElementById('tf-email');
    const name = document.getElementById('tf-name');
    const message = document.getElementById('tf-message');
    const hp = document.getElementById('tf-website');
    const submit = document.getElementById('tf-submit');
    const status = document.getElementById('tf-status');

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const contactName = name.value.trim();
      if (!contactName) {
        status.textContent = 'Enter your name.';
        status.classList.add('err');
        name.focus();
        return;
      }
      const address = email.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address)) {
        status.textContent = 'Enter a valid email address.';
        status.classList.add('err');
        email.focus();
        return;
      }
      status.classList.remove('err');
      status.textContent = 'Sending...';
      submit.disabled = true;
      try {
        const response = await fetch('/api/teams-interest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: address,
            name: contactName,
            message: message.value.trim(),
            website: hp.value,
          }),
        });
        if (!response.ok) throw new Error('http ' + response.status);
        form.innerHTML = '<div class="teams-thanks">Thanks. We will be in touch at <strong>'
          + address.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</strong>.</div>';
      } catch (_) {
        submit.disabled = false;
        status.classList.add('err');
        status.textContent = 'Something went wrong; nothing was sent. Try again, or email hi@smalldocs.org.';
      }
    });
  }
})();

/* Interactive Cloud Library showcase on the homepage */
(function () {
  'use strict';

  const root = document.querySelector('[data-home-library]');
  if (!root) return;

  const wsBtn = root.querySelector('[data-lib-ws-btn]');
  const wsMark = root.querySelector('[data-lib-ws-mark]');
  const wsLabel = root.querySelector('[data-lib-ws-label]');
  const wsMenu = root.querySelector('[data-lib-ws-menu]');
  const wsOptions = Array.from(root.querySelectorAll('[data-lib-ws]'));

  const LIBRARY_COLORS = {
    all: '#57534E',
    Personal: 'hsl(214, 65%, 40%)',
    Engineering: 'hsl(152, 65%, 35%)',
    Product: 'hsl(278, 65%, 40%)',
  };
  const LIBRARY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 6 4 14"/><path d="M12 6v14"/><path d="M8 8v12"/><path d="M4 4v16"/></svg>';
  const searchInput = root.querySelector('[data-lib-search]');
  const chipsEl = root.querySelector('[data-lib-chips]');
  const resultsEl = root.querySelector('[data-lib-results]');
  const countEl = root.querySelector('[data-lib-count]');
  const tagButtons = Array.from(root.querySelectorAll('[data-lib-tag]'));
  const starredBtn = root.querySelector('[data-lib-starred]');
  const clearBtn = root.querySelector('[data-lib-clear]');

  function sampleHref(sampleKey) {
    const link = document.querySelector('[data-featured-sample="' + sampleKey + '"], [data-sample="' + sampleKey + '"]');
    return link ? link.getAttribute('href') : '/docs';
  }

  const docs = [
    {
      id: 'oauth',
      title: 'OAuth token refresh architecture',
      library: 'Engineering',
      tags: ['architecture', 'slides'],
      access: 'Everyone',
      when: '12m ago',
      starred: true,
      agent: 'Claude Code',
      sample: 'auth-flow-walkthrough.md',
      snippet: 'Single-flight refresh lock, 30s grace window, sequence diagram, slides',
    },
    {
      id: 'hiring',
      title: 'Hiring runway: two senior engineers',
      library: 'Personal',
      tags: ['finance'],
      access: 'Only you',
      when: '2h ago',
      starred: true,
      agent: 'Codex',
      sample: 'hiring-runway-model.md',
      snippet: 'Interactive runway simulator, cash flow sheet, burn assumptions',
    },
    {
      id: 'inbox',
      title: 'Inbox leads triage and draft replies',
      library: 'Product',
      tags: ['review'],
      access: '3 people',
      when: '4h ago',
      starred: false,
      agent: 'Cursor',
      sample: 'inbox-leads-triage.md',
      snippet: 'Lead funnel diagram, response form, outbound reply drafts',
    },
    {
      id: 'cache',
      title: 'Cache migration RFC',
      library: 'Engineering',
      tags: ['architecture', 'review'],
      access: 'Everyone',
      when: 'Yesterday',
      starred: false,
      agent: 'Pi',
      sample: 'cache-migration-rfc.md',
      snippet: 'Rollout plan, dual-write diagram, service selection form',
    },
    {
      id: 'pricing',
      title: 'Q3 pricing tier proposal',
      library: 'Product',
      tags: ['finance', 'review'],
      access: 'Public page',
      when: '2d ago',
      starred: false,
      agent: 'Gemini CLI',
      sample: 'q3-pricing-decision.md',
      snippet: 'Editable revenue model, conversion chart, pricing tiers',
    },
    {
      id: 'capital',
      title: 'Working capital in five slides',
      library: 'Personal',
      tags: ['finance', 'slides'],
      access: 'Private link',
      when: '4d ago',
      starred: false,
      agent: 'Zed',
      sample: 'working-capital-in-five-slides.md',
      snippet: 'Five-slide deck, live cash conversion sheet, chart',
    },
  ];

  const SHARE_MODES = ['Only you', 'Everyone', '3 people', 'Private link', 'Public page'];
  const state = { library: 'all', query: '', tags: new Set(), starred: false, openShareId: null };

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  function accessIcon(mode) {
    if (mode === 'Public page') return '<span class="hg-lib-access-dot" aria-hidden="true"></span>';
    if (mode === 'Private link') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/></svg>';
    }
    if (mode === 'Only you') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 21a8 8 0 0 0-16 0"/><circle cx="10" cy="8" r="5"/><path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3"/></svg>';
  }

  function render() {
    const q = state.query.trim().toLowerCase();
    const filtered = docs.filter(doc => {
      if (state.library !== 'all' && doc.library !== state.library) return false;
      if (state.starred && !doc.starred) return false;
      for (const tag of state.tags) {
        if (!doc.tags.includes(tag)) return false;
      }
      if (q) {
        const hay = (doc.title + ' ' + doc.library + ' ' + doc.tags.join(' ') + ' ' + doc.agent + ' ' + doc.access + ' ' + doc.snippet).toLowerCase();
        if (!q.split(/\s+/).every(word => hay.includes(word))) return false;
      }
      return true;
    });

    if (countEl) {
      countEl.textContent = filtered.length === 1 ? '1 document' : filtered.length + ' documents';
    }

    // Active chips inside the search box
    const chips = [];
    state.tags.forEach(tag => {
      chips.push('<span class="hg-lib-chip">#' + escapeHtml(tag) + '<button type="button" data-remove-tag="' + escapeHtml(tag) + '" aria-label="Remove ' + escapeHtml(tag) + '">&times;</button></span>');
    });
    if (state.starred) {
      chips.push('<span class="hg-lib-chip">Starred<button type="button" data-remove-starred aria-label="Remove starred filter">&times;</button></span>');
    }
    if (chipsEl) chipsEl.innerHTML = chips.join('');

    tagButtons.forEach(btn => btn.classList.toggle('is-active', state.tags.has(btn.dataset.libTag)));
    if (starredBtn) starredBtn.classList.toggle('is-active', state.starred);
    if (clearBtn) clearBtn.hidden = !(state.query || state.tags.size || state.starred || state.library !== 'all');

    if (!filtered.length) {
      resultsEl.innerHTML = '<div class="hg-lib-empty">No matching documents. Try clearing a filter or switching libraries.</div>';
      return;
    }

    resultsEl.innerHTML = filtered.map(doc => {
      const href = sampleHref(doc.sample);
      const tagsHtml = doc.tags.map(t => '<span class="hg-lib-row-tag' + (state.tags.has(t) ? ' is-match' : '') + '">#' + escapeHtml(t) + '</span>').join('');
      const shareOpen = state.openShareId === doc.id;
      const shareOptions = SHARE_MODES.map(mode => (
        '<button type="button" class="hg-lib-share-opt' + (doc.access === mode ? ' is-selected' : '') + '" data-set-access="' + escapeHtml(doc.id) + '" data-access-val="' + escapeHtml(mode) + '">' + escapeHtml(mode) + (doc.access === mode ? '<span>&#10003;</span>' : '') + '</button>'
      )).join('');
      return (
        '<div class="hg-lib-row" role="listitem">'
          + '<div class="hg-lib-row-main">'
            + '<a class="hg-lib-row-title" href="' + escapeHtml(href) + '" target="_blank" rel="noopener">' + escapeHtml(doc.title) + '</a>'
            + '<div class="hg-lib-row-meta">'
              + '<span class="hg-lib-row-lib"><span style="display:inline-flex;color:' + (LIBRARY_COLORS[doc.library] || '#57534E') + '">' + LIBRARY_ICON + '</span>' + escapeHtml(doc.library) + '</span>'
              + '<span>&middot;</span>'
              + '<span>' + escapeHtml(doc.agent) + '</span>'
              + tagsHtml
            + '</div>'
          + '</div>'
          + '<div class="hg-lib-row-side">'
            + '<span class="hg-lib-when">' + escapeHtml(doc.when) + '</span>'
            + '<div class="hg-lib-access-wrap">'
              + '<button type="button" class="hg-lib-access" data-toggle-share="' + escapeHtml(doc.id) + '" aria-expanded="' + String(shareOpen) + '">'
                + accessIcon(doc.access)
                + '<span>' + escapeHtml(doc.access) + '</span>'
              + '</button>'
              + '<div class="hg-lib-share-menu" role="menu"' + (shareOpen ? '' : ' hidden') + '>' + shareOptions + '</div>'
            + '</div>'
            + '<button type="button" class="hg-lib-star' + (doc.starred ? ' is-starred' : '') + '" data-toggle-star="' + escapeHtml(doc.id) + '" aria-label="' + (doc.starred ? 'Unstar' : 'Star') + ' ' + escapeHtml(doc.title) + '">'
              + '<svg width="15" height="15" viewBox="0 0 24 24" fill="' + (doc.starred ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>'
            + '</button>'
          + '</div>'
        + '</div>'
      );
    }).join('');
  }

  function closeWsMenu() {
    if (!wsMenu || !wsBtn) return;
    wsMenu.hidden = true;
    wsBtn.setAttribute('aria-expanded', 'false');
  }

  if (wsBtn && wsMenu) {
    wsBtn.addEventListener('click', event => {
      event.stopPropagation();
      const next = wsMenu.hidden;
      wsMenu.hidden = !next;
      wsBtn.setAttribute('aria-expanded', String(next));
      state.openShareId = null;
      render();
    });
  }

  wsOptions.forEach(opt => {
    opt.addEventListener('click', () => {
      state.library = opt.dataset.libWs;
      wsOptions.forEach(o => {
        const selected = o === opt;
        o.classList.toggle('is-selected', selected);
        o.setAttribute('aria-checked', String(selected));
      });
      if (wsLabel) wsLabel.textContent = state.library === 'all' ? 'All libraries' : state.library;
      if (wsMark) wsMark.style.color = LIBRARY_COLORS[state.library] || '#57534E';
      closeWsMenu();
      render();
    });
  });

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      state.query = searchInput.value;
      render();
    });
  }

  tagButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const tag = btn.dataset.libTag;
      if (state.tags.has(tag)) state.tags.delete(tag);
      else state.tags.add(tag);
      render();
    });
  });

  if (starredBtn) {
    starredBtn.addEventListener('click', () => {
      state.starred = !state.starred;
      render();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      state.library = 'all';
      state.query = '';
      state.tags.clear();
      state.starred = false;
      state.openShareId = null;
      if (searchInput) searchInput.value = '';
      if (wsLabel) wsLabel.textContent = 'All libraries';
      if (wsMark) wsMark.style.color = LIBRARY_COLORS.all;
      wsOptions.forEach(o => {
        const selected = o.dataset.libWs === 'all';
        o.classList.toggle('is-selected', selected);
        o.setAttribute('aria-checked', String(selected));
      });
      render();
    });
  }

  root.addEventListener('click', event => {
    const removeTag = event.target.closest('[data-remove-tag]');
    if (removeTag) {
      state.tags.delete(removeTag.dataset.removeTag);
      render();
      return;
    }
    if (event.target.closest('[data-remove-starred]')) {
      state.starred = false;
      render();
      return;
    }
    const starBtn = event.target.closest('[data-toggle-star]');
    if (starBtn) {
      const doc = docs.find(d => d.id === starBtn.dataset.toggleStar);
      if (doc) doc.starred = !doc.starred;
      render();
      return;
    }
    const shareBtn = event.target.closest('[data-toggle-share]');
    if (shareBtn) {
      event.stopPropagation();
      closeWsMenu();
      const id = shareBtn.dataset.toggleShare;
      state.openShareId = state.openShareId === id ? null : id;
      render();
      return;
    }
    const accessOpt = event.target.closest('[data-set-access]');
    if (accessOpt) {
      const doc = docs.find(d => d.id === accessOpt.dataset.setAccess);
      if (doc) doc.access = accessOpt.dataset.accessVal;
      state.openShareId = null;
      render();
    }
  });

  document.addEventListener('click', event => {
    if (wsMenu && !wsMenu.hidden && !event.target.closest('.hg-lib-ws-wrap')) {
      closeWsMenu();
    }
    if (state.openShareId && !event.target.closest('.hg-lib-access-wrap')) {
      state.openShareId = null;
      render();
    }
  });

  render();
})();

/* Interactive Sharing showcase on the homepage */
(function () {
  'use strict';

  const root = document.querySelector('[data-home-share]');
  if (!root) return;

  const teamButtons = Array.from(root.querySelectorAll('[data-share-team]'));
  const memberButtons = Array.from(root.querySelectorAll('[data-share-member]'));
  const allMembers = memberButtons.map(btn => btn.dataset.shareMember);

  const state = {
    team: 'people',
    members: new Set(['Maya Patel', 'Sam Chen']),
    lastSpecific: ['Maya Patel', 'Sam Chen'],
  };

  function render() {
    teamButtons.forEach(btn => {
      const active = btn.dataset.shareTeam === state.team;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    memberButtons.forEach(btn => {
      const selected = state.members.has(btn.dataset.shareMember);
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
  }

  teamButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.shareTeam;
      state.team = mode;
      if (mode === 'only-you') {
        state.members = new Set();
      } else if (mode === 'everyone') {
        state.members = new Set(allMembers);
      } else if (state.members.size === 0 || state.members.size === allMembers.length) {
        state.members = new Set(state.lastSpecific);
      }
      render();
    });
  });

  memberButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.shareMember;
      if (state.members.has(name)) state.members.delete(name);
      else state.members.add(name);

      if (state.members.size === 0) {
        state.team = 'only-you';
      } else if (state.members.size === allMembers.length) {
        state.team = 'everyone';
      } else {
        state.team = 'people';
        state.lastSpecific = Array.from(state.members);
      }
      render();
    });
  });

  const SHARE_COPY_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  const SHARE_CHECK_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

  root.querySelectorAll('[data-share-copy]').forEach(btn => {
    let resetTimer = 0;
    const defaultLabel = btn.getAttribute('aria-label') || 'Copy link';
    btn.addEventListener('click', () => {
      const box = btn.closest('.hg-share-urlbox');
      const urlEl = box && box.querySelector('.hg-share-url');
      if (urlEl && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(urlEl.textContent).catch(() => {});
      }
      clearTimeout(resetTimer);
      btn.innerHTML = SHARE_CHECK_SVG;
      btn.classList.add('is-copied');
      btn.setAttribute('aria-label', 'Copied');
      btn.title = 'Copied';
      resetTimer = setTimeout(() => {
        btn.innerHTML = SHARE_COPY_SVG;
        btn.classList.remove('is-copied');
        btn.setAttribute('aria-label', defaultLabel);
        btn.title = defaultLabel;
      }, 1500);
    });
  });

  render();
})();

/* Flat-base rolling physics for the two proof bubbles at the top.
   Both bubbles rest evenly on the same horizontal baseline and stay still at
   rest. Moving the pointer across them (or dragging/flicking) rolls them along
   the floor with coupled rotation (dTheta = dx / r) and elastic ball-to-ball
   collisions, while a gentle gravitational well pulls them back to their home
   positions so they roll smoothly upright to their starting angles. */
(function () {
  'use strict';

  const container = document.querySelector('.hg-stickers');
  if (!container) return;
  const installsEl = container.querySelector('.hg-sticker-installs');
  const githubEl = container.querySelector('.hg-sticker-github');
  if (!installsEl || !githubEl) return;

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const FLOOR_PAD = 6;
  const RESTITUTION = 0.68;
  const WALL_BOUNCE = 0.52;
  const SPRING_K = 6.5;
  const DAMPING = 2.6;
  const MAX_SPEED = 620;

  let width = 320;
  let floorY = 200;
  let minDist = 150;
  let rafId = 0;
  let lastTime = 0;
  let lastPointer = null;
  let drag = null;

  const balls = [
    { el: installsEl, r: 96, mass: 1, homeX: 96, x: 96, vx: 0, homeDeg: 6, deg: 6, dragged: false },
    { el: githubEl,   r: 58, mass: 1, homeX: 248, x: 248, vx: 0, homeDeg: -8, deg: -8, dragged: false },
  ];

  function measure(resetPositions) {
    const rect = container.getBoundingClientRect();
    width = Math.max(240, rect.width);
    balls[0].r = installsEl.offsetWidth / 2 || 96;
    balls[1].r = githubEl.offsetWidth / 2 || 58;
    balls[0].mass = balls[0].r * balls[0].r;
    balls[1].mass = balls[1].r * balls[1].r;
    floorY = Math.max(balls[0].r * 2, balls[1].r * 2) + FLOOR_PAD;

    minDist = 2 * Math.sqrt(balls[0].r * balls[1].r) + 2;

    const clusterW = balls[0].r + minDist + balls[1].r;
    const startLeft = Math.max(2, Math.min(8, (width - clusterW) * 0.25));
    balls[0].homeX = startLeft + balls[0].r;
    balls[1].homeX = Math.min(width - balls[1].r - 2, balls[0].homeX + minDist);
    if (balls[1].homeX - balls[0].homeX < minDist) {
      balls[0].homeX = Math.max(balls[0].r, balls[1].homeX - minDist);
    }

    if (resetPositions) {
      balls.forEach(b => {
        b.x = b.homeX;
        b.vx = 0;
        b.deg = b.homeDeg;
      });
    } else {
      balls.forEach(b => {
        b.x = Math.min(width - b.r, Math.max(b.r, b.x));
        b.deg = b.homeDeg + ((b.x - b.homeX) / b.r) * (180 / Math.PI);
      });
    }
    render();
  }

  function render() {
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      const tx = b.x - b.r;
      const ty = floorY - b.r * 2;
      b.el.style.transform = 'translate3d(' + tx.toFixed(2) + 'px, ' + ty.toFixed(2) + 'px, 0) rotate(' + b.deg.toFixed(2) + 'deg)';
    }
  }

  function startLoop() {
    if (rafId || reducedMotion.matches) return;
    lastTime = performance.now();
    rafId = requestAnimationFrame(step);
  }

  function step(now) {
    rafId = 0;
    const dt = Math.min(0.032, Math.max(0.004, (now - lastTime) / 1000));
    lastTime = now;

    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      if (b.dragged) continue;
      const disp = b.x - b.homeX;
      const acc = -SPRING_K * disp - DAMPING * b.vx;
      b.vx += acc * dt;
      b.x += b.vx * dt;

      const minX = b.r;
      const maxX = Math.max(minX, width - b.r);
      if (b.x < minX) {
        b.x = minX;
        if (b.vx < 0) b.vx = -b.vx * WALL_BOUNCE;
      } else if (b.x > maxX) {
        b.x = maxX;
        if (b.vx > 0) b.vx = -b.vx * WALL_BOUNCE;
      }
    }

    const a = balls[0];
    const b = balls[1];
    const dx = b.x - a.x;
    if (dx < minDist) {
      const overlap = minDist - dx;
      const invA = a.dragged ? 0 : 1 / a.mass;
      const invB = b.dragged ? 0 : 1 / b.mass;
      const invSum = invA + invB;
      if (invSum > 0) {
        a.x -= overlap * (invA / invSum);
        b.x += overlap * (invB / invSum);
        const relV = b.vx - a.vx;
        if (relV < 0) {
          const j = -(1 + RESTITUTION) * relV / invSum;
          a.vx -= j * invA;
          b.vx += j * invB;
        }
      }
      a.x = Math.min(Math.max(a.r, width - a.r), Math.max(a.r, a.x));
      b.x = Math.min(Math.max(b.r, width - b.r), Math.max(b.r, b.x));
    }

    let settled = !drag;
    for (let i = 0; i < balls.length; i++) {
      const ball = balls[i];
      ball.deg = ball.homeDeg + ((ball.x - ball.homeX) / ball.r) * (180 / Math.PI);
      if (Math.abs(ball.vx) > 0.6 || Math.abs(ball.x - ball.homeX) > 0.35) {
        settled = false;
      }
    }

    if (settled) {
      balls.forEach(ball => {
        ball.x = ball.homeX;
        ball.vx = 0;
        ball.deg = ball.homeDeg;
      });
      render();
      return;
    }

    render();
    rafId = requestAnimationFrame(step);
  }

  container.addEventListener('pointermove', event => {
    if (reducedMotion.matches || drag || event.pointerType === 'touch') return;
    const now = performance.now();
    const rect = container.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;

    if (lastPointer) {
      const dt = Math.max(0.008, (now - lastPointer.t) / 1000);
      const pvX = Math.max(-900, Math.min(900, (px - lastPointer.x) / dt));
      if (Math.abs(pvX) > 45) {
        for (let i = 0; i < balls.length; i++) {
          const ball = balls[i];
          if (event.target && event.target.closest && event.target.closest('a') && ball.el.contains(event.target)) continue;
          const cy = floorY - ball.r;
          const dist = Math.hypot(px - ball.x, py - cy);
          if (dist <= ball.r + 6) {
            const impulse = Math.max(-220, Math.min(220, pvX * 0.24));
            ball.vx = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, ball.vx + impulse * 0.45));
            startLoop();
          }
        }
      }
    }
    lastPointer = { x: px, y: py, t: now };
  });

  container.addEventListener('pointerleave', () => {
    lastPointer = null;
  });

  balls.forEach(ball => {
    let suppressClick = false;
    ball.el.addEventListener('click', event => {
      if (suppressClick) {
        event.preventDefault();
        event.stopPropagation();
        suppressClick = false;
      }
    }, true);

    ball.el.addEventListener('pointerdown', event => {
      if (event.button !== 0 || reducedMotion.matches) return;
      if (event.target && event.target.closest && event.target.closest('a')) return;
      const rect = container.getBoundingClientRect();
      const px = event.clientX - rect.left;
      suppressClick = false;
      ball.dragged = true;
      ball.vx = 0;
      ball.el.classList.add('is-dragging');
      drag = {
        ball,
        pointerId: event.pointerId,
        startX: event.clientX,
        offsetX: ball.x - px,
        lastX: ball.x,
        lastT: performance.now(),
        moved: false,
        markMoved() { suppressClick = true; },
      };
      startLoop();
    });
  });

  window.addEventListener('pointermove', event => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const ball = drag.ball;
    if (!drag.moved && Math.abs(event.clientX - drag.startX) >= 6) {
      drag.moved = true;
      drag.markMoved();
    }
    const rect = container.getBoundingClientRect();
    const now = performance.now();
    const dt = Math.max(0.008, (now - drag.lastT) / 1000);
    const nextX = Math.min(Math.max(ball.r, width - ball.r), Math.max(ball.r, event.clientX - rect.left + drag.offsetX));
    const ivx = (nextX - drag.lastX) / dt;
    ball.vx = ball.vx * 0.4 + Math.max(-MAX_SPEED, Math.min(MAX_SPEED, ivx)) * 0.6;
    ball.x = nextX;
    drag.lastX = nextX;
    drag.lastT = now;
    startLoop();
  });

  function releaseDrag(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const ball = drag.ball;
    ball.dragged = false;
    ball.el.classList.remove('is-dragging');
    if (!drag.moved) ball.vx = 0;
    drag = null;
    startLoop();
  }
  window.addEventListener('pointerup', releaseDrag);
  window.addEventListener('pointercancel', releaseDrag);

  measure(true);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => measure(true));
  }
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => measure(false), 80);
  }, { passive: true });
})();
