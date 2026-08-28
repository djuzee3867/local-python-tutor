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

  // opt-frontend.ts calls setBehavioursEnabled(false), and the bundled python
  // mode has no behaviour attached anyway, so typing ( or ' or " inserted a
  // lone character. Wiring up Ace's own cstyle behaviour is what gives the
  // auto-closing pair -- along with stepping over a closer you type yourself
  // and removing both halves on backspace, which hand-rolled key handling
  // would have to reproduce.
  function initAutoPairs() {
    var CstyleBehaviour;
    try {
      CstyleBehaviour = window.ace.require('ace/mode/behaviour/cstyle').CstyleBehaviour;
    } catch (e) {
      return; // not present in this Ace build; leave the editor as it was
    }
    if (!CstyleBehaviour) {
      return;
    }

    var apply = function () {
      var mode = session().getMode();
      if (mode && !mode.$behaviour) {
        mode.$behaviour = new CstyleBehaviour();
      }
      editor().setBehavioursEnabled(true);
    };

    apply();
    // setAceMode() re-sets the mode on the session and can hand back a mode
    // object that has no behaviour on it
    session().on('changeMode', apply);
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

  // navigator.clipboard only exists in a secure context, and the README tells
  // people to open this over http://<ip>:5000 -- so there has to be a path
  // that works without it. execCommand still does, from inside a click.
  function copyViaExecCommand(text) {
    var scratch = document.createElement('textarea');
    scratch.value = text;
    scratch.setAttribute('readonly', 'readonly');
    scratch.style.position = 'fixed';
    scratch.style.top = '-1000px';
    document.body.appendChild(scratch);
    scratch.select();

    var copied = false;
    try {
      copied = document.execCommand('copy');
    } catch (e) {
      copied = false;
    }
    document.body.removeChild(scratch);
    editor().focus(); // the scratch textarea stole the caret
    return copied;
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
            flashButton(copyBtn, copyViaExecCommand(text) ? 'Copied' : 'Press Ctrl+C');
          });
        } else {
          flashButton(copyBtn, copyViaExecCommand(text) ? 'Copied' : 'Press Ctrl+C');
        }
      });
    }

    if (pasteBtn) {
      pasteBtn.addEventListener('click', function () {
        // Reading the clipboard has no execCommand equivalent -- the browser
        // will only hand it over through the async API, and only in a secure
        // context. Everywhere else, Ctrl+V into the editor is the only way.
        if (!navigator.clipboard || !navigator.clipboard.readText) {
          flashButton(pasteBtn, 'Press Ctrl+V');
          editor().focus();
          return;
        }
        navigator.clipboard.readText().then(function (text) {
          if (text) {
            setCode(text);
          }
        }, function () {
          flashButton(pasteBtn, 'Press Ctrl+V');
          editor().focus();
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
      var btn = byId('executeBtn');
      // check before preventDefault, or the key is swallowed even when we
      // are not going to run anything (e.g. inside the raw-input box while
      // an execution is already in flight)
      if (!btn || btn.disabled || fe.isExecutingCode) {
        return;
      }
      e.preventDefault();
      btn.click();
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
    var fallbackTimer = null;

    var cancelFallbackTimer = function () {
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
    };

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

    var useFallback = function () {
      fallbackTimer = null;
      if (document.fullscreenElement !== target) {
        target.classList.add('optFullscreenFallback');
        sync();
      }
    };

    btn.addEventListener('click', function () {
      cancelFallbackTimer();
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
      if (req && req.then) {
        req.then(sync, useFallback);
      }
      // some embedders neither resolve nor reject the promise, so check back.
      // Any real fullscreenchange cancels this first, otherwise leaving
      // fullscreen within the window would be misread as the API failing.
      fallbackTimer = setTimeout(useFallback, 300);
    });

    document.addEventListener('fullscreenchange', function () {
      cancelFallbackTimer();
      sync();
    });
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
      var styles = getComputedStyle(workspace);
      var padLeft = parseFloat(styles.paddingLeft) || 0;
      var padRight = parseFloat(styles.paddingRight) || 0;
      var available = box.width - padLeft - padRight - splitter.offsetWidth;
      var max = available - MIN_RIGHT;
      // too narrow to honour both minimums -- clamping here would silently
      // squeeze the right panel below MIN_RIGHT, so leave the split alone
      if (max < MIN_LEFT) {
        return;
      }
      var width = Math.max(MIN_LEFT, Math.min(clientX - box.left - padLeft, max));
      workspace.style.setProperty('--left-col', Math.round(width) + 'px');
    };

    // Pointer events with capture, so a release outside the window still ends
    // the drag -- with mouseup on document, that release is never delivered
    // and the splitter keeps following the mouse with no button held.
    splitter.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) {
        return;
      }
      dragging = true;
      splitter.setPointerCapture(e.pointerId);
      workspace.classList.add('dragging');
      document.body.style.userSelect = 'none'; // don't select code while dragging
      e.preventDefault();
    });

    splitter.addEventListener('pointermove', function (e) {
      if (dragging) {
        applyWidth(e.clientX);
      }
    });

    var endDrag = function (e) {
      if (!dragging) {
        return;
      }
      dragging = false;
      if (e && splitter.hasPointerCapture && splitter.hasPointerCapture(e.pointerId)) {
        splitter.releasePointerCapture(e.pointerId);
      }
      workspace.classList.remove('dragging');
      document.body.style.userSelect = '';
      editor().resize(true);
      if (fe.myVisualizer) {
        fe.myVisualizer.redrawConnectors();
      }
    };

    splitter.addEventListener('pointerup', endDrag);
    splitter.addEventListener('pointercancel', endDrag);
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
    initAutoPairs();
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
