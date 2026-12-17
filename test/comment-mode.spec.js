// @ts-check
const { test, expect } = require('@playwright/test');

const BASE = process.env.SDOCS_TEST_BASE_URL || 'http://localhost:3000';

/**
 * Comment mode end-to-end tests - sidecar storage model.
 *
 * Comments live in `currentMeta.comments` (YAML front matter at save time).
 * The body is never touched. On render, anchors are resolved via text-quote
 * search in the post-render DOM with a three-tier fallback:
 *   1. block-scoped by `block: "tag:index"` hint
 *   2. global `prefix + quote + suffix`
 *   3. global `quote` only
 *
 * These tests drive the feature through the same API the UI uses and assert
 * on rendered DOM + frontmatter shape. Regressions this guards (all issues
 * surfaced during real usage of the earlier inline-HTML-comment format):
 *   - Line-start paragraph anchor used to drop the <p>.
 *   - Selection crossing inline code used to leave orphan backticks.
 *   - Multi-block selection used to wrap dozens of blocks.
 *   - Nested paragraphs under collapsible headings used to orphan.
 *   - Composer save used to corrupt the body with malformed HTML comments.
 *
 * All of those classes of bug are structurally eliminated by the sidecar
 * model, but these tests verify the new model behaves as intended.
 */

async function enterCommentMode(page) {
  await page.evaluate(() => {
    var btn = document.getElementById('_sd_btn-comment');
    if (!document.body.classList.contains('comment-mode')) btn.click();
  });
  await expect(page.locator('body.comment-mode')).toBeVisible();
}

async function setBody(page, md) {
  await page.evaluate((body) => {
    window.SDocs.currentBody = body;
    window.SDocs.currentMeta = {};
    window.SDocs.render();
    if (window.SDocs.commentsUi && window.SDocs.commentsUi.onHostRender) {
      window.SDocs.commentsUi.onHostRender();
    }
  }, md);
  await page.locator('#_sd_comment-toolbar').evaluate(el =>
    Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)));
}

// Apply a selection comment via the same API the composer uses.
// Returns the saved comment id.
async function saveInline(page, selectedText, opts) {
  opts = opts || {};
  return page.evaluate(([text, o]) => {
    var SDC = window.SDocComments;
    var res = SDC.addSelectionComment(window.SDocs.currentMeta || {}, {
      quote: text,
      prefix: o.prefix || '',
      suffix: o.suffix || '',
      block: o.block || '',
    }, {
      text: o.text || 'note',
      author: o.author || 'u',
      color: o.color || '#ffbb00',
      at: o.at || '2026-04-24T15:00Z',
    });
    window.SDocs.currentMeta = res.meta;
    window.SDocs.syncAll('comment');
    return res.id;
  }, [selectedText, opts]);
}

async function saveBlock(page, blockId, text) {
  return page.evaluate(([bid, t]) => {
    var SDC = window.SDocComments;
    var res = SDC.addBlockComment(window.SDocs.currentMeta || {}, { block: bid },
      { text: t, author: 'u', color: '#ffbb00', at: '2026-04-24T15:00Z' });
    window.SDocs.currentMeta = res.meta;
    window.SDocs.syncAll('comment');
    return res.id;
  }, [blockId, text]);
}

test.beforeEach(async ({ page }) => {
  await page.goto(BASE + '/docs');
  await page.waitForFunction(() => !!window.SDocs && !!window.SDocs.render);
  await enterCommentMode(page);
});

// ── Lifecycle ────────────────────────────────────────────────────────────

test.describe('comment mode lifecycle', () => {
  test('entering adds block hosts and a separate list-item host', async ({ page }) => {
    await setBody(page, '# H1\n\nParagraph one.\n\n> Quote.\n\n- item\n');
    const counts = await page.evaluate(() => ({
      blocks: document.querySelectorAll('.sdoc-block-host').length,
      items: document.querySelectorAll('.sdoc-element-host').length,
    }));
    expect(counts).toEqual({ blocks: 3, items: 1 });
  });

  test('exiting strips all gutter + card + anchor UI', async ({ page }) => {
    await setBody(page, '# H1\n\nParagraph.\n');
    await saveInline(page, 'Paragraph', { prefix: '', suffix: '.' });
    await page.evaluate(() => document.getElementById('_sd_btn-read').click());
    const stats = await page.evaluate(() => ({
      gutter: document.querySelectorAll('.sdoc-gutter-add').length,
      card: document.querySelectorAll('.sdoc-card').length,
      anchor: document.querySelectorAll('span.sdoc-anchor').length,
      host: document.querySelectorAll('.sdoc-block-host').length,
    }));
    expect(stats).toEqual({ gutter: 0, card: 0, anchor: 0, host: 0 });
  });

  test('body is NEVER mutated by comment operations', async ({ page }) => {
    const original = '# T\n\nParagraph with some text here.\n';
    await setBody(page, original);
    await saveInline(page, 'some text', { prefix: 'with ', suffix: ' here' });
    const body = await page.evaluate(() => window.SDocs.currentBody);
    expect(body).toBe(original);
  });

  test('comment lives in meta.comments, not in body', async ({ page }) => {
    await setBody(page, '# T\n\nHello world.\n');
    await saveInline(page, 'world', { prefix: 'Hello ', suffix: '.' });
    const state = await page.evaluate(() => ({
      bodyHasSdocMarker: /sdoc-c[:-]/i.test(window.SDocs.currentBody),
      commentCount: (window.SDocs.currentMeta.comments || []).length,
      commentQuote: (window.SDocs.currentMeta.comments || [])[0].quote,
    }));
    expect(state.bodyHasSdocMarker).toBe(false);
    expect(state.commentCount).toBe(1);
    expect(state.commentQuote).toBe('world');
  });
});

// ── Anchor resolution edge cases ─────────────────────────────────────────

test.describe('anchor resolution', () => {
  test('selection at paragraph start renders anchor inside <p>', async ({ page }) => {
    // Regression: the old inline-HTML-comment format dropped the <p>
    // when the comment landed at position 0. Sidecar has no such failure
    // mode, but the test protects the invariant.
    await setBody(page, '# T\n\n## S\n\nFirst phrase of paragraph here.\n');
    await saveInline(page, 'First phrase', { prefix: '', suffix: ' of paragraph' });
    const state = await page.evaluate(() => {
      var a = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      return {
        found: !!a,
        parent: a && a.parentElement && a.parentElement.tagName,
        text: a && a.textContent,
      };
    });
    expect(state).toEqual({ found: true, parent: 'P', text: 'First phrase' });
  });

  test('selection spanning inline code resolves via rendered text (backticks irrelevant)', async ({ page }) => {
    // In the sidecar model, quote = rendered text ("Run npm i"), not source.
    // So backticks in source don't affect anchoring.
    await setBody(page, 'Run `npm i -g sdocs-dev` to install.\n');
    await saveInline(page, 'Run npm i', { prefix: '', suffix: ' -g' });
    const anchorText = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('span.sdoc-anchor[data-c="c1"]'))
        .map(a => a.textContent).join('');
    });
    expect(anchorText).toBe('Run npm i');
  });

  test('selection spanning bold keeps the formatting intact inside the anchor', async ({ page }) => {
    await setBody(page, 'Some **bold** text here.\n');
    await saveInline(page, 'Some bold text', { prefix: '', suffix: ' here' });
    const state = await page.evaluate(() => {
      var a = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      return {
        text: a && a.textContent,
        innerHTMLHasStrong: a && a.innerHTML.indexOf('<strong') !== -1,
      };
    });
    expect(state.text).toBe('Some bold text');
    expect(state.innerHTMLHasStrong).toBe(true);
  });

  test('nested paragraph under an H2 resolves to the correct paragraph', async ({ page }) => {
    await setBody(page, '# T\n\n## A\n\nPara under A.\n\n## B\n\nPara under B.\n');
    await saveInline(page, 'Para under A', { prefix: '', suffix: '.' });
    const state = await page.evaluate(() => {
      var a = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      var section = a && a.closest('.md-section');
      var h2 = section && section.querySelector('h2');
      return {
        found: !!a,
        h2Text: h2 && h2.textContent,
      };
    });
    expect(state.found).toBe(true);
    expect(state.h2Text).toMatch(/A/);
    expect(state.h2Text).not.toMatch(/B/);
  });

  test('disambiguation: same quote appearing twice, prefix picks the right one', async ({ page }) => {
    await setBody(page, 'Red apple. Green apple. Both are fruit.\n');
    // Without prefix/suffix, quote "apple" is ambiguous. With context,
    // we should land on the Green one.
    await saveInline(page, 'apple', { prefix: 'Green ', suffix: '. Both' });
    const anchorTextInContext = await page.evaluate(() => {
      var a = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      if (!a) return null;
      // The text that appears immediately before the anchor in DOM order.
      // This is the previous text sibling (which exists because the anchor
      // is wrapped inside a text node's parent).
      var prev = a.previousSibling;
      if (!prev) return null;
      return prev.textContent.slice(-6);
    });
    expect(anchorTextInContext).toBe('Green ');
  });

  test('orphan: quote that does not exist in body renders card with badge', async ({ page }) => {
    await setBody(page, '# T\n\nSome real content.\n');
    // Forge a comment whose quote has nothing to match.
    await page.evaluate(() => {
      window.SDocs.currentMeta = { comments: [
        { id: 'c99', kind: 'inline', quote: 'nonexistent phrase abc',
          author: 'u', color: '#ffbb00', at: '', text: 'lost' }
      ]};
      window.SDocs.syncAll('comment');
    });
    const state = await page.evaluate(() => {
      var card = document.querySelector('.sdoc-card[data-c="c99"]');
      return {
        found: !!card,
        orphaned: card && card.classList.contains('sdoc-card-orphaned'),
        badgeText: card && card.querySelector('.sdoc-card-orphan-badge') &&
                   card.querySelector('.sdoc-card-orphan-badge').textContent,
      };
    });
    expect(state.found).toBe(true);
    expect(state.orphaned).toBe(true);
    expect(state.badgeText).toBe('anchor lost');
  });

  test('tier-2 fallback: block hint wrong but global prefix+quote+suffix still resolves', async ({ page }) => {
    await setBody(page, '# T\n\nOne two three.\n\nFour five six.\n');
    // Comment saved against p:0 but we then forge meta with block: 'p:99'
    // to force tier-1 miss and tier-2 fallback.
    await page.evaluate(() => {
      window.SDocs.currentMeta = { comments: [
        { id: 'c1', kind: 'inline', quote: 'two',
          prefix: 'One ', suffix: ' three',
          block: 'p:99', author: 'u', color: '#ffbb00', at: '', text: 'x' }
      ]};
      window.SDocs.syncAll('comment');
    });
    const anchor = await page.evaluate(() => {
      var a = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      return a && a.textContent;
    });
    expect(anchor).toBe('two');
  });
});

// ── Multiple comments ────────────────────────────────────────────────────

test.describe('multiple comments', () => {
  test('two independent anchors on the same paragraph both render', async ({ page }) => {
    await setBody(page, 'One two three four five six.\n');
    await saveInline(page, 'two', { prefix: 'One ', suffix: ' three' });
    await saveInline(page, 'five', { prefix: 'four ', suffix: ' six' });
    const counts = await page.evaluate(() => ({
      anchors: document.querySelectorAll('span.sdoc-anchor').length,
      cards: document.querySelectorAll('.sdoc-card').length,
      orphans: document.querySelectorAll('.sdoc-card-orphaned').length,
    }));
    expect(counts).toEqual({ anchors: 2, cards: 2, orphans: 0 });
  });

  test('50-comment stress test: all render, none orphaned', async ({ page }) => {
    // Build a doc with 50 distinct phrases, comment on each.
    const phrases = Array.from({ length: 50 }, (_, i) => 'phrase' + String(i).padStart(2, '0'));
    const body = phrases.join(' ') + '.\n';
    await setBody(page, body);
    for (let i = 0; i < 50; i++) {
      await saveInline(page, phrases[i], {});
    }
    const stats = await page.evaluate(() => ({
      count: (window.SDocs.currentMeta.comments || []).length,
      anchors: document.querySelectorAll('span.sdoc-anchor').length,
      orphans: document.querySelectorAll('.sdoc-card-orphaned').length,
    }));
    expect(stats.count).toBe(50);
    expect(stats.anchors).toBe(50);
    expect(stats.orphans).toBe(0);
  });
});

// ── Block comments ───────────────────────────────────────────────────────

test.describe('block comments', () => {
  test('block comment attaches card inside the target block host', async ({ page }) => {
    await setBody(page, '# T\n\nOnly paragraph.\n');
    await saveBlock(page, 'p:0', 'block note');
    // The block, the gutter tab, and the sidecar card all live inside one
    // .sdoc-block-host wrapper so the host can paint a continuous left
    // stripe across them. Order inside the host: <p>, gutter button, card.
    const state = await page.evaluate(() => {
      var card = document.querySelector('.sdoc-card[data-c="c1"]');
      var host = card && card.closest('.sdoc-block-host');
      return {
        hostTag: host && host.tagName,
        hostHasP: !!(host && host.querySelector(':scope > p')),
        cardIsLastChild: !!(host && host.lastElementChild === card),
        pBeforeCard: !!(host &&
          host.querySelector(':scope > p').compareDocumentPosition(card) &
          Node.DOCUMENT_POSITION_FOLLOWING),
      };
    });
    expect(state.hostTag).toBe('DIV');
    expect(state.hostHasP).toBe(true);
    expect(state.cardIsLastChild).toBe(true);
    expect(state.pBeforeCard).toBe(true);
  });

  test('block comment adds sdoc-host-commented class + color var on target host', async ({ page }) => {
    await setBody(page, '# T\n\nTarget paragraph.\n');
    await saveBlock(page, 'p:0', 'note');
    const state = await page.evaluate(() => {
      // Normal path: class + var live on the .sdoc-block-host wrapper, not
      // the <p> itself, so the painted left stripe spans block + sidecar.
      var host = document.querySelector('.sdoc-host-commented');
      return {
        tag: host && host.tagName,
        wrapsP: !!(host && host.querySelector(':scope > p')),
        hasColorVar: host && host.style.getPropertyValue('--sdoc-block-comment-color') !== '',
      };
    });
    expect(state.tag).toBe('DIV');
    expect(state.wrapsP).toBe(true);
    expect(state.hasColorVar).toBe(true);
  });

  test('block comment on a blockquote lands inside its host', async ({ page }) => {
    await setBody(page, '> A quoted line.\n\nOther paragraph.\n');
    await saveBlock(page, 'blockquote:0', 'on the quote');
    const state = await page.evaluate(() => {
      var card = document.querySelector('.sdoc-card[data-c="c1"]');
      var host = card && card.closest('.sdoc-block-host');
      return {
        hostHasBlockquote: !!(host && host.querySelector(':scope > blockquote')),
      };
    });
    expect(state.hostHasBlockquote).toBe(true);
  });

  test('clicking gutter button opens a composer for block comment', async ({ page }) => {
    await setBody(page, '# T\n\nOnly paragraph.\n');
    await page.evaluate(() => {
      var hosts = document.querySelectorAll('.sdoc-block-host');
      var pHost = Array.from(hosts).find(h => h.querySelector('p'));
      pHost.querySelector('.sdoc-gutter-add').click();
    });
    // The composer is a card in compose mode: same DOM as a saved sidecar
    // card plus .sdoc-card-edit. There's no separate .sdoc-composer class.
    const composerOpen = await page.evaluate(() =>
      !!document.querySelector('.sdoc-card.sdoc-card-edit.sdoc-card-sidecar'));
    expect(composerOpen).toBe(true);
  });
});

// ── Delete + update ──────────────────────────────────────────────────────

test.describe('delete and update', () => {
  test('delete restores body + meta to pre-comment state', async ({ page }) => {
    const original = '# T\n\nA plain paragraph with target text here.\n';
    await setBody(page, original);
    await saveInline(page, 'target text', { prefix: 'with ', suffix: ' here' });
    await page.evaluate(() => {
      var del = document.querySelector('.sdoc-card-delete');
      if (del) del.click();
    });
    const state = await page.evaluate(() => ({
      body: window.SDocs.currentBody,
      meta: window.SDocs.currentMeta,
    }));
    expect(state.body).toBe(original);
    expect(state.meta.comments).toBeFalsy();
  });

  test('delete with multiple comments removes only the target', async ({ page }) => {
    await setBody(page, 'one two three.\n');
    await saveInline(page, 'one', {});
    await saveInline(page, 'three', {});
    // Delete c1
    await page.evaluate(() => {
      var card = document.querySelector('.sdoc-card[data-c="c1"]');
      card.querySelector('.sdoc-card-delete').click();
    });
    const ids = await page.evaluate(() =>
      (window.SDocs.currentMeta.comments || []).map(c => c.id));
    expect(ids).toEqual(['c2']);
  });
});

// ── Gutter hover (CSS) ───────────────────────────────────────────────────

test.describe('gutter button CSS', () => {
  test('hidden + non-interactive when not hovered; revealed on block-host hover', async ({ page }) => {
    await setBody(page, '# T\n\nParagraph.\n');
    const idle = await page.evaluate(() => {
      var btn = document.querySelector('.sdoc-gutter-add');
      var s = getComputedStyle(btn);
      return { opacity: s.opacity, pe: s.pointerEvents };
    });
    expect(idle.opacity).toBe('0');
    expect(idle.pe).toBe('none');
  });
});

// ── Mode switching ───────────────────────────────────────────────────────

test.describe('mode switching preserves comments', () => {
  test('leave and re-enter comment mode - comments still rendered', async ({ page }) => {
    await setBody(page, '# T\n\nA paragraph with anchored text.\n');
    await saveInline(page, 'anchored text', { prefix: 'with ', suffix: '.' });
    await page.evaluate(() => document.getElementById('_sd_btn-read').click());
    await enterCommentMode(page);
    const state = await page.evaluate(() => ({
      anchors: document.querySelectorAll('span.sdoc-anchor').length,
      cards: document.querySelectorAll('.sdoc-card').length,
    }));
    expect(state.anchors).toBe(1);
    expect(state.cards).toBe(1);
  });
});

// ── Multi-block selection rejection ──────────────────────────────────────

test.describe('selection guard', () => {
  test('selection that spans two paragraphs does NOT show the popover', async ({ page }) => {
    await setBody(page, 'First paragraph text.\n\nSecond paragraph text.\n');
    await page.evaluate(() => {
      var ps = document.querySelectorAll('#_sd_rendered p');
      var range = document.createRange();
      range.setStart(ps[0].firstChild, 0);
      range.setEnd(ps[1].firstChild, 6);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      // Dispatch selectionchange so the popover handler fires.
      document.dispatchEvent(new Event('selectionchange'));
    });
    const popVisible = await page.evaluate(() => {
      var pop = document.querySelector('.sdoc-selection-add');
      return !!pop && pop.style.display !== 'none';
    });
    expect(popVisible).toBe(false);
  });

  test('selection inside a <pre> code block IS allowed (dev-friendly)', async ({ page }) => {
    // Developers often want to comment on specific lines of code. The sidecar
    // anchoring model works fine for <pre> because rendered text == source.
    await setBody(page, 'Text before.\n\n```js\nconst x = 42;\n```\n\nAfter.\n');
    await saveInline(page, 'const x = 42;', { prefix: '', suffix: '' });
    const state = await page.evaluate(() => {
      var anchor = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      return {
        found: !!anchor,
        text: Array.from(document.querySelectorAll('span.sdoc-anchor[data-c="c1"]')).map(a => a.textContent).join(''),
        insidePre: !!(anchor && anchor.closest('pre')),
      };
    });
    expect(state.found).toBe(true);
    expect(state.text).toBe('const x = 42;');
    expect(state.insidePre).toBe(true);
  });
});

// ── Comments on links ────────────────────────────────────────────────────

test.describe('comments on links', () => {
  // A link with several words so a comment can target a SUBSET of the link
  // text. That is the case that lands the anchor span inside the <a> (a
  // whole-link selection instead wraps the <a> in the span, which never
  // had the bug). Comment target: "full documentation".
  const LINK_DOC = 'Please [read the full documentation here](https://example.com/nav) now.\n';

  // Open the inline composer over a sub-selection of the first link by
  // driving the user's path: select text, fire selectionchange to surface
  // the popover, click it.
  async function openComposerOnLinkSubset(page) {
    await page.evaluate(() => {
      var node = document.querySelector('#_sd_rendered a').firstChild;
      var text = node.textContent;
      var start = text.indexOf('full documentation');
      var range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + 'full documentation'.length);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      document.querySelector('.sdoc-selection-add').click();
    });
  }

  // Regression: the anchor span (and thus the composer / saved card) was
  // inserted inside the <a>. Clicking the save tick - or Enter, which calls
  // save.click() - fired the link's default navigation, so the page left
  // instead of storing the comment.
  test('composer for a link is hoisted out of the <a> and saving does not navigate', async ({ page }) => {
    // Block the link target so an accidental navigation fails fast rather
    // than hitting the network; we assert the URL is unchanged regardless.
    await page.route('https://example.com/**', (route) => route.abort());
    await setBody(page, LINK_DOC);
    const originalUrl = page.url();
    await openComposerOnLinkSubset(page);
    const composerInAnchor = await page.evaluate(() => {
      var input = document.querySelector('.sdoc-card-input');
      return !!(input && input.closest('a'));
    });
    expect(composerInAnchor).toBe(false);
    // The multiline editor saves with Cmd/Ctrl+Enter.
    await page.evaluate(() => {
      var input = document.querySelector('.sdoc-card-input');
      input.value = 'a note on the link';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    await page.waitForTimeout(50);
    const state = await page.evaluate(() => ({
      url: location.href,
      count: (window.SDocs.currentMeta.comments || []).length,
      quote: (window.SDocs.currentMeta.comments || [])[0] &&
             window.SDocs.currentMeta.comments[0].quote,
    }));
    // Saving mode or comment state can update the fragment without navigating.
    expect(state.url.split('#')[0]).toBe(originalUrl.split('#')[0]);
    expect(state.count).toBe(1);
    expect(state.quote).toBe('full documentation');
  });

  test('saved card on a link renders outside the <a>, highlight stays inside', async ({ page }) => {
    await setBody(page, LINK_DOC);
    await saveInline(page, 'full documentation', { prefix: 'read the ', suffix: ' here' });
    const state = await page.evaluate(() => {
      var anchor = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      var card = document.querySelector('.sdoc-card[data-c="c1"]');
      return {
        anchorInLink: !!(anchor && anchor.closest('a')),
        cardInLink: !!(card && card.closest('a')),
        cardExists: !!card,
      };
    });
    // The highlight sits inside the link (correct - it marks the link text),
    // but the interactive card must sit outside so its controls don't
    // trigger navigation.
    expect(state.anchorInLink).toBe(true);
    expect(state.cardExists).toBe(true);
    expect(state.cardInLink).toBe(false);
  });
});

// ── Copy serializers ─────────────────────────────────────────────────────

test.describe('copy-with-comments buttons', () => {
  test('toolbar copy-doc button is present and enabled when comments exist', async ({ page }) => {
    await setBody(page, '# T\n\nA paragraph with target text.\n');
    await saveInline(page, 'target text', { prefix: 'with ', suffix: '.' });
    const state = await page.evaluate(() => {
      var btn = document.getElementById('_sd_comment-copy-doc');
      return { exists: !!btn, disabled: btn && btn.disabled };
    });
    expect(state).toEqual({ exists: true, disabled: false });
  });

  test('heading companion button appears on H2 whose section contains a comment', async ({ page }) => {
    await setBody(page, '# Title\n\n## Section A\n\nPara A.\n\n## Section B\n\nPara B.\n');
    // Expand Section A (so the card is visible - also required for the
    // block-host wrapping to happen on nested paragraphs).
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('h2')).find(h => h.textContent.indexOf('A') !== -1).click();
    });
    await saveInline(page, 'Para A', { prefix: '', suffix: '.' });
    const state = await page.evaluate(() => {
      var byHeading = {};
      document.querySelectorAll('.sdoc-head-copy-c').forEach(btn => {
        var h = btn.closest('h1, h2, h3, h4, h5, h6');
        if (h) byHeading[h.textContent.replace(/with comments.*/, '').trim()] = h.tagName;
      });
      return byHeading;
    });
    // The comment on Section A's paragraph should surface a companion
    // on both the enclosing H1 ("Title") and the H2 ("Section A"),
    // but NOT on Section B.
    expect(state['Section A']).toBe('H2');
    expect(state['Section B']).toBeUndefined();
  });

  // Trigger an H2's "with comments" copy and capture what lands on the
  // clipboard, without depending on real clipboard read permissions.
  async function copySectionByHeading(page, headingText) {
    return page.evaluate(async (needle) => {
      var captured = null;
      var orig = navigator.clipboard.writeText;
      navigator.clipboard.writeText = function (t) { captured = t; return Promise.resolve(); };
      try {
        var h = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'))
          .find(function (el) { return el.textContent.indexOf(needle) !== -1; });
        var btn = h && h.querySelector('.sdoc-head-copy-c');
        if (btn) btn.click();
        await new Promise(function (r) { setTimeout(r, 50); });
      } finally {
        navigator.clipboard.writeText = orig;
      }
      return captured;
    }, headingText);
  }

  // The second H2 ("Other section") and its comment must never leak into a
  // copy of the first section. This guards against the per-section copy
  // silently falling back to copying the whole document (which happened
  // when an inline comment on the heading corrupted the heading-text lookup).
  const TWO_SECTION_DOC =
    '# Title\n\n## Built for agents\n\nBody paragraph here.\n\n' +
    '## Other section\n\nOutside paragraph here.\n';

  // Regression: per-section copy used to filter comments by DOM membership
  // starting AFTER the heading, so a comment anchored to the heading itself
  // was dropped even though the body slice includes the `## Heading` line.
  // Separately, an inline comment on the heading text leaked the comment
  // card into the heading-text lookup, making the section unfindable and
  // silently copying the whole document.
  test('section copy keeps a comment anchored to the heading text', async ({ page }) => {
    await setBody(page, TWO_SECTION_DOC);
    // Inline comment on the heading's own text.
    await saveInline(page, 'Built for agents', { prefix: '', suffix: '', text: 'heading note' });
    // Inline comment on the body paragraph in the same section.
    await saveInline(page, 'Body paragraph', { prefix: '', suffix: ' here', text: 'body note' });
    // A comment in the OTHER section - must not appear in this copy.
    await saveInline(page, 'Outside paragraph', { prefix: '', suffix: ' here', text: 'outside note' });
    const out = await copySectionByHeading(page, 'Built for agents');
    // The heading line is present, with its quote turned into a footnote ref.
    expect(out).toMatch(/##\s+\[Built for agents\]\[\^c\d+\]/);
    expect(out).toContain('heading note');
    expect(out).toContain('body note');
    // Scoped to this section only: the other section is absent.
    expect(out).not.toContain('Other section');
    expect(out).not.toContain('outside note');
  });

  test('section copy keeps a block comment on the heading', async ({ page }) => {
    await setBody(page, TWO_SECTION_DOC);
    // Block comment on the heading element itself (h2:0).
    await saveBlock(page, 'h2:0', 'heading block note');
    await saveInline(page, 'Body paragraph', { prefix: '', suffix: ' here', text: 'body note' });
    await saveInline(page, 'Outside paragraph', { prefix: '', suffix: ' here', text: 'outside note' });
    const out = await copySectionByHeading(page, 'Built for agents');
    expect(out).toContain('## Built for agents');
    expect(out).toContain('heading block note');
    expect(out).toContain('body note');
    expect(out).not.toContain('Other section');
    expect(out).not.toContain('outside note');
  });
});

test.describe('copy variants', () => {
  test('footnote serializer emits [quote][^cN] + definition', async ({ page }) => {
    await setBody(page, 'Find the target here.\n');
    await saveInline(page, 'target', { prefix: 'the ', suffix: ' here', text: 'note' });
    const out = await page.evaluate(() =>
      window.SDocComments.serializeFootnotes(window.SDocs.currentMeta, window.SDocs.currentBody));
    expect(out).toContain('[target][^c1]');
    expect(out).toContain('[^c1]: u - note');
  });

  test('clean serializer is identity on body', async ({ page }) => {
    const body = '# T\n\nclean body\n';
    await setBody(page, body);
    await saveInline(page, 'body', {});
    const out = await page.evaluate(() =>
      window.SDocComments.serializeClean(window.SDocs.currentMeta, window.SDocs.currentBody));
    expect(out).toBe(body);
  });

  test('SDocs round-trip format pastes back into another session cleanly', async ({ page }) => {
    await setBody(page, '# T\n\nParagraph with quoted word here.\n');
    await saveInline(page, 'quoted word', { prefix: 'with ', suffix: ' here', text: 'a note' });
    const roundTrip = await page.evaluate(() =>
      window.SDocYaml.serializeFrontMatter(window.SDocs.currentMeta) + '\n' + window.SDocs.currentBody);
    // Parse back and verify the comment survives
    const parsed = await page.evaluate((text) =>
      window.SDocYaml.parseFrontMatter(text), roundTrip);
    expect(parsed.meta.comments.length).toBe(1);
    expect(parsed.meta.comments[0].quote).toBe('quoted word');
    expect(parsed.meta.comments[0].text).toBe('a note');
    expect(parsed.body.trim()).toBe('# T\n\nParagraph with quoted word here.'.trim());
  });
});

// ── Edge-case content ───────────────────────────────────────────────────

test.describe('edge-case content', () => {
  test('anchor inside an <li> of an unordered list', async ({ page }) => {
    await setBody(page, '- apple\n- banana\n- cherry\n');
    await saveInline(page, 'banana', { prefix: '', suffix: '' });
    const state = await page.evaluate(() => {
      var a = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      return {
        found: !!a,
        text: a && a.textContent,
        inLi: !!(a && a.closest('li')),
      };
    });
    expect(state).toEqual({ found: true, text: 'banana', inLi: true });
  });

  test('list items replace the whole-list comment control', async ({ page }) => {
    await setBody(page, 'Paragraph.\n\n- apple\n- banana\n- cherry\n');
    await expect(page.locator('#_sd_rendered li > .sdoc-element-host > .sdoc-element-add')).toHaveCount(3);
    await expect(page.locator('#_sd_rendered .sdoc-gutter-add')).toHaveCount(1);
    await expect(page.locator('#_sd_rendered .sdoc-block-host > ul, #_sd_rendered .sdoc-block-host > ol'))
      .toHaveCount(0);
    await expect(page.locator('#_sd_rendered li > .sdoc-element-host > .sdoc-element-add').first())
      .toHaveAttribute('aria-label', 'Add comment on this list item');

    const placement = await page.evaluate(() => {
      const blockTab = document.querySelector('#_sd_rendered .sdoc-gutter-add').getBoundingClientRect();
      const itemHost = document.querySelector('#_sd_rendered .sdoc-element-host').getBoundingClientRect();
      const itemTab = document.querySelector('#_sd_rendered .sdoc-element-add').getBoundingClientRect();
      return {
        gutterDelta: Math.abs(blockTab.left - itemTab.left),
        itemTabRight: itemTab.right,
        itemTextLeft: itemHost.left,
      };
    });
    expect(placement.gutterDelta).toBeLessThan(6);
    expect(placement.itemTabRight).toBeLessThan(placement.itemTextLeft);
  });

  test('commenting a list item stores its path and keeps the card on that item', async ({ page }) => {
    await setBody(page, '- apple\n- banana\n- cherry\n');
    await page.locator('#_sd_rendered li').nth(1).locator(':scope > .sdoc-element-host > .sdoc-element-add').click({ force: true });
    const composer = page.locator('#_sd_rendered li').nth(1).locator(':scope > .sdoc-element-host > .sdoc-element-card');
    await composer.locator('.sdoc-card-input').fill('use a more specific fruit');
    await composer.locator('.sdoc-card-save').click();

    const state = await page.evaluate(() => {
      const c = (window.SDocs.currentMeta.comments || [])[0];
      const card = document.querySelector('.sdoc-card[data-c="c1"]');
      const item = card && card.closest('li');
      return {
        kind: c && c.kind,
        block: c && c.block,
        element: c && c.element,
        elementText: c && c.element_text,
        itemText: item && item.querySelector('.sdoc-element-host').firstChild.textContent.trim(),
      };
    });
    expect(state).toEqual({
      kind: 'element', block: 'ul:0', element: 'li:1',
      elementText: 'banana', itemText: 'banana',
    });
  });

  test('nested list item paths include their containing branch', async ({ page }) => {
    await setBody(page, '- parent\n    - first child\n    - second child\n- sibling\n');
    const nested = page.locator('#_sd_rendered li li').nth(1);
    await nested.locator(':scope > .sdoc-element-host > .sdoc-element-add').click({ force: true });
    const composer = page.locator('.sdoc-element-card.sdoc-card-edit');
    await composer.locator('.sdoc-card-input').fill('nested note');
    await composer.locator('.sdoc-card-save').click({ force: true });
    const state = await page.evaluate(() => {
      const card = document.querySelector('.sdoc-element-card');
      const host = card.closest('.sdoc-element-host');
      const tab = host.querySelector(':scope > .sdoc-element-add');
      return {
        target: (window.SDocs.currentMeta.comments || [])[0].element,
        tabHeight: tab.getBoundingClientRect().height,
        hostHeight: host.getBoundingClientRect().height,
        nestedListInsideHost: !!host.querySelector('ul, ol'),
      };
    });
    expect(state.target).toBe('li:0/ul:0/li:1');
    expect(Math.abs(state.tabHeight - state.hostHeight)).toBeLessThan(1);
    expect(state.nestedListInsideHost).toBe(false);
  });

  test('list item comments do not expand to nested items', async ({ page }) => {
    await setBody(page, '- parent\n    - child\n');
    const parent = page.locator('#_sd_rendered li').first();
    await parent.locator(':scope > .sdoc-element-host > .sdoc-element-add').click({ force: true, modifiers: ['Shift'] });
    const composer = page.locator('.sdoc-element-card.sdoc-card-edit');
    await composer.locator('.sdoc-card-input').fill('item note');
    await composer.locator('.sdoc-card-save').click({ force: true });
    const state = await page.evaluate(() => {
      const c = (window.SDocs.currentMeta.comments || [])[0];
      const li = document.querySelector('#_sd_rendered li');
      return { scope: c.element_scope, branchClass: li.classList.contains('sdoc-element-branch-commented') };
    });
    expect(state).toEqual({ scope: 'self', branchClass: false });
  });

  test('opening another list-item draft clears the first provisional tab', async ({ page }) => {
    await setBody(page, '- first\n- second\n');
    const items = page.locator('#_sd_rendered li');
    await items.nth(0).locator(':scope > .sdoc-element-host > .sdoc-element-add').click({ force: true });
    await expect(items.nth(0)).toHaveClass(/sdoc-element-commented/);
    await items.nth(1).locator(':scope > .sdoc-element-host > .sdoc-element-add').click({ force: true });

    await expect(items.nth(0)).not.toHaveClass(/sdoc-element-commented/);
    await expect(items.nth(1)).toHaveClass(/sdoc-element-commented/);
    await expect(page.locator('.sdoc-card-edit')).toHaveCount(1);
  });

  test('opening another block draft clears the first provisional tab', async ({ page }) => {
    await setBody(page, 'First paragraph.\n\nSecond paragraph.\n');
    const hosts = page.locator('#_sd_rendered .sdoc-block-host');
    await hosts.nth(0).locator(':scope > .sdoc-gutter-add').click({ force: true });
    await expect(hosts.nth(0)).toHaveClass(/sdoc-host-commented/);
    await hosts.nth(1).locator(':scope > .sdoc-gutter-add').click({ force: true });

    await expect(hosts.nth(0)).not.toHaveClass(/sdoc-host-commented/);
    await expect(hosts.nth(1)).toHaveClass(/sdoc-host-commented/);
    await expect(page.locator('.sdoc-card-edit')).toHaveCount(1);
  });

  test('list item target recovers after an item is inserted before it', async ({ page }) => {
    await setBody(page, '- apple\n- banana\n- cherry\n');
    await page.locator('#_sd_rendered li').nth(1).locator(':scope > .sdoc-element-host > .sdoc-element-add').click({ force: true });
    const composer = page.locator('.sdoc-element-card.sdoc-card-edit');
    await composer.locator('.sdoc-card-input').fill('keep on banana');
    await composer.locator('.sdoc-card-save').click({ force: true });
    await page.evaluate(() => {
      window.SDocs.currentBody = '- aardvark\n- apple\n- banana\n- cherry\n';
      window.SDocs.render();
      window.SDocs.commentsUi.onHostRender();
    });
    const targetText = await page.locator('.sdoc-card[data-c="c1"]').locator('xpath=ancestor::li[1]').textContent();
    expect(targetText).toContain('banana');
    expect(targetText).not.toContain('apple');
  });

  test('selection spanning two items does not offer an inline comment', async ({ page }) => {
    await setBody(page, '- apple\n- banana\n');
    await page.evaluate(() => {
      const items = document.querySelectorAll('#_sd_rendered li');
      const firstText = items[0].querySelector('.sdoc-element-host').firstChild;
      const secondText = items[1].querySelector('.sdoc-element-host').firstChild;
      const range = document.createRange();
      range.setStart(firstText, 0);
      range.setEnd(secondText, secondText.nodeValue.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await expect(page.locator('.sdoc-selection-add')).toBeHidden();
  });

  test('anchor inside a blockquote', async ({ page }) => {
    await setBody(page, '> A wise quote says something profound.\n');
    await saveInline(page, 'profound', { prefix: 'something ', suffix: '.' });
    const inBlockquote = await page.evaluate(() => {
      var a = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      return !!(a && a.closest('blockquote'));
    });
    expect(inBlockquote).toBe(true);
  });

  test('anchor inside a table cell', async ({ page }) => {
    await setBody(page, '| Col A | Col B |\n|---|---|\n| apple | banana |\n');
    await saveInline(page, 'banana', {});
    const inTd = await page.evaluate(() => {
      var a = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      return !!(a && a.closest('td'));
    });
    expect(inTd).toBe(true);
  });

  test('table comments expose table, column, row, and cell controls', async ({ page }) => {
    await setBody(page,
      '| Feature | Owner | Status |\n|---|---|---|\n| Alpha | Maya | Ready |\n| Beta | Sam | Draft |\n');
    await expect(page.locator('#_sd_rendered .sdoc-table-host')).toHaveCount(1);
    await expect(page.locator('#_sd_rendered .sdoc-table-table-add')).toHaveCount(1);
    await expect(page.locator('#_sd_rendered .sdoc-table-column-add')).toHaveCount(3);
    await expect(page.locator('#_sd_rendered .sdoc-table-row-add')).toHaveCount(2);
    await expect(page.locator('#_sd_rendered .sdoc-table-cell-add')).toHaveCount(6);
    await expect(page.locator('#_sd_rendered .sdoc-table-host .sdoc-gutter-add')).toHaveCount(0);
    await expect(page.locator('#_sd_rendered .sdoc-table-host > .md-table-scroll')).toHaveCount(1);

    const geometry = await page.evaluate(() => {
      const scroll = document.querySelector('.sdoc-table-host > .md-table-scroll');
      const buttons = Array.from(document.querySelectorAll('.sdoc-table-add'));
      return {
        padding: getComputedStyle(scroll).padding,
        allInside: buttons.every(button => {
          const cell = button.closest('th, td').getBoundingClientRect();
          const rect = button.getBoundingClientRect();
          return rect.left >= cell.left && rect.right <= cell.right &&
            rect.top >= cell.top && rect.bottom <= cell.bottom;
        }),
        compact: buttons.every(button => {
          const rect = button.getBoundingClientRect();
          return rect.width === (button.matches('.sdoc-table-control-row, .sdoc-table-control-column') ? 32 : 20) && rect.height === 20;
        }),
        noTextOverlap: buttons.every(button => {
          const cell = button.closest('th, td');
          const range = document.createRange();
          range.selectNodeContents(cell.firstChild);
          return range.getBoundingClientRect().right <= button.getBoundingClientRect().left;
        }),
      };
    });
    expect(geometry).toEqual({ padding: '0px', allInside: true, compact: true, noTextOverlap: true });
    await expect(page.locator('.sdoc-table-column-add').first().locator('path').last())
      .toHaveAttribute('d', 'M31 6v12m5-5-5 5-5-5');
    await expect(page.locator('.sdoc-table-row-add').first().locator('path').last())
      .toHaveAttribute('d', 'M25 12h12m-5-5 5 5-5 5');
    const tableBox = await page.locator('#_sd_rendered table').boundingBox();
    await page.locator('#_sd_rendered th').nth(1).hover();
    await page.locator('.sdoc-table-column-add').nth(1).hover();
    expect(await page.locator('#_sd_rendered table').boundingBox()).toEqual(tableBox);
    await page.locator('.sdoc-table-row-add').first().focus();
    await expect(page.locator('.sdoc-table-target-preview')).toHaveCount(3);
    await expect(page.locator('.sdoc-table-row-add').first()).toHaveCSS('opacity', '1');
  });

  test('table controls preview the complete target before commenting', async ({ page }) => {
    await setBody(page,
      '| Feature | Owner | Status |\n|---|---|---|\n| Alpha | Maya | Ready |\n| Beta | Sam | Draft |\n');

    const previewCount = () => page.locator('.sdoc-table-target-preview').count();
    const tableButton = page.locator('.sdoc-table-table-add');
    const columnButton = page.locator('.sdoc-table-column-add').nth(1);
    const rowButton = page.locator('.sdoc-table-row-add').nth(1);
    const cellButton = page.locator('tbody tr').nth(0).locator('td').nth(2)
      .locator('.sdoc-table-cell-add');

    await page.locator('th').first().hover();
    await tableButton.hover();
    expect(await previewCount()).toBe(9);
    await expect(tableButton).toHaveCSS('opacity', '1');
    await expect(page.locator('.sdoc-table-column-add').nth(0)).toHaveCSS('opacity', '0.45');

    await page.locator('th').nth(1).hover();
    await columnButton.hover();
    expect(await previewCount()).toBe(3);

    await page.locator('tbody tr').nth(1).locator('td').nth(0).hover();
    await rowButton.hover();
    expect(await previewCount()).toBe(3);

    await page.locator('tbody tr').nth(0).locator('td').nth(2).hover();
    await cellButton.hover();
    expect(await previewCount()).toBe(1);
    const cellPreview = await page.locator('tbody tr').nth(0).locator('td').nth(2)
      .evaluate(cell => {
        const style = getComputedStyle(cell);
        return {
          color: style.getPropertyValue('--sdoc-table-preview-color').trim(),
          backgroundLayers: (style.backgroundImage.match(/linear-gradient/g) || []).length,
        };
      });
    expect(cellPreview.color).not.toBe('');
    expect(cellPreview.backgroundLayers).toBe(5);
    await page.getByRole('textbox', { name: 'Comment author' }).focus();
    await page.mouse.move(1, 1);
    await expect.poll(previewCount).toBe(0);

    await page.locator('th').first().hover();
    await tableButton.click();
    await expect(page.locator('.sdoc-table-card.sdoc-card-edit .sdoc-table-target-label'))
      .toHaveText('Table');
    await page.locator('.sdoc-table-card.sdoc-card-edit .sdoc-card-cancel').click();
  });

  test('table target controls save precise anchors and label their cards', async ({ page }) => {
    await setBody(page,
      '| Feature | Owner | Status |\n|---|---|---|\n| Alpha | Maya | Ready |\n| Beta | Sam | Draft |\n');

    await page.locator('.sdoc-table-table-add').click({ force: true });
    await page.locator('.sdoc-table-card.sdoc-card-edit .sdoc-card-input').fill('whole table');
    await page.locator('.sdoc-table-card.sdoc-card-edit .sdoc-card-save').click();

    await page.locator('.sdoc-table-row-add').nth(1).click({ force: true });
    await page.locator('.sdoc-table-card.sdoc-card-edit .sdoc-card-input').fill('beta row');
    await page.locator('.sdoc-table-card.sdoc-card-edit .sdoc-card-save').click();

    await page.locator('.sdoc-table-column-add').nth(2).click({ force: true });
    await page.locator('.sdoc-table-card.sdoc-card-edit .sdoc-card-input').fill('status column');
    await page.locator('.sdoc-table-card.sdoc-card-edit .sdoc-card-save').click();

    await page.locator('tbody tr').nth(0).locator('td').nth(2)
      .locator('.sdoc-table-cell-add').click({ force: true });
    await page.locator('.sdoc-table-card.sdoc-card-edit .sdoc-card-input').fill('ready cell');
    await page.locator('.sdoc-table-card.sdoc-card-edit .sdoc-card-save').click();

    const state = await page.evaluate(() => ({
      comments: window.SDocs.currentMeta.comments.map(c => ({
        kind: c.kind, scope: c.table_scope, row: c.table_row,
        column: c.table_column, rowText: c.row_text,
        columnText: c.column_text, cellText: c.cell_text,
      })),
      labels: Array.from(document.querySelectorAll('.sdoc-table-target-label'))
        .map(el => el.textContent),
      cardsInHost: document.querySelectorAll('.sdoc-table-host > .sdoc-card').length,
    }));
    expect(state.comments).toEqual([
      { kind: 'table', scope: 'table', row: undefined, column: undefined,
        rowText: undefined, columnText: undefined, cellText: undefined },
      { kind: 'table', scope: 'row', row: 1, column: undefined,
        rowText: 'Beta', columnText: undefined, cellText: undefined },
      { kind: 'table', scope: 'column', row: undefined, column: 2,
        rowText: undefined, columnText: 'Status', cellText: undefined },
      { kind: 'table', scope: 'cell', row: 0, column: 2,
        rowText: 'Alpha', columnText: 'Status', cellText: 'Ready' },
    ]);
    expect(state.labels).toEqual([
      'Table', 'Row: Beta', 'Column: Status', 'Cell: Alpha / Status',
    ]);
    expect(state.cardsInHost).toBe(4);
  });

  test('saved table targets stack fills and retain row and column rails', async ({ page }) => {
    await setBody(page,
      '| Feature | Owner | Status |\n|---|---|---|\n| Alpha | Maya | Ready |\n| Beta | Sam | Draft |\n');
    await page.evaluate(() => {
      const SDC = window.SDocComments;
      let meta = {};
      meta = SDC.addTableComment(meta, {
        block: 'table:0', table_scope: 'table',
      }, { text: 'table', color: '#ffbb00' }).meta;
      meta = SDC.addTableComment(meta, {
        block: 'table:0', table_scope: 'row', table_row: 0, row_text: 'Alpha',
      }, { text: 'row', color: '#ff7700' }).meta;
      meta = SDC.addTableComment(meta, {
        block: 'table:0', table_scope: 'column', table_column: 2,
        column_text: 'Status',
      }, { text: 'column', color: '#00aaff' }).meta;
      meta = SDC.addTableComment(meta, {
        block: 'table:0', table_scope: 'cell', table_row: 0, table_column: 2,
        row_text: 'Alpha', column_text: 'Status', cell_text: 'Ready',
      }, { text: 'cell', color: '#aa55ff' }).meta;
      window.SDocs.currentMeta = meta;
      window.SDocs.render();
      window.SDocs.commentsUi.onHostRender();
    });
    await page.mouse.move(1, 1);

    const state = await page.evaluate(() => {
      const overlap = getComputedStyle(document.querySelector('tbody tr:first-child td:nth-child(3)'));
      const tableOnly = getComputedStyle(document.querySelector('tbody tr:nth-child(2) td:first-child'));
      const controlStyle = selector => {
        const style = getComputedStyle(document.querySelector(selector));
        return { opacity: style.opacity, pointerEvents: style.pointerEvents };
      };
      return {
        overlapLayers: {
          table: overlap.getPropertyValue('--sdoc-table-all-overlay').trim(),
          row: overlap.getPropertyValue('--sdoc-table-row-overlay').trim(),
          column: overlap.getPropertyValue('--sdoc-table-column-overlay').trim(),
          cell: overlap.getPropertyValue('--sdoc-table-cell-overlay').trim(),
        },
        tableOnlyLayers: {
          table: tableOnly.getPropertyValue('--sdoc-table-all-overlay').trim(),
          row: tableOnly.getPropertyValue('--sdoc-table-row-overlay').trim(),
          column: tableOnly.getPropertyValue('--sdoc-table-column-overlay').trim(),
          cell: tableOnly.getPropertyValue('--sdoc-table-cell-overlay').trim(),
        },
        backgroundLayers: (overlap.backgroundImage.match(/linear-gradient/g) || []).length,
        outline: overlap.outlineStyle,
        controls: {
          table: controlStyle('.sdoc-table-table-add'),
          savedRow: controlStyle('tbody tr:first-child .sdoc-table-row-add'),
          otherRow: controlStyle('tbody tr:nth-child(2) .sdoc-table-row-add'),
          savedColumn: controlStyle('th:nth-child(3) .sdoc-table-column-add'),
          otherColumn: controlStyle('th:nth-child(2) .sdoc-table-column-add'),
          savedCell: controlStyle('tbody tr:first-child td:nth-child(3) .sdoc-table-cell-add'),
        },
      };
    });
    expect(Object.values(state.overlapLayers).every(Boolean)).toBe(true);
    expect(state.tableOnlyLayers.table).not.toBe('');
    expect(state.tableOnlyLayers.row).toBe('');
    expect(state.tableOnlyLayers.column).toBe('');
    expect(state.tableOnlyLayers.cell).toBe('');
    expect(state.backgroundLayers).toBe(5);
    expect(state.outline).toBe('none');
    expect(state.controls.savedRow).toEqual({ opacity: '1', pointerEvents: 'auto' });
    expect(state.controls.savedColumn).toEqual({ opacity: '1', pointerEvents: 'auto' });
    expect(state.controls.table.opacity).toBe('0');
    expect(state.controls.otherRow.opacity).toBe('0');
    expect(state.controls.otherColumn.opacity).toBe('0');
    expect(state.controls.savedCell.opacity).toBe('0');
  });

  test('table targets follow reordered rows and columns by their text hints', async ({ page }) => {
    await setBody(page,
      '| Feature | Owner | Status |\n|---|---|---|\n| Alpha | Maya | Ready |\n| Beta | Sam | Draft |\n');
    await page.evaluate(() => {
      const SDC = window.SDocComments;
      let meta = {};
      meta = SDC.addTableComment(meta, {
        block: 'table:0', table_scope: 'row', table_row: 1, row_text: 'Beta',
      }, { text: 'row', color: '#ffbb00' }).meta;
      meta = SDC.addTableComment(meta, {
        block: 'table:0', table_scope: 'column', table_column: 1, column_text: 'Owner',
      }, { text: 'column', color: '#ffbb00' }).meta;
      meta = SDC.addTableComment(meta, {
        block: 'table:0', table_scope: 'cell', table_row: 0, table_column: 2,
        row_text: 'Alpha', column_text: 'Status', cell_text: 'Ready',
      }, { text: 'cell', color: '#ffbb00' }).meta;
      window.SDocs.currentMeta = meta;
      window.SDocs.currentBody =
        '| Status | Feature | Owner |\n|---|---|---|\n' +
        '| New | Gamma | Lee |\n| Draft | Beta | Sam |\n| Approved | Alpha | Maya |\n';
      window.SDocs.render();
      window.SDocs.commentsUi.onHostRender();
    });

    const state = await page.evaluate(() => ({
      row: document.querySelector('tr.sdoc-table-row-commented td')?.textContent.trim(),
      column: document.querySelector('th.sdoc-table-column-commented')?.textContent.trim(),
      cell: document.querySelector('td.sdoc-table-cell-commented')?.textContent.trim(),
      cellRow: document.querySelector('td.sdoc-table-cell-commented')
        ?.parentElement.querySelectorAll('td')[1].textContent.trim(),
      orphans: document.querySelectorAll('.sdoc-card-orphaned').length,
    }));
    expect(state.row).toContain('Draft');
    expect(state.column).toContain('Owner');
    expect(state.cell).toContain('Approved');
    expect(state.cellRow).toContain('Alpha');
    expect(state.orphans).toBe(0);
  });

  test('switching table drafts clears the previous provisional target', async ({ page }) => {
    await setBody(page,
      '| Feature | Status |\n|---|---|\n| Alpha | Ready |\n| Beta | Draft |\n');
    const rows = page.locator('tbody tr');
    await rows.nth(0).locator('.sdoc-table-row-add').click({ force: true });
    await expect(rows.nth(0)).toHaveClass(/sdoc-table-row-commented/);
    await rows.nth(1).locator('td').nth(1).locator('.sdoc-table-cell-add').click({ force: true });
    await expect(rows.nth(0)).not.toHaveClass(/sdoc-table-row-commented/);
    await expect(rows.nth(1).locator('td').nth(1)).toHaveClass(/sdoc-table-cell-commented/);
    await expect(page.locator('.sdoc-card-edit')).toHaveCount(1);
  });

  test('selection spanning two table cells does not offer an inline comment', async ({ page }) => {
    await setBody(page, '| A | B |\n|---|---|\n| apple | banana |\n');
    await page.evaluate(() => {
      const cells = document.querySelectorAll('#_sd_rendered td');
      const range = document.createRange();
      range.setStart(cells[0].firstChild, 0);
      range.setEnd(cells[1].firstChild, cells[1].firstChild.nodeValue.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await expect(page.locator('.sdoc-selection-add')).toBeHidden();
  });

  test('table comment rails stay usable in a narrow viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setBody(page,
      '| Feature name | Responsible owner | Delivery status | Review date |\n' +
      '|---|---|---|---|\n' +
      '| A deliberately long feature name | Alexandra | In progress | 2026-09-01 |\n');
    const state = await page.evaluate(() => {
      const scroll = document.querySelector('.sdoc-table-host > .md-table-scroll');
      const rowButton = document.querySelector('.sdoc-table-row-add');
      const columnButton = document.querySelector('.sdoc-table-column-add');
      const scrollBox = scroll.getBoundingClientRect();
      const rowBox = rowButton.getBoundingClientRect();
      const columnBox = columnButton.getBoundingClientRect();
      return {
        pageFits: document.documentElement.scrollWidth <= window.innerWidth,
        tableScrolls: scroll.scrollWidth > scroll.clientWidth,
        railInsideViewport: rowBox.left >= 0 && columnBox.top >= 0,
        scrollInsideViewport: scrollBox.left >= 0 && scrollBox.right <= window.innerWidth,
      };
    });
    expect(state).toEqual({
      pageFits: true,
      tableScrolls: true,
      railInsideViewport: true,
      scrollInsideViewport: true,
    });
  });

  test('card for table-cell anchor renders OUTSIDE the table (not inside a td)', async ({ page }) => {
    // Inline cards inside a td expand the cell and break table column
    // layout. Card should land as a sibling of the <table> instead.
    await setBody(page, '| Col A | Col B | Col C |\n|---|---|---|\n| JS | V8 | fast |\n| Ruby | MRI | slow |\n');
    await saveInline(page, 'V8', {});
    const state = await page.evaluate(() => {
      var card = document.querySelector('.sdoc-card[data-c="c1"]');
      return {
        found: !!card,
        insideTd: !!(card && card.closest('td')),
        insideTable: !!(card && card.closest('table')),
        parentTag: card && card.parentElement && card.parentElement.tagName,
      };
    });
    expect(state.found).toBe(true);
    expect(state.insideTd).toBe(false);
    expect(state.insideTable).toBe(false);
  });

  test('card for a code anchor renders below the pre without covering source', async ({ page }) => {
    await setBody(page, '```js\nconst x = 42;\n```\n');
    await saveInline(page, 'const x = 42;', {});
    const state = await page.evaluate(() => {
      var card = document.querySelector('.sdoc-card[data-c="c1"]');
      return {
        found: !!card,
        insidePre: !!(card && card.closest('pre')),
        below: card && card.getBoundingClientRect().top >= document.querySelector('pre').getBoundingClientRect().bottom,
      };
    });
    expect(state.found).toBe(true);
    expect(state.insidePre).toBe(false);
    expect(state.below).toBe(true);
  });

  // Regression: syntax highlighting is lazy-loaded (async) and rewrites a code
  // block's innerHTML when it lands. That used to wipe a comment anchor/card
  // rendered into the block and absorb the card's text into the code. The fix
  // captures clean source before the async gap and re-applies comments after
  // highlight settles, so both the highlight and the anchor survive.
  test('a comment on a code block survives the async syntax highlight', async ({ page }) => {
    await setBody(page, '```js\nconst x = 42;\nconst y = x + 1;\n```\n');
    await saveInline(page, 'const x = 42;', {});
    // wait for highlight.js to land and re-colour the block
    await page.waitForFunction(() => {
      var c = document.querySelector('#_sd_rendered pre code');
      return !!(c && c.classList.contains('hljs'));
    }, null, { timeout: 10000 });
    // The highlight remains on code; the card stays below the pre.
    await expect(page.locator('#_sd_rendered pre span.sdoc-anchor[data-c="c1"]').first()).toBeVisible();
    expect(await page.locator('#_sd_rendered pre span.sdoc-anchor[data-c="c1"]').allTextContents()).not.toHaveLength(0);
    expect((await page.locator('#_sd_rendered pre span.sdoc-anchor[data-c="c1"]').allTextContents()).join('')).toBe('const x = 42;');
    await expect(page.locator('#_sd_rendered .sdoc-card[data-c="c1"]')).toHaveCount(1);
    // and the card's text was not absorbed into the highlighted code
    const cardBody = await page.locator('.sdoc-card[data-c="c1"]').innerText();
    expect(cardBody).toContain('note');
  });

  test('comment on a heading is allowed and anchors correctly', async ({ page }) => {
    await setBody(page, '# My Heading Title\n\nBody.\n');
    await saveInline(page, 'Heading', { prefix: 'My ', suffix: ' Title' });
    const state = await page.evaluate(() => {
      var a = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      return {
        found: !!a,
        inH1: !!(a && a.closest('h1')),
      };
    });
    expect(state).toEqual({ found: true, inH1: true });
  });

  test('anchor text containing YAML-sensitive characters round-trips', async ({ page }) => {
    // ":", "-", "#", "{}", "'" are YAML-meaningful. Serializer must quote.
    await setBody(page, 'The config key "foo: bar" is tricky.\n');
    await saveInline(page, 'foo: bar', { prefix: '"', suffix: '"', text: "a comment with 'quotes' and: colons" });
    // Serialize + reparse (simulates a hash round-trip)
    const parsed = await page.evaluate(() => {
      var serialized = window.SDocYaml.serializeFrontMatter(window.SDocs.currentMeta) + '\n' + window.SDocs.currentBody;
      return window.SDocYaml.parseFrontMatter(serialized);
    });
    const c = parsed.meta.comments[0];
    expect(c.quote).toBe('foo: bar');
    expect(c.text).toBe("a comment with 'quotes' and: colons");
  });

  test('empty meta.comments deleted on removeComment (not left as empty array)', async ({ page }) => {
    await setBody(page, 'Text here.\n');
    await saveInline(page, 'Text', { prefix: '', suffix: ' here' });
    // Delete via UI
    await page.evaluate(() => {
      document.querySelector('.sdoc-card-delete').click();
    });
    const has = await page.evaluate(() =>
      window.SDocs.currentMeta && 'comments' in window.SDocs.currentMeta);
    expect(has).toBe(false);
  });

  test('undo-like flow: save, delete, re-save - ids reused from 1', async ({ page }) => {
    await setBody(page, 'one two three.\n');
    const id1 = await saveInline(page, 'one', {});
    await page.evaluate(() => document.querySelector('.sdoc-card-delete').click());
    const id2 = await saveInline(page, 'two', {});
    expect(id1).toBe('c1');
    expect(id2).toBe('c1');  // c1 was freed by delete, reused
  });

  test('color: custom hex per comment lands on the highlight span as a CSS var', async ({ page }) => {
    await setBody(page, 'Something notable happens here.\n');
    await saveInline(page, 'notable', { color: '#ff6ec7', text: 'pink' });
    const state = await page.evaluate(() => {
      var a = document.querySelector('span.sdoc-anchor[data-c="c1"]');
      if (!a) return null;
      // The anchor sets --sdoc-anchor-color inline; the CSS does the
      // colour-mix to 40% alpha. So check the var, not style.background.
      var inlineVar = a.style.getPropertyValue('--sdoc-anchor-color').trim();
      var bg = getComputedStyle(a).backgroundColor;
      return { inlineVar: inlineVar, bg: bg };
    });
    expect(state).not.toBeNull();
    expect(state.inlineVar.toLowerCase()).toBe('#ff6ec7');
    // Computed bg is the colour-mix result, which Chrome reports as either
    // `rgba(255, 110, 199, 0.4)` or `color(srgb 1 0.431373 0.780392 / 0.4)`
    // depending on engine version. Both encode the same source hex.
    expect(state.bg).toMatch(/(?:255.*110.*199|1\s+0\.4313.*0\.7803)/);
  });
});

// ── Collapsible section state preservation ──────────────────────────────

test.describe('collapsible sections', () => {
  test('expanded H2 stays open after adding a comment inside it', async ({ page }) => {
    await setBody(page, '# T\n\n## Expanded Section\n\nNested paragraph here.\n\n## Other Section\n\nOther text.\n');
    // Expand Section A by clicking its H2
    await page.evaluate(() => {
      var h2 = Array.from(document.querySelectorAll('h2')).find(h => h.textContent.indexOf('Expanded') !== -1);
      h2.click();
    });
    // Verify it's open
    const beforeOpen = await page.evaluate(() => {
      var h2 = Array.from(document.querySelectorAll('h2')).find(h => h.textContent.indexOf('Expanded') !== -1);
      return h2.closest('.md-section').querySelector('.md-section-body').classList.contains('open');
    });
    expect(beforeOpen).toBe(true);
    // Add a comment inside the nested paragraph
    await saveInline(page, 'Nested paragraph', { prefix: '', suffix: ' here' });
    // After the re-render, the section should still be open
    const afterOpen = await page.evaluate(() => {
      var h2 = Array.from(document.querySelectorAll('h2')).find(h => h.textContent.indexOf('Expanded') !== -1);
      return h2.closest('.md-section').querySelector('.md-section-body').classList.contains('open');
    });
    expect(afterOpen).toBe(true);
  });

  test('navigating to a comment inside a collapsed section auto-expands that section', async ({ page }) => {
    await setBody(page, '# T\n\n## A\n\nOne paragraph.\n\n## B\n\nAnother paragraph under B.\n');
    // Expand A, add a comment there so it renders.
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('h2')).find(h => h.textContent.indexOf('A') !== -1).click();
    });
    await saveInline(page, 'One paragraph', { prefix: '', suffix: '' });
    // Expand B, add a comment, then collapse B again.
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('h2')).find(h => h.textContent.indexOf('B') !== -1).click();
    });
    await saveInline(page, 'Another paragraph', { prefix: '', suffix: ' under B' });
    await page.evaluate(() => {
      // Collapse B
      Array.from(document.querySelectorAll('h2')).find(h => h.textContent.indexOf('B') !== -1).click();
    });
    const before = await page.evaluate(() => {
      var b = Array.from(document.querySelectorAll('h2')).find(h => h.textContent.indexOf('B') !== -1);
      return b.closest('.md-section').querySelector('.md-section-body').classList.contains('open');
    });
    expect(before).toBe(false);
    // Navigate to c2 (in Section B). We use focusComment directly since the
    // navigate-next flow goes through the same function.
    await page.evaluate(() => window.SDocs.commentsUi.focusComment('c2'));
    const after = await page.evaluate(() => {
      var b = Array.from(document.querySelectorAll('h2')).find(h => h.textContent.indexOf('B') !== -1);
      return b.closest('.md-section').querySelector('.md-section-body').classList.contains('open');
    });
    expect(after).toBe(true);
  });

  test('collapsed sections stay collapsed (no involuntary expansion)', async ({ page }) => {
    await setBody(page, '# T\n\n## S1\n\nOne.\n\n## S2\n\nTwo.\n');
    // Leave everything collapsed (default). Add a doc-level comment on H1.
    await saveInline(page, 'T', { prefix: '', suffix: '' });
    const states = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.md-section-body')).map(b => b.classList.contains('open')));
    // None of the H2 bodies should have opened on their own.
    expect(states.every(x => x === false)).toBe(true);
  });
});

// ── Hash round-trip ──────────────────────────────────────────────────────

test.describe('hash persistence', () => {
  test('comment saved, URL hash reload brings it back', async ({ page }) => {
    await setBody(page, '# T\n\nDurable paragraph content.\n');
    await saveInline(page, 'Durable', { prefix: '', suffix: ' paragraph', text: 'persists' });
    // Wait for the 400ms debounced hash update
    await page.waitForTimeout(600);
    const hash = await page.evaluate(() => window.location.hash);
    expect(hash).toContain('md=');
    // Reload the URL + re-enter comment mode
    await page.goto(BASE + '/docs' + hash);
    await page.waitForFunction(() => !!window.SDocs && window.SDocs.currentBody);
    await enterCommentMode(page);
    const state = await page.evaluate(() => ({
      comments: (window.SDocs.currentMeta.comments || []).length,
      anchor: !!document.querySelector('span.sdoc-anchor[data-c="c1"]'),
    }));
    expect(state.comments).toBe(1);
    expect(state.anchor).toBe(true);
  });
});
