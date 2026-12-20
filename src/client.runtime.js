
var GUARD = '__dshSessionMinimapV1';
var HOST_ID = 'dsh-session-minimap';
var GLOBAL_STYLE_ID = 'dsh-session-minimap-global-style';
var NATIVE_ATTR = 'data-dsh-session-minimap-native-rail';
var COLLAPSE_KEY = 'dsh-session-minimap:collapsed';
var MIN_HEIGHT = 34;
var GAP = 4;
var PREVIEW_LIMIT = 160;
var STYLE_TEXT = __STYLE_JSON__;

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
    return ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;';
  });
}

function detectStrings() {
  var lang = '';
  try { lang = ((document.documentElement && document.documentElement.lang) || '').toLowerCase(); } catch (e) {}
  if (!lang) { try { lang = (navigator.language || '').toLowerCase(); } catch (e2) {} }
  var zh = lang.indexOf('zh') === 0;
  if (zh) {
    return {
      title: '会话地图', count: function (n) { return n + ' 轮'; }, empty: '暂无对话轮次',
      collapse: '折叠地图', expand: '展开地图', startLabel: '开头', endLabel: '结尾',
      jumpStart: function (n) { return '跳转到第 ' + n + ' 轮开头'; },
      jumpEnd: function (n) { return '跳转到第 ' + n + ' 轮结尾'; },
      turnLabel: function (n) { return '第 ' + n + ' 轮'; },
      promptLabel: '提问', responseLabel: '回复', tipHint: '上沿 = 开头 · 下沿 = 结尾',
      noPrompt: '（无文字提问）', emptyPreview: '（无文字预览）', navLabel: '会话地图', partialHint: '仅已加载轮次 · 上=开头 下=结尾'
    };
  }
  return {
    title: 'Session Map', count: function (n) { return n + (n === 1 ? ' turn' : ' turns'); }, empty: 'No turns yet',
    collapse: 'Collapse map', expand: 'Expand map', startLabel: 'START', endLabel: 'END',
    jumpStart: function (n) { return 'Jump to start of turn ' + n; },
    jumpEnd: function (n) { return 'Jump to end of turn ' + n; },
    turnLabel: function (n) { return 'Turn ' + n; },
    promptLabel: 'YOU', responseLabel: 'REPLY', tipHint: 'Top edge = start · Bottom edge = end',
    noPrompt: '(no text prompt)', emptyPreview: '(no preview)', navLabel: 'Session mini map', partialHint: 'Loaded turns only · Top=start Bottom=end'
  };
}

function isEditable(target) {
  if (!target || !target.closest) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
}

function isEditableNode(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.matches && node.matches('input, textarea, select, [role="textbox"]')) return true;
  var ce = node.getAttribute ? node.getAttribute('contenteditable') : null;
  return ce === '' || ce === 'true' || ce === 'plaintext-only';
}
function isEditableEvent(ev) {
  if (!ev) return false;
  var path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
  for (var i = 0; i < path.length; i++) { if (isEditableNode(path[i])) return true; }
  return isEditableNode(ev.target) || isEditable(ev.target);
}
function isFiniteRect(r) { return r && r.width > 0.5 && r.height > 0.5; }

function findConversation(preferred) {
  if (!document || !document.querySelectorAll) return null;
  var list = document.querySelectorAll('[data-conversation-content]');
  var candidates = [];
  for (var i = 0; i < list.length; i++) {
    var el = list[i];
    var r;
    try { r = el.getBoundingClientRect(); } catch (e) { continue; }
    if (!r || r.width < 40 || r.height < 80) continue;
    if (!el.querySelector('[data-chat-flow]')) continue;
    candidates.push({ el: el, area: r.width * r.height, phase: el.getAttribute('data-content-phase') || '', hasSession: !!el.getAttribute('data-conversation-session') });
  }
  if (!candidates.length) return null;
  var active = candidates.filter(function (c) { return c.phase === 'active' && c.hasSession; });
  if (active.length) {
    active.sort(function (a, b) { return b.area - a.area; });
    return active[0].el;
  }
  if (preferred && preferred.isConnected) {
    for (var p = 0; p < candidates.length; p++) if (candidates[p].el === preferred) return preferred;
  }
  var withSession = candidates.filter(function (c) { return c.hasSession; });
  var pool = withSession.length ? withSession : candidates;
  pool.sort(function (a, b) { return b.area - a.area; });
  return pool[0].el;
}

function findColumn(conv) {
  if (!conv) return null;
  var flows = conv.querySelectorAll('[data-chat-flow]');
  for (var i = 0; i < flows.length; i++) {
    var el = flows[i];
    if (el.closest && el.closest('[data-chat-turn], [data-chat-group-key], [data-step-process-content]')) continue;
    return el;
  }
  return conv.querySelector('[data-chat-flow]');
}

function findScroller(column, conv) {
  var el = column ? column.parentElement : null;
  var firstOverflow = null;
  while (el && el !== document.body && el !== document.documentElement) {
    var cs = null;
    try { cs = getComputedStyle(el); } catch (e) { break; }
    var oy = cs && cs.overflowY ? cs.overflowY : '';
    if (/(auto|scroll|overlay)/.test(oy)) {
      if (!firstOverflow) firstOverflow = el;
      if (el.scrollHeight > el.clientHeight + 2) return el;
    }
    if (el === conv) break;
    el = el.parentElement;
  }
  if (firstOverflow) return firstOverflow;
  var fallback = conv ? conv.querySelector('[data-conversation-scroll]') : null;
  if (fallback) return fallback;
  return column ? column.parentElement : null;
}

function clipText(text, limit) {
  var normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (normalized.length > limit * 2) normalized = normalized.slice(0, limit * 2);
  return normalized;
}

var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, BUTTON: 1, SVG: 1, TEXTAREA: 1, SELECT: 1, INPUT: 1 };
function extractPreviewText(root, limit) {
  if (!root) return '';
  var budget = Math.max(80, limit * 2);
  var out = '';
  function walk(node) {
    if (!node || out.length >= budget) return;
    if (node.nodeType === 3) { out += node.nodeValue + ' '; return; }
    if (node.nodeType !== 1) return;
    var tag = node.tagName ? String(node.tagName).toUpperCase() : '';
    if (SKIP_TAGS[tag]) return;
    if (node.getAttribute) {
      if (node.getAttribute('aria-hidden') === 'true') return;
      if (node.hasAttribute('data-sm-skip')) return;
    }
    for (var c = node.firstChild; c; c = c.nextSibling) walk(c);
  }
  walk(root);
  return clipText(out, limit);
}

function createController() {
  var disposed = false;
  var strings = detectStrings();
  var collapsed = false;
  try { collapsed = window.localStorage.getItem(COLLAPSE_KEY) === '1'; } catch (e) {}

  var host = null, shadow = null, panel = null, titleEl = null, countEl = null, toggleBtn = null;
  var mapScroll = null, track = null, thumbEl = null, tooltipEl = null, emptyEl = null, miniEl = null, hintEl = null;
  var globalStyle = null, globalStyleOwned = false;

  var convEl = null, columnEl = null, scrollerEl = null, composerEl = null;
  var scopes = [], layout = null, activeTurn = null, hoverTurn = null, focusTurn = null, pinnedTurn = null, pinTarget = null, pinSettled = false;
  var activeSessionKey = null;
  var scopeEls = Object.create(null);
  var promptByTurn = Object.create(null);
  var responseByTurn = Object.create(null);
  var markedNavs = [];
  var resizeObs = null, mutationObs = null, bodyObs = null, convObs = null;
  var rafScroll = 0, rafMeasure = 0, timerMeasure = 0, timerAdopt = 0, timerFlash = 0, timerPin = 0, rafResize = 0;
  var flashTurn = null;
  var bound = false;

  function ensureGlobalStyle() {
    var styleId = GLOBAL_STYLE_ID;
    var existing = document.getElementById(styleId);
    if (existing) {
      var n = 0;
      do { n++; styleId = GLOBAL_STYLE_ID + '-rule-' + n; existing = document.getElementById(styleId); } while (existing);
    }
    globalStyle = document.createElement('style');
    globalStyle.id = styleId;
    globalStyle.setAttribute('data-dsh-session-minimap-owned', '1');
    globalStyle.textContent = '[' + NATIVE_ATTR + '="1"]{display:none !important;}';
    (document.head || document.documentElement).appendChild(globalStyle);
    globalStyleOwned = true;
  }

  function buildDom() {
    host = document.createElement('aside');
    host.id = HOST_ID;
    host.setAttribute('data-dsh-session-minimap', '');
    host.style.cssText = 'all:initial;position:fixed;z-index:60;display:none;pointer-events:none;box-sizing:border-box;';
    shadow = host.attachShadow({ mode: 'open' });
    var style = document.createElement('style');
    style.textContent = STYLE_TEXT;
    shadow.appendChild(style);

    panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('data-sm-panel', '');
    panel.setAttribute('data-state', collapsed ? 'collapsed' : 'expanded');
    panel.innerHTML =
      '<div class="head">' +
        '<span class="glyph" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14"><rect x="2" y="2.5" width="12" height="2.2" rx="1.1" fill="currentColor"/><rect x="2" y="6.9" width="8" height="2.2" rx="1.1" fill="currentColor"/><rect x="2" y="11.3" width="10.5" height="2.2" rx="1.1" fill="currentColor"/></svg></span>' +
        '<span class="title"></span><span class="count" data-sm-count></span>' +
        '<button type="button" class="toggle" data-sm-toggle aria-label="" title=""></button>' +
      '</div>' +
      '<span class="mini" data-sm-mini></span>' +
      '<div class="mapwrap"><div class="map" data-sm-map-scroll><div class="track" data-sm-track><div class="thumb" data-sm-thumb></div></div></div><div class="empty" data-sm-empty></div></div>' +
      '<div class="hint" data-sm-hint></div>' +
      '<div class="tooltip" data-sm-tooltip data-visible="false" role="tooltip"></div>';
    shadow.appendChild(panel);

    titleEl = panel.querySelector('.title');
    countEl = panel.querySelector('[data-sm-count]');
    toggleBtn = panel.querySelector('[data-sm-toggle]');
    miniEl = panel.querySelector('[data-sm-mini]');
    hintEl = panel.querySelector('[data-sm-hint]');
    mapScroll = panel.querySelector('[data-sm-map-scroll]');
    track = panel.querySelector('[data-sm-track]');
    thumbEl = panel.querySelector('[data-sm-thumb]');
    tooltipEl = panel.querySelector('[data-sm-tooltip]');
    emptyEl = panel.querySelector('[data-sm-empty]');

    titleEl.textContent = strings.title;
    hintEl.textContent = strings.tipHint;
    panel.setAttribute('role', 'navigation');
    panel.setAttribute('aria-label', strings.navLabel);
    syncToggleUi();

    toggleBtn.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3 4h10M3 8h7M3 12h10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
    toggleBtn.addEventListener('click', function (ev) { ev.stopPropagation(); setCollapsed(!collapsed, true); });

    track.addEventListener('click', onTrackClick);
    track.addEventListener('mouseover', onTrackOver);
    track.addEventListener('mouseout', onTrackOut);
    track.addEventListener('focusin', onTrackFocusIn);
    track.addEventListener('focusout', onTrackFocusOut);
    mapScroll.addEventListener('scroll', function () {
      if (tooltipEl.getAttribute('data-visible') === 'true') {
        var t = hoverTurn !== null ? hoverTurn : focusTurn;
        if (t !== null && scopeEls[t]) positionTooltip(scopeEls[t]);
      }
    }, { passive: true });
    document.body.appendChild(host);
  }

  function syncToggleUi() {
    if (!toggleBtn || !panel) return;
    var label = collapsed ? strings.expand : strings.collapse;
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.setAttribute('title', label + ' (Alt+M)');
    toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    panel.setAttribute('data-state', collapsed ? 'collapsed' : 'expanded');
  }

  function setCollapsed(next, persist) {
    if (disposed) return;
    collapsed = Boolean(next);
    if (persist) { try { window.localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0'); } catch (e) {} }
    syncToggleUi();
    if (host) {
      if (collapsed) hideTooltip();
      scheduleMeasure(0);
    }
  }

  function scopeFromEvent(target) {
    if (!target || !target.closest) return null;
    return target.closest('[data-sm-scope]');
  }
  function turnOf(scopeEl) {
    if (!scopeEl) return null;
    var n = Number(scopeEl.getAttribute('data-turn'));
    return typeof n === 'number' && isFinite(n) ? n : null;
  }
  function onTrackClick(ev) {
    if (disposed) return;
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-sm-edge]') : null;
    if (!btn) return;
    var scopeEl = scopeFromEvent(btn);
    var turn = turnOf(scopeEl);
    if (turn === null) return;
    jumpToEdge(turn, btn.getAttribute('data-sm-edge'));
  }
  function onTrackOver(ev) {
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var turn = turnOf(scopeEl);
    if (turn === null || hoverTurn === turn) return;
    hoverTurn = turn;
    showTooltip(turn, scopeEl);
  }
  function onTrackOut(ev) {
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var to = ev.relatedTarget;
    if (to && scopeEl.contains(to)) return;
    hoverTurn = null;
    if (focusTurn !== null && scopeEls[focusTurn]) showTooltip(focusTurn, scopeEls[focusTurn]);
    else hideTooltip();
  }
  function onTrackFocusIn(ev) {
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var turn = turnOf(scopeEl);
    if (turn === null) return;
    focusTurn = turn;
    showTooltip(turn, scopeEl);
  }
  function onTrackFocusOut(ev) {
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var to = ev.relatedTarget;
    if (to && scopeEl.contains(to)) return;
    focusTurn = null;
    if (hoverTurn !== null && scopeEls[hoverTurn]) showTooltip(hoverTurn, scopeEls[hoverTurn]);
    else hideTooltip();
  }

  function showTooltip(turn, scopeEl) {
    if (!tooltipEl || collapsed) return;
    var prompt = promptByTurn[turn] || '';
    var response = responseByTurn[turn] || '';
    tooltipEl.style.left = '8px';
    tooltipEl.style.top = '8px';
    tooltipEl.innerHTML =
      '<div class="tip-head">' + esc(strings.turnLabel(turn)) + '</div>' +
      '<div class="tip-row"><span class="tip-k">' + esc(strings.promptLabel) + '</span><span class="tip-v">' + esc(prompt || strings.emptyPreview) + '</span></div>' +
      '<div class="tip-row"><span class="tip-k">' + esc(strings.responseLabel) + '</span><span class="tip-v">' + esc(response || strings.emptyPreview) + '</span></div>' +
      '<div class="tip-hint">' + esc(strings.tipHint) + '</div>';
    tooltipEl.setAttribute('data-visible', 'true');
    positionTooltip(scopeEl);
  }
  function positionTooltip(scopeEl) {
    if (!scopeEl || !tooltipEl) return;
    var sr = scopeEl.getBoundingClientRect();
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var tw = tooltipEl.offsetWidth || Math.min(260, vw - 16);
    var th = tooltipEl.offsetHeight || 140;
    var left = sr.left - tw - 10;
    if (left < 8) {
      var rightCandidate = sr.right + 10;
      if (rightCandidate + tw <= vw - 8) left = rightCandidate;
      else left = Math.min(sr.left, vw - tw - 8);
    }
    left = Math.max(8, Math.min(left, Math.max(8, vw - tw - 8)));
    var top = Math.max(8, Math.min(sr.top + 8, Math.max(8, vh - th - 8)));
    tooltipEl.style.left = Math.round(left) + 'px';
    tooltipEl.style.top = Math.round(top) + 'px';
  }
  function hideTooltip() { if (tooltipEl) tooltipEl.setAttribute('data-visible', 'false'); }

  function clearNativeRail() {
    for (var i = 0; i < markedNavs.length; i++) {
      try { markedNavs[i].removeAttribute(NATIVE_ATTR); } catch (e) {}
    }
    markedNavs = [];
  }
  function validNativeNav(nav, conv) {
    if (!nav || !conv || !conv.contains(nav)) return false;
    if (nav.closest && nav.closest('[data-chat-turn]')) return false;
    if (nav.id === HOST_ID) return false;
    var btnList = nav.querySelectorAll('button[data-index]');
    for (var i = 0; i < btnList.length; i++) {
      var idx = btnList[i].getAttribute('data-index') || '';
      if (!/^\d+$/.test(idx)) return false;
    }
    return true;
  }
  function updateNativeRail(conv, active) {
    var wanted = [];
    if (conv && active) {
      for (var m = 0; m < markedNavs.length; m++) {
        if (validNativeNav(markedNavs[m], conv) && markedNavs[m].isConnected) wanted.push(markedNavs[m]);
      }
      var btns = conv.querySelectorAll('nav button[data-index]');
      for (var i = 0; i < btns.length; i++) {
        var nav = btns[i].closest ? btns[i].closest('nav') : null;
        if (nav && wanted.indexOf(nav) < 0 && validNativeNav(nav, conv)) wanted.push(nav);
      }
    }
    for (var j = 0; j < markedNavs.length; j++) {
      if (wanted.indexOf(markedNavs[j]) < 0) {
        try { markedNavs[j].removeAttribute(NATIVE_ATTR); } catch (e) {}
      }
    }
    for (var k = 0; k < wanted.length; k++) {
      if (wanted[k].getAttribute(NATIVE_ATTR) !== '1') wanted[k].setAttribute(NATIVE_ATTR, '1');
    }
    markedNavs = wanted;
  }

  function clearPin() {
    if (pinnedTurn !== null) { pinnedTurn = null; pinSettled = false; pinTarget = null; if (timerPin) { clearTimeout(timerPin); timerPin = 0; } scheduleScroll(); }
  }
  function onUserScrollIntent() { clearPin(); }
  function onScrollEnd() { if (disposed) return; if (pinnedTurn !== null) pinSettled = true; }

  function detachConversation() {
    if (scrollerEl) {
      try { scrollerEl.removeEventListener('scroll', onScroll); } catch (e) {}
      try { scrollerEl.removeEventListener('wheel', onUserScrollIntent); } catch (e1) {}
      try { scrollerEl.removeEventListener('touchstart', onUserScrollIntent); } catch (e2) {}
      try { scrollerEl.removeEventListener('pointerdown', onUserScrollIntent); } catch (e3) {}
      try { scrollerEl.removeEventListener('scrollend', onScrollEnd); } catch (e4) {}
    }
    if (convObs) { try { convObs.disconnect(); } catch (e5) {} convObs = null; }
    activeSessionKey = null;
    if (resizeObs) { try { resizeObs.disconnect(); } catch (e2) {} resizeObs = null; }
    if (mutationObs) { try { mutationObs.disconnect(); } catch (e3) {} mutationObs = null; }
    composerEl = null;
    convEl = null; columnEl = null; scrollerEl = null;
  }

  function attachConversation(conv, column, scroller) {
    convEl = conv; columnEl = column; scrollerEl = scroller;
    try { scroller.addEventListener('scroll', onScroll, { passive: true }); } catch (e) {}
    try { scroller.addEventListener('wheel', onUserScrollIntent, { passive: true }); } catch (e4) {}
    try { scroller.addEventListener('touchstart', onUserScrollIntent, { passive: true }); } catch (e5) {}
    try { scroller.addEventListener('pointerdown', onUserScrollIntent, { passive: true }); } catch (e6) {}
    try { scroller.addEventListener('scrollend', onScrollEnd, { passive: true }); } catch (e7) {}
    if (typeof MutationObserver === 'function') {
      convObs = new MutationObserver(function () { scheduleAdopt(); });
      try { convObs.observe(conv, { attributes: true, attributeFilter: ['data-conversation-session', 'data-content-phase'] }); } catch (e8) {}
    }
    if (typeof ResizeObserver === 'function') {
      resizeObs = new ResizeObserver(function () { scheduleMeasure(30); });
      try {
        resizeObs.observe(scroller);
        resizeObs.observe(column);
        resizeObs.observe(conv);
        composerEl = conv.querySelector('[data-composer-seat]');
        if (composerEl) resizeObs.observe(composerEl);
      } catch (e2) {}
    }
    if (typeof MutationObserver === 'function') {
      mutationObs = new MutationObserver(function () { scheduleMeasure(120); });
      try {
        mutationObs.observe(column, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-expanded', 'style', 'data-chat-turn', 'data-chat-flow-kind', 'data-turn-process-hidden'] });
      } catch (e3) {}
    }
  }

  function detachAll() {
    detachConversation();
    if (bodyObs) { try { bodyObs.disconnect(); } catch (e) {} bodyObs = null; }
  }

  function onScroll() {
    if (disposed || rafScroll) return;
    rafScroll = requestAnimationFrame(function () {
      rafScroll = 0;
      if (!disposed) updateScrollUi();
    });
  }

  function scheduleScroll() {
    if (disposed || rafScroll) return;
    rafScroll = requestAnimationFrame(function () {
      rafScroll = 0;
      if (!disposed) updateScrollUi();
    });
  }

  function scheduleMeasure(delay) {
    if (disposed) return;
    var d = typeof delay === 'number' ? delay : 80;
    if (timerMeasure) { clearTimeout(timerMeasure); timerMeasure = 0; }
    timerMeasure = setTimeout(function () {
      timerMeasure = 0;
      if (rafMeasure) cancelAnimationFrame(rafMeasure);
      rafMeasure = requestAnimationFrame(function () {
        rafMeasure = 0;
        if (!disposed) refresh();
      });
    }, Math.max(0, d));
  }

  function scheduleAdopt() {
    if (disposed || timerAdopt) return;
    timerAdopt = setTimeout(function () {
      timerAdopt = 0;
      if (disposed) return;
      var current = findConversation(convEl);
      var key = current ? (current.getAttribute('data-conversation-session') || null) : null;
      var col = current ? findColumn(current) : null;
      if (current !== convEl || !convEl || !convEl.isConnected || key !== activeSessionKey || !columnEl || !columnEl.isConnected || (col && col !== columnEl)) refresh();
    }, 200);
  }

  function syncGeometry(conv, column) {
    if (!host || !conv) return;
    var cr = conv.getBoundingClientRect();
    var top = cr.top + 10;
    var bottom = cr.bottom - 10;
    var comp = conv.querySelector('[data-composer-seat]');
    if (comp) {
      var pr = comp.getBoundingClientRect();
      if (pr.height > 0 && pr.top > cr.top + 100) bottom = Math.min(bottom, pr.top - 6);
    }
    var maxHeight = Math.max(140, window.innerHeight - Math.max(4, top) - 6);
    var height = Math.max(140, bottom - top);
    if (height > maxHeight) height = maxHeight;
    var w = collapsed ? 40 : 200;
    var left;
    var colRect = column ? column.getBoundingClientRect() : null;
    if (colRect && colRect.width > 0) {
      var gutter = cr.right - colRect.right;
      if (gutter >= w + 12) left = colRect.right + 6;
      else left = cr.right - w - 8;
    } else {
      left = cr.right - w - 8;
    }
    left = Math.max(cr.left + 6, Math.min(left, cr.right - w - 6));
    left = Math.max(4, Math.min(left, window.innerWidth - w - 4));
    var finalTop = Math.max(4, Math.min(top, window.innerHeight - 140));
    host.style.left = Math.round(left) + 'px';
    host.style.top = Math.round(finalTop) + 'px';
    host.style.width = w + 'px';
    host.style.height = Math.max(40, Math.min(height, window.innerHeight - finalTop - 4)) + 'px';
    host.style.display = 'block';
  }

  function updateCount(n) {
    if (countEl) countEl.textContent = strings.count(n);
  }
  function updateMini() {
    if (miniEl) miniEl.textContent = activeTurn === null ? '' : 'T' + activeTurn;
  }

  function measureAndRender() {
    if (disposed) return;
    var conv = findConversation(convEl);
    if (!conv) {
      if (convEl) detachConversation();
      clearNativeRail();
      scopes = []; layout = null; activeTurn = null; hoverTurn = null; focusTurn = null; pinnedTurn = null; pinSettled = false; pinTarget = null;
      promptByTurn = Object.create(null); responseByTurn = Object.create(null); scopeEls = Object.create(null);
      if (tooltipEl) tooltipEl.setAttribute('data-visible', 'false');
      if (host) host.style.display = 'none';
      updateMini();
      return;
    }
    var column = findColumn(conv);
    var scroller = findScroller(column, conv);
    if (!column || !scroller) {
      if (convEl) detachConversation();
      clearNativeRail();
      scopes = []; layout = null; activeTurn = null; hoverTurn = null; focusTurn = null; pinnedTurn = null; pinSettled = false; pinTarget = null;
      promptByTurn = Object.create(null); responseByTurn = Object.create(null); scopeEls = Object.create(null);
      if (host) host.style.display = 'none';
      if (tooltipEl) tooltipEl.setAttribute('data-visible', 'false');
      updateMini();
      return;
    }
    if (conv !== convEl || column !== columnEl || scroller !== scrollerEl) {
      detachConversation();
      attachConversation(conv, column, scroller);
    }
    activeSessionKey = conv.getAttribute('data-conversation-session') || null;
    syncGeometry(conv, column);

    var scRect = scroller.getBoundingClientRect();
    var scrollTop = scroller.scrollTop || 0;
    var els, rawRects = [], byTurnEls = Object.create(null);
    try { els = column.querySelectorAll('[data-chat-turn]'); } catch (e) { els = []; }
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var turnAttr = el.getAttribute('data-chat-turn');
      if (turnAttr === null || turnAttr === '') continue;
      var turn = Number(turnAttr);
      if (!isFiniteNumber(turn) || !Number.isInteger(turn) || turn < 0) continue;
      var r;
      try { r = el.getBoundingClientRect(); } catch (e2) { continue; }
      if (!r || r.height <= 0.5 || r.width <= 0.5) continue;
      var top = r.top - scRect.top + scrollTop;
      var bottom = r.bottom - scRect.top + scrollTop;
      rawRects.push({ turn: turn, top: top, bottom: bottom });
      if (!byTurnEls[turn]) byTurnEls[turn] = [];
      byTurnEls[turn].push(el);
    }
    var grouped = groupTurnRects(rawRects);
    var nextPrompt = Object.create(null), nextResponse = Object.create(null);
    scopes = [];
    for (var g = 0; g < grouped.length; g++) {
      var s = grouped[g];
      scopes.push({ turn: s.turn, start: s.start, end: s.end });
      var groupEls = byTurnEls[s.turn] || [];
      var promptEl = null, respEl = null;
      for (var j = 0; j < groupEls.length; j++) {
        var ge = groupEls[j];
        if (ge.querySelector && ge.querySelector('[data-chat-turn]')) continue; /* group row, not a leaf seat */
        var kind = ge.getAttribute('data-chat-flow-kind') || '';
        if (kind === 'user' && !promptEl) promptEl = ge;
        if (kind.indexOf('assistant') === 0) respEl = ge;
      }
      if (!promptEl) {
        for (var p = 0; p < groupEls.length; p++) {
          if (groupEls[p].querySelector && groupEls[p].querySelector('[data-chat-turn]')) continue;
          if ((groupEls[p].getAttribute('data-chat-flow-kind') || '') === 'user') { promptEl = groupEls[p]; break; }
        }
      }
      if (!respEl) {
        for (var q = groupEls.length - 1; q >= 0; q--) {
          if (groupEls[q].querySelector && groupEls[q].querySelector('[data-chat-turn]')) continue;
          var k2 = groupEls[q].getAttribute('data-chat-flow-kind') || '';
          if (k2 !== 'user' && k2 !== 'turn-tail' && k2 !== 'turn-process' && k2 !== 'steering') { respEl = groupEls[q]; break; }
        }
      }
      nextPrompt[s.turn] = buildPreview(extractPreviewText(promptEl, 420), PREVIEW_LIMIT);
      nextResponse[s.turn] = buildPreview(extractPreviewText(respEl, 560), PREVIEW_LIMIT);
    }
    promptByTurn = nextPrompt;
    responseByTurn = nextResponse;
    if (pinnedTurn !== null) {
      var pinExists = false;
      for (var ps = 0; ps < scopes.length; ps++) { if (scopes[ps].turn === pinnedTurn) { pinExists = true; break; } }
      if (!pinExists) pinnedTurn = null;
    }

    var partialHistory = false;
    try { partialHistory = !!conv.querySelector('[data-chat-history]'); } catch (eHist) { partialHistory = false; }
    panel.setAttribute('data-partial', partialHistory ? 'true' : 'false');
    if (hintEl) hintEl.textContent = partialHistory ? strings.partialHint : strings.tipHint;
    updateNativeRail(conv, scopes.length > 0 && !partialHistory);
    updateCount(scopes.length);

    var mapH = 0;
    if (!collapsed) { try { mapH = mapScroll.clientHeight; } catch (e3) { mapH = 0; } }
    if (!mapH || mapH < 60) mapH = Math.max(120, Math.min(380, host ? host.clientHeight - 64 : 320));
    var totalHeight = Math.max(1, scroller.scrollHeight || 0);
    var nextLayout = layoutScopes(scopes, totalHeight, mapH, { minHeight: MIN_HEIGHT, gap: GAP });
    layout = nextLayout;
    renderTrack();
    updateScrollUi();
    if (layout.overflow && activeTurn !== null) ensureActiveVisible();
  }

  function renderTrack() {
    if (!track) return;
    scopeEls = Object.create(null);
    var old = track.querySelectorAll('[data-sm-scope]');
    for (var i = 0; i < old.length; i++) { if (old[i].parentNode) old[i].parentNode.removeChild(old[i]); }
    if (!layout || !layout.blocks || layout.blocks.length === 0) {
      track.style.height = '1px';
      mapScroll.style.display = 'none';
      emptyEl.style.display = 'flex';
      emptyEl.textContent = strings.empty;
      thumbEl.style.display = 'none';
      updateMini();
      return;
    }
    emptyEl.style.display = 'none';
    mapScroll.style.display = 'block';
    track.style.height = Math.max(1, layout.trackHeight) + 'px';

    for (var b = 0; b < layout.blocks.length; b++) {
      var block = layout.blocks[b];
      var scopeEl = document.createElement('div');
      scopeEl.className = 'scope tone-' + (b % 5);
      scopeEl.setAttribute('data-sm-scope', '');
      scopeEl.setAttribute('data-turn', String(block.turn));
      scopeEl.setAttribute('data-active', block.turn === activeTurn ? 'true' : 'false');
      scopeEl.style.top = Math.round(block.top) + 'px';
      scopeEl.style.height = Math.max(1, Math.round(block.height)) + 'px';
      var size = block.height >= 72 ? 'tall' : block.height >= 44 ? 'mid' : 'tiny';
      scopeEl.setAttribute('data-size', size);
      if (flashTurn === block.turn) scopeEl.setAttribute('data-flash', 'true');

      var startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'edge start';
      startBtn.setAttribute('data-sm-edge', 'start');
      startBtn.setAttribute('aria-label', strings.jumpStart(block.turn));
      startBtn.setAttribute('title', strings.jumpStart(block.turn));
      startBtn.innerHTML = '<span class="turn-tag">T' + block.turn + '</span><span class="edge-word">' + esc(strings.startLabel) + '</span>';
      var endBtn = document.createElement('button');
      endBtn.type = 'button';
      endBtn.className = 'edge end';
      endBtn.setAttribute('data-sm-edge', 'end');
      endBtn.setAttribute('aria-label', strings.jumpEnd(block.turn));
      endBtn.setAttribute('title', strings.jumpEnd(block.turn));
      endBtn.innerHTML = '<span class="edge-word">' + esc(strings.endLabel) + '</span>';

      var body = document.createElement('div');
      body.className = 'body';
      var promptText = promptByTurn[block.turn] || '';
      var responseText = responseByTurn[block.turn] || '';
      body.innerHTML = '<div class="prev prompt">' + esc(promptText || strings.noPrompt) + '</div>' +
        (responseText ? '<div class="prev response">' + esc(responseText) + '</div>' : '');
      scopeEl.appendChild(startBtn);
      scopeEl.appendChild(endBtn);
      scopeEl.appendChild(body);
      track.appendChild(scopeEl);
      scopeEls[block.turn] = scopeEl;
    }
  }

  function refresh() {
    if (disposed) return;
    measureAndRender();
  }

  function updateScrollUi() {
    if (disposed || !scrollerEl || !layout) return;
    var top = scrollerEl.scrollTop || 0;
    var vh = scrollerEl.clientHeight || 0;
    if (pinnedTurn !== null) {
      var dist = pinTarget === null ? 0 : Math.abs(top - pinTarget);
      if (dist <= 3) pinSettled = true;
      else if (pinSettled && dist > 6) { pinnedTurn = null; pinSettled = false; pinTarget = null; if (timerPin) { clearTimeout(timerPin); timerPin = 0; } }
    }
    var computedTurn = computeActiveTurn(scopes, top, vh);
    var next = pinnedTurn !== null ? pinnedTurn : computedTurn;
    if (next !== activeTurn) {
      activeTurn = next;
      for (var t in scopeEls) {
        if (Object.prototype.hasOwnProperty.call(scopeEls, t)) {
          scopeEls[t].setAttribute('data-active', Number(t) === activeTurn ? 'true' : 'false');
        }
      }
      updateMini();
    }
    if (scopes.length > 0 && layout.trackHeight > 0) {
      var th = computeThumb(scopes, top, vh, layout);
      thumbEl.style.display = 'block';
      thumbEl.style.top = Math.round(th.top) + 'px';
      thumbEl.style.height = Math.max(16, Math.round(th.height)) + 'px';
    } else {
      thumbEl.style.display = 'none';
    }
    if (layout.overflow && activeTurn !== null) ensureActiveVisible();
  }

  function ensureActiveVisible() {
    if (!mapScroll || activeTurn === null) return;
    var el = scopeEls[activeTurn];
    if (!el) return;
    var top = parseFloat(el.style.top) || 0;
    var h = parseFloat(el.style.height) || 0;
    var viewH = mapScroll.clientHeight || 0;
    if (viewH <= 0) return;
    var viewTop = mapScroll.scrollTop || 0;
    if (top < viewTop + 2 || top + h > viewTop + viewH - 2) {
      mapScroll.scrollTop = Math.max(0, top + h / 2 - viewH / 2);
    }
  }

  function computeEdgesForTurn(turn) {
    if (!columnEl || !scrollerEl) return null;
    var scRect = scrollerEl.getBoundingClientRect();
    var st = scrollerEl.scrollTop || 0;
    var list;
    try { list = columnEl.querySelectorAll('[data-chat-turn="' + turn + '"]'); } catch (e) { return null; }
    var start = Infinity, end = -Infinity;
    for (var i = 0; i < list.length; i++) {
      var r = list[i].getBoundingClientRect();
      if (!r || r.height <= 0.5 || r.width <= 0.5) continue;
      var top = r.top - scRect.top + st;
      var bottom = r.bottom - scRect.top + st;
      if (top < start) start = top;
      if (bottom > end) end = bottom;
    }
    if (!isFinite(start) || !isFinite(end) || !isFiniteNumber(start) || !isFiniteNumber(end)) return null;
    return { start: start, end: end };
  }

  function flashScope(turn) {
    flashTurn = turn;
    for (var t in scopeEls) {
      if (!Object.prototype.hasOwnProperty.call(scopeEls, t)) continue;
      if (Number(t) === turn) scopeEls[t].setAttribute('data-flash', 'true');
      else scopeEls[t].removeAttribute('data-flash');
    }
    if (timerFlash) clearTimeout(timerFlash);
    timerFlash = setTimeout(function () {
      timerFlash = 0;
      flashTurn = null;
      for (var k in scopeEls) {
        if (Object.prototype.hasOwnProperty.call(scopeEls, k)) scopeEls[k].removeAttribute('data-flash');
      }
    }, 700);
  }

  function jumpToEdge(turn, edge) {
    if (disposed || !scrollerEl || (edge !== 'start' && edge !== 'end')) return;
    var edges = computeEdgesForTurn(turn);
    if (!edges) return;
    var maxScroll = Math.max(0, scrollerEl.scrollHeight - scrollerEl.clientHeight);
    var target = computeScrollTarget(edges, edge, scrollerEl.clientHeight, maxScroll);
    pinnedTurn = turn;
    pinTarget = target;
    pinSettled = false;
    if (timerPin) clearTimeout(timerPin);
    timerPin = setTimeout(function () { timerPin = 0; if (!disposed && pinnedTurn !== null) pinSettled = true; }, 900);
    var reduce = false;
    try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}
    try {
      if (typeof scrollerEl.scrollTo === 'function') scrollerEl.scrollTo({ top: target, behavior: reduce ? 'auto' : 'smooth' });
      else scrollerEl.scrollTop = target;
    } catch (e2) {
      scrollerEl.scrollTop = target;
    }
    flashScope(turn);
    scheduleScroll();
    setTimeout(function () { if (!disposed) scheduleScroll(); }, 60);
  }

  function onWindowResize() {
    if (disposed || rafResize) return;
    rafResize = requestAnimationFrame(function () {
      rafResize = 0;
      if (!disposed) { if (convEl) syncGeometry(convEl, columnEl); scheduleMeasure(0); }
    });
  }

  function onKeyDown(ev) {
    if (disposed || !ev) return;
    if (ev.isComposing || ev.keyCode === 229 || ev.repeat) return;
    var navKey = ev.key ? String(ev.key) : '';
    if (!ev.altKey && !ev.ctrlKey && !ev.metaKey && /^(PageUp|PageDown|ArrowUp|ArrowDown|Home|End| )$/.test(navKey) && !isEditableEvent(ev)) {
      clearPin();
      return;
    }
    if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
    var key = ev.key ? String(ev.key).toLowerCase() : '';
    if (key !== 'm' && ev.code !== 'KeyM') return;
    if (isEditableEvent(ev)) return;
    if (!host || host.style.display === 'none' || !scopes.length) return;
    ev.preventDefault();
    setCollapsed(!collapsed, true);
  }

  function mount() {
    if (disposed) return;
    ensureGlobalStyle();
    buildDom();
    window.addEventListener('resize', onWindowResize, { passive: true });
    document.addEventListener('keydown', onKeyDown, true);
    if (typeof MutationObserver === 'function') {
      bodyObs = new MutationObserver(function () {
        if (disposed) return;
        var missingMark = false;
        try { missingMark = !!(convEl && convEl.isConnected && convEl.querySelector('nav button[data-index]') && !convEl.querySelector('nav[' + NATIVE_ATTR + '="1"]')); } catch (eRail) {}
        if (missingMark) { scheduleMeasure(80); return; }
        if (!convEl || !convEl.isConnected || (columnEl && !columnEl.isConnected) || convEl.getAttribute('data-conversation-session') !== activeSessionKey) scheduleAdopt();
      });
      try { bodyObs.observe(document.body, { childList: true, subtree: true }); } catch (e) {}
    }
    refresh();
    scheduleMeasure(0);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('resize', onWindowResize);
    document.removeEventListener('keydown', onKeyDown, true);
    detachAll();
    clearNativeRail();
    if (rafScroll) { try { cancelAnimationFrame(rafScroll); } catch (e) {} rafScroll = 0; }
    if (rafMeasure) { try { cancelAnimationFrame(rafMeasure); } catch (e2) {} rafMeasure = 0; }
    if (rafResize) { try { cancelAnimationFrame(rafResize); } catch (e3) {} rafResize = 0; }
    if (timerMeasure) { clearTimeout(timerMeasure); timerMeasure = 0; }
    if (timerAdopt) { clearTimeout(timerAdopt); timerAdopt = 0; }
    if (timerFlash) { clearTimeout(timerFlash); timerFlash = 0; }
    if (timerPin) { clearTimeout(timerPin); timerPin = 0; }
    if (host && host.parentNode) {
      try { host.parentNode.removeChild(host); } catch (e4) {}
    }
    if (globalStyle && globalStyleOwned && globalStyle.parentNode) {
      try { globalStyle.parentNode.removeChild(globalStyle); } catch (e5) {}
    }
    globalStyle = null; globalStyleOwned = false;
    host = shadow = panel = titleEl = countEl = toggleBtn = mapScroll = track = thumbEl = tooltipEl = emptyEl = miniEl = hintEl = null;
    scopeEls = {}; scopes = []; layout = null; activeTurn = null; hoverTurn = null; focusTurn = null; pinnedTurn = null; pinTarget = null; pinSettled = false; activeSessionKey = null;
    if (window[GUARD] && window[GUARD].dispose === dispose) {
      try { delete window[GUARD]; } catch (e6) { window[GUARD] = undefined; }
    }
  }

  return { mount: mount, dispose: dispose, refresh: refresh };
}

var __controller = null;

function apply(ctx) {
  if (window[GUARD] && typeof window[GUARD].dispose === 'function') {
    try { window[GUARD].dispose(); } catch (eGuard) {}
  }
  if (!document || !document.body) return function () {};
  var controller = createController();
  __controller = controller;
  var guard = {
    version: VERSION,
    mounted: true,
    apply: apply,
    dispose: controller.dispose,
    refresh: controller.refresh,
    __internals: INTERNALS
  };
  window[GUARD] = guard;
  try { controller.mount(); } catch (err) {
    try { console.error('[dsh-session-minimap] mount failed', err); } catch (e) {}
  }
  if (ctx && typeof ctx.effect === 'function') {
    try {
      ctx.effect(function () { return function () { if (controller) controller.dispose(); }; }, 'dsh-session-minimap: overlay');
    } catch (e2) {}
  }
  return controller.dispose;
}
