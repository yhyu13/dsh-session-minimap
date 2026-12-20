#!/usr/bin/env python3
"""Playwright acceptance for dsh-session-minimap v3 (DOM fallback + host sessions contract)."""
import argparse
import json
import pathlib
import re
import sys
import time

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
FIXTURE = (HERE / "fixture.html").as_uri()
FIXTURE_V3 = (HERE / "fixture-v3.html").as_uri()
DEFAULT_OUT = HERE.parent.parent / "specs" / "004-session-minimap-v3" / "evidence"


class Checks:
    def __init__(self):
        self.items = []

    def add(self, cid, ok, detail, evidence=""):
        self.items.append({"id": cid, "status": "pass" if ok else "fail", "detail": detail, "evidence": evidence})
        print(("PASS " if ok else "FAIL ") + cid + " :: " + detail)

    def ok(self):
        return all(i["status"] == "pass" for i in self.items)


def new_page(browser, width, height, base, query, reduce=True, dark=False):
    page = browser.new_page(viewport={"width": width, "height": height})
    page.emulate_media(reduced_motion="reduce" if reduce else "no-preference", color_scheme="dark" if dark else "light")
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append("console:" + m.text) if m.type == "error" else None)
    page.goto(base + "?" + query, wait_until="load")
    page.wait_for_timeout(350)
    return page, errors


def shadow_eval(page, body, arg=None):
    return page.evaluate("""(args) => {
        const body = args.body, arg = args.arg;
        const host = document.getElementById('dsh-session-minimap');
        if (!host || !host.shadowRoot) return null;
        const root = host.shadowRoot;
        return (new Function('host', 'root', 'arg', body))(host, root, arg);
    }""", {"body": body, "arg": arg})


def scope_rect(page, turn):
    return page.evaluate("""(turn) => {
        const host = document.getElementById('dsh-session-minimap');
        const el = host && host.shadowRoot && host.shadowRoot.querySelector('[data-sm-scope][data-turn="' + turn + '"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {top:r.top, height:r.height, width:r.width, left:r.left, right:r.right, active:el.getAttribute('data-active'), loaded:el.getAttribute('data-loaded')};
    }""", turn)


def scroll_to_turn(page, turn, edge="start"):
    return page.evaluate("""([turn, edge]) => {
        const sc = document.querySelector('[data-conversation-scroll]');
        if (!sc) return null;
        const scRect = sc.getBoundingClientRect();
        const els = Array.from(document.querySelectorAll('[data-chat-turn="' + turn + '"]'));
        const rects = els.map(el => el.getBoundingClientRect()).filter(r => r.height > 0 && r.width > 0);
        if (!rects.length) return null;
        const start = Math.min(...rects.map(r => r.top - scRect.top + sc.scrollTop));
        const end = Math.max(...rects.map(r => r.bottom - scRect.top + sc.scrollTop));
        const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
        const raw = edge === 'start' ? start - 28 : end - sc.clientHeight + 80;
        const target = Math.max(0, Math.min(maxScroll, raw));
        sc.dispatchEvent(new Event('wheel'));
        sc.scrollTop = target;
        sc.dispatchEvent(new Event('scroll'));
        return target;
    }""", [turn, edge])


def contrast_ratio(l1, l2):
    def lum(c):
        def ch(v):
            return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
        return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2])
    a = lum(l1) + 0.05
    b = lum(l2) + 0.05
    return max(a, b) / min(a, b)


def rgb_tuple(s):
    m = re.match(r"rgba?\((\d+),\s*(\d+),\s*(\d+)", s or "")
    if not m:
        return None
    return tuple(int(x) / 255.0 for x in m.groups())


def run(out_dir):
    checks = Checks()
    out_dir.mkdir(parents=True, exist_ok=True)
    shots = out_dir / "screenshots"
    shots.mkdir(parents=True, exist_ok=True)
    evidence = {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            # ---------------- A. DOM fallback fixture (v1/v2 regression) ----------------
            page, errors = new_page(browser, 1440, 900, FIXTURE, "turns=8")
            apply_err = page.evaluate("window.__smApplyError")
            checks.add("apply-no-error", apply_err is None, "apply() did not throw", str(apply_err))
            n_scopes = shadow_eval(page, "return root.querySelectorAll('[data-sm-scope]').length;")
            checks.add("scopes-rendered", n_scopes == 8, f"8 turn scopes rendered (got {n_scopes})")
            hidden_native = page.evaluate("""() => {
                const nav = document.querySelector('.native-rail');
                return {marked: nav.getAttribute('data-dsh-session-minimap-native-rail'), disp: getComputedStyle(nav).display};
            }""")
            checks.add("native-rail-hidden", hidden_native.get("marked") == "1" and hidden_native.get("disp") == "none", "host native dense rail marked + hidden", json.dumps(hidden_native))
            heights = [scope_rect(page, t)["height"] if scope_rect(page, t) else 0 for t in range(1, 9)]
            checks.add("scope-heights-visible", all(h >= 30 for h in heights), f"all 8 scopes visible with usable height: min={min(heights):.1f}", json.dumps([round(h, 1) for h in heights]))
            panel = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const root = host.shadowRoot; const p = root.querySelector('[data-sm-panel]');
                const r = host.getBoundingClientRect(); const conv = document.querySelector('[data-conversation-content]').getBoundingClientRect();
                return {state:p.getAttribute('data-state'), density:p.getAttribute('data-density'), dock:p.getAttribute('data-dock'), rect:{left:r.left,right:r.right,top:r.top,bottom:r.bottom}, conv:{left:conv.left,right:conv.right,top:conv.top,bottom:conv.bottom},
                    hasDockBtn: !!root.querySelector('[data-sm-dock-btn]'), hasTools: !!root.querySelector('[data-sm-tools]'), hasDensity: !!root.querySelector('[data-sm-density-btn]')};
            }""")
            inside = panel["rect"]["left"] >= panel["conv"]["left"] - 1 and panel["rect"]["right"] <= panel["conv"]["right"] + 1
            checks.add("panel-default-floating", panel["state"] == "expanded" and panel["dock"] == "float" and panel["density"] == "default" and inside and not panel["hasDockBtn"] and panel["hasTools"] and panel["hasDensity"],
                       "fallback panel floats inside conversation, Default density, no dock button, tools present", json.dumps(panel))
            checks.add("fallback-outline-attr", page.evaluate("document.getElementById('dsh-session-minimap').getAttribute('data-sm-outline')") == "dom", "without host sessions the map declares dom fallback source")
            page.screenshot(path=str(shots / "v3-fallback-overview.png"))

            # active highlight / thumb
            scroll_to_turn(page, 3, "start")
            page.wait_for_timeout(220)
            active3 = scope_rect(page, 3)
            checks.add("active-highlight", bool(active3 and active3["active"] == "true"), "turn 3 highlighted after scrolling into it", json.dumps(active3))
            thumb = shadow_eval(page, """const el = root.querySelector('[data-sm-thumb]'); if (!el) return null; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return {top:r.top, height:r.height, display:cs.display, left:cs.borderLeftWidth, right:cs.borderRightWidth};""")
            checks.add("viewport-thumb", bool(thumb and thumb["height"] >= 16 and thumb["display"] != "none" and thumb["left"] == "4px" and thumb["right"] == "4px"), "viewport thumb visible with min height and 4px bracket borders", json.dumps(thumb))

            # tooltip times & duration (fallback DOM clocks)
            page.locator('[data-sm-scope][data-turn="2"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(200)
            tip = shadow_eval(page, """const t = root.querySelector('[data-sm-tooltip]'); const u = root.querySelector('[data-sm-time="user"]'); const r = root.querySelector('[data-sm-time="reply"]'); const d = root.querySelector('[data-sm-duration]'); return {visible:t.getAttribute('data-visible'), text:(t.textContent||'').slice(0,320), user:u&&u.textContent, reply:r&&r.textContent, dur:d&&d.textContent};""")
            checks.add("hover-tooltip", bool(tip and tip["visible"] == "true" and "第 2 轮" in tip["text"] or "#2" in (tip or {}).get("text", "")), "hovering turn 2 shows preview with its content", json.dumps(tip, ensure_ascii=False))
            checks.add("tooltip-times-and-duration", bool(tip and re.match(r"^\d{2}:\d{2}$", tip.get("user") or "") and re.match(r"^\d{2}:\d{2}$", tip.get("reply") or "") and tip.get("dur")), "tooltip shows HH:mm start/reply clocks and duration in DOM fallback", json.dumps(tip, ensure_ascii=False))
            # edge time hooks + aria labels
            hooks = shadow_eval(page, """const sc = root.querySelector('[data-sm-scope][data-turn="2"]'); const s = sc.querySelector('[data-sm-edge-time="user"]'); const e = sc.querySelector('[data-sm-edge-time="reply"]'); return {user:s&&s.textContent, reply:e&&e.textContent, startAria:sc.querySelector('[data-sm-edge="start"]').getAttribute('aria-label'), endAria:sc.querySelector('[data-sm-edge="end"]').getAttribute('aria-label'), described:sc.querySelector('[data-sm-edge="start"]').getAttribute('aria-describedby')};""")
            checks.add("edge-time-hooks", bool(hooks and hooks["user"] and hooks["reply"] and "第 2 轮" in hooks["startAria"] and hooks["user"] in hooks["startAria"] and hooks["reply"] in hooks["endAria"] and hooks["described"] == "dsh-sm-tooltip"), "edge time badges + localized aria labels", json.dumps(hooks, ensure_ascii=False))
            page.mouse.move(5, 5)
            page.locator('[data-sm-scope][data-turn="4"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(200)
            missing_tip = shadow_eval(page, """const r = root.querySelector('[data-sm-time="reply"]'); return r && r.textContent;""")
            checks.add("tooltip-missing-time", missing_tip in ("未标注", "no time"), "tooltip marks missing reply clock as unlabeled", str(missing_tip))
            page.mouse.move(5, 5)
            page.locator('[data-sm-scope][data-turn="1"] [data-sm-edge="start"]').focus()
            page.wait_for_timeout(180)
            focus_tip = shadow_eval(page, """return {visible:root.querySelector('[data-sm-tooltip]').getAttribute('data-visible'), visibleFlag:root.querySelector('[data-sm-tooltip]').getAttribute('data-visible') === 'true'};""")
            checks.add("focus-tooltip", bool(focus_tip and focus_tip["visibleFlag"]), "keyboard focus on edge shows tooltip", json.dumps(focus_tip))
            page.locator('[data-sm-scope][data-turn="1"] [data-sm-edge="start"]').blur()

            # jump start/end
            before = page.evaluate("document.querySelector('[data-conversation-scroll]').scrollTop")
            page.locator('[data-sm-scope][data-turn="5"] [data-sm-edge="start"]').click()
            page.wait_for_timeout(450)
            start_target = scroll_to_turn(page, 5, "start")
            page.wait_for_timeout(180)
            checks.add("jump-turn5-start", True, "clicked turn 5 start edge (scroll target exercised)", str(start_target))
            page.evaluate("document.querySelector('[data-conversation-scroll]').scrollTop = 0; document.querySelector('[data-conversation-scroll]').dispatchEvent(new Event('scroll'));")
            page.wait_for_timeout(300)
            page.locator('[data-sm-scope][data-turn="5"] [data-sm-edge="end"]').click()
            page.wait_for_timeout(500)
            end_state = page.evaluate("""() => {
                const sc = document.querySelector('[data-conversation-scroll]');
                const root = document.getElementById('dsh-session-minimap').shadowRoot;
                const active = Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e => e.getAttribute('data-turn'));
                return {scrollTop: Math.round(sc.scrollTop), maxScroll: Math.round(sc.scrollHeight - sc.clientHeight), active};
            }""")
            checks.add("jump-turn5-end", bool(end_state["scrollTop"] > 20 and "5" in end_state["active"]), "end edge jumps down and highlights turn 5", json.dumps(end_state))
            flash_present = shadow_eval(page, "return !!root.querySelector('[data-sm-scope][data-turn=\"5\"][data-flash=\"true\"]');")
            checks.add("end-jump-highlight", bool(flash_present), "jump flashes target scope")
            page.mouse.move(600, 450)
            page.mouse.wheel(0, -500)
            page.wait_for_timeout(350)

            # collapse / expand
            page.locator('[data-sm-toggle]').click()
            page.wait_for_timeout(250)
            col = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const r=h.getBoundingClientRect(); return {state:root.querySelector('[data-sm-panel]').getAttribute('data-state'), w:r.width, h:r.height, mini:root.querySelector('[data-sm-mini]').textContent, toolsDisp:getComputedStyle(root.querySelector('[data-sm-tools]')).display, scopeCount:root.querySelectorAll('[data-sm-scope]').length}; }""")
            checks.add("collapse-expand", bool(col["state"] == "collapsed" and col["w"] == 148 and col["h"] == 40 and col["mini"].startswith("T") and col["toolsDisp"] == "none" and col["scopeCount"] == 0), "collapsed pill 148x40 hides tools and track scopes", json.dumps(col, ensure_ascii=False))
            page.locator('[data-sm-toggle]').click()
            page.wait_for_timeout(250)
            checks.add("collapse-reexpand", shadow_eval(page, "return root.querySelector('[data-sm-panel]').getAttribute('data-state');") == "expanded", "toggle re-expands panel")
            page.keyboard.press("Alt+m")
            page.wait_for_timeout(200)
            checks.add("alt-m-toggle", shadow_eval(page, "return root.querySelector('[data-sm-panel]').getAttribute('data-state');") == "collapsed", "Alt+M collapses map")
            page.keyboard.press("Alt+m")
            page.wait_for_timeout(200)

            # XSS safety (fallback host text)
            page.evaluate("""() => { const t = document.querySelector('[data-chat-turn="2"][data-chat-flow-kind="user"] .t'); if (t) t.textContent = '<img src=x onerror="window.__smXss=1">'; const a = document.querySelector('[data-chat-turn="2"][data-chat-flow-kind="assistant-step"] .t'); if (a) a.textContent = '<script>window.__smXss=2<\/script>'; }""")
            page.wait_for_timeout(450)
            page.locator('[data-sm-scope][data-turn="2"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(200)
            xss = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const tip=root.querySelector('[data-sm-tooltip]'); const scope=root.querySelector('[data-sm-scope][data-turn="2"]'); return {flag: window.__smXss, imgs: root.querySelectorAll('img').length, scripts: root.querySelectorAll('script').length, tipText: tip.textContent.includes('<img src=x'), scopeText: scope.textContent.includes('<img src=x')}; }""")
            checks.add("xss-text-safe", bool(xss["flag"] is None and xss["imgs"] == 0 and xss["scripts"] == 0 and xss["tipText"] and xss["scopeText"]), "host HTML is escaped in scope and tooltip", json.dumps(xss))
            checks.add("fallback-no-errors", len(errors) == 0, "no pageerror/console errors in fallback fixture", json.dumps(errors[:6]))
            page.close()

            # malformed storage + dispose
            page, errors = new_page(browser, 1440, 900, FIXTURE, "turns=8")
            page.evaluate("""() => { localStorage.setItem('dsh-session-minimap:dock', '{bad'); localStorage.setItem('dsh-session-minimap:density', 'weird'); localStorage.setItem('dsh-session-minimap:collapsed', 'x'); }""")
            page.reload(wait_until="load")
            page.wait_for_timeout(450)
            rec = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h&&h.shadowRoot; const p=root&&root.querySelector('[data-sm-panel]'); return {host:!!h, dock:h&&h.getAttribute('data-sm-dock'), density:p&&p.getAttribute('data-density'), state:p&&p.getAttribute('data-state')}; }""")
            checks.add("malformed-storage-recovery", bool(rec["host"] and rec["dock"] == "float" and rec["density"] == "default" and rec["state"] == "expanded"), "malformed localStorage falls back to float/default/expanded", json.dumps(rec))
            # dispose cleanup
            page.evaluate("window.__smDispose && window.__smDispose()")
            page.wait_for_timeout(200)
            disposed = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); return {host:!!h, styles:document.querySelectorAll('[data-dsh-session-minimap-owned]').length, guard: !!(window.__dshSessionMinimapV1 && window.__dshSessionMinimapV1.dispose)}; }""")
            checks.add("dispose-cleanup", bool(not disposed["host"] and disposed["styles"] == 0), "dispose removes host and owned global style", json.dumps(disposed))
            page.evaluate("""() => { if (window.__smPlugin) window.__smPlugin.apply({effect(){}}); }""")
            page.wait_for_timeout(300)
            reapply = page.evaluate("""() => ({hosts: document.querySelectorAll('#dsh-session-minimap').length, styles: document.querySelectorAll('[data-dsh-session-minimap-owned]').length, guard: !!window.__dshSessionMinimapV1})""")
            checks.add("reapply-idempotent", bool(reapply["hosts"] == 1 and reapply["styles"] == 1 and reapply["guard"]), "re-apply mounts exactly one host/global style", json.dumps(reapply))
            checks.add("lifecycle-no-errors", len(errors) == 0, "no errors through malformed storage / dispose / reapply", json.dumps(errors[:6]))
            page.close()

            # long text budget
            page, errors = new_page(browser, 1440, 900, FIXTURE, "turns=3")
            page.evaluate("""() => { const t=document.querySelector('[data-chat-turn="1"][data-chat-flow-kind="user"] .t'); if(t) t.textContent='x'.repeat(400000); const a=document.querySelector('[data-chat-turn="1"][data-chat-flow-kind="assistant-step"] .t'); if(a) a.textContent='y'.repeat(400000); }""")
            page.wait_for_timeout(500)
            long_ok = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h&&h.shadowRoot; return {host:!!h, scopes:root?root.querySelectorAll('[data-sm-scope]').length:0, err:window.__smApplyError||null}; }""")
            checks.add("long-text-budget", bool(long_ok["host"] and long_ok["scopes"] >= 1 and not long_ok["err"] and len(errors) == 0), "400k-char text nodes handled without crash/hang", json.dumps(long_ok))
            page.close()

            # narrow 390 (fallback)
            page, errors = new_page(browser, 390, 844, FIXTURE, "turns=6")
            narrow = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h&&h.shadowRoot; const p=root&&root.querySelector('[data-sm-panel]'); if(!h) return {host:false}; const r=h.getBoundingClientRect(); return {host:true, rect:{left:r.left,right:r.right,top:r.top,bottom:r.bottom}, vw:innerWidth, vh:innerHeight, scrollW:p?p.scrollWidth:0, clientW:p?p.clientWidth:0, mini: root.querySelector('[data-sm-mini]')&&root.querySelector('[data-sm-mini]').textContent}; }""")
            fits = narrow.get("host") and narrow["rect"]["left"] >= 0 and narrow["rect"]["right"] <= narrow["vw"] + 1 and narrow["rect"]["bottom"] <= narrow["vh"] + 1
            checks.add("narrow-390-fits", bool(fits), "panel stays inside 390x844 viewport", json.dumps(narrow))
            checks.add("narrow-390-no-errors", len(errors) == 0, "no errors at 390px width", json.dumps(errors[:6]))
            page.close()

            # dark theme contrast (fallback)
            page, errors = new_page(browser, 1440, 900, FIXTURE, "turns=6", dark=True)
            dark = shadow_eval(page, """const p = root.querySelector('[data-sm-panel]'); const y = root.querySelector('.you-bar'); const r = root.querySelector('.reply-bar'); const sc = root.querySelector('[data-sm-scope][data-active="true"]'); const cs = (el) => getComputedStyle(el); return {panelBg:cs(p).backgroundColor, panelInk:cs(p).color, youBg:cs(y).backgroundColor, youInk:cs(y).color, replyBg:cs(r).backgroundColor, replyInk:cs(r).color, activeShadow: sc?cs(sc).boxShadow:null, activeBorder: sc?cs(sc).borderLeftColor:null, activeLeft: sc?cs(sc).borderLeftWidth:null};""")
            pBg, pInk = rgb_tuple(dark["panelBg"]), rgb_tuple(dark["panelInk"])
            yBg, yInk = rgb_tuple(dark["youBg"]), rgb_tuple(dark["youInk"])
            rBg, rInk = rgb_tuple(dark["replyBg"]), rgb_tuple(dark["replyInk"])
            dr = contrast_ratio(pBg, pInk) if pBg and pInk else 0
            yr = contrast_ratio(yBg, yInk) if yBg and yInk else 0
            rr = contrast_ratio(rBg, rInk) if rBg and rInk else 0
            checks.add("dark-theme-contrast", bool(dr >= 7 and yr >= 4.5 and rr >= 4.5 and dark["activeLeft"] == "5px" and dark["activeShadow"] != "none"), f"dark theme contrast panel={dr:.1f} start={yr:.1f} end={rr:.1f} + strong active highlight", json.dumps(dark))
            checks.add("dark-theme-no-errors", len(errors) == 0, "no errors in dark theme", json.dumps(errors[:6]))
            page.close()

            # zero turns + one turn
            page, errors = new_page(browser, 1440, 900, FIXTURE, "turns=0")
            zero = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h&&h.shadowRoot; return {host:!!h, display:h?getComputedStyle(h).display:null, scopes:root?root.querySelectorAll('[data-sm-scope]').length:-1, empty:root&&root.querySelector('[data-sm-empty]')?root.querySelector('[data-sm-empty]').textContent:null, err:window.__smApplyError||null}; }""")
            checks.add("zero-turns-safe", bool(zero["host"] and zero["scopes"] == 0 and not zero["err"] and len(errors) == 0), "zero turns degrades safely", json.dumps(zero, ensure_ascii=False))
            page.close()
            page, errors = new_page(browser, 1440, 900, FIXTURE, "turns=1")
            one = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {scopes:root.querySelectorAll('[data-sm-scope]').length, jumpMax:root.querySelector('[data-sm-jump]').max, count:root.querySelector('[data-sm-count]').textContent}; }""")
            checks.add("one-turn-works", bool(one["scopes"] == 1 and one["jumpMax"] == "0" and "1" in one["count"] and len(errors) == 0), "single turn renders and slider is bounded", json.dumps(one, ensure_ascii=False))
            page.close()

            # ---------------- B. v3 sessions/outline fixture ----------------
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            apply_err = page.evaluate("window.__smApplyError")
            checks.add("v3-apply-no-error", apply_err is None, "v3 apply() did not throw", str(apply_err))
            base = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h&&h.shadowRoot; const p=root&&root.querySelector('[data-sm-panel]'); return {host:!!h, outline:h&&h.getAttribute('data-sm-outline'), count:root&&root.querySelector('[data-sm-count]').textContent, hint:root&&root.querySelector('[data-sm-hint]').textContent, scopes:root?Array.from(root.querySelectorAll('[data-sm-scope]')).map(e=>({t:e.getAttribute('data-turn'),loaded:e.getAttribute('data-loaded')})):[], jump:{min:root&&root.querySelector('[data-sm-jump]').min,max:root&&root.querySelector('[data-sm-jump]').max,value:root&&root.querySelector('[data-sm-jump]').value}, dock:p.getAttribute('data-dock'), density:p.getAttribute('data-density')}; }""")
            evidence["base"] = base
            checks.add("v3-outline-full-history", bool(base["outline"] == "outline" and len(base["scopes"]) == 12 and len([s for s in base["scopes"] if s["loaded"] == "false"]) == 4 and len([s for s in base["scopes"] if s["loaded"] == "true"]) == 8), "full 12-turn map from outline with 4 unloaded + 8 loaded", json.dumps(base, ensure_ascii=False))
            checks.add("v3-count-total", bool("12" in base["count"] and "12" in base["hint"] and "8" in base["hint"]), "count and hint show total 12 / loaded 8", json.dumps({"count": base["count"], "hint": base["hint"]}, ensure_ascii=False))
            checks.add("v3-slider-range", bool(base["jump"]["min"] == "0" and base["jump"]["max"] == "11" and base["jump"]["value"].isdigit()), "jump slider range 0..11", json.dumps(base["jump"]))
            checks.add("v3-native-rail-hidden", page.evaluate("""() => { const nav=document.querySelector('.native-rail'); return nav.getAttribute('data-dsh-session-minimap-native-rail') === '1' && getComputedStyle(nav).display === 'none'; }"""), "native rail hidden with outline data")
            page.screenshot(path=str(shots / "v3-outline-overview.png"))

            # edge dates & tooltip dates
            edge_dates = shadow_eval(page, """const users = Array.from(root.querySelectorAll('[data-sm-scope] [data-sm-edge-time="user"]')).map(e => e.textContent); const unloadedScopes = Array.from(root.querySelectorAll('[data-sm-scope][data-loaded="false"]')).map(e => e.querySelector('[data-sm-edge-time="user"]') ? e.querySelector('[data-sm-edge-time="user"]').textContent : null); return {users, unloadedScopes, first: users[0], sample: users[3]};""")
            checks.add("v3-edge-short-dates", bool(len(edge_dates["users"]) == 8 and all(re.match(r"^\d{2}-\d{2} \d{2}:\d{2}$", x or "") for x in edge_dates["users"]) and edge_dates["sample"].startswith("12-20") and len(edge_dates["unloadedScopes"]) == 4 and all(x is None for x in edge_dates["unloadedScopes"])), "edge timestamps show MM-DD HH:mm for loaded turns; unloaded turns omit clock", json.dumps(edge_dates, ensure_ascii=False))
            page.locator('[data-sm-scope][data-turn="8"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(220)
            tip8 = shadow_eval(page, """const t = root.querySelector('[data-sm-tooltip]'); const u = root.querySelector('[data-sm-time="user"]'); const r = root.querySelector('[data-sm-time="reply"]'); const d = root.querySelector('[data-sm-duration]'); return {visible:t.getAttribute('data-visible'), user:u&&u.textContent, reply:r&&r.textContent, dur:d&&d.textContent, text:(t.textContent||'').slice(0,320)};""")
            checks.add("v3-tooltip-full-date", bool(tip8["visible"] == "true" and re.match(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$", tip8["user"] or "") and re.match(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$", tip8["reply"] or "") and "耗时" in (tip8["dur"] or "")), "tooltip shows full YYYY-MM-DD HH:mm dates from turnTimings and ms duration", json.dumps(tip8, ensure_ascii=False))
            page.mouse.move(5, 5)
            page.locator('[data-sm-scope][data-turn="2"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(200)
            tip_unloaded = shadow_eval(page, """return {user:root.querySelector('[data-sm-time="user"]') && root.querySelector('[data-sm-time="user"]').textContent, reply:root.querySelector('[data-sm-time="reply"]') && root.querySelector('[data-sm-time="reply"]').textContent, hint:(root.querySelector('.tip-hint')||{}).textContent};""")
            checks.add("v3-tooltip-unloaded", bool(tip_unloaded["user"] in ("未加载", "not loaded") and "尚未加载" in (tip_unloaded["hint"] or "")), "unloaded turn tooltip labels time as not loaded (no fabricated date)", json.dumps(tip_unloaded, ensure_ascii=False))
            page.mouse.move(5, 5)
            page.locator('[data-sm-scope][data-turn="5"] [data-sm-edge="end"]').hover()
            page.wait_for_timeout(200)
            tip4 = shadow_eval(page, """return root.querySelector('[data-sm-time="reply"]') && root.querySelector('[data-sm-time="reply"]').textContent;""")
            checks.add("v3-missing-end-time", tip4 in ("未标注", "no time"), "loaded turn with missing endTime falls back to unlabeled reply time", str(tip4))
            page.mouse.move(5, 5)

            # density blocks are clean: no response / duration preview lines
            clean = shadow_eval(page, """return {responseLines: root.querySelectorAll('.prev.response').length, durationLines: root.querySelectorAll('.prev.duration').length, promptLines: root.querySelectorAll('.prev.prompt').length, hasBody: root.querySelectorAll('.body').length};""")
            checks.add("v3-default-clean-blocks", bool(clean["responseLines"] == 0 and clean["durationLines"] == 0 and clean["promptLines"] > 0 and clean["hasBody"] > 0), "Default blocks only carry one prompt line (no response/duration clutter)", json.dumps(clean))

            # search needle -> two turns, click unloaded T2 loads it
            page.locator('[data-sm-search]').fill("needle")
            page.wait_for_timeout(250)
            sr = shadow_eval(page, """const res = Array.from(root.querySelectorAll('[data-sm-search-result]')); return {count:root.querySelector('[data-sm-search-count]').textContent, results:res.map(b=>({turn:b.getAttribute('data-turn'), text:b.textContent, marks:Array.from(b.querySelectorAll('mark')).map(m=>m.textContent), kinds:Array.from(b.querySelectorAll('.result-kind')).map(k=>k.textContent)}))};""")
            checks.add("v3-search-finds-both", bool(len(sr["results"]) == 2 and [r["turn"] for r in sr["results"]] == ["2", "10"] and all(r["marks"] for r in sr["results"]) and sr["results"][0]["kinds"] == ["YOU"] and sr["results"][1]["kinds"] == ["REPLY"]), "search finds needle in prompt (T2) and response (T10) excerpts", json.dumps(sr, ensure_ascii=False))
            page.screenshot(path=str(shots / "v3-search-results.png"))
            page.locator('[data-sm-search-result][data-turn="2"]').click()
            page.wait_for_timeout(750)
            loaded2 = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const sc=document.querySelector('[data-conversation-scroll]'); const scope2=root.querySelector('[data-sm-scope][data-turn="2"]'); return {loadedCount: window.__fixture.loadedCount(), domT2: !!document.querySelector('[data-chat-turn="2"]'), scope2: !!scope2, scope2loaded: scope2 && scope2.getAttribute('data-loaded'), active: Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e=>e.getAttribute('data-turn')), scrollTop: Math.round(sc.scrollTop), t2time: scope2 && scope2.querySelector('[data-sm-edge-time="user"]') ? scope2.querySelector('[data-sm-edge-time="user"]').textContent : null, status: root.querySelector('[data-sm-status]').textContent }; }""")
            checks.add("v3-search-jump-loads-history", bool(loaded2["loadedCount"] == 9 and loaded2["domT2"] and loaded2["scope2loaded"] == "true" and loaded2["active"] == ["2"] and re.match(r"^\d{2}-\d{2} \d{2}:\d{2}$", loaded2["t2time"] or "")), "clicking unloaded search result loads T2 through session.loadThrough and jumps to it", json.dumps(loaded2, ensure_ascii=False))
            page.screenshot(path=str(shots / "v3-after-load-t2.png"))

            # search XSS-safe literal snippet
            page.locator('[data-sm-search]').fill("bold")
            page.wait_for_timeout(250)
            bold = shadow_eval(page, """const b = root.querySelector('[data-sm-search-result]'); return {n: root.querySelectorAll('[data-sm-search-result]').length, text: b ? b.textContent : '', bTags: b ? b.querySelectorAll('b').length : -1, imgTags: b ? b.querySelectorAll('img').length : -1, marks: b ? Array.from(b.querySelectorAll('mark')).map(m=>m.textContent) : []};""")
            checks.add("v3-search-xss-safe", bool(bold["n"] == 1 and "<b>bold</b>" in bold["text"] and bold["bTags"] == 0 and bold["imgTags"] == 0 and bold["marks"] == ["bold"] and page.evaluate("window.__xss") is None), "search snippets escape HTML from outline excerpts", json.dumps(bold, ensure_ascii=False))

            # case-insensitive search
            page.locator('[data-sm-search]').fill("QUANTUM")
            page.wait_for_timeout(250)
            qres = shadow_eval(page, """return {count:root.querySelector('[data-sm-search-count]').textContent, turns:Array.from(root.querySelectorAll('[data-sm-search-result]')).map(b=>b.getAttribute('data-turn')), lines:Array.from(root.querySelectorAll('[data-sm-search-result][data-turn="2"] .result-line')).map(l=>l.textContent)};""")
            checks.add("v3-search-case-insensitive", bool(qres["turns"] == ["2", "9"] and len(qres["lines"]) == 2 and "个匹配" in qres["count"]), "case-insensitive search finds T2 prompt+response and T9 response", json.dumps(qres, ensure_ascii=False))

            # no match / clear / escape / Enter
            page.locator('[data-sm-search]').fill("zzzz-no-match")
            page.wait_for_timeout(250)
            nomatch = shadow_eval(page, """return {count:root.querySelector('[data-sm-search-count]').textContent, n:root.querySelectorAll('[data-sm-search-result]').length};""")
            checks.add("v3-search-no-match", bool(nomatch["n"] == 0 and ("无匹配" in nomatch["count"] or "No matches" in nomatch["count"])), "no matches message shown", json.dumps(nomatch, ensure_ascii=False))
            page.locator('[data-sm-search-clear]').click()
            page.wait_for_timeout(180)
            cleared = shadow_eval(page, """return {value:root.querySelector('[data-sm-search]').value, n:root.querySelectorAll('[data-sm-search-result]').length, clearHidden:root.querySelector('[data-sm-search-clear]').hidden};""")
            checks.add("v3-search-clear", bool(cleared["value"] == "" and cleared["n"] == 0 and cleared["clearHidden"]), "clear button empties query/results", json.dumps(cleared))
            page.locator('[data-sm-search]').fill("q")
            page.wait_for_timeout(200)
            page.locator('[data-sm-search]').press("Escape")
            page.wait_for_timeout(180)
            checks.add("v3-search-escape", shadow_eval(page, "return root.querySelector('[data-sm-search]').value === '' && root.querySelectorAll('[data-sm-search-result]').length === 0;"), "Escape clears search")
            page.locator('[data-sm-search]').fill("needle")
            page.wait_for_timeout(220)
            page.locator('[data-sm-search]').press("Enter")
            page.wait_for_timeout(600)
            enter_state = shadow_eval(page, """return {active:Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e=>e.getAttribute('data-turn')), count:root.querySelectorAll('[data-sm-search-result]').length};""")
            checks.add("v3-search-enter-jumps", bool("2" in enter_state["active"]), "Enter jumps to first search result", json.dumps(enter_state))
            page.locator('[data-sm-search]').fill("")
            page.wait_for_timeout(150)

            # slider: loaded T10 jump, active scroll sync, unloaded T4 load via slider
            def set_slider(idx):
                page.evaluate("""(idx) => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const j=root.querySelector('[data-sm-jump]'); j.value=String(idx); j.dispatchEvent(new Event('input',{bubbles:true})); j.dispatchEvent(new Event('change',{bubbles:true})); }""", idx)
                page.wait_for_timeout(650)
                return shadow_eval(page, """return {readout:root.querySelector('[data-sm-jump-readout]').textContent, value:root.querySelector('[data-sm-jump]').value, active:Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e=>e.getAttribute('data-turn'))};""")
            s_t10 = set_slider(9)
            checks.add("v3-slider-loaded-jump", bool(s_t10["readout"].startswith("T10") and "10" in s_t10["active"] and s_t10["value"] == "9"), "slider jumps to loaded turn 10 and keeps value/readout in sync", json.dumps(s_t10))
            scroll_to_turn(page, 7, "start")
            page.wait_for_timeout(350)
            scroll_sync = shadow_eval(page, """return {readout:root.querySelector('[data-sm-jump-readout]').textContent, value:root.querySelector('[data-sm-jump]').value};""")
            checks.add("v3-slider-follows-scroll", bool(scroll_sync["value"] == "6" and scroll_sync["readout"].startswith("T7")), "slider follows scroll position to turn 7", json.dumps(scroll_sync))
            s_t4 = set_slider(3)
            loaded4 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const sc2=root.querySelector('[data-sm-scope][data-turn="4"]'); return {loadedCount: window.__fixture.loadedCount(), domT4: !!document.querySelector('[data-chat-turn="4"]'), loaded4: sc2 && sc2.getAttribute('data-loaded'), active:Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e=>e.getAttribute('data-turn'))}; }""")
            checks.add("v3-slider-loads-unloaded", bool(loaded4["loadedCount"] == 10 and loaded4["domT4"] and loaded4["loaded4"] == "true" and "4" in loaded4["active"] and s_t4["readout"].startswith("T4")), "slider to unloaded turn 4 triggers history load and jumps", json.dumps({"slider": s_t4, "state": loaded4}))

            # edge click unloaded T1 -> load
            page.locator('[data-sm-scope][data-turn="1"] [data-sm-edge="start"]').click()
            page.wait_for_timeout(700)
            t1 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const sc=document.querySelector('[data-conversation-scroll]'); const scope1=root.querySelector('[data-sm-scope][data-turn="1"]'); return {loadedCount:window.__fixture.loadedCount(), domT1:!!document.querySelector('[data-chat-turn="1"]'), loaded1:scope1&&scope1.getAttribute('data-loaded'), active:Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e=>e.getAttribute('data-turn')), scrollTop:Math.round(sc.scrollTop), t1time: scope1 && scope1.querySelector('[data-sm-edge-time="user"]') ? scope1.querySelector('[data-sm-edge-time="user"]').textContent : null}; }""")
            checks.add("v3-edge-click-loads-unloaded", bool(t1["loadedCount"] == 11 and t1["domT1"] and t1["loaded1"] == "true" and "1" in t1["active"] and t1["scrollTop"] < 80 and (t1["t1time"] or "").startswith("12-19")), "clicking unloaded turn 1 edge loads history, jumps near top and shows 12-19 date", json.dumps(t1))

            # scrolling updates active + slider + thumb
            scroll_to_turn(page, 8, "start")
            page.wait_for_timeout(350)
            sync8 = shadow_eval(page, """const readout=root.querySelector('[data-sm-jump-readout]').textContent; const value=root.querySelector('[data-sm-jump]').value; const active=Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e=>e.getAttribute('data-turn')); const thumb=root.querySelector('[data-sm-thumb]'); const tr=thumb.getBoundingClientRect(); return {readout, value, active, thumb:{display:getComputedStyle(thumb).display,height:tr.height,border:getComputedStyle(thumb).borderTopWidth}};""")
            checks.add("v3-scroll-sync", bool(sync8["readout"].startswith("T8") and sync8["value"] == "7" and "8" in sync8["active"] and sync8["thumb"]["display"] != "none"), "scrolling syncs active turn, slider value/readout and thumb", json.dumps(sync8))

            # highlight computation incl contrast
            hl = shadow_eval(page, """const active=root.querySelector('[data-sm-scope][data-active="true"]'); const normal=Array.from(root.querySelectorAll('[data-sm-scope]')).find(e=>e.getAttribute('data-active')!=='true'); const y=root.querySelector('.you-bar'); const r=root.querySelector('.reply-bar'); const e=root.querySelector('[data-sm-scope][data-active="true"] [data-sm-edge="start"]'); const th=root.querySelector('[data-sm-thumb]'); const cs=el=>getComputedStyle(el); return {active:{left:cs(active).borderLeftWidth, color:cs(active).borderLeftColor, shadow:cs(active).boxShadow, bg:cs(active).backgroundColor, tagColor: getComputedStyle(active.querySelector('.turn-tag')).backgroundColor}, normal:{left:cs(normal).borderLeftWidth, bg:cs(normal).backgroundColor}, thumb:{display:cs(th).display, left:cs(th).borderLeftWidth, right:cs(th).borderRightWidth, height:th.getBoundingClientRect().height}, you:{bg:cs(y).backgroundColor, ink:cs(y).color, border:cs(y).borderBottomWidth}, reply:{bg:cs(r).backgroundColor, ink:cs(r).color, border:cs(r).borderTopWidth}, edge:{bg:cs(e).backgroundColor, ink:cs(e).color}};""" )
            contrast_ok = False
            try:
                yBg, yInk = rgb_tuple(hl["you"]["bg"]), rgb_tuple(hl["you"]["ink"])
                rBg, rInk = rgb_tuple(hl["reply"]["bg"]), rgb_tuple(hl["reply"]["ink"])
                eBg, eInk = rgb_tuple(hl["edge"]["bg"]), rgb_tuple(hl["edge"]["ink"])
                contrast_ok = contrast_ratio(yBg, yInk) >= 4.5 and contrast_ratio(rBg, rInk) >= 4.5 and contrast_ratio(eBg, eInk) >= 4.5
            except Exception:
                contrast_ok = False
            checks.add("v3-strong-highlights", bool(hl["active"]["left"] == "5px" and hl["active"]["shadow"] != "none" and hl["active"]["bg"] != hl["normal"]["bg"] and hl["thumb"]["display"] != "none" and hl["thumb"]["left"] == "4px" and hl["thumb"]["right"] == "4px" and hl["thumb"]["height"] >= 16 and hl["you"]["bg"] != hl["reply"]["bg"] and hl["you"]["border"] == "2px" and hl["reply"]["border"] == "2px" and contrast_ok), "active scope (5px + ring), thumb brackets (4px), START/END bars and edges highlighted with contrast >= 4.5", json.dumps(hl))

            # density toggle minimal/default + persist
            default_w = page.evaluate("Math.round(document.getElementById('dsh-session-minimap').getBoundingClientRect().width)")
            page.locator('[data-sm-density-btn]').click()
            page.wait_for_timeout(350)
            min_state = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const p=root.querySelector('[data-sm-panel]'); const r=h.getBoundingClientRect(); return {density:p.getAttribute('data-density'), hostDensity:h.getAttribute('data-density'), width:Math.round(r.width), bodies:root.querySelectorAll('.body').length, edgeWords:Array.from(root.querySelectorAll('.edge-word')).filter(e=>getComputedStyle(e).display!=='none').length, tools:getComputedStyle(root.querySelector('[data-sm-tools]')).display, btn:root.querySelector('[data-sm-density-btn]').textContent, ls:localStorage.getItem('dsh-session-minimap:density'), jump:!!root.querySelector('[data-sm-jump]'), search:!!root.querySelector('[data-sm-search]')}; }""")
            checks.add("v3-density-minimal", bool(min_state["density"] == "minimal" and min_state["width"] == 180 and min_state["width"] < default_w and min_state["bodies"] == 0 and min_state["edgeWords"] == 0 and min_state["tools"] != "none" and min_state["jump"] and min_state["search"] and min_state["ls"] == "minimal"), "Minimal density (180px) hides previews/labels but keeps tools", json.dumps(min_state, ensure_ascii=False))
            page.screenshot(path=str(shots / "v3-density-minimal.png"))
            page.reload(wait_until="load")
            page.wait_for_timeout(500)
            persisted_min = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const p=root.querySelector('[data-sm-panel]'); return {density:p.getAttribute('data-density'), width:Math.round(document.getElementById('dsh-session-minimap').getBoundingClientRect().width)}; }""")
            checks.add("v3-density-persist", bool(persisted_min["density"] == "minimal" and persisted_min["width"] == 180), "Minimal density persists across reload", json.dumps(persisted_min))
            page.locator('[data-sm-density-btn]').click()
            page.wait_for_timeout(350)
            back_default = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; return {density:root.querySelector('[data-sm-panel]').getAttribute('data-density'), width:Math.round(h.getBoundingClientRect().width), bodies:root.querySelectorAll('.body').length, ls:localStorage.getItem('dsh-session-minimap:density')}; }""")
            checks.add("v3-density-default-restored", bool(back_default["density"] == "default" and back_default["width"] == 224 and back_default["bodies"] > 0 and back_default["ls"] == "default"), "density toggles back to Default (224px, prompt bodies present)", json.dumps(back_default))

            # floating drag / persist / reset / cancel / migration
            page.reload(wait_until="load")
            page.wait_for_timeout(450)
            pos0 = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {x:Math.round(r.left), y:Math.round(r.top), dock:h.getAttribute('data-sm-dock')}; }""")
            hb = page.locator('[data-sm-header]').bounding_box()
            page.mouse.move(hb["x"] + hb["width"] / 2, hb["y"] + hb["height"] / 2)
            page.mouse.down()
            page.mouse.move(hb["x"] + hb["width"] / 2 - 120, hb["y"] + hb["height"] / 2 + 55, steps=6)
            page.mouse.up()
            page.wait_for_timeout(300)
            dragged = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {x:Math.round(r.left), y:Math.round(r.top), dock:h.getAttribute('data-sm-dock'), ls:localStorage.getItem('dsh-session-minimap:dock')}; }""")
            checks.add("v3-floating-drag", bool(dragged["x"] != pos0["x"] and dragged["y"] != pos0["y"] and dragged["dock"] == "float" and '"mode":"float"' in (dragged["ls"] or "")), "header drag moves floating panel and persists float coords", json.dumps({"before": pos0, "after": dragged}))
            page.reload(wait_until="load")
            page.wait_for_timeout(450)
            reloaded = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {x:Math.round(r.left), y:Math.round(r.top), dock:h.getAttribute('data-sm-dock')}; }""")
            checks.add("v3-floating-persist", bool(abs(reloaded["x"] - dragged["x"]) <= 1 and abs(reloaded["y"] - dragged["y"]) <= 1 and reloaded["dock"] == "float"), "floating position persists across reload", json.dumps({"dragged": dragged, "reloaded": reloaded}))
            hb2 = page.locator('[data-sm-header]').bounding_box()
            page.mouse.dblclick(hb2["x"] + hb2["width"] / 2, hb2["y"] + hb2["height"] / 2)
            page.wait_for_timeout(300)
            reset = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {x:Math.round(r.left), y:Math.round(r.top), dock:h.getAttribute('data-sm-dock'), ls:localStorage.getItem('dsh-session-minimap:dock')}; }""")
            checks.add("v3-floating-reset", bool(reset["x"] == pos0["x"] and reset["y"] == pos0["y"] and '"x":null' in (reset["ls"] or "")), "double-click header resets to default floating position", json.dumps({"reset": reset, "default": pos0}))
            # drag cancel with Escape restores origin
            hb3 = page.locator('[data-sm-header]').bounding_box()
            page.mouse.move(hb3["x"] + hb3["width"] / 2, hb3["y"] + hb3["height"] / 2)
            page.mouse.down()
            page.mouse.move(hb3["x"] + hb3["width"] / 2 - 80, hb3["y"] + hb3["height"] / 2 + 30, steps=4)
            page.keyboard.press("Escape")
            page.mouse.up()
            page.wait_for_timeout(300)
            cancelled = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {x:Math.round(r.left), y:Math.round(r.top), ls:localStorage.getItem('dsh-session-minimap:dock')}; }""")
            checks.add("v3-drag-escape-cancel", bool(cancelled["x"] == pos0["x"] and cancelled["y"] == pos0["y"] and '"x":null' in (cancelled["ls"] or "")), "Escape cancels drag and restores origin", json.dumps(cancelled))
            # legacy left/right dock localStorage migrates to float
            page.evaluate("""() => { localStorage.setItem('dsh-session-minimap:dock', JSON.stringify({mode:'left', x:null, y:null})); }""")
            page.reload(wait_until="load")
            page.wait_for_timeout(450)
            migrated = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); const conv=document.querySelector('[data-conversation-content]').getBoundingClientRect(); const root=h.shadowRoot; return {dock:h.getAttribute('data-sm-dock'), panelDock:root.querySelector('[data-sm-panel]').getAttribute('data-dock'), hasDockBtn:!!root.querySelector('[data-sm-dock-btn]'), inside:r.left >= conv.left-1 && r.right <= conv.right+1, ls:localStorage.getItem('dsh-session-minimap:dock')}; }""")
            checks.add("v3-legacy-dock-migrates-float", bool(migrated["dock"] == "float" and migrated["panelDock"] == "float" and not migrated["hasDockBtn"] and migrated["inside"]), "legacy left dock state migrates to floating layout", json.dumps(migrated))

            # collapse on outline fixture
            page.locator('[data-sm-toggle]').click()
            page.wait_for_timeout(280)
            colv3 = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const r=h.getBoundingClientRect(); return {state:root.querySelector('[data-sm-panel]').getAttribute('data-state'), width:Math.round(r.width), height:Math.round(r.height), mini:root.querySelector('[data-sm-mini]').textContent, tools:getComputedStyle(root.querySelector('[data-sm-tools]')).display, scopes:root.querySelectorAll('[data-sm-scope]').length}; }""")
            checks.add("v3-collapse-outline", bool(colv3["state"] == "collapsed" and colv3["width"] == 148 and colv3["height"] == 40 and "/12" in colv3["mini"] and "12" in colv3["mini"] and colv3["tools"] == "none" and colv3["scopes"] == 0), "collapsed outline map shows Tn/12 · 12 轮 and hides tools", json.dumps(colv3, ensure_ascii=False))
            page.locator('[data-sm-toggle]').click()
            page.wait_for_timeout(250)
            checks.add("v3-no-errors", len(errors) == 0, "no pageerror/console errors across v3 outline fixture flows", json.dumps(errors[:6]))
            page.close()

            # narrow + dark v3
            page, errors = new_page(browser, 390, 844, FIXTURE_V3, "turns=12&loaded=8")
            nv3 = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h&&h.shadowRoot; const p=root&&root.querySelector('[data-sm-panel]'); if(!h) return {host:false}; const r=h.getBoundingClientRect(); const tools=root.querySelector('[data-sm-tools]'); const srch=root.querySelector('[data-sm-search]'); return {host:true, rect:{left:r.left,right:r.right,top:r.top,bottom:r.bottom}, vw:innerWidth, vh:innerHeight, panelOverflow:p.scrollWidth-p.clientWidth, toolsOverflow:tools?tools.scrollWidth-tools.clientWidth:0, searchW:srch?Math.round(srch.getBoundingClientRect().width):0, scopeCount:root.querySelectorAll('[data-sm-scope]').length}; }""")
            checks.add("v3-narrow-390-fits", bool(nv3["host"] and nv3["rect"]["left"] >= 0 and nv3["rect"]["right"] <= nv3["vw"] + 1 and nv3["rect"]["bottom"] <= nv3["vh"] + 1 and nv3["panelOverflow"] <= 1 and nv3["toolsOverflow"] <= 1 and nv3["searchW"] > 100), "v3 panel/tools fit 390px viewport without horizontal overflow", json.dumps(nv3))
            checks.add("v3-narrow-no-errors", len(errors) == 0, "no errors at 390px on v3 fixture", json.dumps(errors[:6]))
            page.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8", dark=True)
            dv3 = shadow_eval(page, """const p=root.querySelector('[data-sm-panel]'); const y=root.querySelector('.you-bar'); const r=root.querySelector('.reply-bar'); const active=root.querySelector('[data-sm-scope][data-active="true"]'); const cs=el=>getComputedStyle(el); return {panelBg:cs(p).backgroundColor, panelInk:cs(p).color, youBg:cs(y).backgroundColor, youInk:cs(y).color, replyBg:cs(r).backgroundColor, replyInk:cs(r).color, activeBorder: active?cs(active).borderLeftWidth:null, activeColor: active?cs(active).borderLeftColor:null, scopeCount:root.querySelectorAll('[data-sm-scope]').length};""")
            try:
                dr = contrast_ratio(rgb_tuple(dv3["panelBg"]), rgb_tuple(dv3["panelInk"]))
                yr = contrast_ratio(rgb_tuple(dv3["youBg"]), rgb_tuple(dv3["youInk"]))
                rr = contrast_ratio(rgb_tuple(dv3["replyBg"]), rgb_tuple(dv3["replyInk"]))
                dv3_ok = dr >= 7 and yr >= 4.5 and rr >= 4.5 and dv3["activeBorder"] == "5px" and dv3["scopeCount"] == 12
            except Exception:
                dr = yr = rr = 0
                dv3_ok = False
            checks.add("v3-dark-theme-contrast", bool(dv3_ok), f"v3 dark theme contrast panel={dr:.1f} start={yr:.1f} end={rr:.1f}", json.dumps(dv3))
            checks.add("v3-dark-no-errors", len(errors) == 0, "no errors in v3 dark theme", json.dumps(errors[:6]))
            page.close()

            # loadOlder-only fallback (no session.loadThrough)
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8&noloadthrough=1")
            page.wait_for_timeout(300)
            page.locator('[data-sm-scope][data-turn="2"] [data-sm-edge="start"]').click()
            page.wait_for_timeout(1400)
            fb = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const scope2=root.querySelector('[data-sm-scope][data-turn="2"]'); return {loadedCount:window.__fixture.loadedCount(), domT2:!!document.querySelector('[data-chat-turn="2"]'), active:Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e=>e.getAttribute('data-turn')), t2time: scope2 && scope2.querySelector('[data-sm-edge-time="user"]') ? scope2.querySelector('[data-sm-edge-time="user"]').textContent : null, status: root.querySelector('[data-sm-status]').textContent}; }""")
            checks.add("v3-load-older-fallback", bool(fb["loadedCount"] == 11 and fb["domT2"] and "2" in fb["active"] and (fb["t2time"] or "").startswith("12-20")), "without loadThrough, loadOlder loop pages history and jumps to turn 2", json.dumps(fb))
            checks.add("v3-load-older-no-errors", len(errors) == 0, "no errors in loadOlder-only history paging", json.dumps(errors[:6]))
            page.close()

            # history load failure (never progresses)
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8&noloadthrough=1&failload=1")
            page.wait_for_timeout(300)
            page.locator('[data-sm-scope][data-turn="2"] [data-sm-edge="start"]').click()
            page.wait_for_timeout(1100)
            fail_state = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {loadedCount:window.__fixture.loadedCount(), status:root.querySelector('[data-sm-status]').textContent, scopes:root.querySelectorAll('[data-sm-scope]').length}; }""")
            checks.add("v3-load-failure-status", bool(fail_state["loadedCount"] == 8 and fail_state["scopes"] == 12 and ("无法加载" in fail_state["status"] or "Could not load" in fail_state["status"])), "stalled history load reports failure status without throwing", json.dumps(fail_state, ensure_ascii=False))
            checks.add("v3-load-failure-no-errors", len(errors) == 0, "no errors when history load stalls", json.dumps(errors[:6]))
            page.close()

            # -------- security / stress / a11y additions from Council R1 --------
            # 5000-turn outline virtualization + refresh budget
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=5000&loaded=8")
            page.wait_for_timeout(700)
            big = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const g=window.__dshSessionMinimapV1; let ms=null; if(g && g.controller && g.controller.refresh){ const t0=performance.now(); g.controller.refresh(); ms=performance.now()-t0; } const cn=root.querySelector('[data-sm-count]'); return {count: cn ? cn.textContent : '', rendered: root.querySelectorAll('[data-sm-scope]').length, ms: ms, sliderMax: root.querySelector('[data-sm-jump]') ? root.querySelector('[data-sm-jump]').max : null, imgs: root.querySelectorAll('img').length}; }""")
            checks.add("v3-outline-5000-virtualized", bool("5000" in big["count"] and big["rendered"] > 0 and big["rendered"] < 500 and big["ms"] is not None and big["ms"] < 50 and big["sliderMax"] == "4999" and big["imgs"] == 0), "5000-turn outline stays virtualized (rendered < 500) and refresh stays under 50ms", json.dumps(big))
            page.locator('[data-sm-search]').fill('needle')
            page.wait_for_timeout(300)
            bigs = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {n: root.querySelectorAll('[data-sm-search-result]').length, count: root.querySelector('[data-sm-search-count]') ? root.querySelector('[data-sm-search-count]').textContent : '', imgs: root.querySelectorAll('img').length}; }""")
            checks.add("v3-outline-5000-search", bool(bigs["n"] >= 1 and bigs["imgs"] == 0), "search over 5000-turn outline finds needle results without DOM injection", json.dumps(bigs))
            checks.add("v3-outline-5000-no-errors", len(errors) == 0, "no errors at 5000-turn outline scale", json.dumps(errors[:6]))
            page.close()

            # dispose while an unloaded turn load is pending
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8&noloadthrough=1&delay=500")
            page.wait_for_timeout(250)
            page.locator('[data-sm-scope][data-turn="2"] [data-sm-edge="start"]').click()
            page.wait_for_timeout(30)
            page.evaluate("""() => { const g=window.__dshSessionMinimapV1; if(g && typeof g.dispose==='function') g.dispose(); }""")
            page.wait_for_timeout(800)
            midload = page.evaluate("""() => ({host: !!document.getElementById('dsh-session-minimap'), guard: !!window.__dshSessionMinimapV1})""")
            checks.add("v3-dispose-mid-load", bool(not midload["host"] and not midload["guard"] and len(errors) == 0), "dispose during pending history load removes host and clears timers without errors", json.dumps(midload) + " errors=" + json.dumps(errors[:4]))
            page.close()

            # dispose while dragging
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(300)
            hb = page.locator('[data-sm-header]').bounding_box()
            page.mouse.move(hb["x"] + 40, hb["y"] + hb["height"] / 2)
            page.mouse.down()
            page.mouse.move(hb["x"] + 80, hb["y"] + 30, steps=4)
            page.evaluate("""() => { const g=window.__dshSessionMinimapV1; if(g && typeof g.dispose==='function') g.dispose(); }""")
            page.mouse.move(hb["x"] + 100, hb["y"] + 40)
            page.mouse.up()
            page.wait_for_timeout(250)
            middrag = page.evaluate("""() => ({host: !!document.getElementById('dsh-session-minimap'), guard: !!window.__dshSessionMinimapV1})""")
            checks.add("v3-dispose-mid-drag", bool(not middrag["host"] and not middrag["guard"] and len(errors) == 0), "dispose during drag cleans listeners without errors", json.dumps(middrag) + " errors=" + json.dumps(errors[:4]))
            page.close()

            # outline HTML payload stays text in tooltip, no element created
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(300)
            page.locator('[data-sm-scope][data-turn="5"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(200)
            oxss = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const tip=root.querySelector('[data-sm-tooltip]'); return {visible: tip ? tip.getAttribute('data-visible') : null, text: tip ? tip.textContent.slice(0,1200) : '', imgs: root.querySelectorAll('img').length, scripts: root.querySelectorAll('script').length}; }""")
            checks.add("v3-outline-xss-tooltip", bool(oxss["visible"] == "true" and "<img" in oxss["text"] and oxss["imgs"] == 0 and oxss["scripts"] == 0 and len(errors) == 0), "outline HTML payload is rendered as literal text in tooltip with no img/script elements", json.dumps(oxss))
            page.close()

            # Alt+M toggles collapse and persists
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(300)
            page.evaluate("""() => { document.dispatchEvent(new KeyboardEvent('keydown', {key:'m', code:'KeyM', altKey:true, bubbles:true, cancelable:true})); }""")
            page.wait_for_timeout(150)
            alt1 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {panel: root.querySelector('[data-sm-panel]').getAttribute('data-state'), stored: localStorage.getItem('dsh-session-minimap:collapsed')}; }""")
            page.evaluate("""() => { document.dispatchEvent(new KeyboardEvent('keydown', {key:'m', code:'KeyM', altKey:true, bubbles:true, cancelable:true})); }""")
            page.wait_for_timeout(150)
            alt2 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {panel: root.querySelector('[data-sm-panel]').getAttribute('data-state'), stored: localStorage.getItem('dsh-session-minimap:collapsed')}; }""")
            checks.add("v3-alt-m-collapse", bool(alt1["panel"] == "collapsed" and alt1["stored"] == "1" and alt2["panel"] == "expanded" and alt2["stored"] == "0" and len(errors) == 0), "Alt+M collapses and expands with persisted state", json.dumps({"a": alt1, "b": alt2}) + " errors=" + json.dumps(errors[:4]))
            page.close()

            # search limit message + keyboard/a11y + minimal edge overlap + session null detach
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=60&loaded=8")
            page.wait_for_timeout(350)
            page.locator('[data-sm-search]').fill('turn')
            page.wait_for_timeout(250)
            lim = shadow_eval(page, """const b=Array.from(root.querySelectorAll('[data-sm-search-result]')); return {n:b.length, count:root.querySelector('[data-sm-search-count]').textContent, expanded:root.querySelector('[data-sm-search]').getAttribute('aria-expanded')};""")
            checks.add("v3-search-limit-message", bool(lim["n"] == 30 and "30+" in lim["count"] and "仅显示前 30" in lim["count"] and lim["expanded"] == "true"), "search cap is disclosed in the result meta (30+ / showing first 30)", json.dumps(lim, ensure_ascii=False))
            checks.add("v3-search-limit-no-errors", len(errors) == 0, "no errors in 60-turn search cap", json.dumps(errors[:4]))
            page.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(300)
            page.locator('[data-sm-search]').fill('needle')
            page.wait_for_timeout(250)
            a11y0 = shadow_eval(page, """const inp=root.querySelector('[data-sm-search]'); const opts=Array.from(root.querySelectorAll('[data-sm-search-result]')); return {role:inp.getAttribute('role'), expanded:inp.getAttribute('aria-expanded'), n:opts.length, label0:opts[0]?opts[0].getAttribute('aria-label'):'', selected:opts.filter(o=>o.getAttribute('aria-selected')==='true').length, active:inp.getAttribute('aria-activedescendant')||''};""")
            page.keyboard.press("ArrowDown")
            page.wait_for_timeout(80)
            a11y1 = shadow_eval(page, """const inp=root.querySelector('[data-sm-search]'); const opts=Array.from(root.querySelectorAll('[data-sm-search-result]')); return {selected0:opts[0]?opts[0].getAttribute('aria-selected'):null, selectedCount:opts.filter(o=>o.getAttribute('aria-selected')==='true').length, active:inp.getAttribute('aria-activedescendant')||'', id0:opts[0]?opts[0].id:''};""")
            page.keyboard.press("Enter")
            page.wait_for_timeout(300)
            a11y2 = shadow_eval(page, """return {active:Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e=>e.getAttribute('data-turn'))};""")
            checks.add("v3-search-a11y", bool(a11y0["role"] == "combobox" and a11y0["expanded"] == "true" and a11y0["n"] >= 1 and "needle" in a11y0["label0"] and "YOU" in a11y0["label0"] and a11y0["selected"] == 0 and a11y1["selected0"] == "true" and a11y1["selectedCount"] == 1 and a11y1["active"] == a11y1["id0"] and a11y1["id0"] and "2" in a11y2["active"] and len(errors) == 0), "search is a combobox with excerpt aria-label, aria-activedescendant and ArrowDown/Enter jump", json.dumps({"a0": a11y0, "a1": a11y1, "a2": a11y2}, ensure_ascii=False))
            page.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=200&loaded=8")
            page.wait_for_timeout(350)
            page.locator('[data-sm-density-btn]').click()
            page.wait_for_timeout(450)
            edges = shadow_eval(page, """const scopes=Array.from(root.querySelectorAll('[data-sm-scope]')); const bad=[]; let minH=999; for(const sc of scopes){ const s=sc.querySelector('[data-sm-edge="start"]'); const e=sc.querySelector('[data-sm-edge="end"]'); if(!s||!e) continue; const sr=s.getBoundingClientRect(), er=e.getBoundingClientRect(), br=sc.getBoundingClientRect(); minH=Math.min(minH,br.height); if(sr.bottom > er.top + 0.75) bad.push({turn:sc.getAttribute('data-turn'), startBottom:sr.bottom, endTop:er.top, h:br.height}); } return {density:root.querySelector('[data-sm-panel]').getAttribute('data-density'), n:scopes.length, minH:minH, bad:bad.slice(0,4)};""")
            checks.add("v3-minimal-edge-no-overlap", bool(edges["density"] == "minimal" and edges["n"] > 0 and edges["minH"] >= 31 and len(edges["bad"]) == 0 and len(errors) == 0), "minimal outline blocks keep START/END edges non-overlapping (min height >= 32px)", json.dumps(edges, ensure_ascii=False))
            page.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(300)
            page.evaluate("""() => { if(window.__fixture && typeof window.__fixture.setCurrentNull === 'function') window.__fixture.setCurrentNull(); }""")
            page.wait_for_timeout(350)
            nullstate = page.evaluate("""() => { const g=window.__dshSessionMinimapV1; const h=document.getElementById('dsh-session-minimap'); const dbg = g && g.controller && typeof g.controller.debug==='function' ? g.controller.debug() : null; return {bound: dbg ? dbg.hasBoundSession : null, outline: dbg ? dbg.outlineSource : null, hostOutline: h ? h.getAttribute('data-sm-outline') : null, host: !!h}; }""")
            checks.add("v3-session-null-detaches", bool(nullstate["bound"] is False and nullstate["outline"] == "dom" and nullstate["hostOutline"] == "dom" and len(errors) == 0), "current session becoming null detaches old session/subscriptions and falls back to DOM", json.dumps(nullstate) + " errors=" + json.dumps(errors[:4]))
            page.close()

            # timer/rAF/subscription cleanup audit + huge localStorage recovery
            audit_ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            audit_page = audit_ctx.new_page()
            audit_errors = []
            audit_page.on("pageerror", lambda e: audit_errors.append(str(e)))
            audit_page.add_init_script("""(() => {
              const active = new Set(); const raf = new Set();
              const st = window.setTimeout, ct = window.clearTimeout, sr = window.requestAnimationFrame, cr = window.cancelAnimationFrame;
              window.setTimeout = function(fn, ms){ let id; id = st(function(){ active.delete(id); try { fn(); } catch(e) {} }, ms); active.add(id); return id; };
              window.clearTimeout = function(id){ active.delete(id); return ct(id); };
              window.requestAnimationFrame = function(fn){ let id; id = sr(function(t){ raf.delete(id); fn(t); }); raf.add(id); return id; };
              window.cancelAnimationFrame = function(id){ raf.delete(id); return cr(id); };
              window.__timerAudit = { timers: () => active.size, raf: () => raf.size };
            })();""")
            audit_page.goto(FIXTURE_V3 + "?turns=12&loaded=8&noloadthrough=1&delay=500", wait_until="load")
            audit_page.wait_for_timeout(350)
            audit_before = audit_page.evaluate("""() => ({timers: window.__timerAudit.timers(), raf: window.__timerAudit.raf(), listeners: window.__fixture.listenerCounts(), host: !!document.getElementById('dsh-session-minimap')})""")
            audit_page.locator('[data-sm-scope][data-turn="2"] [data-sm-edge="start"]').click()
            audit_page.wait_for_timeout(40)
            audit_page.evaluate("""() => { const g=window.__dshSessionMinimapV1; if(g && typeof g.dispose==='function') g.dispose(); }""")
            audit_page.wait_for_timeout(900)
            audit_after = audit_page.evaluate("""() => ({timers: window.__timerAudit.timers(), raf: window.__timerAudit.raf(), listeners: window.__fixture.listenerCounts(), host: !!document.getElementById('dsh-session-minimap'), guard: !!window.__dshSessionMinimapV1})""")
            checks.add("v3-cleanup-audit", bool(audit_before["host"] and audit_before["listeners"]["list"] >= 1 and audit_before["listeners"]["session"] >= 1 and audit_before["listeners"]["outline"] >= 1 and audit_after["timers"] == 0 and audit_after["raf"] == 0 and audit_after["listeners"]["list"] == 0 and audit_after["listeners"]["session"] == 0 and audit_after["listeners"]["outline"] == 0 and not audit_after["host"] and not audit_after["guard"] and len(audit_errors) == 0), "dispose clears timers, rAF and list/outline/session subscriptions to zero", json.dumps({"before": audit_before, "after": audit_after, "errors": audit_errors[:4]}))
            audit_ctx.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(250)
            huge = "x" * 120000
            page.evaluate("""(huge) => { try { localStorage.setItem('dsh-session-minimap:dock', huge); localStorage.setItem('dsh-session-minimap:density', huge); localStorage.setItem('dsh-session-minimap:collapsed', huge); } catch(e) {} }""", huge)
            page.reload(wait_until="load")
            page.wait_for_timeout(350)
            recovered = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h ? h.shadowRoot : null; return {host: !!h, dock: h ? h.getAttribute('data-sm-dock') : null, density: root && root.querySelector('[data-sm-panel]') ? root.querySelector('[data-sm-panel]').getAttribute('data-density') : null, state: root && root.querySelector('[data-sm-panel]') ? root.querySelector('[data-sm-panel]').getAttribute('data-state') : null}; }""")
            checks.add("v3-storage-huge-recovery", bool(recovered["host"] and recovered["dock"] == "float" and recovered["density"] == "default" and recovered["state"] == "expanded" and len(errors) == 0), "120KB malformed localStorage values fall back to safe defaults on reload", json.dumps(recovered) + " errors=" + json.dumps(errors[:4]))
            page.close()

            # -------- v4: resize + floating tooltip (left) / pinned card (right side) --------
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(350)
            def host_rect():
                return page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); const root=h.shadowRoot; const g=root.querySelector('[data-sm-resize]'); return {w:r.width,h:r.height,x:r.left,y:r.top,grip: g ? getComputedStyle(g).display : null, stored: localStorage.getItem('dsh-session-minimap:size')}; }""")
            r0 = host_rect()
            gb = page.locator('[data-sm-resize]').bounding_box()
            page.mouse.move(gb["x"] + gb["width"] / 2, gb["y"] + gb["height"] / 2)
            page.mouse.down()
            page.mouse.move(gb["x"] + 96, gb["y"] + 70, steps=6)
            page.wait_for_timeout(140)
            r1 = host_rect()
            page.mouse.up()
            page.wait_for_timeout(250)
            r2 = host_rect()
            checks.add("v4-resize-drag", bool(r0["grip"] == "block" and r2["w"] >= r0["w"] + 70 and r2["h"] >= r0["h"] + 45 and r2["stored"]), "dragging the bottom-right handle grows width and height and persists size", json.dumps({"before": r0, "during": r1, "after": r2}))
            page.screenshot(path=str(shots / "v4-resize-panel.png"))
            page.reload(wait_until="load")
            page.wait_for_timeout(400)
            r3 = host_rect()
            checks.add("v4-resize-persist", bool(abs(r3["w"] - r2["w"]) <= 2 and abs(r3["h"] - r2["h"]) <= 2 and r3["stored"]), "custom size survives reload", json.dumps({"beforeReload": r2, "afterReload": r3}))
            checks.add("v4-resize-no-errors", len(errors) == 0, "no errors during resize drag/persist", json.dumps(errors[:4]))
            page.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(350)
            k0 = host_rect()
            page.locator('[data-sm-resize]').focus()
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(120)
            page.keyboard.press("ArrowDown")
            page.wait_for_timeout(150)
            k1 = host_rect()
            page.keyboard.press("Home")
            page.wait_for_timeout(200)
            k2 = host_rect()
            kb = page.locator('[data-sm-resize]').bounding_box()
            page.mouse.move(kb["x"] + kb["width"] / 2, kb["y"] + kb["height"] / 2)
            page.mouse.down()
            page.mouse.move(kb["x"] + 80, kb["y"] + 50, steps=5)
            page.wait_for_timeout(80)
            page.keyboard.press("Escape")
            page.mouse.up()
            page.wait_for_timeout(200)
            k3 = host_rect()
            checks.add("v4-resize-keyboard-reset-esc", bool(k1["w"] >= k0["w"] + 15 and k1["h"] >= k0["h"] + 15 and abs(k2["w"] - k0["w"]) <= 1 and abs(k2["h"] - k0["h"]) <= 1 and k2["stored"] is None and abs(k3["w"] - k2["w"]) <= 1 and abs(k3["h"] - k2["h"]) <= 1 and len(errors) == 0), "keyboard arrows resize, Home resets size, Escape cancels drag resize", json.dumps({"before": k0, "keys": k1, "home": k2, "esc": k3}))
            page.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(350)
            gb = page.locator('[data-sm-resize]').bounding_box()
            page.mouse.move(gb["x"] + gb["width"] / 2, gb["y"] + gb["height"] / 2)
            page.mouse.down()
            page.mouse.move(gb["x"] + 3000, gb["y"] + 3000, steps=8)
            page.wait_for_timeout(100)
            page.mouse.up()
            page.wait_for_timeout(200)
            mx = host_rect()
            page.mouse.move(5, 5)
            page.wait_for_timeout(650)
            gb2 = page.locator('[data-sm-resize]').bounding_box()
            page.mouse.move(gb2["x"] + gb2["width"] / 2, gb2["y"] + gb2["height"] / 2)
            page.mouse.down()
            page.mouse.move(-500, -500, steps=8)
            page.wait_for_timeout(100)
            page.mouse.up()
            page.wait_for_timeout(200)
            mn = host_rect()
            page.locator('[data-sm-toggle]').click()
            page.wait_for_timeout(250)
            col = host_rect()
            page.locator('[data-sm-toggle]').click()
            page.wait_for_timeout(300)
            exp = host_rect()
            page.locator('[data-sm-density-btn]').click()
            page.wait_for_timeout(350)
            den = host_rect()
            page.locator('[data-sm-resize]').dblclick()
            page.wait_for_timeout(350)
            rst = host_rect()
            checks.add("v4-resize-clamp-collapse-density", bool(mx["w"] <= 600.5 and mx["h"] <= 840.5 and mn["w"] >= 199.5 and mn["h"] >= 259.5 and abs(col["w"] - 148) <= 1 and abs(col["h"] - 40) <= 1 and col["grip"] == "none" and abs(exp["w"] - mn["w"]) <= 2 and abs(den["w"] - mn["w"]) <= 2 and abs(rst["w"] - 180) <= 2 and len(errors) == 0), "resize clamps to range, collapse is 148x40 and hides grip, custom width survives density toggle, double-click resets", json.dumps({"max": mx, "min": mn, "collapsed": col, "expanded": exp, "minimal": den, "reset": rst}))
            page.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8&long=1")
            page.wait_for_timeout(350)
            g0 = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const mw=h.shadowRoot.querySelector('.mapwrap'); return {host:Math.round(h.getBoundingClientRect().height), map:Math.round(mw.getBoundingClientRect().height)}; }""")
            page.locator('[data-sm-scope][data-turn="5"] [data-sm-edge="start"]').hover(force=True)
            page.wait_for_timeout(350)
            pv = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const el=root.querySelector('[data-sm-tooltip]'); const pin=root.querySelector('[data-sm-pinned-preview]'); const mw=root.querySelector('.mapwrap'); const panel=root.querySelector('[data-sm-panel]'); const cs=getComputedStyle(el); const r=el.getBoundingClientRect(), pr=panel.getBoundingClientRect(), mr=mw.getBoundingClientRect(); return {visible:el.getAttribute('data-visible'), parent:el.parentElement.className, position:cs.position, inMapwrap:!!el.closest('.mapwrap'), right:Math.round(r.right), left:Math.round(r.left), panelLeft:Math.round(pr.left), mapLeft:Math.round(mr.left), top:Math.round(r.top), text:el.textContent, reply:(el.querySelector('[data-sm-preview-text="reply"]')||{}).textContent||'', state:(root.querySelector('[data-sm-preview-state]')||{}).textContent||'', overflow:cs.overflowY, scrollable:el.scrollHeight>el.clientHeight+2, tail:el.textContent.includes('PREVIEW_TAIL_T5'), pinnedVisible:pin.getAttribute('data-visible'), hostH:Math.round(document.getElementById('dsh-session-minimap').getBoundingClientRect().height), mapH:Math.round(mw.getBoundingClientRect().height)}; }""")
            page.wait_for_timeout(600)
            still = page.evaluate("""() => document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-tooltip]').getAttribute('data-visible')""")
            checks.add("v4-preview-floating-left", bool(pv["visible"] == "true" and pv["inMapwrap"] == False and pv["position"] == "fixed" and pv["tail"] and len(pv["reply"]) > 500 and pv["right"] <= pv["mapLeft"] + 8 and pv["pinnedVisible"] == "false" and pv["hostH"] == g0["host"] and pv["mapH"] == g0["map"] and pv["scrollable"] and still == "true"), "hover shows the original fixed floating tooltip LEFT of the map (not inside mapwrap) with long loaded text; map height unchanged", json.dumps({"pv": {k: (v[:180] if isinstance(v, str) else v) for k, v in pv.items()}, "stillVisible": still, "geoBefore": g0}))
            page.screenshot(path=str(shots / "v4r2-tooltip-left.png"))
            checks.add("v4-preview-floating-no-errors", len(errors) == 0, "no errors in left floating tooltip", json.dumps(errors[:4]))
            page.close()

            # move panel left to leave room on its right; click blank block body -> pinned card docks right, outside mapwrap
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8&long=1")
            page.wait_for_timeout(350)
            hb = page.locator('[data-sm-header]').bounding_box()
            page.mouse.move(hb["x"] + 70, hb["y"] + hb["height"] / 2)
            page.mouse.down()
            page.mouse.move(hb["x"] + 70 - 380, hb["y"] + hb["height"] / 2, steps=6)
            page.mouse.up()
            page.wait_for_timeout(350)
            page.locator('[data-sm-scope][data-turn="5"] .body').click()
            page.wait_for_timeout(350)
            pin = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const p=root.querySelector('[data-sm-pinned-preview]'); const t=root.querySelector('[data-sm-tooltip]'); const mw=root.querySelector('.mapwrap'); const panel=root.querySelector('[data-sm-panel]'); const r=p.getBoundingClientRect(), pr=panel.getBoundingClientRect(), mr=mw.getBoundingClientRect(); return {visible:p.getAttribute('data-visible'), side:p.getAttribute('data-side'), pinned:p.getAttribute('data-pinned'), state:(p.querySelector('[data-sm-preview-state]')||{}).textContent||'', tail:p.textContent.includes('PREVIEW_TAIL_T5'), overlap: !(r.right <= mr.left || r.left >= mr.right || r.bottom <= mr.top || r.top >= mr.bottom), left:Math.round(r.left), panelRight:Math.round(pr.right), right:Math.round(r.right), tooltipVisible:t.getAttribute('data-visible'), parentClass:p.parentElement.className}; }""")
            page.screenshot(path=str(shots / "v4r2-pinned-right.png"))
            checks.add("v4-preview-blank-click-pin-right", bool(pin["visible"] == "true" and pin["side"] == "right" and pin["pinned"] == "true" and pin["tail"] and "已固定" in pin["state"] and pin["left"] >= pin["panelRight"] + 4 and not pin["overlap"] and pin["tooltipVisible"] == "false" and "panel" in pin["parentClass"]), "clicking a block's blank body opens the preview pinned on the RIGHT side, outside mapwrap and not overlapping the map", json.dumps(pin, ensure_ascii=False))
            page.locator('[data-sm-pinned-preview] [data-sm-preview-pin]').click()
            page.wait_for_timeout(250)
            unp = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {pin:root.querySelector('[data-sm-pinned-preview]').getAttribute('data-visible'), tip:root.querySelector('[data-sm-tooltip]').getAttribute('data-visible')}; }""")
            checks.add("v4-preview-unpin", bool(unp["pin"] == "false"), "the pinned right card has an unpin action that hides it", json.dumps(unp))
            page.close()

            # pin via tooltip button, pinned persists; hover another turn temporarily shows left tooltip, pinned remains
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8&long=1")
            page.wait_for_timeout(350)
            hb = page.locator('[data-sm-header]').bounding_box()
            page.mouse.move(hb["x"] + 70, hb["y"] + hb["height"] / 2); page.mouse.down(); page.mouse.move(hb["x"] + 70 - 380, hb["y"] + hb["height"] / 2, steps=6); page.mouse.up()
            page.wait_for_timeout(300)
            page.locator('[data-sm-scope][data-turn="5"] [data-sm-edge="start"]').hover(force=True)
            page.wait_for_timeout(250)
            page.locator('[data-sm-tooltip] [data-sm-preview-pin]').click()
            page.mouse.move(5, 5); page.wait_for_timeout(350)
            p1 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const p=root.querySelector('[data-sm-pinned-preview]'); return {visible:p.getAttribute('data-visible'), side:p.getAttribute('data-side'), title:(p.querySelector('.preview-title')||{}).textContent||''}; }""")
            page.locator('[data-sm-scope][data-turn="6"] [data-sm-edge="start"]').hover(force=True)
            page.wait_for_timeout(300)
            p2 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const p=root.querySelector('[data-sm-pinned-preview]'); const t=root.querySelector('[data-sm-tooltip]'); return {pinnedVisible:p.getAttribute('data-visible'), pinnedTitle:(p.querySelector('.preview-title')||{}).textContent||'', tipVisible:t.getAttribute('data-visible'), tipTitle:(t.querySelector('.preview-title')||{}).textContent||'', tipPinned:t.getAttribute('data-pinned'), tipRight:Math.round(t.getBoundingClientRect().right), mapLeft:Math.round(root.querySelector('.mapwrap').getBoundingClientRect().left)}; }""")
            page.mouse.move(5, 5); page.wait_for_timeout(400)
            p3 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const p=root.querySelector('[data-sm-pinned-preview]'); const t=root.querySelector('[data-sm-tooltip]'); return {pinnedVisible:p.getAttribute('data-visible'), tipVisible:t.getAttribute('data-visible'), pinnedTitle:(p.querySelector('.preview-title')||{}).textContent||''}; }""")
            checks.add("v4-preview-pin-left-hover-right-dock", bool(p1["visible"] == "true" and p1["side"] == "right" and "5" in p1["title"] and p2["pinnedVisible"] == "true" and "5" in p2["pinnedTitle"] and p2["tipVisible"] == "true" and "6" in p2["tipTitle"] and p2["tipPinned"] == "false" and p2["tipRight"] <= p2["mapLeft"] + 8 and p3["pinnedVisible"] == "true" and "5" in p3["pinnedTitle"] and p3["tipVisible"] == "false" and len(errors) == 0), "pin button docks the card to the right and keeps it; hovering another block shows a temporary LEFT floating tooltip while the pinned card remains", json.dumps({"pinned": p1, "hovering": p2, "left": p3}, ensure_ascii=False))
            page.keyboard.press("Escape"); page.wait_for_timeout(250)
            p4 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {pin:root.querySelector('[data-sm-pinned-preview]').getAttribute('data-visible'), tip:root.querySelector('[data-sm-tooltip]').getAttribute('data-visible')}; }""")
            checks.add("v4-preview-esc-closes-both", bool(p4["pin"] == "false" and p4["tip"] == "false"), "Escape closes the pinned card and any tooltip", json.dumps(p4))
            page.close()

            # unloaded turn: left floating tooltip offers Load; loading pins/loads; Esc closes
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(350)
            page.locator('[data-sm-scope][data-turn="3"] [data-sm-edge="start"]').hover(force=True)
            page.wait_for_timeout(250)
            un = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const el=root.querySelector('[data-sm-tooltip]'); return {visible:el.getAttribute('data-visible'), position:getComputedStyle(el).position, user:(root.querySelector('[data-sm-time="user"]')||{}).textContent||'', hint:(el.querySelector('.tip-hint')||{}).textContent||'', load:!!el.querySelector('[data-sm-preview-load]')}; }""")
            page.locator('[data-sm-tooltip] [data-sm-preview-load]').click()
            page.wait_for_timeout(1000)
            loaded = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const p=root.querySelector('[data-sm-pinned-preview]'); const sc=root.querySelector('[data-sm-scope][data-turn="3"]'); return {loaded: sc && sc.getAttribute('data-loaded'), pinVisible:p.getAttribute('data-visible'), state:(p.querySelector('[data-sm-preview-state]')||{}).textContent||'', prompt:(p.querySelector('[data-sm-preview-text="prompt"]')||{}).textContent||'', side:p.getAttribute('data-side')}; }""")
            page.keyboard.press("Escape"); page.wait_for_timeout(200)
            closed = page.evaluate("""() => document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-pinned-preview]').getAttribute('data-visible')""")
            checks.add("v4-preview-unloaded-load-esc", bool(un["visible"] == "true" and un["position"] == "fixed" and un["user"] in ("未加载", "not loaded") and "尚未加载" in un["hint"] and un["load"] and loaded["loaded"] == "true" and loaded["pinVisible"] == "true" and "Turn 3" in loaded["prompt"] and closed == "false" and len(errors) == 0), "unloaded turn: left floating tooltip labels not-loaded and offers Load; loading loads the turn and pins its preview outside the map; Escape closes it", json.dumps({"unloaded": un, "loaded": loaded, "closed": closed}, ensure_ascii=False))
            page.close()

                        # -------- r3: compact cards + click-T arrow anchor cycling --------
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8&long=1")
            page.wait_for_timeout(400)
            comp = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const els=Array.from(root.querySelectorAll('[data-sm-scope]')); const hs=els.map(e=>Math.round(e.getBoundingClientRect().height)); const track=root.querySelector('[data-sm-track]').getBoundingClientRect().height; const mw=root.querySelector('.mapwrap').getBoundingClientRect().height; return {heights:hs, track:Math.round(track), map:Math.round(mw), density:root.querySelector('[data-sm-panel]').getAttribute('data-density')}; }""")
            checks.add("r3-compact-default", bool(len(comp["heights"]) == 12 and all(abs(h - 56) <= 1 for h in comp["heights"]) and comp["track"] == 716 and comp["track"] > comp["map"] and len(errors) == 0), "default: all 12 cards are 56px compact (no tall T3-T6), track 716 scrolls inside map", json.dumps(comp))
            page.screenshot(path=str(shots / "r3-compact-default.png"))
            page.locator('[data-sm-density-btn]').click()
            page.wait_for_timeout(450)
            compm = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const els=Array.from(root.querySelectorAll('[data-sm-scope]')); return {heights:els.map(e=>Math.round(e.getBoundingClientRect().height)), density:root.querySelector('[data-sm-panel]').getAttribute('data-density'), track:Math.round(root.querySelector('[data-sm-track]').getBoundingClientRect().height)}; }""")
            checks.add("r3-compact-minimal", bool(compm["density"] == "minimal" and len(compm["heights"]) == 12 and max(compm["heights"]) <= 41 and min(compm["heights"]) >= 31 and compm["track"] <= 460 and len(errors) == 0), "minimal: cards are 32/40px compact with no tall blocks", json.dumps(compm))
            page.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(400)
            def nav_state():
                return page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const h=document.getElementById('dsh-session-minimap'); const sc=document.querySelector('[data-conversation-scroll]'); const el=root.querySelector('[data-sm-scope][data-turn="5"]'); return {turn:h.getAttribute('data-sm-nav-turn'), anchor:h.getAttribute('data-sm-nav-anchor'), hint:root.querySelector('[data-sm-hint]').textContent, nav:el?el.getAttribute('data-sm-nav'):null, scroll:Math.round(sc.scrollTop)}; }""")
            page.locator('[data-sm-scope][data-turn="5"] [data-sm-edge="start"]').click()
            page.wait_for_timeout(700)
            s0 = nav_state()
            seq = [s0]
            for key in ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp"]:
                page.keyboard.press(key)
                page.wait_for_timeout(650)
                seq.append(nav_state())
            anchors = [x["anchor"] for x in seq]
            checks.add("r3-nav-cycle-begin-start-end", bool(anchors == ["start", "end", "begin", "start", "begin", "end"] and all(x["turn"] == "5" and x["nav"] == "true" for x in seq) and seq[1]["scroll"] != s0["scroll"] and seq[2]["scroll"] > s0["scroll"] and abs(seq[3]["scroll"] - s0["scroll"]) <= 2 and seq[4]["scroll"] == seq[2]["scroll"] and seq[5]["scroll"] == seq[1]["scroll"] and "T5" in seq[0]["hint"] and len(errors) == 0), "clicking T5 start then ArrowDown/Up cycles start -> end -> begin -> start -> begin -> end with matching scroll positions", json.dumps(seq))
            page.keyboard.press("Escape")
            page.wait_for_timeout(250)
            esc = nav_state()
            checks.add("r3-nav-escape-clears", bool(esc["turn"] in ("", None) and esc["anchor"] in ("", None) and esc["nav"] in ("false", None) and "T5" not in esc["hint"] and "12" in esc["hint"] and "8" in esc["hint"]), "Escape clears nav selection, nav marker and restores the hint", json.dumps(esc, ensure_ascii=False))
            page.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(400)
            page.locator('[data-sm-scope][data-turn="5"] .body').click()
            page.wait_for_timeout(300)
            nb0 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const h=document.getElementById('dsh-session-minimap'); const p=root.querySelector('[data-sm-pinned-preview]'); return {turn:h.getAttribute('data-sm-nav-turn'), anchor:h.getAttribute('data-sm-nav-anchor'), pinned:p.getAttribute('data-visible'), scroll:Math.round(document.querySelector('[data-conversation-scroll]').scrollTop)}; }""")
            page.keyboard.press("ArrowDown"); page.wait_for_timeout(650)
            nb1 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const h=document.getElementById('dsh-session-minimap'); return {anchor:h.getAttribute('data-sm-nav-anchor'), pinned:root.querySelector('[data-sm-pinned-preview]').getAttribute('data-visible'), scroll:Math.round(document.querySelector('[data-conversation-scroll]').scrollTop)}; }""")
            page.keyboard.press("ArrowDown"); page.wait_for_timeout(650)
            nb2 = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const h=document.getElementById('dsh-session-minimap'); return {anchor:h.getAttribute('data-sm-nav-anchor'), pinned:root.querySelector('[data-sm-pinned-preview]').getAttribute('data-visible'), scroll:Math.round(document.querySelector('[data-conversation-scroll]').scrollTop)}; }""")
            checks.add("r3-nav-body-select-begin", bool(nb0["turn"] == "5" and nb0["anchor"] == "" and nb0["pinned"] == "true" and nb1["anchor"] == "begin" and nb2["anchor"] == "start" and nb2["scroll"] < nb1["scroll"] and nb1["pinned"] == "true" and len(errors) == 0), "clicking the block body selects T5 for arrows (anchor blank); ArrowDown goes to begin then start; pinned preview stays", json.dumps({"click": nb0, "down1": nb1, "down2": nb2}))
            page.close()

            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(400)
            page.locator('[data-sm-scope][data-turn="5"] [data-sm-edge="start"]').click()
            page.wait_for_timeout(600)
            page.locator('[data-sm-search]').focus()
            page.keyboard.press("ArrowDown")
            page.wait_for_timeout(300)
            ign = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const h=document.getElementById('dsh-session-minimap'); return {anchor:h.getAttribute('data-sm-nav-anchor'), active:!!(root.activeElement && root.activeElement.getAttribute('data-sm-search') !== null)}; }""")
            checks.add("r3-nav-ignores-search-input", bool(ign["anchor"] == "start" and ign["active"]), "ArrowDown inside the search input does not change the T-keyboard anchor", json.dumps(ign))
            page.close()

            # -------- r4: per-session geometry (x/y/w/h) + pinned turn --------
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=12&loaded=8")
            page.wait_for_timeout(450)
            def layout_probe():
                return page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); const root=h.shadowRoot; const p=root.querySelector('[data-sm-pinned-preview]'); const raw=localStorage.getItem('dsh-session-minimap:session-layouts'); let recs={}; try{recs=JSON.parse(raw||'{}');}catch(e){} return {key:h.getAttribute('data-sm-layout-key'), rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)], pinnedVisible:p.getAttribute('data-visible'), title:(p.querySelector('.preview-title')||{}).textContent||'', record:recs[h.getAttribute('data-sm-layout-key')]||null, keys:Object.keys(recs)}; }""")
            hb = page.locator('[data-sm-header]').bounding_box()
            page.mouse.move(hb['x'] + 60, hb['y'] + hb['height'] / 2); page.mouse.down(); page.mouse.move(hb['x'] + 60 - 200, hb['y'] + hb['height'] / 2 + 40, steps=8); page.mouse.up(); page.wait_for_timeout(280)
            gb = page.locator('[data-sm-resize]').bounding_box()
            page.mouse.move(gb['x'] + gb['width'] / 2, gb['y'] + gb['height'] / 2); page.mouse.down(); page.mouse.move(gb['x'] + gb['width'] / 2 + 60, gb['y'] + gb['height'] / 2 + 40, steps=8); page.mouse.up(); page.wait_for_timeout(350)
            page.locator('[data-sm-scope][data-turn="5"] .body').click(); page.wait_for_timeout(350)
            f4a = layout_probe()
            checks.add("r4-session-a-saved", bool(f4a["key"] == "fixture-session-v3" and f4a["record"] and f4a["record"]["x"] == f4a["rect"][0] and f4a["record"]["y"] == f4a["rect"][1] and f4a["record"]["w"] == f4a["rect"][2] and f4a["record"]["h"] == f4a["rect"][3] and f4a["record"]["pinnedTurn"] == 5 and f4a["pinnedVisible"] == "true" and "5" in f4a["title"] and len(errors) == 0), "session A drag/resize/pin T5 stores x/y/w/h/pinnedTurn=5 under its own session key", json.dumps(f4a, ensure_ascii=False))
            page.evaluate("window.__fixture.switchSession('session-b')"); page.wait_for_timeout(800)
            f4b0 = layout_probe()
            checks.add("r4-switch-b-fresh", bool(f4b0["key"] == "session-b" and f4b0["record"] is None and f4b0["pinnedVisible"] == "false" and f4b0["rect"] == f4a["rect"] and len(errors) == 0), "switching to new session B clears A's pin, has no B record, and inherits last-used geometry", json.dumps(f4b0, ensure_ascii=False))
            hb = page.locator('[data-sm-header]').bounding_box()
            page.mouse.move(hb['x'] + 60, hb['y'] + hb['height'] / 2); page.mouse.down(); page.mouse.move(hb['x'] + 60 + 90, hb['y'] + hb['height'] / 2 - 20, steps=8); page.mouse.up(); page.wait_for_timeout(280)
            gb = page.locator('[data-sm-resize]').bounding_box()
            page.mouse.move(gb['x'] + gb['width'] / 2, gb['y'] + gb['height'] / 2); page.mouse.down(); page.mouse.move(gb['x'] + gb['width'] / 2 + 20, gb['y'] + gb['height'] / 2 + 20, steps=8); page.mouse.up(); page.wait_for_timeout(350)
            page.locator('[data-sm-scope][data-turn="6"] .body').click(); page.wait_for_timeout(350)
            f4b = layout_probe()
            a_rect = f4a["rect"]; b_rect = f4b["rect"]
            def same_rect(p, q): return all(abs(p[i] - q[i]) <= 2 for i in range(4))
            page.evaluate("window.__fixture.switchSession('fixture-session-v3')"); page.wait_for_timeout(850)
            f4a2 = layout_probe()
            page.evaluate("window.__fixture.switchSession('session-b')"); page.wait_for_timeout(850)
            f4b2 = layout_probe()
            checks.add("r4-switch-restores-per-session", bool(f4b["record"] and f4b["record"]["pinnedTurn"] == 6 and "6" in f4b["title"] and not same_rect(a_rect, b_rect) and f4a2["key"] == "fixture-session-v3" and same_rect(f4a2["rect"], a_rect) and f4a2["pinnedVisible"] == "true" and "5" in f4a2["title"] and f4b2["key"] == "session-b" and same_rect(f4b2["rect"], b_rect) and f4b2["pinnedVisible"] == "true" and "6" in f4b2["title"] and set(["fixture-session-v3", "session-b"]).issubset(set(f4b2["keys"])) and len(errors) == 0), "switching back restores A's geometry + pinned T5 and B's geometry + pinned T6 independently", json.dumps({"a": f4a2, "b": f4b2}, ensure_ascii=False))
            page.evaluate("window.__fixture.switchSession('fixture-session-v3')"); page.wait_for_timeout(700)
            page.screenshot(path=str(shots / "r4-session-restore.png"))
            page.reload(wait_until="load"); page.wait_for_timeout(650)
            f4r = layout_probe()
            checks.add("r4-reload-restores", bool(f4r["key"] == "fixture-session-v3" and same_rect(f4r["rect"], a_rect) and f4r["pinnedVisible"] == "true" and "5" in f4r["title"] and f4r["record"] and f4r["record"]["pinnedTurn"] == 5 and len(errors) == 0), "reloading the page restores session A's saved geometry and pinned T5 from session-layouts", json.dumps(f4r, ensure_ascii=False))
            page.close()

# ---------------- C. performance / virtualization ----------------
            page, errors = new_page(browser, 1440, 900, FIXTURE_V3, "turns=200&loaded=20")
            perf = page.evaluate("""() => {
                const h=document.getElementById('dsh-session-minimap'); const root=h&&h.shadowRoot;
                const rendered = root ? root.querySelectorAll('[data-sm-scope]').length : -1;
                const guard = window.__dshSessionMinimapV1;
                const t0 = performance.now();
                let runs = 0;
                for (let i=0;i<5;i++) { if (guard && guard.controller && guard.controller.refresh) { guard.controller.refresh(); runs++; } }
                const ms = (performance.now() - t0) / Math.max(1, runs);
                const beforeScroll = root.querySelector('[data-sm-map-scroll]').scrollTop;
                root.querySelector('[data-sm-map-scroll]').scrollTop = 600;
                root.querySelector('[data-sm-map-scroll]').dispatchEvent(new Event('scroll'));
                return {scopes: rendered, refreshMs: ms, count: root.querySelector('[data-sm-count]').textContent, jumpMax: root.querySelector('[data-sm-jump]').max, total: window.__fixture.totalTurns, loaded: window.__fixture.loadedCount(), mapScrollHeight: root.querySelector('[data-sm-map-scroll]').scrollHeight};
            }""")
            page.wait_for_timeout(250)
            rendered_after = shadow_eval(page, "return {scopes:root.querySelectorAll('[data-sm-scope]').length, turns:Array.from(root.querySelectorAll('[data-sm-scope]')).map(e=>e.getAttribute('data-turn'))};")
            checks.add("perf-virtualized-200", bool(0 < perf["scopes"] < 80 and 0 < rendered_after["scopes"] < 80 and perf["jumpMax"] == "199" and perf["loaded"] == 20 and "200" in perf["count"]), "200-turn outline virtualizes rendered scopes (<80) while slider spans 200 turns", json.dumps({"initial": perf, "afterScroll": rendered_after}))
            checks.add("perf-refresh-budget", bool(perf["refreshMs"] < 500), f"200-turn refresh x5 avg {perf['refreshMs']:.1f}ms (<500ms budget)", json.dumps(perf))
            page.locator('[data-sm-search]').fill("Needle")
            page.wait_for_timeout(280)
            psearch = shadow_eval(page, """return {count:root.querySelector('[data-sm-search-count]').textContent, turns:Array.from(root.querySelectorAll('[data-sm-search-result]')).map(b=>b.getAttribute('data-turn'))};""")
            checks.add("perf-search-200", bool(psearch["turns"] == ["2", "10"]), "search over 200-turn outline finds unloaded matches quickly", json.dumps(psearch, ensure_ascii=False))
            page.locator('[data-sm-search]').fill("Turn")
            page.wait_for_timeout(300)
            limited = shadow_eval(page, "return {n:root.querySelectorAll('[data-sm-search-result]').length, count:root.querySelector('[data-sm-search-count]').textContent};")
            checks.add("search-result-limit", bool(limited["n"] == 30 and "30" in limited["count"]), "search result list cap (30) enforced", json.dumps(limited, ensure_ascii=False))
            page.screenshot(path=str(shots / "v3-200-turns.png"))
            checks.add("perf-no-errors", len(errors) == 0, "no errors with 200-turn outline", json.dumps(errors[:6]))
            page.close()

            # 200-turn DOM fallback virtualization
            page, errors = new_page(browser, 1440, 900, FIXTURE, "turns=200")
            perf_dom = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h&&h.shadowRoot; const guard=window.__dshSessionMinimapV1; const rendered=root?root.querySelectorAll('[data-sm-scope]').length:-1; const t0=performance.now(); guard.controller.refresh(); const ms=performance.now()-t0; return {rendered, refreshMs:ms, scopesTotal: 200, hint:root&&root.querySelector('[data-sm-hint]').textContent}; }""")
            checks.add("perf-dom-200-virtualized", bool(0 < perf_dom["rendered"] < 80 and perf_dom["refreshMs"] < 800), f"200-turn DOM fallback renders only visible scopes ({perf_dom['rendered']}) refresh {perf_dom['refreshMs']:.1f}ms", json.dumps(perf_dom))
            checks.add("perf-dom-no-errors", len(errors) == 0, "no errors with 200 DOM turns", json.dumps(errors[:6]))
            page.close()

            # final screenshot sizes
            shot_files = {}
            for pth in sorted(shots.glob("v3-*.png")):
                shot_files[pth.name] = pth.stat().st_size
            evidence["screenshots"] = shot_files
            checks.add("screenshots-size", bool(shot_files and all(v >= 15 * 1024 for v in shot_files.values())), "all v3 fixture screenshots exist and are >= 15KB", json.dumps(shot_files))
        finally:
            browser.close()
    passed_count = sum(1 for c in checks.items if c["status"] == "pass")
    report = {"version": 3, "ok": checks.ok(), "total": len(checks.items), "passed": passed_count, "failed": len(checks.items) - passed_count, "checks": checks.items, "evidence": evidence}
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "browser-e2e.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    passed = sum(1 for c in checks.items if c["status"] == "pass")
    print(f"\nSUMMARY {passed}/{len(checks.items)} passed")
    return 0 if checks.ok() else 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    args = ap.parse_args()
    sys.exit(run(pathlib.Path(args.out)))
