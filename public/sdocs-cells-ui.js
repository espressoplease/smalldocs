// sdocs-cells-ui.js - browser renderer for ```cells fenced blocks.
//
// ONE rendering technique, dialled up. buildGrid() turns a cell model
// (from window.SDocCells) into a CSS-grid of cell elements: a corner, a
// row of column letters, a column of row numbers, and the data cells.
// This same function is what the fullscreen view and the future editor
// reuse - "inline", "fullscreen", and "editable" are the same drawing in
// a different container with a different flag, never a different renderer.
//
// Why CSS grid and not a <table>: a table can only render every row at
// once, so the day a sheet gets large you are forced into a second
// technique and a seam appears. A grid of cells positioned from the model
// scales to a windowed (virtualized) draw without changing the model or
// this component's contract.
//
// Security: cell text is set via textContent only. There is no innerHTML
// path for user content, so a ```cells block cannot inject markup. Plain
// text in, plain text painted.
//
// Runs after marked + DOMPurify, hooked from sdocs-app.js render() the same
// way charts / mermaid / forms are.
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (root) {
    root.SDocCellsUI = api;
    // The application keeps its existing window.SDocs adapter. SDK customers
    // call create() with an instance-owned state object instead.
    if (root.SDocs && root.SDocCells && root.SDocCellsFormula && root.SDocCellsController) {
      api.installProduction(root);
    }
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  function create(options) {
  options = options || {};
  var window = options.window;
  var document = options.document || (window && window.document);
  var S = options.state || {};
  var CELLS = options.cells;
  var FORMULA = options.formula;
  var CELLS_CONTROLLER = options.controller;
  if (!window || !document) throw new Error('Cells UI requires window and document');
  if (!CELLS) throw new Error('Cells UI requires the cells model');
  if (!FORMULA) throw new Error('Cells UI requires the formula engine');
  if (!CELLS_CONTROLLER) throw new Error('Cells UI requires the workbook controller');
  var navigator = options.navigator || window.navigator;
  var ResizeObserver = options.ResizeObserver || window.ResizeObserver;
  var requestAnimationFrame = options.requestAnimationFrame || window.requestAnimationFrame;
  var cancelAnimationFrame = options.cancelAnimationFrame || window.cancelAnimationFrame;
  var setTimeout = options.setTimeout || window.setTimeout.bind(window);
  var Blob = options.Blob || window.Blob;
  var URL = options.URL || window.URL;
  var capabilities = options.capabilities || {};
  var controls = options.controls || {};
  var resizeClassTarget = options.resizeClassTarget || document.body;
  var sizeObservers = [];
  var pendingFrames = [];
  var activeResizeCleanups = [];
  var selection = options.selection || null;
  var selectionCleanups = [];
  var gridReleases = [];
  var destroyed = false;
  function enabled(name) {
    return controls[name] !== false && capabilities[name] !== false;
  }
  function isActive() {
    return !destroyed && (!options.isActive || options.isActive());
  }
  function setKnownHTML(element, html) {
    if (typeof options.setKnownHTML === 'function') options.setKnownHTML(element, html);
    else element.innerHTML = html;
  }
  function replaceSvg(svg, html) {
    var holder = document.createElement('span');
    setKnownHTML(holder, html);
    if (holder.firstElementChild) svg.replaceWith(holder.firstElementChild);
  }
  function queueFrame(fn) {
    if (typeof requestAnimationFrame !== 'function') { fn(); return function () {}; }
    var active = true;
    var id = requestAnimationFrame(function () {
      var index = pendingFrames.indexOf(id);
      if (index >= 0) pendingFrames.splice(index, 1);
      if (active && !destroyed) fn();
    });
    pendingFrames.push(id);
    return function () {
      if (!active) return;
      active = false;
      var index = pendingFrames.indexOf(id);
      if (index >= 0) pendingFrames.splice(index, 1);
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame.call(window, id);
    };
  }

  function removeTracked(list, value) {
    var index = list.indexOf(value);
    if (index >= 0) list.splice(index, 1);
  }

  function createGridRelease(wrapper) {
    var cleanups = [];
    var released = false;
    function add(cleanup) {
      if (typeof cleanup !== 'function') return cleanup;
      if (released) cleanup(); else cleanups.push(cleanup);
      return cleanup;
    }
    function release() {
      if (released) return;
      released = true;
      for (var i = cleanups.length - 1; i >= 0; i--) {
        try { cleanups[i](); } catch (_) {}
      }
      cleanups.length = 0;
      removeTracked(gridReleases, release);
      if (wrapper._cellsRelease === release) delete wrapper._cellsRelease;
      if (wrapper._cellsAddCleanup === add) delete wrapper._cellsAddCleanup;
      delete wrapper._cellsRepaint;
      delete wrapper._cellsSizeScroller;
      delete wrapper._cellsViewOriginal;
      delete wrapper._cellsViewEdited;
      delete wrapper._cellsMarkEdited;
    }
    wrapper._cellsRelease = release;
    wrapper._cellsAddCleanup = add;
    gridReleases.push(release);
    return { add: add, release: release, isReleased: function () { return released; } };
  }
  function selectionInstance() {
    return selection || S.__cellsSelectionInstance || null;
  }

  // Fullscreen editing and Excel export are heavier, optional capabilities.
  // Keep the inline grid small, then load each feature on first use. Reuse this
  // file's cache-busting query so a deploy cannot combine old lazy modules with
  // a new cells UI. Both layers are single-flight: repeated clicks share one
  // request, while a failed request can be retried.
  var SELF_V = options.assetVersion != null
    ? String(options.assetVersion)
    : ((document.currentScript && (document.currentScript.src.split('?')[1] || '')) || '');
  var lazyScripts = {};
  var lazyFeatures = {};

  function loadLazyScript(file, ready) {
    if (ready()) return Promise.resolve();
    if (lazyScripts[file]) return lazyScripts[file];
    lazyScripts[file] = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = '/public/' + file + (SELF_V ? '?' + SELF_V : '');
      script.async = true;
      script.onload = function () {
        if (ready()) resolve();
        else {
          script.remove();
          reject(new Error(file + ' loaded without registering its feature'));
        }
      };
      script.onerror = function () {
        script.remove();
        reject(new Error('Could not load ' + file));
      };
      document.head.appendChild(script);
    }).catch(function (err) {
      delete lazyScripts[file];
      throw err;
    });
    return lazyScripts[file];
  }

  function loadCellsFeature(name) {
    if (typeof options.loadFeature === 'function') return options.loadFeature(name);
    if (name === 'xlsx' && window.SDocCellsXlsx) return Promise.resolve(window.SDocCellsXlsx);
    if (name === 'focus' && S.cellsFocus && S.cellsEdit) return Promise.resolve(S.cellsFocus);
    if (lazyFeatures[name]) return lazyFeatures[name];
    if (name === 'xlsx') {
      lazyFeatures[name] = loadLazyScript('sdocs-cells-xlsx.js', function () {
        return !!window.SDocCellsXlsx;
      }).then(function () { return window.SDocCellsXlsx; });
    } else if (name === 'focus') {
      lazyFeatures[name] = Promise.all([
        loadLazyScript('sdocs-cells-edit.js', function () { return !!window.SDocCellsEdit; }),
        loadLazyScript('sdocs-cells-focus.js', function () { return !!window.SDocCellsFocus; }),
      ]).then(function () {
        window.SDocCellsEdit.installProduction(window);
        return window.SDocCellsFocus.installProduction(window);
      });
    } else {
      return Promise.reject(new Error('Unknown cells feature: ' + name));
    }
    lazyFeatures[name] = lazyFeatures[name].catch(function (err) {
      delete lazyFeatures[name];
      throw err;
    });
    return lazyFeatures[name];
  }
  S.loadCellsFeature = loadCellsFeature;

  function runLazyAction(button, feature, action) {
    if (!isActive()) return;
    var title = button.title;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    loadCellsFeature(feature).then(function (value) {
      if (!isActive() || !button.isConnected) return;
      return action(value);
    }).catch(function (err) {
      if (!isActive() || !button.isConnected) return;
      button.title = 'Could not load this spreadsheet feature. Try again.';
      if (window.console && console.error) console.error(err);
    }).then(function () {
      if (!button.isConnected) return;
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (button.title !== title) {
        setTimeout(function () { button.title = title; }, 2500);
      }
    });
  }

  // A tab name lives in the fence info string: ```cells Sales. marked keeps
  // only the first word ("cells") as the language class and drops the rest,
  // so normalise the name into the block body as a `sdoc-cells: name=...`
  // directive (which parseCells already peels) before marked renders. This
  // runs on the real code tokens marked produced, so it is robust to nesting,
  // ~~~ fences, and indentation - no fragile DOM-order matching. The quoted
  // value lets a multi-word name survive the directive parser.
  if (options.installMarkedExtension !== false && typeof window.marked !== 'undefined' && window.marked && typeof window.marked.use === 'function') {
    window.marked.use({
      walkTokens: function (token) {
        if (token.type !== 'code' || !token.lang) return;
        var m = /^cells[ \t]+(\S.*)$/.exec(token.lang);
        if (!m) return;
        var info = CELLS.parseFenceInfo(m[1]);
        var name = String(info.name || '').replace(/"/g, '');
        var wb = String(info.workbook || '').replace(/"/g, '');
        token.lang = 'cells';
        var dir = 'sdoc-cells: name="' + name + '"';
        if (wb) dir += ' workbook="' + wb + '"';
        token.text = dir + '\n' + token.text;
      },
    });
  }

  // A space-reserving (always-on) scrollbar leaves the last row open above
  // its strip; an overlay scrollbar (or none) does not. We close the last
  // row with a CSS line ONLY in the reserving case (.has-xscroll), else the
  // line would double the wrapper border. offsetHeight - clientHeight is the
  // reserved scrollbar height: >0 means the strip exists. One shared
  // observer; it unobserves scrollers once they detach so re-renders don't
  // leak (removal fires a 0-size entry, which is where we drop them).
  var overflowRO = (typeof ResizeObserver !== 'undefined')
    ? new ResizeObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          var el = entries[i].target;
          if (!el.isConnected) { overflowRO.unobserve(el); continue; }
          var wrap = el.closest('.sdoc-cells');
          if (wrap) wrap.classList.toggle('has-xscroll', (el.offsetHeight - el.clientHeight) > 0);
        }
      })
    : null;

  // Caps - the DoS surface for a fenced block fed by untrusted document text.
  var SOURCE_BYTE_CAP = 256 * 1024; // per-block source size
  var DOC_BLOCK_CAP = 50;           // per-document ```cells block count
  var MAX_COLS = 200;               // widest grid we paint inline
  var MAX_CELLS = 5000;             // total painted cells (rows * cols)
  var MAX_COLS_FULL = 1000;         // fullscreen: room for the whole sheet
  var MAX_CELLS_FULL = 60000;       // fullscreen cap (true virtualization is later)
  var cellsController = CELLS_CONTROLLER.createController({
    cells: CELLS,
    formula: FORMULA,
    limits: { sourceCharacters: SOURCE_BYTE_CAP, blocks: DOC_BLOCK_CAP },
  });
  S.cellsController = cellsController;

  // ── Top toolbar ─────────────────────────────────────────
  // A permanent white bar above the grid (white so only the axis stays
  // green). Left: the current selection address. Right: a copy button that
  // copies the whole sheet as CSV, plus a dynamic button that copies the
  // selected range (label "selection") or single cell (label "cell"), shown
  // only while something is selected. Styling mirrors the comments
  // "copy with comments" button.
  // Copy / tick glyphs sized to order (stroke-width 2, matching the code-block
  // copy button). tickIcon mirrors the icon's size so the confirmation swap
  // doesn't resize the button.
  function copyIcon(size) {
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  }
  function tickIcon(size) {
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  }
  // Fullscreen "expand" glyph - the same lucide icon the Mermaid focus button
  // uses (sdocs-mermaid-focus.js).
  var EXPAND_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
  // Download glyph (lucide download) for the Excel export button.
  function downloadIcon(size) {
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
  }
  // Sort glyphs (lucide arrow-up / arrow-down / x), 12px so they read clearly
  // at header size. Class names let tests and CSS target each state.
  function sortSvg(cls, paths) {
    return '<svg class="' + cls + '" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
  }
  var SORT_UP_SVG = sortSvg('sdoc-cells-sort-up', '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>');
  var SORT_DOWN_SVG = sortSvg('sdoc-cells-sort-down', '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>');
  var SORT_CLEAR_SVG = sortSvg('sdoc-cells-sort-clear', '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>');

  function rawRows(cells) {
    return cells.map(function (row) {
      return row.map(function (cell) { return cell.raw; });
    });
  }

  // Show a tick, then revert to the copy icon after a delay. Always reverts to
  // the copy glyph (a fixed value, not whatever is showing) and clears any
  // pending revert first - otherwise a second click while the tick is up would
  // capture the tick as the "original" and leave it stuck on a tick.
  function flashTick(btn) {
    var svg = btn.querySelector('svg');
    if (!svg) return;
    var size = svg.getAttribute('width') || '13';
    if (btn._tickTimer) clearTimeout(btn._tickTimer);
    replaceSvg(svg, tickIcon(size));
    btn._tickTimer = setTimeout(function () {
      var cur = btn.querySelector('svg');
      if (cur) replaceSvg(cur, copyIcon(size));
      btn._tickTimer = null;
    }, 1500);
  }

  function copyText(text, btn) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { flashTick(btn); }).catch(function () {});
      return;
    }
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); flashTick(btn); } catch (_) {}
    document.body.removeChild(ta);
  }

  // Labelled ghost button (the dynamic selection / cell copy).
  function copyButton(extraClass, label) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'sdoc-cells-copy ' + extraClass;
    setKnownHTML(b, copyIcon(13) + '<span class="sdoc-cells-copy-label">' + label + '</span>');
    return b;
  }

  // Copy controls shared by the inline toolbar and the fullscreen overlay so
  // they behave identically: a labelled CSV button that copies the whole
  // sheet, and a dynamic ghost button that copies the current cell / selection.
  // `src` is the element that carries the selection (the grid wrapper) - it
  // holds _cellsSelection and fires `cells-selection`.
  //
  // Both buttons copy what the sheet SHOWS: a formula cell emits its computed
  // value (or error code), not its "=..." source. opts.formulaCopy reserves a
  // labelled "Formulas" action that copies the raw data instead - formulas as
  // written, values elsewhere. setHasFormulas() switches the whole-sheet label
  // and formula action when fullscreen edits add or remove formulas.
  function buildCopyControls(src, model, opts) {
    opts = opts || {};
    var addCleanup = src._cellsAddCleanup || function () {};
    var box = document.createElement('div');
    box.className = 'sdoc-cells-bar-actions';

    // The copy value of cell (r, c) in the effective model: formula cells
    // resolve through the display-aligned results (src._cellsFxView, set by
    // paint), everything else copies its raw text.
    function copyValue(m, r, c) {
      var cell = m.cells[r] && m.cells[r][c];
      if (!cell) return '';                          // padded cells copy as empty
      var FX = FORMULA;
      var fxView = src._cellsFxView;
      var fxCell = (FX && FX.isFormula(cell.raw) && fxView && fxView[r]) ? fxView[r][c] : null;
      if (!fxCell) return cell.raw;
      if (fxCell.kind === 'error') return fxCell.code;
      if (fxCell.kind === 'boolean') return fxCell.value ? 'TRUE' : 'FALSE';
      return String(fxCell.value);
    }

    var selBtn = copyButton('sdoc-cells-copy-sel', 'selection');
    selBtn.style.display = 'none';
    selBtn.title = 'Copy selection as CSV';
    function onSelectionCopy() {
      var s = src._cellsSelection;
      if (!s || s.empty) return;
      var m = src._cellsModel || model;             // the effective (sorted) view
      var sub = [];
      for (var r = s.r0; r <= s.r1; r++) {
        var out = [];
        for (var c = s.c0; c <= s.c1; c++) out.push(copyValue(m, r, c));
        sub.push(out);
      }
      copyText(CELLS.serializeCsv(sub), selBtn);
    }
    selBtn.addEventListener('click', onSelectionCopy);
    addCleanup(function () { selBtn.removeEventListener('click', onSelectionCopy); });

    // Whole-sheet copy. "CSV" is the ordinary label. When formulas are
    // present, "Values" and "Formulas" make the two representations explicit.
    var allBtn = copyButton('sdoc-cells-copy-all', 'CSV');
    function onAllCopy() {
      var m = src._cellsModel || model;
      var rows = m.cells.map(function (row, r) {
        return row.map(function (_cell, c) { return copyValue(m, r, c); });
      });
      copyText(CELLS.serializeCsv(rows), allBtn);
    }
    allBtn.addEventListener('click', onAllCopy);
    addCleanup(function () { allBtn.removeEventListener('click', onAllCopy); });

    if (enabled('copy')) {
      box.appendChild(selBtn);
      box.appendChild(allBtn);
    }

    // Raw copy: the sheet's data as written, formulas included. The button is
    // created once for fullscreen sheets and inserted only while formulas are
    // present, so an edit can update the actions without rebuilding the bar.
    var rawBtn = null;
    var formulaCopy = !!(opts.formulaCopy || opts.rawButton);
    if (formulaCopy && enabled('copy')) {
      rawBtn = copyButton('sdoc-cells-copy-raw', 'Formulas');
      rawBtn.title = 'Copy whole sheet with formulas as CSV';
      rawBtn.setAttribute('aria-label', 'Copy whole sheet with formulas as CSV');
      function onRawCopy() {
        copyText(CELLS.serializeCsv(rawRows((src._cellsModel || model).cells)), rawBtn);
      }
      rawBtn.addEventListener('click', onRawCopy);
      addCleanup(function () { rawBtn.removeEventListener('click', onRawCopy); });
    }

    // Excel export. When this sheet belongs to a multi-sheet workbook the
    // download is the WHOLE workbook (every tab, cross-sheet formulas live), so
    // a sheet whose formulas reference a sibling never lands in Excel as a
    // broken external link. A standalone grid downloads just itself. Formulas
    // export live (Excel recalculates on open); the data is the SOURCE model -
    // document order plus any fullscreen edits - never the sorted view.
    var partOfWorkbook = (function () {
      var g = S.cellsWorkbookGroupFor && S.cellsWorkbookGroupFor(model);
      return !!(g && g.sheets.length > 1);
    })();
    var dlLabel = partOfWorkbook ? 'Download workbook (.xlsx)' : 'Download as Excel (.xlsx)';
    var xlsxBtn = null;
    if (enabled('download')) {
      xlsxBtn = document.createElement('button');
      xlsxBtn.type = 'button';
      xlsxBtn.className = 'sdoc-cells-copy-icon sdoc-cells-xlsx';
      xlsxBtn.title = dlLabel;
      xlsxBtn.setAttribute('aria-label', dlLabel);
      setKnownHTML(xlsxBtn, downloadIcon(14));
      function onXlsxClick() {
        runLazyAction(xlsxBtn, 'xlsx', function (XL) {
        var FX = FORMULA;
        var group = S.cellsWorkbookGroupFor && S.cellsWorkbookGroupFor(model);
        var bytes, base;
        if (group && group.sheets.length > 1) {
          var grids = FX ? FX.recalcWorkbook(group.sheets) : [];
          bytes = XL.buildXlsxWorkbook(group.sheets, grids);
          base = group.id || ((group.sheets[0].model.source || 'workbook'));
        } else {
          var m = src._cellsSource || model;
          var singleFx = null;
          if (FX) singleFx = m.name
            ? FX.recalcWorkbook([{ name: m.name, model: m }])[0]
            : FX.recalc(m);
          bytes = XL.buildXlsx(m, singleFx);
          base = (m.source || 'sheet');
        }
        var blob = new Blob([bytes],
          { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        base = String(base).replace(/\.[^.]*$/, '').replace(/[^a-z0-9_-]/gi, '_');
        a.download = (base || 'workbook') + '.xlsx';
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
        });
      }
      xlsxBtn.addEventListener('click', onXlsxClick);
      addCleanup(function () { xlsxBtn.removeEventListener('click', onXlsxClick); });
      box.appendChild(xlsxBtn);
    }

    function setHasFormulas(hasFormulas) {
      hasFormulas = !!hasFormulas;
      allBtn.querySelector('.sdoc-cells-copy-label').textContent = hasFormulas ? 'Values' : 'CSV';
      var allLabel = hasFormulas ? 'Copy whole sheet values as CSV' : 'Copy whole sheet as CSV';
      allBtn.title = allLabel;
      allBtn.setAttribute('aria-label', allLabel);
      if (!rawBtn) return;
      if (hasFormulas && !rawBtn.parentNode) box.insertBefore(rawBtn, xlsxBtn || box.querySelector('.sdoc-cells-comment-add'));
      else if (!hasFormulas && rawBtn.parentNode) rawBtn.parentNode.removeChild(rawBtn);
    }
    setHasFormulas(opts.hasFormulas != null ? opts.hasFormulas : !!opts.rawButton);

    function onCopySelectionChange(e) {
      var s = e.detail;
      if (!s || s.empty) { selBtn.style.display = 'none'; return; }
      selBtn.querySelector('.sdoc-cells-copy-label').textContent = s.single ? 'cell' : 'selection';
      selBtn.style.display = '';
    }
    src.addEventListener('cells-selection', onCopySelectionChange);
    addCleanup(function () { src.removeEventListener('cells-selection', onCopySelectionChange); });
    if (typeof options.bindCommentControls === 'function') {
      var releaseComments = options.bindCommentControls(src, model, box);
      if (typeof releaseComments === 'function') addCleanup(releaseComments);
    }
    addCleanup(function () {
      [selBtn, allBtn, rawBtn, xlsxBtn].forEach(function (button) {
        if (button && button._tickTimer) {
          clearTimeout(button._tickTimer);
          button._tickTimer = null;
        }
      });
    });

    return {
      box: box,
      selBtn: selBtn,
      allBtn: allBtn,
      rawBtn: rawBtn,
      xlsxBtn: xlsxBtn,
      setHasFormulas: setHasFormulas,
    };
  }

  function buildBar(wrapper, model) {
    var addCleanup = wrapper._cellsAddCleanup || function () {};
    var source = model.source || '';
    var bar = document.createElement('div');
    bar.className = 'sdoc-cells-bar';

    var ref = document.createElement('div');
    ref.className = 'sdoc-cells-ref';
    // Left label: the selection address and/or the source filename, e.g.
    // "report.csv", "B3", or "B3 · report.csv".
    function setRef(addr) {
      var parts = [];
      if (addr) parts.push(addr);
      if (source) parts.push(source);
      ref.textContent = parts.join('  ·  ');
    }
    setRef('');
    bar.appendChild(ref);

    // ── Edited pill ──
    // Fullscreen edits mutate the shared model, so after the overlay closes
    // the inline grid shows them - but the document is unchanged. This pill
    // says so out loud: it appears after the first edit, and clicking it
    // flips the grid between your edits and the document's original data.
    // It lives on the bar's right side, with the copy / expand actions.
    var pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'sdoc-cells-edit-pill';
    pill.style.display = 'none';

    // While the original is showing, the edited cells are stashed here; null
    // means the grid shows the live (possibly edited) model.
    var editedStash = null;
    function setPillState() {
      var orig = !!editedStash;
      // The label names what the grid is showing right now; clicking flips it.
      pill.textContent = orig ? 'showing original' : 'showing edited';
      pill.classList.toggle('is-original', orig);
      pill.title = orig
        ? "Showing the document's data. Click to see your edits."
        : 'Edited fullscreen - the document is unchanged. Click to see its data.';
    }
    function repaintFresh() {
      if (wrapper._cellsRepaint) wrapper._cellsRepaint();
      var g = wrapper.querySelector('.sdoc-cells-grid');
      if (g && g._clearSelection) g._clearSelection();
    }
    // Show the document's data: re-parse the block source and swap it into
    // the model, stashing the edited cells for the flip back.
    wrapper._cellsViewOriginal = function () {
      if (editedStash) return;
      var orig;
      try { orig = CELLS.parseCells(wrapper.dataset.cellsSrc || ''); } catch (_) { return; }
      if (!orig || orig.error || orig.empty) return;
      editedStash = { cells: model.cells, rows: model.rows, cols: model.cols };
      model.cells = orig.cells; model.rows = orig.rows; model.cols = orig.cols;
      // The model now holds the original data, so the workbook results match
      // again - cross-tab values come back.
      wrapper._cellsModelOriginal = true;
      setPillState();
      repaintFresh();
    };
    // Put the stashed edits back.
    wrapper._cellsViewEdited = function () {
      if (!editedStash) return;
      model.cells = editedStash.cells; model.rows = editedStash.rows; model.cols = editedStash.cols;
      editedStash = null;
      wrapper._cellsModelOriginal = false;   // edited data: recompute this sheet
      setPillState();
      repaintFresh();
    };
    // Called (via S.onCellsEdited) when the fullscreen editor closes dirty.
    wrapper._cellsMarkEdited = function () {
      pill.style.display = '';
      wrapper._cellsModelOriginal = false;   // the live model now differs from parse
      setPillState();
    };
    function onPillClick() {
      if (editedStash) wrapper._cellsViewEdited();
      else wrapper._cellsViewOriginal();
    }
    pill.addEventListener('click', onPillClick);
    addCleanup(function () { pill.removeEventListener('click', onPillClick); });

    var controls = buildCopyControls(wrapper, model);
    // The pill leads the right-side action group (left of the copy buttons).
    controls.box.insertBefore(pill, controls.box.firstChild);

    // Fullscreen expand (inline only - the overlay is already fullscreen).
    if (enabled('fullscreen')) {
      var expandBtn = document.createElement('button');
      expandBtn.type = 'button';
      expandBtn.className = 'sdoc-cells-copy-icon sdoc-cells-expand';
      expandBtn.title = 'Open fullscreen';
      expandBtn.setAttribute('aria-label', 'Open fullscreen');
      setKnownHTML(expandBtn, EXPAND_SVG);
      function onExpandClick() {
        runLazyAction(expandBtn, 'focus', function (focus) {
          // The document may have rerendered while the modules were in flight.
          // Do not open a stale model that is no longer part of the page.
          if (!wrapper.isConnected) return;
          // Editing always resumes from the edited data: if the grid is showing
          // the original, flip back only after fullscreen is ready to open.
          if (wrapper._cellsViewEdited) wrapper._cellsViewEdited();
          focus.open(model, wrapper);
        });
      }
      expandBtn.addEventListener('click', onExpandClick);
      addCleanup(function () { expandBtn.removeEventListener('click', onExpandClick); });
      controls.box.insertBefore(expandBtn, controls.box.querySelector('.sdoc-cells-comment-add'));
    }

    bar.appendChild(controls.box);

    // The address label is inline-only; the overlay has a dedicated name box.
    function onBarSelection(e) {
      var s = e.detail;
      if (!s || s.empty) { setRef(''); return; }
      var a = CELLS.colName(s.c0) + (s.r0 + 1);
      setRef(s.single ? a : a + ':' + CELLS.colName(s.c1) + (s.r1 + 1));
    }
    wrapper.addEventListener('cells-selection', onBarSelection);
    addCleanup(function () { wrapper.removeEventListener('cells-selection', onBarSelection); });

    return bar;
  }

  // ── Inline stats strip ──────────────────────────────────
  // The inline counterpart of the fullscreen header stats: a band BELOW the
  // grid, on the same tinted surface, that opens when a multi-cell range is
  // selected and shows its Sum / Avg / Min / Max / Count. It sits below (not
  // above) the grid so opening it never shifts the cells under the pointer
  // mid-selection. Collapsed the rest of the time (a single cell's value is
  // already visible in the cell). The text is left in place while it closes
  // so the collapse animation doesn't blank mid-motion, then cleared once the
  // close finishes so a long stats line stops widening the wrapper.
  function buildStatsStrip(wrapper, model) {
    var addCleanup = wrapper._cellsAddCleanup || function () {};
    var strip = document.createElement('div');
    strip.className = 'sdoc-cells-stats';
    var inner = document.createElement('div');
    inner.className = 'sdoc-cells-stats-inner';
    strip.appendChild(inner);
    // After a close, the stale text is cleared so a long stats line stops
    // widening the wrapper. transitionend is the normal path; the timer is
    // the fallback for when the transition doesn't run to completion (a
    // throttled/hidden tab, reduced motion).
    var clearTimer = null;
    function clearWhenClosed() {
      if (!strip.classList.contains('is-open')) inner.textContent = '';
      clearTimer = null;
    }
    function onStatsSelection(e) {
      var s = e.detail;
      var txt = (s && !s.empty)
        ? formatStats(wrapper._cellsModel || model, s, wrapper._cellsFxView)
        : '';
      if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
      if (txt) inner.textContent = txt;
      else clearTimer = setTimeout(clearWhenClosed, 400);
      strip.classList.toggle('is-open', !!txt);
    }
    wrapper.addEventListener('cells-selection', onStatsSelection);
    addCleanup(function () {
      wrapper.removeEventListener('cells-selection', onStatsSelection);
      strip.removeEventListener('transitionend', clearWhenClosed);
      if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
    });
    strip.addEventListener('transitionend', clearWhenClosed);
    return strip;
  }

  // ── Formula reference color-coding & grid highlights ───────
  // Shared by both the inline below-sheet formula strip and the fullscreen
  // formula bar. Colors cycle across 8 CSS palette slots (data-ref-color 0..7)
  // that stay distinct from the green selection accent.
  var REF_COLOR_COUNT = 8;

  function renderColoredFormula(container, raw) {
    if (!container) return null;
    while (container.firstChild) container.removeChild(container.firstChild);
    var text = typeof raw === 'string' ? raw : '';
    if (!text) return null;
    if (!FORMULA || typeof FORMULA.extractFormulaRefs !== 'function' || !FORMULA.isFormula(text)) {
      container.textContent = text;
      return null;
    }
    var parsed = FORMULA.extractFormulaRefs(text);
    var frag = document.createDocumentFragment();
    for (var i = 0; i < parsed.segments.length; i++) {
      var seg = parsed.segments[i];
      if (seg.colorIndex >= 0) {
        var span = document.createElement('span');
        span.className = 'sdoc-cells-fref';
        span.dataset.refColor = String(seg.colorIndex % REF_COLOR_COUNT);
        span.textContent = seg.text;
        frag.appendChild(span);
      } else {
        frag.appendChild(document.createTextNode(seg.text));
      }
    }
    container.appendChild(frag);
    return parsed;
  }

  function clearFormulaRefs(wrapper) {
    if (!wrapper) return;
    var grid = wrapper.querySelector('.sdoc-cells-grid');
    if (!grid) return;
    var prev = grid.querySelectorAll('.is-formula-ref');
    for (var i = 0; i < prev.length; i++) {
      prev[i].classList.remove('is-formula-ref', 'ref-t', 'ref-r', 'ref-b', 'ref-l');
      prev[i].removeAttribute('data-ref-color');
    }
  }

  function highlightFormulaRefs(wrapper, raw, sheetName) {
    clearFormulaRefs(wrapper);
    if (!wrapper || !FORMULA || !FORMULA.isFormula(raw) || typeof FORMULA.extractFormulaRefs !== 'function') {
      return null;
    }
    var grid = wrapper.querySelector('.sdoc-cells-grid');
    if (!grid) return null;
    var parsed = FORMULA.extractFormulaRefs(raw);
    if (!parsed.refs.length) return parsed;

    var curSheet = (sheetName != null
      ? String(sheetName)
      : String(wrapper._cellsSheetName || (wrapper.dataset && wrapper.dataset.cellsName) || '')).toLowerCase();
    var ext = wrapper._cellsExtent || { rows: 0, cols: 0 };
    var maxR = ext.rows, maxC = ext.cols;
    if (maxR <= 0 || maxC <= 0) return parsed;

    var order = wrapper._cellsRowOrder || null;
    var srcToDisp = null;
    if (order) {
      srcToDisp = Object.create(null);
      for (var di = 0; di < order.length; di++) srcToDisp[order[di]] = di;
    }

    var children = grid.children;
    var stride = maxC + 1;
    function cellAt(r, c) {
      var idx = stride * (r + 1) + 1 + c;
      var el = children[idx];
      if (el && el.dataset && +el.dataset.r === r && +el.dataset.c === c) return el;
      return grid.querySelector('.sdoc-cells-cell[data-r="' + r + '"][data-c="' + c + '"]');
    }

    // Paint ranges before single-cell refs so a single-cell ref inside a range
    // stays visibly distinguishable in its own color.
    var ordered = [];
    for (var ri = 0; ri < parsed.refs.length; ri++) {
      if (parsed.refs[ri].isRange) ordered.push(parsed.refs[ri]);
    }
    for (var si = 0; si < parsed.refs.length; si++) {
      if (!parsed.refs[si].isRange) ordered.push(parsed.refs[si]);
    }

    for (var k = 0; k < ordered.length; k++) {
      var ref = ordered[k];
      if (ref.sheet != null && String(ref.sheet).toLowerCase() !== curSheet) continue;
      var c0 = Math.max(0, ref.c0);
      var c1 = Math.min(maxC - 1, ref.c1);
      if (c0 > c1) continue;
      var colorAttr = String(ref.colorIndex % REF_COLOR_COUNT);

      if (!order) {
        var r0 = Math.max(0, ref.r0);
        var r1 = Math.min(maxR - 1, ref.r1);
        if (r0 > r1) continue;
        for (var r = r0; r <= r1; r++) {
          for (var c = c0; c <= c1; c++) {
            var cell = cellAt(r, c);
            if (!cell) continue;
            cell.classList.remove('ref-t', 'ref-r', 'ref-b', 'ref-l');
            cell.classList.add('is-formula-ref');
            cell.dataset.refColor = colorAttr;
            if (r === r0) cell.classList.add('ref-t');
            if (r === r1) cell.classList.add('ref-b');
            if (c === c0) cell.classList.add('ref-l');
            if (c === c1) cell.classList.add('ref-r');
          }
        }
      } else {
        var dispRows = [];
        var dispSet = Object.create(null);
        var sStart = Math.max(0, ref.r0);
        var sEnd = Math.min(Math.max(order.length, maxR) - 1, ref.r1);
        for (var sr = sStart; sr <= sEnd; sr++) {
          var dr = sr < order.length ? srcToDisp[sr] : sr;
          if (dr != null && dr >= 0 && dr < maxR && !dispSet[dr]) {
            dispSet[dr] = 1;
            dispRows.push(dr);
          }
        }
        for (var m = 0; m < dispRows.length; m++) {
          var dr2 = dispRows[m];
          var isTop = !dispSet[dr2 - 1];
          var isBot = !dispSet[dr2 + 1];
          for (var c2 = c0; c2 <= c1; c2++) {
            var scell = cellAt(dr2, c2);
            if (!scell) continue;
            scell.classList.remove('ref-t', 'ref-r', 'ref-b', 'ref-l');
            scell.classList.add('is-formula-ref');
            scell.dataset.refColor = colorAttr;
            if (isTop) scell.classList.add('ref-t');
            if (isBot) scell.classList.add('ref-b');
            if (c2 === c0) scell.classList.add('ref-l');
            if (c2 === c1) scell.classList.add('ref-r');
          }
        }
      }
    }
    return parsed;
  }

  // ── Inline formula strip ───────────────────────────────────
  // Sits below the inline grid (same animated drawer pattern as the stats
  // strip so opening it never shifts cells under the pointer). Opens when a
  // single formula cell is selected, displays its color-coded formula, and
  // highlights matching referenced cells on the inline grid.
  function buildFormulaStrip(wrapper, model) {
    var addCleanup = wrapper._cellsAddCleanup || function () {};
    var strip = document.createElement('div');
    strip.className = 'sdoc-cells-formula-bar';
    var inner = document.createElement('div');
    inner.className = 'sdoc-cells-formula-bar-inner';
    var badge = document.createElement('span');
    badge.className = 'sdoc-cells-formula-fx';
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = 'fx';
    var code = document.createElement('div');
    code.className = 'sdoc-cells-formula-code';
    code.setAttribute('aria-label', 'Cell formula');
    inner.appendChild(badge);
    inner.appendChild(code);
    strip.appendChild(inner);

    var clearTimer = null;
    function clearWhenClosed() {
      if (!strip.classList.contains('is-open')) code.textContent = '';
      clearTimer = null;
    }
    function onFormulaSelection(e) {
      var s = e.detail;
      var raw = '';
      if (s && !s.empty && s.single) {
        var vm = wrapper._cellsModel || model;
        var cell = vm.cells[s.r0] && vm.cells[s.r0][s.c0];
        if (cell && FORMULA && FORMULA.isFormula(cell.raw)) raw = cell.raw;
      }
      if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
      if (raw) {
        renderColoredFormula(code, raw);
        highlightFormulaRefs(wrapper, raw, wrapper._cellsSheetName);
        strip.classList.add('is-open');
      } else {
        clearFormulaRefs(wrapper);
        strip.classList.remove('is-open');
        clearTimer = setTimeout(clearWhenClosed, 400);
      }
    }
    wrapper.addEventListener('cells-selection', onFormulaSelection);
    addCleanup(function () {
      wrapper.removeEventListener('cells-selection', onFormulaSelection);
      strip.removeEventListener('transitionend', clearWhenClosed);
      if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
    });
    strip.addEventListener('transitionend', clearWhenClosed);
    return strip;
  }

  // Build the inline grid DOM from a model. Returns the wrapper element.
  // Caps rows/cols to keep the inline preview bounded; a note reports any
  // truncation so a clipped sheet never silently reads as complete. The
  // fullscreen view (later) renders the same model without the inline cap.
  function buildGrid(model, opts) {
    opts = opts || {};
    var fullscreen = !!opts.fullscreen;
    var colCap = fullscreen ? MAX_COLS_FULL : MAX_COLS;
    var cellCap = fullscreen ? MAX_CELLS_FULL : MAX_CELLS;

    var wrapper = document.createElement('div');
    wrapper.className = 'sdoc-cells' + (fullscreen ? ' sdoc-cells-fs' : '');
    if (opts.showFormulas) wrapper._cellsShowFormulas = true;
    var releaseBag = createGridRelease(wrapper);
    var localResizeCleanups = [];

    var scroll = document.createElement('div');
    scroll.className = 'sdoc-cells-scroll';

    var grid = document.createElement('div');
    grid.className = 'sdoc-cells-grid';
    grid.setAttribute('role', 'grid');

    // Render extent: how many rows / columns get painted. Recomputed at the
    // top of every paint() so a model that grew after a fullscreen edit (new
    // rows or columns typed past the original data) paints in full on the
    // next repaint - and shrinks back when the edited/original toggle swaps
    // the smaller original data in.
    var cols, rows, truncated, renderCols, renderRows;
    function computeExtent() {
      cols = Math.min(model.cols, colCap);
      var maxRows = Math.max(1, Math.floor(cellCap / Math.max(1, cols)));
      rows = Math.min(model.rows, maxRows);
      truncated = cols < model.cols || rows < model.rows;
      // Fullscreen pads the grid past the data with empty cells so it fills
      // the canvas and scrolls, like a real spreadsheet. Sized to the viewport
      // with sensible floors; inline never pads (renderCols/Rows == cols/rows).
      renderCols = cols; renderRows = rows;
      if (fullscreen) {
        var vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
        var vh = (typeof window !== 'undefined' && window.innerHeight) || 800;
        renderCols = Math.min(colCap, Math.max(cols, 26, Math.ceil(vw / 64)));
        renderRows = Math.min(Math.max(1, Math.floor(cellCap / Math.max(1, renderCols))),
                              Math.max(rows, 50, Math.ceil(vh / 22)));
      }
      // Selection, keyboard nav, and the editor all read the live extent here.
      wrapper._cellsExtent = { rows: renderRows, cols: renderCols };
    }
    computeExtent();

    // Per-column explicit widths (set by dragging a header's resize handle).
    // Persist across re-sorts. Undefined = auto (content-sized).
    var colWidths = [];
    function applyTemplate() {
      var parts = ['min-content'];
      for (var c = 0; c < renderCols; c++) {
        parts.push(colWidths[c] != null
          ? colWidths[c] + 'px'
          : 'minmax(var(--sdoc-cells-col-min, 64px), max-content)');
      }
      grid.style.gridTemplateColumns = parts.join(' ');
    }

    var EMPTY_CELL = { raw: '', value: '', type: 'empty' };
    var sort = opts.sort || null;   // { col, dir } - a view reorder

    // (Re)paint the grid body from the effective (possibly sorted) model.
    // wrapper._cellsModel always holds that effective model, so the toolbar,
    // copy, stats, and value bar reflect what is on screen after a sort.
    function paint() {
      if (releaseBag.isReleased() || !isActive()) return;
      computeExtent();    // the model may have grown / shrunk since last paint
      applyTemplate();    // the column template follows the extent
      var hasHeader = CELLS.looksLikeHeader(model);
      // Resolve any =formula cells against the SOURCE model first: cell
      // references mean what the author wrote, regardless of any sort. The
      // computed value then travels with its row when the view is reordered
      // (evaluating against a sorted view would point refs at the wrong rows
      // and turn self-overlapping ranges into #CIRC!). fx is indexed by
      // SOURCE row.
      // Formula results, indexed by SOURCE row. Three sources, in order:
      //  1. The precomputed workbook slice (opts.workbookFx) - the fast path for
      //     the initial inline render and sorts, valid while the model is in its
      //     original parsed state (_cellsModelOriginal unset until the first edit).
      //  2. A fresh whole-workbook recompute (S.cellsWorkbookFx) - used by the
      //     fullscreen overlay and by any repaint after an edit, so a cross-tab
      //     ref resolves against the other tabs (and reflects the live edit).
      //  3. A single-sheet recalc - the fallback for a grid outside any workbook.
      var FX = FORMULA;
      var fx;
      if (opts.workbookFx && wrapper._cellsModelOriginal !== false) {
        fx = opts.workbookFx;
      } else if (S.cellsWorkbookFx) {
        fx = S.cellsWorkbookFx(model) || (FX ? FX.recalc(model) : null);
      } else {
        fx = FX ? FX.recalc(model) : null;
      }
      wrapper._cellsFx = fx;
      var vm = model;
      var order = null;
      if (sort) {
        // fx makes formula cells sort by their computed value, not "=..." text.
        order = CELLS.sortRows(model, sort.col, sort.dir, hasHeader, fx);
        vm = { rows: model.rows, cols: model.cols, formats: model.formats,
               rowFormats: model.rowFormats, cellFormats: model.cellFormats,
               defaultFormat: model.defaultFormat,
               source: model.source, cells: order.map(function (ri) { return model.cells[ri]; }) };
      }
      wrapper._cellsModel = vm;
      // Maps a painted (display) row index to its row in the source model. Null
      // when unsorted (identity). The editor uses this to write the right cell.
      wrapper._cellsRowOrder = order;
      // The same results re-indexed by DISPLAY row, for consumers that work in
      // view space (the selection stats footer).
      wrapper._cellsFxView = (fx && order)
        ? order.map(function (ri) { return fx[ri]; })
        : fx;
      while (grid.firstChild) grid.removeChild(grid.firstChild);

      var corner = document.createElement('div');
      corner.className = 'sdoc-cells-corner';
      grid.appendChild(corner);
      for (var c = 0; c < renderCols; c++) {
        var ch = document.createElement('div');
        ch.className = 'sdoc-cells-colhead' + (sort && sort.col === c ? ' is-sorted' : '');
        ch.dataset.c = String(c);
        var label = document.createElement('span');
        label.className = 'sdoc-cells-colhead-label';
        label.textContent = CELLS.colName(c);
        ch.appendChild(label);
        if (c < cols) {                                  // sort only real columns
          // The sort control sits absolutely on the header's right edge (the
          // letter stays centred). It holds two layers: the CURRENT state
          // (accent arrow, only when this column is sorted) and the NEXT state
          // (what one click will do), which replaces it on header hover -
          // up = will sort ascending, down = descending, x = will clear.
          var sorted = sort && sort.col === c ? sort.dir : null;
          var caret = document.createElement('span');
          caret.className = 'sdoc-cells-sort';
          caret.dataset.c = String(c);
          caret.title = !sorted ? 'Sort ascending'
            : (sorted === 'asc' ? 'Sort descending' : 'Clear sort');
          var cur = document.createElement('span');
          cur.className = 'sdoc-cells-sort-cur';
          if (sorted) setKnownHTML(cur, sorted === 'asc' ? SORT_UP_SVG : SORT_DOWN_SVG);
          var nxt = document.createElement('span');
          nxt.className = 'sdoc-cells-sort-next';
          setKnownHTML(nxt, !sorted ? SORT_UP_SVG
            : (sorted === 'asc' ? SORT_DOWN_SVG : SORT_CLEAR_SVG));
          caret.appendChild(cur);
          caret.appendChild(nxt);
          ch.appendChild(caret);
        }
        var handle = document.createElement('span');   // drag to resize this column
        // The last column's handle stays inside the grid box (is-last) so its
        // 4px overhang cannot widen scrollWidth and leave a gap on the right.
        handle.className = 'sdoc-cells-resize' + (c === renderCols - 1 ? ' is-last' : '');
        handle.dataset.c = String(c);
        ch.appendChild(handle);
        grid.appendChild(ch);
      }

      for (var r = 0; r < renderRows; r++) {
        var rh = document.createElement('div');
        rh.className = 'sdoc-cells-rowhead';
        rh.dataset.r = String(r);
        rh.textContent = String(r + 1);
        grid.appendChild(rh);
        var line = vm.cells[r];
        // fx is indexed by source row; under a sort the displayed row r holds
        // source row order[r]'s cells, so its computed values live there too.
        var srcR = order ? order[r] : r;
        for (var c2 = 0; c2 < renderCols; c2++) {
          var cell = (line && line[c2]) || EMPTY_CELL;   // pad past the data
          var el = document.createElement('div');
          // Formatting is attached to source addresses, so it follows the
          // underlying cell when a sorted view paints that row elsewhere.
          var fmt = CELLS.resolveFormat(model, srcR, c2);
          // A formula cell (raw starts with '=') shows its computed result and
          // behaves like a number for alignment / formatting; its raw is kept.
          var fxCell = (fx && FX.isFormula(cell.raw) && fx[srcR]) ? fx[srcR][c2] : null;
          // Formula view (wrapper._cellsShowFormulas, toggled in fullscreen):
          // formula cells show their "=..." source instead of the result.
          var showSrc = !!wrapper._cellsShowFormulas && !!fxCell;

          var typeCls;
          if (showSrc) {
            typeCls = ' is-text is-formula-src';
          } else if (fxCell) {
            if (fxCell.kind === 'error') typeCls = ' is-text is-formula-error';
            else if (fxCell.kind === 'number') typeCls = ' is-number is-formula' + (fxCell.value < 0 ? ' is-negative' : '');
            else typeCls = ' is-text is-formula';
          } else {
            typeCls = cell.type === 'number' ? ' is-number'
              : cell.type === 'empty' ? ' is-empty' : ' is-text';
            if (cell.type === 'number' && cell.value < 0) typeCls += ' is-negative';
          }
          if (hasHeader && r === 0) typeCls += ' is-header';   // detected header row
          el.className = 'sdoc-cells-cell' + typeCls;
          el.setAttribute('role', 'gridcell');
          el.dataset.r = String(r);
          el.dataset.c = String(c2);
          // Display only - the model's raw is untouched, so copy / export emit
          // the original. Numbers use the column's format; text keeps its
          // content with a literal <br> as a line break (plain text only).
          if (showSrc) {
            el.textContent = cell.raw;                        // the formula source
            el.title = fxCell.kind === 'error' ? fxCell.code : String(fxCell.value);
          } else if (fxCell) {
            if (fxCell.kind === 'error') {
              el.textContent = fxCell.code;
            } else if (fxCell.kind === 'number') {
              var fcell = { value: fxCell.value, raw: String(fxCell.value), type: 'number', computed: true };
              el.textContent = CELLS.formatValue(fcell, fmt);
            } else if (fxCell.kind === 'boolean') {
              el.textContent = fxCell.value ? 'TRUE' : 'FALSE';
            } else {
              el.textContent = String(fxCell.value);
            }
            el.title = cell.raw;                              // hover shows the formula
          } else if (cell.type === 'number') {
            el.textContent = CELLS.formatValue(cell, fmt);
          } else {
            el.textContent = cell.raw.replace(/<br\s*\/?>/gi, '\n');
          }
          grid.appendChild(el);
        }
      }
      if (typeof options.onGridPaint === 'function') options.onGridPaint(wrapper, model);
    }
    paint();

    // Click a column-header sort caret: cycle asc -> desc -> off, repaint, and
    // clear the (now-stale) selection.
    function onGridClick(e) {
      var caret = e.target.closest ? e.target.closest('.sdoc-cells-sort') : null;
      if (!caret || !grid.contains(caret)) return;
      e.stopPropagation();
      var c = +caret.dataset.c;
      if (!sort || sort.col !== c) sort = { col: c, dir: 'asc' };
      else if (sort.dir === 'asc') sort = { col: c, dir: 'desc' };
      else sort = null;
      paint();
      if (grid._clearSelection) grid._clearSelection();
    }
    grid.addEventListener('click', onGridClick);
    releaseBag.add(function () { grid.removeEventListener('click', onGridClick); });

    // Drag a column header's resize handle to set an explicit width.
    function onGridMouseDown(e) {
      var handle = e.target.closest ? e.target.closest('.sdoc-cells-resize') : null;
      if (!handle || !grid.contains(handle)) return;
      e.preventDefault(); e.stopPropagation();
      var c = +handle.dataset.c;
      var head = grid.querySelector('.sdoc-cells-colhead[data-c="' + c + '"]');
      var startX = e.clientX, startW = head.getBoundingClientRect().width;
      function onMove(ev) { colWidths[c] = Math.max(40, Math.round(startW + (ev.clientX - startX))); applyTemplate(); }
      var active = true;
      function cleanupResize() {
        if (!active) return;
        active = false;
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        resizeClassTarget.classList.remove('sdoc-cells-resizing');
        var index = activeResizeCleanups.indexOf(cleanupResize);
        if (index >= 0) activeResizeCleanups.splice(index, 1);
        removeTracked(localResizeCleanups, cleanupResize);
      }
      function onUp() { cleanupResize(); }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
      resizeClassTarget.classList.add('sdoc-cells-resizing');
      activeResizeCleanups.push(cleanupResize);
      localResizeCleanups.push(cleanupResize);
    }
    grid.addEventListener('mousedown', onGridMouseDown);
    releaseBag.add(function () {
      grid.removeEventListener('mousedown', onGridMouseDown);
      localResizeCleanups.slice().forEach(function (cleanup) { cleanup(); });
    });

    scroll.appendChild(grid);
    // Hooks for the fullscreen editor: the mutable source model and a repaint
    // trigger (re-derives extent + sort + recalc). The rendered extent lives
    // in wrapper._cellsExtent, kept current by computeExtent() in paint().
    wrapper._cellsSource = model;
    wrapper._cellsRepaint = paint;
    wrapper._cellsSheetName = opts.sheetName || '';
    // Tab name caption (inline only). Shown when the doc has more than one tab
    // or a single tab was explicitly named. textContent only - the name comes
    // from untrusted document text, so it is never parsed as markup.
    if (!fullscreen && opts.showCaption && opts.sheetName) {
      var cap = document.createElement('div');
      cap.className = 'sdoc-cells-caption';
      cap.textContent = opts.sheetName;
      if (opts.duplicate) {
        cap.classList.add('is-duplicate');
        cap.title = 'Another tab already uses this name; cross-tab references resolve to the first.';
      }
      wrapper.appendChild(cap);
    }
    // Toolbar reads wrapper._cellsModel (set by paint) so copy follows a sort.
    if (!fullscreen) wrapper.appendChild(buildBar(wrapper, model));
    wrapper.appendChild(scroll);
    // Formula and stats strips sit under the grid: opening them grows the sheet
    // downward, so the cells (and the pointer over them) never move.
    if (!fullscreen) wrapper.appendChild(buildFormulaStrip(wrapper, model));
    if (!fullscreen) wrapper.appendChild(buildStatsStrip(wrapper, model));

    // Inline only: size the scroller to the grid's real rendered width so a
    // sheet narrower than the page shows no scrollbar. CSS max-content
    // under-measures a grid with minmax() column floors + gaps (the laid-out
    // grid.scrollWidth runs a few px wider), which would force a spurious
    // scrollbar; measuring and setting the width avoids it. Re-run on resize
    // (column widths / wraps shift) and after a sort repaint. The fullscreen
    // view fills the viewport on purpose, so it is left at auto.
    if (!fullscreen) {
      var sizeScroller = function () {
        scroll.style.width = '';                       // measure unconstrained
        // grid.scrollWidth is integer-rounded (>= the grid's fractional box
        // width), so the scroller never under-measures into a scrollbar. The
        // last column's resize handle is kept inside the grid box (.is-last)
        // so it cannot inflate this measurement into a white gap.
        var w = grid.scrollWidth;
        if (w > 0) scroll.style.width = w + 'px';
      };
      wrapper._cellsSizeScroller = sizeScroller;
      releaseBag.add(queueFrame(sizeScroller));
      if (typeof ResizeObserver !== 'undefined') {
        var cancelSizeFrame = null;
        var sizeRO = new ResizeObserver(function () {
          if (releaseBag.isReleased() || cancelSizeFrame) return;
          cancelSizeFrame = queueFrame(function () { cancelSizeFrame = null; if (!releaseBag.isReleased()) sizeScroller(); });
        });
        releaseBag.add(function () { if (cancelSizeFrame) cancelSizeFrame(); });
        sizeRO.observe(grid);
        sizeObservers.push(sizeRO);
        releaseBag.add(function () {
          if (sizeRO.disconnect) sizeRO.disconnect();
          removeTracked(sizeObservers, sizeRO);
        });
      }
    }

    // Watch for a space-reserving scrollbar; toggles .has-xscroll so the
    // closing line under the last row is drawn only when needed.
    if (overflowRO) {
      overflowRO.observe(scroll);
      releaseBag.add(function () { overflowRO.unobserve(scroll); });
    }

    // Click-to-select + keyboard navigation. The SDK injects an instance-owned
    // selection controller. Production registers the same canonical controller
    // after this module loads, before the first document render.
    var selectionApi = selectionInstance();
    if (selectionApi && typeof selectionApi.wire === 'function') {
      var selectionCleanup = selectionApi.wire(wrapper, grid, scroll, renderRows, renderCols);
      if (typeof selectionCleanup === 'function') {
        selectionCleanups.push(selectionCleanup);
        releaseBag.add(function () {
          selectionCleanup();
          removeTracked(selectionCleanups, selectionCleanup);
        });
      }
    } else if (S.wireCellsSelection) {
      var legacyCleanup = S.wireCellsSelection(wrapper, grid, scroll, renderRows, renderCols);
      if (typeof legacyCleanup === 'function') {
        selectionCleanups.push(legacyCleanup);
        releaseBag.add(function () {
          legacyCleanup();
          removeTracked(selectionCleanups, legacyCleanup);
        });
      }
    }

    if (truncated) {
      var note = document.createElement('div');
      note.className = 'sdoc-cells-note';
      note.textContent = 'Showing ' + rows + ' × ' + cols +
        ' of ' + model.rows + ' × ' + model.cols + ' cells';
      wrapper.appendChild(note);
    }
    if (typeof options.onGridBuilt === 'function') options.onGridBuilt(wrapper, model);
    return wrapper;
  }

  function renderError(target, message) {
    var wrapper = document.createElement('div');
    wrapper.className = 'sdoc-cells sdoc-cells-error';
    var pre = document.createElement('pre');
    pre.className = 'sdoc-cells-error-msg';
    pre.textContent = String(message || 'Could not render cells');
    wrapper.appendChild(pre);
    target.parentNode.replaceChild(wrapper, target);
    return wrapper;
  }

  // Neutral message (e.g. a loading placeholder), not an error.
  function renderNotice(target, message) {
    var wrapper = document.createElement('div');
    wrapper.className = 'sdoc-cells sdoc-cells-msg';
    var body = document.createElement('div');
    body.className = 'sdoc-cells-msg-body';
    body.textContent = String(message || '');
    wrapper.appendChild(body);
    target.parentNode.replaceChild(wrapper, target);
    return wrapper;
  }

  // Build the grid for a model and swap it in for `target`. `src` is stashed
  // so the exporter can re-parse the model to a clean table. `mount` carries
  // the workbook context: the precomputed formula results for this sheet
  // (workbookFx), the resolved tab name, and whether to show the name caption.
  function mountGrid(target, model, src, mount) {
    mount = mount || {};
    var wrapper = buildGrid(model, {
      workbookFx: mount.workbookFx || null,
      sheetName: mount.sheetName,
      showCaption: mount.showCaption,
      duplicate: mount.duplicate,
    });
    wrapper.dataset.cellsSrc = src;
    if (mount.sheetName) wrapper.dataset.cellsName = mount.sheetName;
    target.parentNode.replaceChild(wrapper, target);
    return wrapper;
  }

  // A {{file.csv}} reference reached the browser unbaked (live `sdoc file.md`).
  // If a bridge is connected, ask it to read the file and paint the grid -
  // display only; the document keeps its {{ref}} so the save loop is untouched.
  // Without a bridge (e.g. a raw file dropped in), explain how to load it.
  function resolveReference(target, ref) {
    var filePath = String(ref).replace(/:([A-Za-z]+\d+(?::[A-Za-z]+\d+)?)$/, '');
    var bridge = S.bridge;
    if (!bridge || typeof bridge.readFile !== 'function') {
      renderError(target, 'References ' + ref +
        ' - open this document with the sdoc CLI to load the data.');
      return;
    }
    var notice = renderNotice(target, 'Loading ' + filePath + '…');
    bridge.readFile(filePath).then(function (csv) {
      var base = filePath.replace(/^.*[\\/]/, '');
      var baked = 'sdoc-cells: source=' + base + '\n' + String(csv).replace(/\s+$/, '');
      var model = CELLS.parseCells(baked);
      if (model.error) { renderError(notice, model.error); return; }
      if (model.empty) { renderError(notice, 'Empty file ' + base); return; }
      mountGrid(notice, model, baked);
    }).catch(function (e) {
      renderError(notice, 'Could not load ' + filePath + ' - ' + ((e && e.message) || 'read failed'));
    });
  }

  // Walk every code.language-cells block in container, parse it, and replace
  // the <pre> (or its .pre-wrapper) with the rendered grid.
  //
  // Two passes so the tabs form one workbook: pass 1 parses + names every
  // block, pass 2 recalculates them together (recalcWorkbook) so a formula in
  // one tab can read a cell in another (Sales!A1), then mounts each grid with
  // its precomputed result slice. A lone unnamed block behaves exactly as
  // before: one anonymous sheet, no caption, recalc output identical.
  function processCells(container) {
    var scope = container || document.getElementById('_sd_rendered');
    if (!scope) return;
    var nodes = scope.querySelectorAll('code.language-cells');
    var inputs = Array.prototype.map.call(nodes, function (codeEl) {
      var pre = codeEl.closest('pre');
      var source = codeEl.textContent || '';
      if (typeof options.sourceForCode === 'function') {
        source = options.sourceForCode(codeEl, pre, source);
      }
      return {
        source: source,
        context: { target: pre && (pre.closest('.pre-wrapper') || pre) },
        skip: !pre,
      };
    });
    var plan = cellsController.plan(inputs);

    // The controller is view-free. This adapter handles the three outcomes
    // that need production DOM work, then adds the legacy view fields used by
    // fullscreen, download, and editing code while those components migrate.
    for (var i = 0; i < plan.items.length; i++) {
      var item = plan.items[i];
      var target = item.context && item.context.target;
      if (!target) continue;
      if (item.kind === 'error') renderError(target, item.message);
      else if (item.kind === 'reference') resolveReference(target, item.reference);
      else if (item.kind === 'sheet') {
        item.target = target;
        item.rawSrc = item.source;
        var originalBlock = window.SDocInteractions && typeof S.currentBody === 'string'
          ? window.SDocInteractions.fences(S.currentBody, 'cells')[item.index] : null;
        if (originalBlock) item.model.__sdocReadSource = { index: item.index, source: originalBlock.content };
      }
    }
    S.cellsWorkbook = plan.entries;
    if (!plan.groups.length) return;

    // Render each workbook. When `shouldTabGroup` is true (explicit
    // `cells-tabs: tabbed`, or default `auto` with directly adjacent blocks),
    // a workbook of more than one sheet collapses into its own inline tab strip,
    // placed where that workbook's first block sat; otherwise sheets render
    // stacked in place. Two tabbed workbooks therefore become two independent panes.
    for (var o = 0; o < plan.groups.length; o++) {
      var group = plan.groups[o];
      var gsheets = group.entries;
      var gfx = group.fx;
      var multi = gsheets.length > 1;
      if (multi && shouldTabGroup(gsheets)) { mountTabbedPane(gsheets, gfx); continue; }
      for (var k = 0; k < gsheets.length; k++) {
        var s2 = gsheets[k];
        var showCaption = multi || (s2.model.name && String(s2.model.name).trim());
        s2.wrapper = mountGrid(s2.target, s2.model, s2.rawSrc, {
          workbookFx: gfx[k] || null,
          sheetName: s2.name,
          showCaption: showCaption,
          duplicate: s2.duplicate,
        });
      }
    }
  }

  // How should a multi-sheet workbook render inline? Read from parsed front
  // matter (S.currentMeta), set before processCells runs:
  //   - `tabbed` / true / inline / on / yes -> always one inline tabbed pane
  //   - `stacked` / false / off / no        -> always stacked grids in place
  //   - omitted or `auto` (default)         -> tabbed when directly adjacent
  //     (no prose or other elements between blocks), stacked when separated
  function cellsTabsMode() {
    var meta = (S && S.currentMeta) || {};
    var v = meta['cells-tabs'];
    if (v === true) return 'tabbed';
    if (v === false) return 'stacked';
    if (v == null) return 'auto';
    v = String(v).toLowerCase().trim();
    if (!v || v === 'auto') return 'auto';
    if (v === 'tabbed' || v === 'true' || v === 'inline' || v === 'on' || v === 'yes') return 'tabbed';
    if (v === 'stacked' || v === 'false' || v === 'off' || v === 'no') return 'stacked';
    return 'auto';
  }

  function areSheetsAdjacent(sheets) {
    if (!sheets || sheets.length < 2) return false;
    for (var i = 0; i < sheets.length - 1; i++) {
      var a = sheets[i].target;
      var b = sheets[i + 1].target;
      if (!a || !b || !a.parentNode || a.parentNode !== b.parentNode) return false;
      var cur = a.nextSibling;
      while (cur && cur !== b) {
        if (cur.nodeType === 1) return false;
        if (cur.nodeType === 3 && cur.nodeValue && cur.nodeValue.trim()) return false;
        cur = cur.nextSibling;
      }
      if (cur !== b) return false;
    }
    return true;
  }

  function shouldTabGroup(sheets) {
    var mode = cellsTabsMode();
    if (mode === 'tabbed') return true;
    if (mode === 'stacked') return false;
    return areSheetsAdjacent(sheets);
  }

  // Collapse the workbook's tabs into a single inline pane: the grid with a tab
  // strip along the bottom (Excel / Sheets), one grid visible at a time. Each
  // grid is a normal inline grid (sort, copy, expand-to-fullscreen all work);
  // only one is shown. Placed where the first tab's block sat; the other blocks
  // are removed from the document flow.
  function mountTabbedPane(sheets, fxGrids) {
    var pane = document.createElement('div');
    pane.className = 'sdoc-cells-pane';
    var strip = document.createElement('div');
    strip.className = 'sdoc-cells-pane-tabs';
    strip.setAttribute('role', 'tablist');
    var body = document.createElement('div');
    body.className = 'sdoc-cells-pane-body';

    var wrappers = [], tabs = [];
    function show(idx) {
      wrappers.forEach(function (w, i) { w.style.display = i === idx ? '' : 'none'; });
      tabs.forEach(function (t, i) {
        t.classList.toggle('is-active', i === idx);
        t.setAttribute('aria-selected', i === idx ? 'true' : 'false');
      });
      // A hidden grid measures 0-wide; size the scroller now it is visible.
      var w = wrappers[idx];
      if (w && w._cellsSizeScroller) w._cellsSizeScroller();
    }

    sheets.forEach(function (s, i) {
      var wrap = buildGrid(s.model, {
        workbookFx: fxGrids[i] || null,
        sheetName: s.name,
        showCaption: false,          // the tab strip names the sheet
        duplicate: s.duplicate,
      });
      wrap.dataset.cellsSrc = s.rawSrc;
      if (s.name) wrap.dataset.cellsName = s.name;
      wrap.style.display = i === 0 ? '' : 'none';
      wrap._cellsReveal = function () { show(i); };
      body.appendChild(wrap);
      wrappers.push(wrap);
      s.wrapper = wrap;

      var tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'sdoc-cells-pane-tab' + (i === 0 ? ' is-active' : '');
      tab.setAttribute('role', 'tab');
      tab.textContent = s.name;       // textContent - untrusted name
      if (s.duplicate) {
        tab.classList.add('is-duplicate');
        tab.title = 'Another tab already uses this name; cross-tab references resolve to the first.';
      }
      tab.addEventListener('click', function () { show(i); });
      strip.appendChild(tab);
      tabs.push(tab);
    });

    // Tabs sit at the BOTTOM, like Excel / Google Sheets: the grid first, the
    // tab strip under it.
    pane.appendChild(body);
    pane.appendChild(strip);

    // Place the pane where the first tab was; remove the other tab blocks.
    var first = sheets[0].target;
    if (first && first.parentNode) first.parentNode.replaceChild(pane, first);
    for (var j = 1; j < sheets.length; j++) {
      var t = sheets[j].target;
      if (t && t.parentNode) t.parentNode.removeChild(t);
    }
    show(0);
  }

  // Recompute the whole workbook and return THIS model's result grid, found by
  // object identity in the registered workbook. Used by the fullscreen view and
  // post-edit repaints so a cross-tab reference resolves against the live state
  // of the other tabs (including any in-progress edit to this one). Returns null
  // when the model is not part of a registered workbook (a standalone grid), so
  // the caller falls back to a single-sheet recalc.
  function cellsWorkbookFx(model) {
    return cellsController.recalculateFor(model);
  }
  S.cellsWorkbookFx = cellsWorkbookFx;

  // The full workbook a model belongs to, as { id, sheets: [{name, model}] } in
  // tab order, using each sheet's effective (possibly fullscreen-edited) source
  // model. Returns null for a standalone grid (not part of a registered
  // workbook). Callers use sheets.length > 1 to decide between a one-sheet and
  // a whole-workbook .xlsx export so cross-sheet formulas always resolve.
  function cellsWorkbookGroupFor(model) {
    return cellsController.groupFor(model, function (entry) {
      return (entry.wrapper && entry.wrapper._cellsSource) || entry.model;
    });
  }
  S.cellsWorkbookGroupFor = cellsWorkbookGroupFor;

  // Short numeric display for stats - round to a few decimals, drop trailing
  // zeros, then add thousands separators (same helper the cells use, so the
  // strip reads like the grid: 228,000 not 228000).
  function fmtStatNum(n) {
    if (n == null) return '';
    return CELLS.formatNumber(String(Math.round(n * 100) / 100));
  }

  // A "Sum · Avg · Count" line for a selected range (Excel/Sheets status bar).
  // Empty for nothing / a single cell (the value bar already shows that one).
  // fx (optional, display-aligned) lets formula cells count as their computed
  // value - pass wrapper._cellsFxView alongside wrapper._cellsModel.
  function formatStats(model, sel, fx) {
    if (!sel || sel.empty) return '';
    if (sel.single || (sel.r0 === sel.r1 && sel.c0 === sel.c1)) return '';
    var st = CELLS.selectionStats(model, sel.r0, sel.c0, sel.r1, sel.c1, fx);
    if (st.count === 0) return '';
    var parts = [];
    if (st.numericCount > 0) {
      parts.push('Sum ' + fmtStatNum(st.sum));
      parts.push('Avg ' + fmtStatNum(st.avg));
      if (st.numericCount > 1) {
        parts.push('Min ' + fmtStatNum(st.min));
        parts.push('Max ' + fmtStatNum(st.max));
      }
    }
    parts.push('Count ' + CELLS.formatNumber(String(st.count)));
    return parts.join('   ·   ');
  }
  S.formatCellsStats = formatStats;

  // The fullscreen editor closed with edits: surface the edited/original
  // toggle on the inline grid's bar (sdocs-cells-focus.js calls this hook).
  S.onCellsEdited = function (model, wrapper) {
    if (wrapper && wrapper._cellsMarkEdited) wrapper._cellsMarkEdited();
  };
  S.persistReaderCells = function (model) {
    var record = model.__sdocReadSource;
    if (!record || !S.replaceInteractiveBlock || !window.SDocRichEdit) return;
    var source = window.SDocRichEdit.cellsSource(record.source, model, CELLS);
    if (S.replaceInteractiveBlock('cells', record.index, record.source, source)) record.source = source;
  };

  S.processCells = processCells;
  // Exposed for the fullscreen view + editor to reuse the same renderer.
  S.buildCellsGrid = buildGrid;
  S.buildCellsCopyControls = buildCopyControls;
  return {
    processCells: processCells,
    buildGrid: buildGrid,
    buildCopyControls: buildCopyControls,
    formatStats: formatStats,
    renderColoredFormula: renderColoredFormula,
    highlightFormulaRefs: highlightFormulaRefs,
    clearFormulaRefs: clearFormulaRefs,
    controller: cellsController,
    setSelection: function (nextSelection) { selection = nextSelection || null; },
    destroy: function () {
      if (destroyed) return;
      destroyed = true;
      cellsController.destroy();
      selectionCleanups.splice(0).forEach(function (cleanup) { cleanup(); });
      if (overflowRO && overflowRO.disconnect) overflowRO.disconnect();
      sizeObservers.splice(0).forEach(function (observer) {
        if (observer && observer.disconnect) observer.disconnect();
      });
      if (typeof cancelAnimationFrame === 'function') {
        pendingFrames.splice(0).forEach(function (id) { cancelAnimationFrame.call(window, id); });
      } else pendingFrames.length = 0;
      activeResizeCleanups.slice().forEach(function (cleanup) { cleanup(); });
    },
  };
  }

  function installProduction(root) {
    if (root.SDocs.__cellsUiInstance) return root.SDocs.__cellsUiInstance;
    var instance = create({
      window: root,
      document: root.document,
      state: root.SDocs,
      cells: root.SDocCells,
      formula: root.SDocCellsFormula,
      controller: root.SDocCellsController,
      installMarkedExtension: true,
      bindCommentControls: function (wrapper, model, actions) {
        var comments = root.SDocs.cellsComments;
        return comments && comments.bindControls ? comments.bindControls(wrapper, model, actions) : null;
      },
      onGridBuilt: function (wrapper, model) {
        var comments = root.SDocs.cellsComments;
        if (comments && comments.bindGrid) comments.bindGrid(wrapper, model);
      },
      onGridPaint: function (wrapper, model) {
        var comments = root.SDocs.cellsComments;
        if (comments && comments.paintGrid) comments.paintGrid(wrapper, model);
      },
    });
    root.SDocs.__cellsUiInstance = instance;
    return instance;
  }

  return { create: create, installProduction: installProduction };
});
