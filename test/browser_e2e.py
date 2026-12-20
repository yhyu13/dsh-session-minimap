#!/usr/bin/env python3
"""Playwright browser acceptance for dsh-session-minimap against a DSH-like conversation DOM."""
import argparse
import json
import pathlib
import sys
import time

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
FIXTURE = (HERE / "fixture.html").as_uri()
DEFAULT_OUT = HERE.parent.parent / "specs" / "002-dsh-session-minimap" / "evidence"

class Checks:
    def __init__(self):
        self.items = []
    def add(self, cid, ok, detail, evidence=""):
        self.items.append({"id": cid, "status": "pass" if ok else "fail", "detail": detail, "evidence": evidence})
        print(("PASS " if ok else "FAIL ") + cid + " :: " + detail)
    def ok(self):
        return all(i["status"] == "pass" for i in self.items)

def new_page(browser, width, height, query, reduce=True):
    page = browser.new_page(viewport={"width": width, "height": height})
    page.emulate_media(reduced_motion="reduce" if reduce else "no-preference")
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append("console:" + m.text) if m.type == "error" else None)
    page.goto(FIXTURE + "?" + query, wait_until="load")
    page.wait_for_timeout(300)
    return page, errors

def shadow_count(page, selector):
    return page.evaluate("""(sel) => {
        const host = document.getElementById('dsh-session-minimap');
        if (!host || !host.shadowRoot) return -1;
        return host.shadowRoot.querySelectorAll(sel).length;
    }""", selector)

def scope_rect(page, turn):
    return page.evaluate("""(turn) => {
        const host = document.getElementById('dsh-session-minimap');
        const el = host && host.shadowRoot && host.shadowRoot.querySelector('[data-sm-scope][data-turn="' + turn + '"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {top:r.top, height:r.height, width:r.width, left:r.left, right:r.right, active:el.getAttribute('data-active')};
    }""", turn)

def expected_target(page, turn, edge):
    return page.evaluate("""([turn, edge]) => {
        const sc = document.querySelector('[data-conversation-scroll]');
        const scRect = sc.getBoundingClientRect();
        const els = Array.from(document.querySelectorAll('[data-chat-turn="' + turn + '"]'));
        const rects = els.map(el => el.getBoundingClientRect()).filter(r => r.height > 0 && r.width > 0);
        if (!rects.length) return null;
        let pieces = rects.map(r => ({top:r.top - scRect.top + sc.scrollTop, bottom:r.bottom - scRect.top + sc.scrollTop}));
        const start = Math.min(...pieces.map(p => p.top));
        const end = Math.max(...pieces.map(p => p.bottom));
        const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
        const raw = edge === 'start' ? start - 28 : end - sc.clientHeight + 80;
        return {value: Math.max(0, Math.min(maxScroll, raw)), start, end, maxScroll, clientHeight: sc.clientHeight};
    }""", [turn, edge])

def run(out_dir):
    checks = Checks()
    out_dir.mkdir(parents=True, exist_ok=True)
    evidence = {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            # ---------- main 8-turn scenario ----------
            page, errors = new_page(browser, 1440, 900, "turns=8")
            apply_err = page.evaluate("window.__smApplyError")
            checks.add("apply-no-error", apply_err is None, "apply() did not throw", str(apply_err))
            n_scopes = shadow_count(page, "[data-sm-scope]")
            checks.add("scopes-rendered", n_scopes == 8, f"8 turn scopes rendered (got {n_scopes})")
            hidden_native = page.evaluate("""() => {
                const nav = document.querySelector('.native-rail');
                const marked = nav.getAttribute('data-dsh-session-minimap-native-rail');
                const disp = getComputedStyle(nav).display;
                return {marked, disp};
            }""")
            checks.add("native-rail-hidden", hidden_native.get("marked") == "1" and hidden_native.get("disp") == "none",
                       "host native dense rail marked + hidden", json.dumps(hidden_native))
            heights = []
            for t in range(1, 9):
                r = scope_rect(page, t)
                heights.append(r["height"] if r else 0)
            variation = (max(heights) - min(heights)) if heights else 0
            checks.add("proportional-scopes", all(h >= 30 for h in heights) and variation > 8,
                       f"scope heights vary with turn content: min={min(heights):.1f} max={max(heights):.1f}",
                       json.dumps([round(h, 1) for h in heights]))
            panel = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const p = host.shadowRoot.querySelector('[data-sm-panel]');
                const r = host.getBoundingClientRect();
                const conv = document.querySelector('[data-conversation-content]').getBoundingClientRect();
                return {state:p && p.getAttribute('data-state'), rect:{left:r.left,right:r.right,top:r.top,bottom:r.bottom}, conv:{left:conv.left,right:conv.right,top:conv.top,bottom:conv.bottom}};
            }""")
            inside = panel["rect"]["left"] >= panel["conv"]["left"] - 1 and panel["rect"]["right"] <= panel["conv"]["right"] + 1
            checks.add("panel-positioned", panel["state"] == "expanded" and inside, "panel expanded and anchored inside conversation bounds", json.dumps(panel))
            page.screenshot(path=str(out_dir / "screenshots" / "fixture-overview.png"), full_page=False)

            # active highlight via manual scroll to turn 3
            loc = expected_target(page, 3, "start")
            page.evaluate("(v) => { const sc=document.querySelector('[data-conversation-scroll]'); sc.scrollTop=v; sc.dispatchEvent(new Event('scroll')); }", loc["value"] + 60)
            page.wait_for_timeout(200)
            active3 = scope_rect(page, 3)
            checks.add("active-highlight", bool(active3 and active3["active"] == "true"), "turn 3 highlighted after scrolling into it", json.dumps(active3))
            thumb = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const el = host.shadowRoot.querySelector('[data-sm-thumb]');
                if (!el) return null;
                const r = el.getBoundingClientRect();
                return {top:r.top, height:r.height, display:getComputedStyle(el).display};
            }""")
            checks.add("viewport-thumb", bool(thumb and thumb["height"] >= 16 and thumb["display"] != "none"), "viewport thumb visible with min height", json.dumps(thumb))

            # hover tooltip
            page.locator('[data-sm-scope][data-turn="2"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(180)
            tip = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const el = host.shadowRoot.querySelector('[data-sm-tooltip]');
                if (!el) return null;
                return {visible:el.getAttribute('data-visible'), text:(el.textContent||'').slice(0,300)};
            }""")
            checks.add("hover-tooltip", bool(tip and tip["visible"] == "true" and ("#2" in tip["text"])), "hovering turn 2 shows preview with its content", json.dumps(tip, ensure_ascii=False))
            page.screenshot(path=str(out_dir / "screenshots" / "fixture-hover.png"), full_page=False)
            page.mouse.move(5, 5)
            page.wait_for_timeout(100)
            page.locator('[data-sm-scope][data-turn="3"] [data-sm-edge="end"]').focus()
            page.wait_for_timeout(150)
            focus_tip = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const t=h.shadowRoot.querySelector('[data-sm-tooltip]'); return {visible:t.getAttribute('data-visible'), text:(t.textContent||'').slice(0,160)}; }""")
            checks.add("focus-tooltip", focus_tip["visible"] == "true" and ("#3" in focus_tip["text"]), "keyboard focus shows preview", json.dumps(focus_tip, ensure_ascii=False))
            page.evaluate("document.activeElement && document.activeElement.blur && document.activeElement.blur()")
            page.wait_for_timeout(80)

            # start jump to turn 5
            exp_start = expected_target(page, 5, "start")
            page.locator('[data-sm-scope][data-turn="5"] [data-sm-edge="start"]').click()
            page.wait_for_timeout(200)
            got_start = page.evaluate("document.querySelector('[data-conversation-scroll]').scrollTop")
            checks.add("jump-turn5-start", abs(got_start - exp_start["value"]) <= 3,
                       f"start jump aligns turn 5 top (got {got_start:.1f}, expected {exp_start['value']:.1f})",
                       json.dumps(exp_start))
            # end jump to turn 5
            exp_end = expected_target(page, 5, "end")
            page.locator('[data-sm-scope][data-turn="5"] [data-sm-edge="end"]').click()
            page.wait_for_timeout(200)
            got_end = page.evaluate("document.querySelector('[data-conversation-scroll]').scrollTop")
            checks.add("jump-turn5-end", abs(got_end - exp_end["value"]) <= 3,
                       f"end jump aligns turn 5 tail (got {got_end:.1f}, expected {exp_end['value']:.1f})",
                       json.dumps(exp_end))
            after_end = scope_rect(page, 5)
            checks.add("end-jump-highlight", bool(after_end and after_end["active"] == "true"), "turn 5 remains highlighted after end jump", json.dumps(after_end))
            # programmatic scroll / scrollbar drag away from the pinned target must release pin
            page.evaluate("""() => { const sc=document.querySelector('[data-conversation-scroll]'); sc.scrollTop = 80; sc.dispatchEvent(new Event('scroll')); }""")
            page.wait_for_timeout(180)
            active_after_scroll = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); return Array.from(h.shadowRoot.querySelectorAll('[data-sm-scope]')).filter(e=>e.getAttribute('data-active')==='true').map(e=>e.getAttribute('data-turn')); }""")
            checks.add("pin-released-on-scroll", len(active_after_scroll) == 1 and active_after_scroll != ["5"],
                       "programmatic scroll clears pinned target and recomputes active highlight", json.dumps(active_after_scroll))

            # collapse / expand + Alt+M
            page.locator('[data-sm-toggle]').click()
            page.wait_for_timeout(180)
            collapsed = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const p=h.shadowRoot.querySelector('[data-sm-panel]'); const r=h.getBoundingClientRect(); return {state:p.getAttribute('data-state'), width:r.width}; }""")
            page.locator('[data-sm-toggle]').click()
            page.wait_for_timeout(180)
            expanded = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const p=h.shadowRoot.querySelector('[data-sm-panel]'); return p.getAttribute('data-state'); }""")
            checks.add("collapse-expand", collapsed["state"] == "collapsed" and collapsed["width"] <= 48 and expanded == "expanded",
                       "toggle collapses to compact pill and expands again", json.dumps(collapsed))
            page.keyboard.press("Alt+m")
            page.wait_for_timeout(120)
            alt_state = page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            page.keyboard.press("Alt+m")
            page.wait_for_timeout(120)
            checks.add("alt-m-toggle", alt_state == "collapsed", "Alt+M collapses the map", str(alt_state))

            checks.add("no-runtime-errors", len(errors) == 0, "no pageerror/console errors in main scenario", json.dumps(errors[:5]))
            page.close()

            # ---------- narrow viewport ----------
            page, errors = new_page(browser, 900, 700, "turns=8&narrow=1")
            bounds = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const r = host.getBoundingClientRect();
                return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,w:innerWidth,h:innerHeight, scopes: host.shadowRoot.querySelectorAll('[data-sm-scope]').length};
            }""")
            checks.add("narrow-fits", bounds["left"] >= -1 and bounds["right"] <= bounds["w"] + 1 and bounds["bottom"] <= bounds["h"] + 1 and bounds["scopes"] == 8,
                       "narrow viewport keeps map on-screen", json.dumps(bounds))
            page.screenshot(path=str(out_dir / "screenshots" / "fixture-narrow.png"), full_page=False)
            checks.add("narrow-no-errors", len(errors) == 0, "no runtime errors in narrow scenario", json.dumps(errors[:5]))
            page.close()

            # ---------- 200-turn stress ----------
            t0 = time.time()
            page, errors = new_page(browser, 1440, 900, "turns=200")
            load_ms = (time.time() - t0) * 1000
            n200 = shadow_count(page, "[data-sm-scope]")
            overflow_info = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const ms = host.shadowRoot.querySelector('[data-sm-map-scroll]');
                const track = host.shadowRoot.querySelector('[data-sm-track]');
                return {mapScroll: ms ? ms.scrollHeight : -1, mapClient: ms ? ms.clientHeight : -1, track: track ? track.clientHeight : -1};
            }""")
            checks.add("stress-200-rendered", n200 == 200, f"200 scopes rendered (got {n200})", json.dumps(overflow_info))
            checks.add("stress-overflow-scroll", overflow_info["mapScroll"] > overflow_info["mapClient"] > 0, "dense session switches to internal map scrolling", json.dumps(overflow_info))
            refresh_ms = page.evaluate("""async () => {
                const api = window.__dshSessionMinimapV1;
                const t = performance.now();
                if (api && typeof api.refresh === 'function') api.refresh();
                await new Promise(r => requestAnimationFrame(() => r()));
                return performance.now() - t;
            }""")
            checks.add("stress-refresh-budget", 0 <= refresh_ms <= 250, f"refresh/re-measure frame cost {refresh_ms:.1f}ms <= 250ms", f"{refresh_ms:.2f}")
            # jump to a late turn via evaluate click (programmatic) and wait for map auto-scroll
            loc180 = expected_target(page, 180, "start")
            page.locator('[data-sm-scope][data-turn="180"] [data-sm-edge="start"]').click()
            page.wait_for_timeout(300)
            got180 = page.evaluate("document.querySelector('[data-conversation-scroll]').scrollTop")
            visible_in_map = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const ms = host.shadowRoot.querySelector('[data-sm-map-scroll]');
                const el = host.shadowRoot.querySelector('[data-sm-scope][data-turn="180"]');
                if (!ms || !el) return false;
                const a = ms.getBoundingClientRect(), b = el.getBoundingClientRect();
                return b.bottom > a.top && b.top < a.bottom;
            }""")
            checks.add("stress-jump-180", abs(got180 - loc180["value"]) <= 3, f"late turn jump works in dense session (got {got180:.1f}, expected {loc180['value']:.1f})", json.dumps(loc180))
            checks.add("stress-active-visible-in-map", visible_in_map, "active turn 180 auto-scrolls into the mini map band", str(visible_in_map))
            checks.add("stress-no-errors", len(errors) == 0, "no runtime errors in stress scenario", json.dumps(errors[:5]))
            page.screenshot(path=str(out_dir / "screenshots" / "fixture-stress.png"), full_page=False)
            evidence = {"load_ms": round(load_ms, 1), "refresh_ms": round(refresh_ms, 2), "overflow": overflow_info}
            page.close()

            # ---------- 390px narrow tooltip visibility ----------
            page, errors = new_page(browser, 390, 844, "turns=8&narrow=1")
            page.locator('[data-sm-scope][data-turn="2"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(150)
            narrow_tip = page.evaluate("""() => {
                const h=document.getElementById('dsh-session-minimap'); const t=h.shadowRoot.querySelector('[data-sm-tooltip]');
                const r=t.getBoundingClientRect();
                return {visible:t.getAttribute('data-visible'), left:r.left, right:r.right, top:r.top, bottom:r.bottom, w:innerWidth, h:innerHeight, text:(t.textContent||'').slice(0,80)};
            }""")
            inside_tip = narrow_tip["visible"] == "true" and narrow_tip["left"] >= 0 and narrow_tip["right"] <= narrow_tip["w"] + 1 and narrow_tip["top"] >= 0 and narrow_tip["bottom"] <= narrow_tip["h"] + 1
            checks.add("narrow-tooltip-in-viewport", bool(inside_tip), "390px viewport keeps hover preview fully on-screen", json.dumps(narrow_tip, ensure_ascii=False))
            page.screenshot(path=str(out_dir / "screenshots" / "fixture-narrow-390-hover.png"), full_page=False)
            checks.add("narrow-390-no-errors", len(errors) == 0, "no runtime errors at 390px", json.dumps(errors[:5]))
            page.close()

            # ---------- default (non-reduced) smooth scroll path ----------
            page, errors = new_page(browser, 1440, 900, "turns=8", reduce=False)
            exp_smooth = expected_target(page, 6, "start")
            page.locator('[data-sm-scope][data-turn="6"] [data-sm-edge="start"]').click()
            settled = None
            for _ in range(30):
                page.wait_for_timeout(100)
                settled = page.evaluate("document.querySelector('[data-conversation-scroll]').scrollTop")
                if settled is not None and abs(settled - exp_smooth["value"]) <= 3:
                    break
            checks.add("smooth-scroll-default-path", settled is not None and abs(settled - exp_smooth["value"]) <= 3,
                       f"default (non-reduced-motion) jump settles at target (got {settled}, expected {exp_smooth['value']:.1f})", json.dumps(exp_smooth))
            checks.add("smooth-no-errors", len(errors) == 0, "no runtime errors on default motion path", json.dumps(errors[:5]))
            page.close()

            # ---------- partial history: native rail kept + hint discloses loaded turns only ----------
            page, errors = new_page(browser, 1440, 900, "turns=4&history=1")
            hist = page.evaluate("""() => {
                const nav=document.querySelector('.native-rail');
                const host=document.getElementById('dsh-session-minimap'); const root=host.shadowRoot;
                const hint=root.querySelector('[data-sm-hint]');
                const panel=root.querySelector('[data-sm-panel]');
                return {marked:nav.getAttribute('data-dsh-session-minimap-native-rail'), display:getComputedStyle(nav).display, partial:panel.getAttribute('data-partial'), hint:hint?hint.textContent:'', scopes:root.querySelectorAll('[data-sm-scope]').length};
            }""")
            checks.add("partial-history-keeps-native-rail", hist["marked"] is None and hist["display"] != "none" and hist["partial"] == "true" and "仅已加载" in hist["hint"] and hist["scopes"] == 4,
                       "when [data-chat-history] shows unloaded history, native rail is preserved and map discloses loaded-turns-only", json.dumps(hist, ensure_ascii=False))
            page.mouse.move(5, 5)
            checks.add("partial-history-no-errors", len(errors) == 0, "no runtime errors with partial history", json.dumps(errors[:5]))
            page.close()

            # ---------- nested ChatGroupSeat structure (group row + nested flow + member seats) ----------
            page, errors = new_page(browser, 1440, 900, "turns=8")
            nested_info = page.evaluate("""() => {
                const flow = document.querySelector('[data-chat-flow]');
                const t2 = Array.from(flow.querySelectorAll('[data-chat-turn="2"]'));
                const group = document.createElement('div');
                group.setAttribute('data-chat-group-key', 'g2');
                group.setAttribute('data-chat-flow-key', 'g2');
                group.setAttribute('data-chat-turn', '2');
                group.setAttribute('data-step-process', '');
                const nested = document.createElement('div');
                nested.setAttribute('data-chat-flow', '');
                nested.setAttribute('data-step-process-content', '');
                group.appendChild(nested);
                flow.insertBefore(group, t2[0]);
                for (const el of t2) {
                    if ((el.getAttribute('data-chat-flow-kind') || '') === 'user') continue;
                    nested.appendChild(el);
                }
                window.__dshSessionMinimapV1.refresh();
                const host = document.getElementById('dsh-session-minimap'); const root = host.shadowRoot;
                return {scopes: root.querySelectorAll('[data-sm-scope]').length, turns: Array.from(root.querySelectorAll('[data-sm-scope]')).map(e=>e.getAttribute('data-turn')), nestedFlows: flow.querySelectorAll('[data-chat-flow]').length};
            }""")
            page.locator('[data-sm-scope][data-turn="2"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(180)
            nested_tip = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const t=h.shadowRoot.querySelector('[data-sm-tooltip]'); return {visible:t.getAttribute('data-visible'), text:(t.textContent||'').slice(0,260)}; }""")
            nested_ok = nested_info["scopes"] == 8 and nested_info["turns"] == [str(i) for i in range(1, 9)] and nested_info["nestedFlows"] >= 1 and nested_tip["visible"] == "true" and "#2" in nested_tip["text"] and "Read 3 files" not in nested_tip["text"]
            checks.add("nested-group-structure", bool(nested_ok), "group row + nested data-chat-flow + duplicate member turns still yield 8 scopes; preview uses leaf assistant seat not process group text", json.dumps({"nested": nested_info, "tip": nested_tip}, ensure_ascii=False))
            checks.add("nested-group-no-errors", len(errors) == 0, "no runtime errors with nested group structure", json.dumps(errors[:5]))
            page.close()

            # ---------- same DOM node session switch + column replacement ----------
            page, errors = new_page(browser, 1440, 900, "turns=4")
            switched = page.evaluate("""() => {
                const conv = document.querySelector('[data-conversation-content]');
                conv.setAttribute('data-conversation-session', 'fixture-session-002');
                const oldCol = conv.querySelector('[data-chat-flow]');
                const newCol = document.createElement('div');
                newCol.setAttribute('data-chat-flow', '');
                for (let i = 1; i <= 3; i++) {
                    const u = document.createElement('div');
                    u.setAttribute('data-chat-turn', String(i));
                    u.setAttribute('data-chat-flow-kind', 'user');
                    u.style.minHeight = '160px';
                    u.style.background = '#eef4ff';
                    u.style.border = '1px solid #d5e1fb';
                    u.style.margin = '10px 0';
                    u.style.borderRadius = '10px';
                    u.textContent = 'New session turn ' + i;
                    newCol.appendChild(u);
                    const a = document.createElement('div');
                    a.setAttribute('data-chat-turn', String(i));
                    a.setAttribute('data-chat-flow-kind', 'assistant-step');
                    a.style.minHeight = '220px';
                    a.style.background = '#fff';
                    a.style.border = '1px solid #e5eaf1';
                    a.style.margin = '10px 0';
                    a.style.borderRadius = '10px';
                    a.textContent = 'New session reply ' + i;
                    newCol.appendChild(a);
                }
                oldCol.parentNode.replaceChild(newCol, oldCol);
                return true;
            }""")
            page.wait_for_timeout(800)
            switch_info = page.evaluate("""() => {
                const host=document.getElementById('dsh-session-minimap'); const root=host.shadowRoot;
                return {scopes: root.querySelectorAll('[data-sm-scope]').length, turns: Array.from(root.querySelectorAll('[data-sm-scope]')).map(e=>e.getAttribute('data-turn')), count: root.querySelector('[data-sm-count]').textContent, session: document.querySelector('[data-conversation-content]').getAttribute('data-conversation-session')};
            }""")
            checks.add("session-switch-same-node", switch_info["scopes"] == 3 and switch_info["turns"] == ["1", "2", "3"] and switch_info["count"] == "3 轮" and switch_info["session"] == "fixture-session-002",
                       "reusing the conversation node with a new session and replaced column refreshes scopes (no stale turn 4)", json.dumps(switch_info, ensure_ascii=False))
            checks.add("session-switch-no-errors", len(errors) == 0, "no runtime errors on session switch", json.dumps(errors[:5]))
            page.close()

            # ---------- decoy nav / outer nav must not be marked or hidden ----------
            page, errors = new_page(browser, 1440, 900, "turns=4")
            decoy = page.evaluate("""() => {
                const flow = document.querySelector('[data-chat-flow]');
                const turn1 = flow.querySelector('[data-chat-turn="1"]');
                const decoyNav = document.createElement('nav');
                decoyNav.id = 'decoy-nav-in-turn';
                decoyNav.innerHTML = '<button type="button" data-index="0">decoy</button>';
                turn1.appendChild(decoyNav);
                const outerNav = document.createElement('nav');
                outerNav.id = 'outer-shell-nav';
                outerNav.innerHTML = '<button type="button" data-index="0">outer</button>';
                document.body.appendChild(outerNav);
                window.__dshSessionMinimapV1.refresh();
                const real = document.querySelector('.native-rail');
                return {
                    decoyMarked: decoyNav.getAttribute('data-dsh-session-minimap-native-rail'),
                    decoyDisplay: getComputedStyle(decoyNav).display,
                    outerMarked: outerNav.getAttribute('data-dsh-session-minimap-native-rail'),
                    outerDisplay: getComputedStyle(outerNav).display,
                    realMarked: real.getAttribute('data-dsh-session-minimap-native-rail'),
                    realDisplay: getComputedStyle(real).display
                };
            }""")
            checks.add("native-rail-scope-narrow", decoy["decoyMarked"] is None and decoy["decoyDisplay"] != "none" and decoy["outerMarked"] is None and decoy["outerDisplay"] != "none" and decoy["realMarked"] == "1" and decoy["realDisplay"] == "none",
                       "only the real host rail inside the conversation (outside turn content) is marked/hidden", json.dumps(decoy))
            checks.add("decoy-nav-no-errors", len(errors) == 0, "no runtime errors with decoy navs", json.dumps(errors[:5]))
            page.close()

            # ---------- Alt+M guards: editable textarea, shadow editable, composing, repeat, hidden overlay ----------
            page, errors = new_page(browser, 1440, 900, "turns=4")
            page.evaluate("""() => {
                const ta = document.createElement('textarea'); ta.id = 'guard-ta'; ta.style.cssText = 'position:fixed;left:10px;top:10px;width:200px;height:40px'; document.body.appendChild(ta);
                const host = document.createElement('div'); host.id = 'guard-shadow-host'; host.style.cssText = 'position:fixed;left:10px;top:70px;width:220px;height:40px';
                const sr = host.attachShadow({mode:'open'}); const ce = document.createElement('div'); ce.setAttribute('contenteditable', 'true'); ce.textContent = 'shadow editable'; sr.appendChild(ce); document.body.appendChild(host);
            }""")
            page.locator('#guard-ta').focus()
            page.keyboard.press("Alt+m"); page.wait_for_timeout(100)
            st_textarea = page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            page.evaluate("""() => { const host=document.getElementById('guard-shadow-host'); const ce=host.shadowRoot.querySelector('[contenteditable]'); ce.focus(); }""")
            page.keyboard.press("Alt+m"); page.wait_for_timeout(100)
            st_shadow = page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            synth = page.evaluate("""() => {
                const mk = (opts) => new KeyboardEvent('keydown', Object.assign({ key:'m', code:'KeyM', altKey:true, bubbles:true, cancelable:true }, opts));
                const composing = mk({ isComposing:true }); document.dispatchEvent(composing);
                const repeat = mk({ repeat:true }); document.dispatchEvent(repeat);
                const body = mk({}); document.body.dispatchEvent(body);
                return { composingPrevented: composing.defaultPrevented, repeatPrevented: repeat.defaultPrevented, bodyPrevented: body.defaultPrevented };
            }""")
            page.wait_for_timeout(120)
            st_after = page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            checks.add("alt-m-guards", st_textarea == "expanded" and st_shadow == "expanded" and synth["composingPrevented"] is False and synth["repeatPrevented"] is False and synth["bodyPrevented"] is True and st_after == "collapsed",
                       "Alt+M ignores textarea/shadow editable/composing/repeat and toggles from body", json.dumps({"textarea": st_textarea, "shadow": st_shadow, "synth": synth, "after": st_after}))
            checks.add("alt-m-guards-no-errors", len(errors) == 0, "no runtime errors in Alt+M guard scenario", json.dumps(errors[:5]))
            page.close()

            # ---------- listener cleanup + style ownership + external host removal recovery ----------
            page, errors = new_page(browser, 1280, 800, "turns=4")
            lifecycle = page.evaluate("""() => {
                const api = window.__dshSessionMinimapV1; if (api) api.dispose();
                const tracked = { resize: new Set(), keydown: new Set() };
                const origAdd = window.addEventListener, origRemove = window.removeEventListener;
                window.addEventListener = function(type, listener, options) { if (tracked[type]) tracked[type].add(listener); return origAdd.call(this, type, listener, options); };
                window.removeEventListener = function(type, listener, options) { if (tracked[type]) tracked[type].delete(listener); return origRemove.call(this, type, listener, options); };
                const docAdd = document.addEventListener, docRemove = document.removeEventListener;
                document.addEventListener = function(type, listener, options) { if (tracked[type]) tracked[type].add(listener); return docAdd.call(this, type, listener, options); };
                document.removeEventListener = function(type, listener, options) { if (tracked[type]) tracked[type].delete(listener); return docRemove.call(this, type, listener, options); };
                const plugin = window.__smPlugin;
                const noopCtx = { effect: function() {} };
                const dispose1 = plugin.apply(noopCtx);
                const afterMount = { resize: tracked.resize.size, keydown: tracked.keydown.size };
                dispose1();
                const afterDispose = { resize: tracked.resize.size, keydown: tracked.keydown.size };
                window.addEventListener = origAdd; window.removeEventListener = origRemove;
                document.addEventListener = docAdd; document.removeEventListener = docRemove;
                // style ownership: a foreign node with the same id must survive our apply/dispose
                const foreign = document.createElement('style');
                foreign.id = 'dsh-session-minimap-global-style'; foreign.textContent = '/*foreign*/';
                document.head.appendChild(foreign);
                const dispose2 = plugin.apply(noopCtx);
                const ruleNodes = Array.from(document.querySelectorAll('style[id^="dsh-session-minimap-global-style"]'));
                const ruleActive = ruleNodes.some(s => s.textContent.includes('data-dsh-session-minimap-native-rail'));
                dispose2();
                const foreignSurvived = !!document.getElementById('dsh-session-minimap-global-style') && document.getElementById('dsh-session-minimap-global-style').textContent === '/*foreign*/';
                foreign.remove();
                // external host removal then re-apply recovers a single host
                const dispose3 = plugin.apply(noopCtx);
                const host = document.getElementById('dsh-session-minimap'); if (host) host.remove();
                const dispose4 = plugin.apply(noopCtx);
                const hostCount = document.querySelectorAll('#dsh-session-minimap').length;
                dispose4();
                return { afterMount, afterDispose, foreignSurvived, ruleActive, hostCount };
            }""")
            checks.add("listener-cleanup", lifecycle["afterMount"]["resize"] == 1 and lifecycle["afterMount"]["keydown"] == 1 and lifecycle["afterDispose"]["resize"] == 0 and lifecycle["afterDispose"]["keydown"] == 0,
                       "resize/keydown listeners added on mount are all removed on dispose", json.dumps(lifecycle))
            checks.add("style-ownership", lifecycle["foreignSurvived"] is True and lifecycle["ruleActive"] is True, "foreign node with same style id survives, while plugin still injects its own hiding rule under a fallback id", json.dumps({"foreignSurvived": lifecycle["foreignSurvived"], "ruleActive": lifecycle["ruleActive"]}))
            checks.add("host-removed-reapply", lifecycle["hostCount"] == 1, "external host removal then apply() recovers exactly one host", str(lifecycle["hostCount"]))
            checks.add("lifecycle-no-errors", len(errors) == 0, "no runtime errors in lifecycle scenario", json.dumps(errors[:5]))
            page.close()

            # ---------- native nav replaced without manual refresh must be auto-re-marked (SEC-3) ----------
            page, errors = new_page(browser, 1440, 900, "turns=4")
            replace_info = page.evaluate("""() => {
                const old = document.querySelector('.native-rail');
                const fresh = document.createElement('nav');
                fresh.className = 'native-rail';
                fresh.id = 'native-rail-replaced';
                fresh.setAttribute('aria-label', 'Turn navigation');
                for (let i = 0; i < 4; i++) {
                    const b = document.createElement('button');
                    b.type = 'button'; b.setAttribute('data-index', String(i)); b.setAttribute('aria-label', 'Jump to turn ' + (i + 1));
                    fresh.appendChild(b);
                }
                old.parentNode.replaceChild(fresh, old);
                return {oldAttr: old.getAttribute('data-dsh-session-minimap-native-rail')};
            }""")
            page.wait_for_timeout(600)
            replace_after = page.evaluate("""() => {
                const fresh = document.getElementById('native-rail-replaced');
                return {marked: fresh.getAttribute('data-dsh-session-minimap-native-rail'), display: getComputedStyle(fresh).display, buttons: fresh.querySelectorAll('button[data-index]').length};
            }""")
            checks.add("nav-replaced-auto-remark", replace_after["marked"] == "1" and replace_after["display"] == "none" and replace_after["buttons"] == 4,
                       "replacing the native nav without manual refresh triggers auto re-mark/hide within debounce window", json.dumps(replace_after))
            checks.add("nav-replaced-no-errors", len(errors) == 0, "no runtime errors after nav replacement", json.dumps(errors[:5]))
            page.close()

            # ---------- dispose cleanup + idempotent apply ----------
            page, errors = new_page(browser, 1280, 800, "turns=4")
            dispose_info = page.evaluate("""() => {
                const hostBefore = !!document.getElementById('dsh-session-minimap');
                const again = window.__smPlugin && typeof window.__smPlugin.apply === 'function' ? window.__smPlugin.apply({ effect: function(fn){ fn(); } }) : null;
                const hostCountAfterReapply = document.querySelectorAll('#dsh-session-minimap').length;
                const api = window.__dshSessionMinimapV1;
                if (api && typeof api.dispose === 'function') api.dispose();
                const host = document.getElementById('dsh-session-minimap');
                const nav = document.querySelector('.native-rail');
                return {
                    hostBefore,
                    hostCountAfterReapply,
                    hostAfter: !!host,
                    markedAfter: nav.getAttribute('data-dsh-session-minimap-native-rail'),
                    displayAfter: getComputedStyle(nav).display,
                    guardAfter: typeof window.__dshSessionMinimapV1,
                    styleAfter: !!document.getElementById('dsh-session-minimap-global-style')
                };
            }""")
            checks.add("reapply-idempotent", dispose_info["hostCountAfterReapply"] == 1, "second apply() does not mount a second host", json.dumps(dispose_info))
            checks.add("dispose-cleanup", dispose_info["hostBefore"] and not dispose_info["hostAfter"] and dispose_info["markedAfter"] is None and dispose_info["displayAfter"] != "none" and dispose_info["guardAfter"] == "undefined" and not dispose_info["styleAfter"],
                       "dispose removes host/global style, restores native rail and clears guard", json.dumps(dispose_info))
            checks.add("dispose-no-errors", len(errors) == 0, "no runtime errors during dispose scenario", json.dumps(errors[:5]))
            page.close()

            # ---------- A11 degradation: 0 turns / 1 turn / malformed attrs / no conversation ----------
            page, errors = new_page(browser, 1280, 800, "turns=0")
            empty_info = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const root = host && host.shadowRoot;
                const empty = root && root.querySelector('[data-sm-empty]');
                const nav = document.querySelector('.native-rail');
                return {
                    host: !!host,
                    scopes: root ? root.querySelectorAll('[data-sm-scope]').length : -1,
                    emptyDisplay: empty ? getComputedStyle(empty).display : null,
                    emptyText: empty ? empty.textContent : '',
                    nativeMarked: nav.getAttribute('data-dsh-session-minimap-native-rail'),
                    nativeDisplay: getComputedStyle(nav).display
                };
            }""")
            checks.add("zero-turns-empty-state", empty_info["host"] and empty_info["scopes"] == 0 and empty_info["emptyDisplay"] == "flex" and bool(empty_info["emptyText"].strip()) and empty_info["nativeMarked"] is None and empty_info["nativeDisplay"] != "none",
                       "0 turns shows quiet empty state and does not hide native rail", json.dumps(empty_info, ensure_ascii=False))
            checks.add("zero-turns-no-errors", len(errors) == 0, "no runtime errors at 0 turns", json.dumps(errors[:5]))
            page.close()

            page, errors = new_page(browser, 1280, 800, "turns=1")
            one_info = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const root = host.shadowRoot;
                return {scopes: root.querySelectorAll('[data-sm-scope]').length, hasStart: !!root.querySelector('[data-sm-edge="start"]'), hasEnd: !!root.querySelector('[data-sm-edge="end"]')};
            }""")
            page.locator('[data-sm-scope][data-turn="1"] [data-sm-edge="start"]').click()
            page.wait_for_timeout(120)
            page.locator('[data-sm-scope][data-turn="1"] [data-sm-edge="end"]').click()
            page.wait_for_timeout(120)
            checks.add("one-turn-works", one_info["scopes"] == 1 and one_info["hasStart"] and one_info["hasEnd"],
                       "1 turn renders one scope with start/end buttons and jumps without error", json.dumps(one_info))
            malformed = page.evaluate("""() => {
                const flow = document.querySelector('[data-chat-flow]');
                const bad = document.createElement('div');
                bad.setAttribute('data-chat-turn', 'oops');
                bad.style.minHeight = '120px';
                bad.textContent = 'malformed turn attribute';
                flow.appendChild(bad);
                const zero = document.createElement('div');
                zero.setAttribute('data-chat-turn', '99');
                zero.style.display = 'none';
                zero.textContent = 'hidden turn';
                flow.appendChild(zero);
                const frac = document.createElement('div');
                frac.setAttribute('data-chat-turn', '2.5');
                frac.style.minHeight = '90px';
                frac.textContent = 'fractional turn';
                flow.appendChild(frac);
                window.__dshSessionMinimapV1.refresh();
                const root = document.getElementById('dsh-session-minimap').shadowRoot;
                return {scopes: root.querySelectorAll('[data-sm-scope]').length, turns: Array.from(root.querySelectorAll('[data-sm-scope]')).map(e => e.getAttribute('data-turn'))};
            }""")
            checks.add("malformed-turn-attrs-ignored", malformed["scopes"] == 1 and malformed["turns"] == ["1"],
                       "malformed / zero-height / fractional data-chat-turn entries are ignored", json.dumps(malformed))
            page.evaluate("""() => {
                const conv = document.querySelector('[data-conversation-content]');
                if (conv) conv.parentNode.removeChild(conv);
            }""")
            page.wait_for_timeout(500)
            no_conv = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                return {hostDisplay: host ? getComputedStyle(host).display : null, guard: typeof window.__dshSessionMinimapV1};
            }""")
            checks.add("no-conversation-degrades", no_conv["hostDisplay"] == "none" and no_conv["guard"] == "object",
                       "removing conversation hides overlay without throwing", json.dumps(no_conv))
            before_hidden_state = page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            page.locator("body").click(position={"x": 5, "y": 5})
            page.keyboard.press("Alt+m"); page.wait_for_timeout(100)
            after_hidden_state = page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            checks.add("alt-m-noop-when-hidden", before_hidden_state == after_hidden_state, "Alt+M does not toggle when overlay has no conversation/scopes", f"{before_hidden_state}->{after_hidden_state}")
            checks.add("a11-no-errors", len(errors) == 0, "no runtime errors across degradation scenarios", json.dumps(errors[:5]))
            page.close()
        finally:
            browser.close()
    report = {"ok": checks.ok(), "total": len(checks.items), "passed": sum(1 for i in checks.items if i["status"] == "pass"),
              "failed": sum(1 for i in checks.items if i["status"] != "pass"), "checks": checks.items, "metrics": evidence}
    (out_dir / "browser-e2e.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("ok", "total", "passed", "failed", "metrics")}, ensure_ascii=False))
    return 0 if report["ok"] else 1

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    args = ap.parse_args()
    sys.exit(run(pathlib.Path(args.out)))
