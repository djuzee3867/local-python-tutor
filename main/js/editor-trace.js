/* ------------------------------------------------------------------------
   Execution trace, rendered directly in the Ace code editor.

   Instead of stepping through a separate read-only copy of the code in the
   output pane, the user steps through their *own* editor, with each line
   highlighted by colour:

     green  = the line that has just executed
     indigo = the next line to execute
     red    = the line that raised an error

   This is a standalone add-on: it only talks to `window.optFrontend`
   (leaked to globals by visualize.ts) and `window.ace`, so it needs no
   webpack/TypeScript rebuild of build/visualize.bundle.js.

   NB: jQuery is bundled *inside* visualize.bundle.js and is NOT available as
   a global here, so this file sticks to plain DOM APIs.

   Whenever the app changes state, an `opt:modechange` event is fired on
   `document` so that editor-ui.js can follow along. `detail.mode` is one of:

     'edit'    - no trace on screen, the editor is the whole story
     'display' - a trace is on screen and its highlights match the code
     'stale'   - a trace is still on screen but the code has been edited
                 since it ran, so the highlights are gone. It can still be
                 stepped; only the editor highlighting is suspended.
   ------------------------------------------------------------------------ */

(function () {
  'use strict';

  var LINE_CLASS = {
    executed: 'optTraceExecutedLine',
    next: 'optTraceNextLine',
    both: 'optTraceBothLine',
    error: 'optTraceErrorLine'
  };

  var GUTTER_CLASS = {
    executed: 'optTraceExecutedGutter',
    next: 'optTraceNextGutter',
    both: 'optTraceBothGutter',
    error: 'optTraceErrorGutter',
    breakpoint: 'optTraceBreakpointGutter'
  };

  // the keyboard/colour hints live in the page navbar (see visualize.html);
  // this bar under the editor carries the run-time error message
  var TRACE_BAR_HTML = '<div id="editorTraceBar"><div id="etbError"></div></div>';

  var fe = null;          // the OptFrontend instance
  var Range = null;       // ace/range Range constructor
  var markerIds = [];     // Ace marker ids we created
  var decorations = [];   // [row, cssClass] gutter decorations we added
  var settingValue = false; // are we writing to the editor ourselves?

  // Two separate questions, deliberately not one flag: a trace stays on
  // screen and steppable after the code is edited, but its line numbers stop
  // matching the editor, so the highlighting has to stop before the stepping
  // does.
  var traceVisible = false;    // is there a visualizer on screen to step?
  var highlightsValid = false; // does the editor still hold the code that ran?

  function editor() { return fe.pyInputAceEditor; }
  function session() { return fe.pyInputAceEditor.getSession(); }
  function viz() { return fe.myVisualizer; }

  function byId(id) { return document.getElementById(id); }

  function setDisplay(el, value) {
    if (el) {
      el.style.display = value;
    }
  }

  function fireModeChange(mode) {
    document.dispatchEvent(new CustomEvent('opt:modechange', { detail: { mode: mode } }));
  }

  // --------------------------------------------------------------------
  // low-level editor decoration helpers
  // --------------------------------------------------------------------

  function validRow(oneIndexedLine) {
    var row = oneIndexedLine - 1;
    return (row >= 0 && row < session().getDocument().getLength()) ? row : -1;
  }

  function addLineMarker(oneIndexedLine, cssClass) {
    var row = validRow(oneIndexedLine);
    if (row < 0) {
      return;
    }
    // Ace converts the range to screen rows before drawing and derives the
    // marker height from end.row - start.row. Ending at the last column (not
    // column 1) is what makes the highlight cover every visual row of a
    // soft-wrapped line instead of just the first one.
    var endColumn = session().getLine(row).length;
    markerIds.push(session().addMarker(new Range(row, 0, row, endColumn), cssClass, 'fullLine'));
  }

  function addGutter(oneIndexedLine, cssClass) {
    var row = validRow(oneIndexedLine);
    if (row < 0) {
      return;
    }
    session().addGutterDecoration(row, cssClass);
    decorations.push([row, cssClass]);
  }

  function clearDecorations() {
    if (!fe || !fe.pyInputAceEditor) {
      return;
    }
    var s = session();
    markerIds.forEach(function (id) { s.removeMarker(id); });
    markerIds = [];
    decorations.forEach(function (d) { s.removeGutterDecoration(d[0], d[1]); });
    decorations = [];
    s.clearAnnotations();
  }

  // keep the highlighted line inside the editor's own scroll viewport, and
  // make sure the editor itself has not been scrolled off the page
  function keepLineVisible(oneIndexedLine) {
    if (!oneIndexedLine) {
      return;
    }
    var ed = editor();
    var row = oneIndexedLine - 1;
    var first = ed.getFirstVisibleRow();
    var last = ed.getLastVisibleRow();
    if (row <= first || row >= last) {
      ed.scrollToLine(row, true /* center */, true /* animate */);
    }

    // Above the 1000px breakpoint the app is a fixed-height shell and the
    // page cannot scroll at all; only the stacked narrow layout can put the
    // editor off screen, so don't bother measuring in the common case.
    var doc = document.documentElement;
    if (doc.scrollHeight <= doc.clientHeight) {
      return;
    }
    var pane = byId('codeInputPane');
    if (!pane) {
      return;
    }
    var box = pane.getBoundingClientRect();
    if (box.bottom < 80 || box.top > window.innerHeight - 80) {
      try {
        window.scrollBy({ top: Math.round(box.top - 80), behavior: 'smooth' });
      } catch (e) {
        window.scrollBy(0, Math.round(box.top - 80));
      }
    }
  }

  // --------------------------------------------------------------------
  // rendering the current trace step onto the editor
  // --------------------------------------------------------------------

  function renderBreakpointGutters() {
    var v = viz();
    if (!v || !v.codeOutputLines) {
      return;
    }
    v.codeOutputLines.forEach(function (d) {
      if (d.breakpointHere) {
        addGutter(d.lineNumber, GUTTER_CLASS.breakpoint);
      }
    });
  }

  function renderHighlights() {
    var v = viz();
    if (!highlightsValid || !v || !v.curTrace) {
      return;
    }

    // recompute curLineNumber / prevLineNumber / curLineExceptionMsg; this is
    // idempotent, and guards against being called outside of updateOutput()
    v.updateLineAndExceptionInfo();

    clearDecorations();

    var curEntry = v.curTrace[v.curInstr];
    var errorLine = v.curLineExceptionMsg ? curEntry.line : null;
    var executedLine = v.prevLineNumber || null; // the line that just ran
    var nextLine = v.curLineNumber || null;      // the line about to run

    // red wins over the other two colours on the same line
    if (errorLine) {
      if (executedLine === errorLine) { executedLine = null; }
      if (nextLine === errorLine) { nextLine = null; }
    }

    if (executedLine && executedLine === nextLine) {
      addLineMarker(executedLine, LINE_CLASS.both);
      addGutter(executedLine, GUTTER_CLASS.both);
    } else {
      if (executedLine) {
        addLineMarker(executedLine, LINE_CLASS.executed);
        addGutter(executedLine, GUTTER_CLASS.executed);
      }
      if (nextLine) {
        addLineMarker(nextLine, LINE_CLASS.next);
        addGutter(nextLine, GUTTER_CLASS.next);
      }
    }

    if (errorLine) {
      addLineMarker(errorLine, LINE_CLASS.error);
      addGutter(errorLine, GUTTER_CLASS.error);
      session().setAnnotations([{
        row: errorLine - 1,
        column: 0,
        type: 'error',
        text: v.curLineExceptionMsg
      }]);
    }

    renderBreakpointGutters();
    updateErrorBox();
    keepLineVisible(errorLine || nextLine || executedLine);
  }

  function updateErrorBox() {
    var v = viz();
    var errBox = byId('etbError');
    if (!errBox) {
      return;
    }
    if (v && v.curLineExceptionMsg) {
      errBox.textContent = v.curLineExceptionMsg;
      errBox.classList.add('etbVisible');
    } else {
      errBox.textContent = '';
      errBox.classList.remove('etbVisible');
    }
  }

  function buildTraceBar() {
    if (byId('editorTraceBar')) {
      return;
    }
    var anchor = byId('frontendErrorOutput') || byId('codeInputPane');
    if (anchor) {
      anchor.insertAdjacentHTML('afterend', TRACE_BAR_HTML);
    }
  }

  // The navbar's arrow hint is lit whenever there is a trace to step, but the
  // colour legend goes back to dimmed once the highlights are suspended --
  // there are no colours on screen to explain any more.
  function syncHints() {
    var bar = byId('traceHintBar');
    if (bar) {
      bar.classList.toggle('thStepping', traceVisible);
      bar.classList.toggle('thHighlightsOff', traceVisible && !highlightsValid);
    }
  }

  // --------------------------------------------------------------------
  // entering / leaving trace mode
  // --------------------------------------------------------------------

  // Hide the output pane's duplicate read-only code listing -- the editor is
  // now the code display. This must run only AFTER the visualizer's first
  // updateOutput(), because CodeDisplay.updateCodOutput() measures that
  // listing's row height once and asserts it is > 0.
  function hideDuplicateCodeDisplay() {
    var outputPane = byId('pyOutputPane');
    if (outputPane) {
      setDisplay(outputPane.querySelector('#codeDisplayDiv'), 'none');
    }
  }

  function attachStepHook() {
    var v = viz();
    if (!v || v.__optEditorTraceHooked) {
      return;
    }
    v.__optEditorTraceHooked = true;
    v.add_pytutor_hook('end_updateOutput', function () {
      renderHighlights();
      return [false]; // let any other hooks run too
    });
  }

  function enterTraceMode() {
    var v = viz();
    if (!v) {
      return;
    }
    traceVisible = true;
    highlightsValid = true;

    // the editor must show exactly the code that was executed, or the line
    // numbers in the trace would point at the wrong lines
    if (typeof v.curInputCode === 'string' && fe.pyInputGetValue() !== v.curInputCode) {
      settingValue = true;
      editor().setValue(v.curInputCode, -1);
      settingValue = false;
    }

    var tracePanel = byId('tracePanel');
    if (tracePanel) {
      tracePanel.classList.remove('optTraceStale');
    }

    var inputPane = byId('pyInputPane');
    if (inputPane) {
      inputPane.classList.add('optTraceActive');
      setDisplay(inputPane, '');
    }
    hideDuplicateCodeDisplay();
    syncHints();
    editor().resize(true);

    attachStepHook();
    renderHighlights();
    fireModeChange('display');
  }

  function exitTraceMode() {
    traceVisible = false;
    highlightsValid = false;
    syncHints();
    clearDecorations();
    var inputPane = byId('pyInputPane');
    if (inputPane) {
      inputPane.classList.remove('optTraceActive');
    }
    var tracePanel = byId('tracePanel');
    if (tracePanel) {
      tracePanel.classList.remove('optTraceStale');
    }
    var errBox = byId('etbError');
    if (errBox) {
      errBox.textContent = '';
      errBox.classList.remove('etbVisible');
    }
    fireModeChange('edit');
  }

  // --------------------------------------------------------------------
  // breakpoints: click the editor gutter instead of the code listing
  // --------------------------------------------------------------------

  function initGutterBreakpoints() {
    editor().on('guttermousedown', function (e) {
      var v = viz();
      // highlightsValid, not traceVisible: once the code has been edited the
      // clicked row no longer maps to the trace's line numbers
      if (!highlightsValid || !v || !v.codeOutputLines) {
        return;
      }
      var target = e.domEvent && e.domEvent.target;
      if (target && target.className &&
          String(target.className).indexOf('ace_fold-widget') >= 0) {
        return;
      }

      var row = e.getDocumentPosition().row;
      var lineInfo = v.codeOutputLines[row];
      // a line that never executed can't hold a breakpoint
      if (!lineInfo || !lineInfo.executionPoints || lineInfo.executionPoints.length === 0) {
        return;
      }

      lineInfo.breakpointHere = !lineInfo.breakpointHere;
      if (lineInfo.breakpointHere) {
        v.setBreakpoint(lineInfo);
      } else {
        v.unsetBreakpoint(lineInfo);
      }

      e.stop();
      renderHighlights();
    });
  }

  // --------------------------------------------------------------------
  // editing during a trace
  // --------------------------------------------------------------------

  // The editor stays editable while a trace is on screen, so no Reset is
  // needed before fixing the code. The moment the code changes, though, the
  // line numbers in the trace stop matching it, so the highlights come off
  // and the trace is marked stale. It stays on screen, and stays steppable,
  // for reference until the next Run.
  function markTraceStale() {
    if (!highlightsValid) {
      return;
    }
    highlightsValid = false;
    clearDecorations();
    syncHints();
    var tracePanel = byId('tracePanel');
    if (tracePanel) {
      tracePanel.classList.add('optTraceStale');
    }
    fireModeChange('stale');
  }

  function initEditWhileTracing() {
    session().on('change', function () {
      if (settingValue) {
        return; // our own setValue(), not the user typing
      }
      if (highlightsValid) {
        markTraceStale();
        return;
      }
      // No trace, but there may still be a red line from a run that failed
      // to compile. Ace ranges don't move with the text, so that highlight
      // would drift onto whatever line ends up at that row.
      if (markerIds.length > 0 || decorations.length > 0) {
        clearDecorations();
      }
    });
  }

  // --------------------------------------------------------------------
  // arrow keys step through the trace
  // --------------------------------------------------------------------

  // While the caret is in the code editor the arrow keys stay the editor's
  // own -- they move the caret so the code can be read and edited. Stepping
  // with the arrows works everywhere else on the page.
  function isTypingTarget(el) {
    if (!el) {
      return false;
    }
    if (el.closest && el.closest('#codeInputPane')) {
      return true;
    }
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function initArrowKeyStepping() {
    // capture phase, so this wins over Ace's own key handling
    document.addEventListener('keydown', function (e) {
      // traceVisible, not highlightsValid: a stale trace is still steppable,
      // the same as the Back/Forward buttons next to it
      if (!traceVisible || !viz()) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) {
        return;
      }
      if (isTypingTarget(e.target)) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        viz().stepBack();
      } else if (e.key === 'ArrowRight') {
        viz().stepForward();
      } else {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    }, true);
  }

  // --------------------------------------------------------------------
  // errors that abort execution (syntax errors etc.): no visualizer is
  // created for these, so highlight the offending line in the editor here
  // --------------------------------------------------------------------

  function showFatalError(trace) {
    if (!trace || trace.length === 0) {
      return;
    }
    var killer = null;
    for (var i = trace.length - 1; i >= 0; i--) {
      if (trace[i].exception_msg) {
        killer = trace[i];
        break;
      }
    }
    if (!killer || !killer.line) {
      return;
    }
    clearDecorations();
    addLineMarker(killer.line, LINE_CLASS.error);
    addGutter(killer.line, GUTTER_CLASS.error);
    session().setAnnotations([{
      row: killer.line - 1,
      column: 0,
      type: 'error',
      text: killer.exception_msg
    }]);
    keepLineVisible(killer.line);
  }

  // --------------------------------------------------------------------
  // wire everything into the existing frontend
  // --------------------------------------------------------------------

  function install(frontend) {
    fe = frontend;
    Range = window.ace.require('ace/range').Range;

    buildTraceBar();
    initGutterBreakpoints();
    initArrowKeyStepping();
    initEditWhileTracing();

    var origUpdateAppDisplay = fe.updateAppDisplay.bind(fe);
    fe.updateAppDisplay = function (newAppMode) {
      origUpdateAppDisplay(newAppMode);
      // read fe.appMode, not newAppMode: updateAppDisplay canonicalizes it
      // (e.g. 'display' falls back to 'edit' when there is no visualizer)
      if (fe.appMode === 'display') {
        enterTraceMode();
      } else {
        exitTraceMode();
      }
    };

    var origHandleUncaughtException = fe.handleUncaughtException.bind(fe);
    fe.handleUncaughtException = function (trace) {
      origHandleUncaughtException(trace);
      showFatalError(trace);
    };

    // clear stale highlights from the previous run as soon as a new one starts
    var origStartExecutingCode = fe.startExecutingCode.bind(fe);
    fe.startExecutingCode = function (startingInstruction) {
      clearDecorations();
      origStartExecutingCode(startingInstruction);
    };

    // if we're already in display mode (e.g. a #mode=display permalink)
    if (fe.appMode === 'display' && viz()) {
      enterTraceMode();
    } else {
      fireModeChange('edit');
    }
  }

  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    if (window.optFrontend && window.optFrontend.pyInputAceEditor && window.ace) {
      clearInterval(timer);
      install(window.optFrontend);
    } else if (tries > 100) {
      clearInterval(timer); // give up after ~10s
    }
  }, 100);
})();
