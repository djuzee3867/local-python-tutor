/* ------------------------------------------------------------------------
   Editor toolbar and card chrome: font size, soft wrap, copy / paste /
   clear, Run / Reset, line count, status chips, the splitter and a
   fullscreen toggle.

   Like editor-trace.js this is a plain-DOM add-on over the compiled
   build/visualize.bundle.js (jQuery is not a global here). It listens for
   the `opt:modechange` event fired by editor-trace.js.
   ------------------------------------------------------------------------ */

(function () {
  'use strict';

  var DEFAULT_FONT_SIZE = 14;

  var fe = null;
  var appMode = 'edit';

  function byId(id) { return document.getElementById(id); }
  function editor() { return fe.pyInputAceEditor; }
  function session() { return fe.pyInputAceEditor.getSession(); }

  // --------------------------------------------------------------------
  // status pills
  // --------------------------------------------------------------------

  // `base` is 'badge' for the editor chip and 'meta' for the trace chip;
  // `kind` is '', 'ok', 'running' or 'error'
  function setChip(id, base, text, kind) {
    var el = byId(id);
    if (!el) {
      return;
    }
    el.className = base + (kind ? ' ' + kind : '');
    el.innerHTML = '';
    var dot = document.createElement('span');
    dot.className = (base === 'badge') ? 'statusDot' : 'metaDot';
    el.appendChild(dot);
    el.appendChild(document.createTextNode(text));
  }

  function refreshStatus() {
    if (fe.isExecutingCode) {
      setChip('editorStatus', 'badge', 'Running', 'running');
      setChip('traceStatus', 'meta', 'Running', 'running');
      return;
    }

    var frontendError = byId('frontendErrorOutput');
    var hasFrontendError = frontendError && frontendError.textContent.trim() !== '';
    setChip('editorStatus', 'badge',
            hasFrontendError ? 'Error' : 'Ready',
            hasFrontendError ? 'error' : 'ok');

    var v = fe.myVisualizer;
    if (appMode === 'stale') {
      // the code has been edited, so the trace on screen no longer matches it
      setChip('traceStatus', 'meta', 'Stale — press Run', '');
    } else if (appMode === 'display' && v) {
      var hasError = v.curTrace.some(function (e) {
        return e.event === 'exception' || e.event === 'uncaught_exception';
      });
      setChip('traceStatus', 'meta', hasError ? 'Error' : 'Ready', hasError ? 'error' : 'ok');
    } else {
      setChip('traceStatus', 'meta', 'Waiting', '');
    }
  }

  // --------------------------------------------------------------------
  // editor helpers
  // --------------------------------------------------------------------

  // editor-trace.css sizes the gutter arrows against one text row, which only
  // CSS can't know; publish Ace's measured row height as a custom property
  function publishLineHeight() {
    var pane = byId('codeInputPane');
    var h = editor().renderer && editor().renderer.lineHeight;
    if (pane && h) {
      pane.style.setProperty('--ace-line-height', h + 'px');
    }
  }

  function updateLineCount() {
    var label = byId('lineCountLabel');
    if (label) {
      var n = session().getDocument().getLength();
      label.textContent = n + (n === 1 ? ' line' : ' lines');
    }
  }

  // Replacing the whole buffer throws the current trace away entirely, so
  // clear the visualization first. This has to cover 'stale' too, or Clear
  // behaves differently depending on whether the user typed beforehand.
  function ensureEditable() {
    if (appMode === 'display' || appMode === 'stale') {
      fe.enterEditMode();
    }
  }

  function setCode(text) {
    ensureEditable();
    editor().setValue(text, -1);
    editor().focus();
  }

  function flashButton(btn, text) {
    if (!btn || btn.dataset.flashing === '1') {
      return;
    }
    var original = btn.textContent;
    btn.dataset.flashing = '1';
    btn.textContent = text;
    setTimeout(function () {
      btn.textContent = original;
      btn.dataset.flashing = '0';
    }, 1200);
  }

  // --------------------------------------------------------------------
  // toolbar wiring
  // --------------------------------------------------------------------

  function initFontSize() {
    var range = byId('fontSizeRange');
    var label = byId('fontSizeLabel');
    if (!range) {
      return;
    }
    var apply = function () {
      var px = Number(range.value) || DEFAULT_FONT_SIZE;
      editor().setFontSize(px + 'px');
      if (label) {
        label.textContent = px + 'px';
      }
      publishLineHeight();
    };
    range.addEventListener('input', apply);
    apply();
  }

  function initWrapToggle() {
    var box = byId('wrapToggle');
    if (!box) {
      return;
    }
    box.addEventListener('change', function () {
      session().setUseWrapMode(box.checked);
    });
    session().setUseWrapMode(box.checked);
  }

  function initClipboardButtons() {
    var copyBtn = byId('copyBtn');
    var pasteBtn = byId('pasteBtn');
    var clearBtn = byId('clearBtn');

    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var text = fe.pyInputGetValue();
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () {
            flashButton(copyBtn, 'Copied');
          }, function () {
            flashButton(copyBtn, 'Blocked');
          });
        } else {
          flashButton(copyBtn, 'Blocked');
        }
      });
    }

    if (pasteBtn) {
      pasteBtn.addEventListener('click', function () {
        // reading the clipboard needs an explicit browser permission; if it
        // is refused, fall back to telling the user to use Ctrl+V
        if (!navigator.clipboard || !navigator.clipboard.readText) {
          flashButton(pasteBtn, 'Use Ctrl+V');
          return;
        }
        navigator.clipboard.readText().then(function (text) {
          if (text) {
            setCode(text);
          }
        }, function () {
          flashButton(pasteBtn, 'Use Ctrl+V');
        });
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        setCode('');
      });
    }
  }

  function initRunReset() {
    // #executeBtn is already bound to executeCodeFromScratch by the bundle;
    // only its label needs to follow this UI's wording
    var origStart = fe.startExecutingCode.bind(fe);
    fe.startExecutingCode = function (startingInstruction) {
      origStart(startingInstruction);
      var btn = byId('executeBtn');
      if (btn) {
        btn.innerHTML = 'Running&hellip;';
      }
      refreshStatus();
    };

    var origDone = fe.doneExecutingCode.bind(fe);
    fe.doneExecutingCode = function () {
      origDone();
      var btn = byId('executeBtn');
      if (btn) {
        btn.innerHTML = 'Run';
      }
      refreshStatus();
    };

    // Ctrl+Enter (Cmd+Enter on a Mac) runs the code from anywhere on the
    // page, including from inside the editor. Shift is ignored so that
    // Ctrl+Shift+Enter works too.
    document.addEventListener('keydown', function (e) {
      if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter') {
        return;
      }
      e.preventDefault();
      var btn = byId('executeBtn');
      if (btn && !btn.disabled && !fe.isExecutingCode) {
        btn.click();
      }
    }, true);

    var resetBtn = byId('resetBtn');
    if (resetBtn) {
      // Reset drops the current trace and hands the editor back; it does not
      // touch the code (use Clear for that)
      resetBtn.addEventListener('click', function () {
        fe.enterEditMode();
        fe.clearFrontendError();
        refreshStatus();
        editor().focus();
      });
    }
  }

  function initFullscreen() {
    var btn = byId('fullscreenBtn');
    // go fullscreen with the whole app so the code editor and the navbar's
    // shortcut hints come along, not just the trace panel on its own
    var target = byId('optRoot');
    if (!btn || !target || !target.requestFullscreen) {
      if (btn) { btn.style.display = 'none'; }
      return;
    }
    var isExpanded = function () {
      return document.fullscreenElement === target ||
             target.classList.contains('optFullscreenFallback');
    };

    var sync = function () {
      btn.innerHTML = isExpanded() ? '&#x2199; Exit fullscreen' : '&#x2197; Fullscreen';
      // the editor and the jsPlumb connectors both need to re-measure
      editor().resize(true);
      if (fe.myVisualizer) {
        fe.myVisualizer.redrawConnectors();
      }
    };

    btn.addEventListener('click', function () {
      if (isExpanded()) {
        target.classList.remove('optFullscreenFallback');
        if (document.fullscreenElement === target) {
          document.exitFullscreen();
        }
        sync();
        return;
      }
      // some embedding contexts refuse the Fullscreen API; expand with CSS
      // instead of leaving the button doing nothing
      var req;
      try {
        req = target.requestFullscreen();
      } catch (e) {
        req = null;
      }
      var useFallback = function () {
        if (document.fullscreenElement !== target) {
          target.classList.add('optFullscreenFallback');
          sync();
        }
      };
      if (req && req.then) {
        req.then(sync, useFallback);
      }
      // some embedders neither resolve nor reject the promise, so check back
      setTimeout(useFallback, 300);
    });

    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && target.classList.contains('optFullscreenFallback')) {
        target.classList.remove('optFullscreenFallback');
        sync();
      }
    });
  }

  // --------------------------------------------------------------------
  // splitter: drag to rebalance the two panels
  // --------------------------------------------------------------------

  function initSplitter() {
    var splitter = byId('optSplitter');
    var workspace = byId('optWorkspace');
    if (!splitter || !workspace) {
      return;
    }

    var MIN_LEFT = 320;
    var MIN_RIGHT = 360;
    var dragging = false;

    var applyWidth = function (clientX) {
      var box = workspace.getBoundingClientRect();
      var padding = 16; // #optWorkspace side padding
      var width = clientX - box.left - padding;
      var max = box.width - (padding * 2) - 14 - MIN_RIGHT;
      width = Math.max(MIN_LEFT, Math.min(width, max));
      if (width >= MIN_LEFT) {
        workspace.style.setProperty('--left-col', Math.round(width) + 'px');
      }
    };

    splitter.addEventListener('mousedown', function (e) {
      dragging = true;
      workspace.classList.add('dragging');
      // keep the drag from selecting text in the editor
      document.body.style.userSelect = 'none';
      e.preventDefault();
    });

    document.addEventListener('mousemove', function (e) {
      if (dragging) {
        applyWidth(e.clientX);
      }
    });

    document.addEventListener('mouseup', function () {
      if (!dragging) {
        return;
      }
      dragging = false;
      workspace.classList.remove('dragging');
      document.body.style.userSelect = '';
      editor().resize(true);
      if (fe.myVisualizer) {
        fe.myVisualizer.redrawConnectors();
      }
    });
  }

  // --------------------------------------------------------------------

  function onModeChange(mode) {
    appMode = mode;
    var empty = byId('traceEmptyState');
    if (empty) {
      // 'stale' still has a visualization on screen, so the "press Run to
      // visualize" placeholder must stay hidden -- otherwise it renders
      // directly above the trace it says is missing
      var hasTrace = (mode === 'display' || mode === 'stale');
      empty.style.display = hasTrace ? 'none' : '';
    }
    refreshStatus();
  }

  function install(frontend) {
    fe = frontend;

    // the bundle sizes the editor inline and auto-grows it; this layout
    // gives it a fixed height with its own scrollbar instead
    editor().setOptions({ minLines: null, maxLines: null });
    var pane = byId('codeInputPane');
    if (pane) {
      pane.style.width = '';
      pane.style.height = '';
    }

    initFontSize();
    initWrapToggle();
    initClipboardButtons();
    initRunReset();
    initFullscreen();
    initSplitter();

    session().on('change', updateLineCount);
    updateLineCount();

    document.addEventListener('opt:modechange', function (e) {
      onModeChange(e.detail && e.detail.mode);
    });

    // #frontendErrorOutput is written to by the bundle, so watch it
    var errorNode = byId('frontendErrorOutput');
    if (errorNode && window.MutationObserver) {
      new MutationObserver(refreshStatus).observe(errorNode, {
        childList: true, subtree: true, characterData: true
      });
    }

    editor().resize(true);
    publishLineHeight();
    refreshStatus();
  }

  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    if (window.optFrontend && window.optFrontend.pyInputAceEditor && window.ace) {
      clearInterval(timer);
      install(window.optFrontend);
    } else if (tries > 100) {
      clearInterval(timer);
    }
  }, 100);
})();
