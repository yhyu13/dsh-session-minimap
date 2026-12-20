#!/usr/bin/env python3
"""Playwright browser acceptance for dsh-session-minimap against a DSH-like conversation DOM."""
import argparse
import json
import pathlib
import re
import sys
import time

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
FIXTURE = (HERE / "fixture.html").as_uri()
DEFAULT_OUT = HERE.parent.parent / "specs" / "003-session-minimap-v2" / "evidence"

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
            checks.add("collapse-expand", collapsed["state"] == "collapsed" and 100 <= collapsed["width"] <= 200 and expanded == "expanded",
                       "toggle collapses to informative compact chip and expands again", json.dumps(collapsed))
            page.keyboard.press("Alt+m")
            page.wait_for_timeout(120)
            alt_state = page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            page.keyboard.press("Alt+m")
            page.wait_for_timeout(120)
            checks.add("alt-m-toggle", alt_state == "collapsed", "Alt+M collapses the map", str(alt_state))

            checks.add("no-runtime-errors", len(errors) == 0, "no pageerror/console errors in main scenario", json.dumps(errors[:5]))
            page.close()

            # ---------- v2: verbose UI, timestamps, bars, collapse-left, drag+dock ----------
            page, errors = new_page(browser, 1440, 900, "turns=8")
            v2 = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap'); const root = host.shadowRoot;
                const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height}; };
                const panel = root.querySelector('[data-sm-panel]');
                const title = root.querySelector('.title'); const toggle = root.querySelector('[data-sm-toggle]');
                const dock = root.querySelector('[data-sm-dock]'); const head = root.querySelector('.head');
                const you = root.querySelector('[data-sm-you-bar]'); const reply = root.querySelector('[data-sm-reply-bar]');
                const map = root.querySelector('[data-sm-map-scroll]');
                const scopes = Array.from(root.querySelectorAll('[data-sm-scope]')).map(el => ({turn:el.getAttribute('data-turn'), h:Math.round(el.getBoundingClientRect().height), text:(el.innerText||'').replace(/\s+/g,' ').trim().slice(0,220), prompt:(el.querySelector('.prev.prompt')||{}).textContent||'', response:(el.querySelector('.prev.response')||{}).textContent||''}));
                const guards = window.__dshSessionMinimapV1 || {};
                return {
                    panelWidth: rect(host).width, panelH: rect(host).height,
                    dockMode: host.getAttribute('data-sm-dock'), dockAttr: dock ? dock.getAttribute('data-sm-dock') : null,
                    dockInHead: !!(head && dock && head.contains(dock)), dockLabel: dock && (dock.getAttribute('aria-label') || dock.getAttribute('title')),
                    toggleRect: rect(toggle), titleRect: rect(title), dockRect: rect(dock),
                    toggleBeforeTitle: !!(toggle && title && (toggle.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING)),
                    youRect: rect(you), replyRect: rect(reply), mapRect: rect(map),
                    youText: you ? (you.innerText||'').replace(/\s+/g,' ').trim() : '', replyText: reply ? (reply.innerText||'').replace(/\s+/g,' ').trim() : '',
                    scopes, version: guards.version
                };
            }""")
            checks.add("v2-verbose-panel-width", v2["panelWidth"] >= 230 and v2["panelWidth"] <= 320 and 41 <= min(s["h"] for s in v2["scopes"]) and len(v2["scopes"]) == 8,
                       f"v2 expanded panel is verbose ({v2['panelWidth']}px) with readable blocks", json.dumps({"panelWidth": v2["panelWidth"], "heights": [s["h"] for s in v2["scopes"]]}))
            checks.add("v2-verbose-block-content", any("#1" in s["prompt"] for s in v2["scopes"]) and any("建议缓存" in s["response"] or "#1" in s["response"] for s in v2["scopes"]),
                       "v2 scope blocks include prompt and reply previews", json.dumps([{k: s[k][:70] for k in ("turn", "prompt", "response")} for s in v2["scopes"][:2]], ensure_ascii=False))
            checks.add("v2-version-0.2.0", v2["version"] == "0.2.0", "bundle reports version 0.2.0", str(v2["version"]))
            you_ok = bool(v2["youRect"] and v2["mapRect"] and v2["youRect"]["height"] > 0 and v2["youRect"]["bottom"] <= v2["mapRect"]["top"] + 1 and v2["youRect"]["top"] < v2["mapRect"]["top"])
            reply_ok = bool(v2["replyRect"] and v2["mapRect"] and v2["replyRect"]["height"] > 0 and v2["replyRect"]["top"] >= v2["mapRect"]["bottom"] - 1 and v2["replyRect"]["bottom"] > v2["mapRect"]["bottom"])
            checks.add("v2-you-bar-above-map", you_ok and "YOU" in v2["youText"] and ("开始" in v2["youText"] or "START" in v2["youText"]),
                       "YOU bar sits above the map with start marker", json.dumps({"text": v2["youText"], "you": v2["youRect"], "map": v2["mapRect"]}, ensure_ascii=False))
            checks.add("v2-reply-bar-below-map", reply_ok and "REPLY" in v2["replyText"] and ("结束" in v2["replyText"] or "END" in v2["replyText"]),
                       "REPLY bar sits below the map with end marker", json.dumps({"text": v2["replyText"], "reply": v2["replyRect"], "map": v2["mapRect"]}, ensure_ascii=False))
            bad_prefix = [s["turn"] for s in v2["scopes"] if re.match(r"^(YOU|REPLY)\b", s["text"], re.I)]
            checks.add("v2-scope-no-you-reply-prefix", len(bad_prefix) == 0, "scope blocks no longer start with YOU/REPLY (moved to bars)", json.dumps({"bad": bad_prefix, "firstTexts": [s["text"][:70] for s in v2["scopes"][:2]]}, ensure_ascii=False))
            toggle_ok = bool(v2["toggleRect"] and v2["titleRect"] and v2["toggleBeforeTitle"] and v2["toggleRect"]["right"] <= v2["titleRect"]["left"] + 1 and v2["toggleRect"]["left"] < v2["titleRect"]["left"])
            checks.add("v2-toggle-left-of-title", toggle_ok, "collapse toggle sits left of the title in DOM and geometry", json.dumps({"toggle": v2["toggleRect"], "title": v2["titleRect"], "before": v2["toggleBeforeTitle"]}))
            dock_ok = bool(v2["dockRect"] and v2["dockRect"]["width"] > 0 and v2["dockInHead"] and v2["dockLabel"] and v2["titleRect"] and v2["dockRect"]["left"] >= v2["titleRect"]["right"] - 1)
            checks.add("v2-dock-button-right", dock_ok and v2["dockMode"] == "right", "dock button is visible at header right and default dock mode is right", json.dumps({"dockRect": v2["dockRect"], "title": v2["titleRect"], "label": v2["dockLabel"], "mode": v2["dockMode"]}))

            # UX R1 B2: visible drag/dock affordance + localized mode labels
            def aff_state():
                return page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const d=root.querySelector('[data-sm-dock]'); const h=root.querySelector('[data-sm-header]'); const g=root.querySelector('[data-sm-grip]'); const gh=root.querySelector('[data-sm-drag-hint]'); const r=(el)=>{const b=el.getBoundingClientRect(); return {w:b.width,h:b.height};}; return {label:d.getAttribute('aria-label'), title:d.getAttribute('title'), headerTitle:h.getAttribute('title'), grip:g?g.textContent:null, gripRect:g?r(g):null, dragHint:gh?gh.textContent:null, dragRect:gh?r(gh):null, mode:d.getAttribute('data-sm-dock'), hidden:gh?getComputedStyle(gh).display:null}; }""")
            aff0 = aff_state()
            aff_ok = bool(aff0["label"] and "停靠：右侧" in aff0["label"] and all(x not in aff0["label"].lower() for x in ("right", "left", "float")) and aff0["title"] == aff0["label"] and aff0["headerTitle"] and "拖动" in aff0["headerTitle"] and aff0["grip"] and len(aff0["grip"].strip()) > 0 and aff0["gripRect"]["w"] > 0 and aff0["gripRect"]["h"] > 0 and aff0["dragHint"] and "拖" in aff0["dragHint"] and "停靠" in aff0["dragHint"] and aff0["dragRect"]["w"] > 0 and aff0["dragRect"]["h"] > 0)
            checks.add("v2-dock-affordance", aff_ok, "visible grip + drag hint + localized dock label (no raw mode tokens) and header title", json.dumps(aff0, ensure_ascii=False))
            page.locator('[data-sm-dock-btn]').click(); page.wait_for_timeout(220)
            aff_l = aff_state()
            page.locator('[data-sm-dock-btn]').click(); page.wait_for_timeout(220)
            aff_f = aff_state()
            page.locator('[data-sm-dock-btn]').click(); page.wait_for_timeout(220)
            aff_r = aff_state()
            aff_modes = bool("停靠：左侧" in aff_l["label"] and "停靠：浮动" in aff_f["label"] and "停靠：右侧" in aff_r["label"] and all(x not in (aff_l["label"] + aff_f["label"]).lower() for x in ("right", "left", "float")) and aff_l["mode"] == "left" and aff_f["mode"] == "float" and aff_r["mode"] == "right")
            checks.add("v2-dock-label-localized", aff_modes, "dock label updates in localized zh for left/floating/right with no raw English mode token", json.dumps({"left": aff_l["label"], "float": aff_f["label"], "right": aff_r["label"]}, ensure_ascii=False))
            page.screenshot(path=str(out_dir / "screenshots" / "fixture-v2-overview.png"), full_page=False)

            def hover_tip(turn, edge="start"):
                page.mouse.move(5, 5); page.wait_for_timeout(60)
                page.locator(f'[data-sm-scope][data-turn="{turn}"] [data-sm-edge="{edge}"]').hover()
                page.wait_for_timeout(180)
                return page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const t=root.querySelector('[data-sm-tooltip]'); if (!t) return null; const q=(s)=>{const e=root.querySelector(s);return e?e.textContent.trim():null;}; const norm=(s)=>String(s==null?'':s).replace(/\s+/g,' ').trim(); return {visible:t.getAttribute('data-visible'), text:norm(t.innerText||t.textContent), user:q('[data-sm-time="user"]'), reply:q('[data-sm-time="reply"]'), dur:q('[data-sm-duration]')}; }""")

            t1 = hover_tip(1)
            checks.add("v2-tooltip-times", bool(t1 and t1["visible"] == "true" and t1["user"] == "09:12" and t1["reply"] == "09:13" and "09:12" in t1["text"] and "09:13" in t1["text"] and "耗时" in t1["text"] and "1 分钟" in t1["text"] and not re.search(r"(用量|tok)", t1["text"], re.I)),
                       "tooltip shows real user/reply clock times and 1-minute duration without usage-text leakage", json.dumps(t1, ensure_ascii=False))
            page.screenshot(path=str(out_dir / "screenshots" / "fixture-v2-hover.png"), full_page=False)
            t3 = hover_tip(3)
            checks.add("v2-tooltip-zero-minute", bool(t3 and t3["user"] == "09:18" and t3["reply"] == "09:18" and "不到 1 分钟" in t3["text"] and t3["text"].count("09:18") >= 2),
                       "same-minute user/reply shows both clocks and <1 min duration", json.dumps(t3, ensure_ascii=False))
            t4 = hover_tip(4)
            checks.add("v2-tooltip-missing-time", bool(t4 and t4["user"] == "09:21" and t4["reply"] == "未标注" and "耗时" not in t4["text"] and "14:46" not in t4["text"]),
                       "missing reply clock shows 未标注 and never fabricates a duration", json.dumps(t4, ensure_ascii=False))
            page.mouse.move(5, 5); page.wait_for_timeout(80)

            # ISO datetime fallback on a turn without a data-clock start
            page.evaluate("""() => { const row = document.querySelector('[data-chat-flow-kind="user"][data-chat-turn="6"]'); const c = row.querySelector('[data-clock="start"]'); if (c) c.remove(); const t = document.createElement('time'); t.setAttribute('datetime','2026-12-20T09:30:00'); row.appendChild(t); window.__dshSessionMinimapV1.refresh(); }""")
            page.wait_for_timeout(300)
            t6 = hover_tip(6)
            checks.add("v2-tooltip-iso-fallback", bool(t6 and t6["user"] == "09:30" and t6["reply"] == "09:28" and "耗时" not in t6["text"]),
                       "time[datetime] fallback yields local HH:mm for user clock (09:30) and backwards delta shows no duration", json.dumps(t6, ensure_ascii=False))

            # UX R1 B1/B4/B6: edge time hooks, aria labels/describedby, font sizes
            hooks = page.evaluate("""() => {
                const root=document.getElementById('dsh-session-minimap').shadowRoot;
                const q=(sel)=>{const e=root.querySelector(sel); return e?e.textContent.trim():null;};
                const a=(sel,attr)=>{const e=root.querySelector(sel); return e?e.getAttribute(attr):null;};
                return {
                    t1u:q('[data-sm-scope][data-turn="1"] [data-sm-edge-time="user"]'),
                    t1r:q('[data-sm-scope][data-turn="1"] [data-sm-edge-time="reply"]'),
                    t4u:q('[data-sm-scope][data-turn="4"] [data-sm-edge-time="user"]'),
                    t4r:root.querySelector('[data-sm-scope][data-turn="4"] [data-sm-edge-time="reply"]') !== null,
                    t1StartAria:a('[data-sm-scope][data-turn="1"] [data-sm-edge="start"]','aria-label'),
                    t1EndAria:a('[data-sm-scope][data-turn="1"] [data-sm-edge="end"]','aria-label'),
                    t4EndAria:a('[data-sm-scope][data-turn="4"] [data-sm-edge="end"]','aria-label'),
                    described:a('[data-sm-scope][data-turn="1"] [data-sm-edge="start"]','aria-describedby'),
                    tipId:(root.querySelector('[data-sm-tooltip]')||{}).id,
                    miniLive:a('[data-sm-mini]','aria-live')
                };
            }""")
            checks.add("v2-edge-time-hooks", hooks["t1u"] == "09:12" and hooks["t1r"] == "09:13" and hooks["t4u"] == "09:21" and hooks["t4r"] is False, "scope edge time hooks render present times and omit missing reply badge (T4 reply absent)", json.dumps(hooks, ensure_ascii=False))
            aria_ok = bool(hooks["t1StartAria"] and "09:12" in hooks["t1StartAria"] and hooks["t1EndAria"] and "09:13" in hooks["t1EndAria"] and hooks["t4EndAria"] and "未标注" in hooks["t4EndAria"] and hooks["described"] == "dsh-sm-tooltip" and hooks["tipId"] == "dsh-sm-tooltip" and hooks["miniLive"] == "polite")
            checks.add("v2-a11y-aria-times", aria_ok, "edge aria-labels include times/unlabeled, tooltip is referenced by aria-describedby, mini is aria-live polite", json.dumps(hooks, ensure_ascii=False))
            hover_tip(1)
            fs_styles = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const px=(sel)=>{const e=root.querySelector(sel); return e?Math.round(parseFloat(getComputedStyle(e).fontSize)*10)/10:0;}; return {tipTime:px('[data-sm-time="user"]'), tipDur:px('[data-sm-duration]'), edgeClock:px('[data-sm-edge-time="user"]'), barHint:px('.bar-hint'), dragHint:px('[data-sm-drag-hint]'), grip:(root.querySelector('[data-sm-grip]')||{}).textContent||''}; }""")
            checks.add("v2-time-font-size", fs_styles["tipTime"] >= 11 and fs_styles["tipDur"] >= 11 and fs_styles["edgeClock"] >= 11 and fs_styles["barHint"] >= 10 and fs_styles["dragHint"] >= 10 and "⋮" in fs_styles["grip"], "time/duration/edge-clock fonts >=11px and hint fonts >=10px", json.dumps(fs_styles, ensure_ascii=False))
            page.mouse.move(5, 5); page.wait_for_timeout(120)

            def edge_style(turn, edge):
                return page.evaluate("""([turn, edge]) => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const el=root.querySelector('[data-sm-scope][data-turn="'+turn+'"] [data-sm-edge="'+edge+'"]'); if (!el) return null; const cs=getComputedStyle(el); return {background:cs.backgroundColor, color:cs.color, boxShadow:cs.boxShadow, outline:cs.outlineStyle+' '+cs.outlineWidth, hovered:el.matches(':hover'), focused:el.matches(':focus')}; }""", [turn, edge])
            rest_edge = edge_style(1, "start")
            page.locator('[data-sm-scope][data-turn="1"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(160)
            hover_edge = edge_style(1, "start")
            hover_diff = hover_edge["background"] != rest_edge["background"] or hover_edge["boxShadow"] != rest_edge["boxShadow"]
            checks.add("v2-edge-hover-highlight", bool(hover_diff and hover_edge["hovered"]), "start edge gets a clear visual highlight on hover", json.dumps({"rest": rest_edge, "hover": hover_edge}))
            page.mouse.move(5, 5); page.wait_for_timeout(100)
            page.locator('[data-sm-scope][data-turn="1"] [data-sm-edge="start"]').focus()
            page.wait_for_timeout(140)
            focus_edge = edge_style(1, "start")
            focus_diff = focus_edge["background"] != rest_edge["background"] or focus_edge["boxShadow"] != rest_edge["boxShadow"] or focus_edge["outline"] != rest_edge["outline"]
            checks.add("v2-edge-focus-highlight", bool(focus_diff and focus_edge["focused"]), "start edge gets a clear visual highlight on keyboard focus", json.dumps({"rest": rest_edge, "focus": focus_edge}))
            page.evaluate("() => { const h=document.getElementById('dsh-session-minimap'); const a=h.shadowRoot.activeElement; if (a) a.blur(); }")

            # left collapse + informative collapsed chip
            page.locator('[data-sm-toggle]').click(); page.wait_for_timeout(220)
            col = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const p=root.querySelector('[data-sm-panel]'); const r=(el)=>{const b=el.getBoundingClientRect();return {left:b.left,top:b.top,right:b.right,bottom:b.bottom,width:b.width,height:b.height};}; const t=root.querySelector('[data-sm-toggle]'); const mini=root.querySelector('[data-sm-mini]'); const dock=root.querySelector('[data-sm-dock]'); const map=root.querySelector('[data-sm-map-scroll]'); const mr=map.getBoundingClientRect(); return {state:p.getAttribute('data-state'), host:r(h), mini:mini?mini.textContent.trim():null, panelText:(p.innerText||'').replace(/\s+/g,' ').trim(), toggle:r(t), miniRect:r(mini), dock:r(dock), mapDisplay:getComputedStyle(map).display, mapHeight:mr.height}; }""")
            col_ok = bool(col["state"] == "collapsed" and 100 <= col["host"]["width"] <= 200 and col["host"]["height"] <= 50 and col["mini"] and re.search(r"T\d+/8", col["mini"]) and "8 轮" in col["mini"] and col["toggle"]["left"] < col["miniRect"]["left"] and col["toggle"]["left"] < col["dock"]["left"] and col["mapHeight"] <= 0.5)
            checks.add("v2-collapsed-informative", col_ok, "collapsed chip keeps toggle left and shows count + active turn (Tn/8)", json.dumps(col, ensure_ascii=False))
            col_track = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const tr=root.querySelector('[data-sm-track]'); return {scopes: tr ? tr.querySelectorAll('[data-sm-scope]').length : -1, trackH: tr ? tr.style.height : null, mini: (root.querySelector('[data-sm-mini]')||{}).textContent||''}; }""")
            checks.add("v2-collapsed-skips-track", col_track["scopes"] == 0 and col_track["mini"].find("8 轮") >= 0, "collapsed state skips building hidden scope track while keeping mini summary", json.dumps(col_track, ensure_ascii=False))
            page.screenshot(path=str(out_dir / "screenshots" / "fixture-v2-collapsed.png"), full_page=False)
            page.locator('[data-sm-toggle]').click(); page.wait_for_timeout(220)
            checks.add("v2-collapsed-reexpand", page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')") == "expanded", "collapsed chip expands back to verbose panel", "")

            def dock_state():
                return page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const p=root.querySelector('[data-sm-panel]'); const b=h.getBoundingClientRect(); let raw=null; try{raw=localStorage.getItem('dsh-session-minimap:dock');}catch(e){} return {hostLeft:b.left,hostTop:b.top,hostWidth:b.width,hostHeight:b.height,hostMode:h.getAttribute('data-sm-dock'),panelDock:p.getAttribute('data-dock'),raw:raw,parsed:raw?JSON.parse(raw):null}; }""")
            ds0 = dock_state()
            page.locator('[data-sm-dock-btn]').click(); page.wait_for_timeout(220)
            ds_left = dock_state()
            checks.add("v2-dock-cycle-left", ds_left["parsed"] and ds_left["parsed"]["mode"] == "left" and ds_left["hostMode"] == "left" and ds_left["panelDock"] == "left" and ds_left["hostLeft"] <= 20, "dock button cycles right -> left dock and persists mode=left", json.dumps(ds_left))
            page.screenshot(path=str(out_dir / "screenshots" / "fixture-v2-dock-left.png"), full_page=False)
            page.locator('[data-sm-dock-btn]').click(); page.wait_for_timeout(220)
            ds_float = dock_state()
            checks.add("v2-dock-cycle-float", ds_float["parsed"] and ds_float["parsed"]["mode"] == "float" and ds_float["hostMode"] == "float" and isinstance(ds_float["parsed"].get("x"), (int, float)) and isinstance(ds_float["parsed"].get("y"), (int, float)) and ds_float["hostLeft"] >= 0 and ds_float["hostTop"] >= 0, "dock button cycles left -> floating with persisted x/y", json.dumps(ds_float))
            page.locator('[data-sm-dock-btn]').click(); page.wait_for_timeout(220)
            ds_right = dock_state()
            checks.add("v2-dock-cycle-right", ds_right["parsed"] and ds_right["parsed"]["mode"] == "right" and ds_right["hostMode"] == "right", "dock button cycles floating -> right dock", json.dumps(ds_right))

            # double-click header toggles left/right
            page.locator('.title').dblclick(); page.wait_for_timeout(220)
            ds_dbl_left = dock_state()
            page.locator('.title').dblclick(); page.wait_for_timeout(220)
            ds_dbl_right = dock_state()
            checks.add("v2-dock-dblclick", ds_dbl_left["hostMode"] == "left" and ds_dbl_right["hostMode"] == "right", "double-click header toggles left/right dock", json.dumps({"left": ds_dbl_left["hostMode"], "right": ds_dbl_right["hostMode"]}))

            # drag to left edge -> snap dock left
            def drag_header_to(x, y):
                box = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const t=root.querySelector('.title'); const r=t.getBoundingClientRect(); return {x:r.left+Math.min(r.width/2,36), y:r.top+r.height/2}; }""")
                page.mouse.move(box["x"], box["y"]); page.mouse.down(); page.mouse.move(max(2, box["x"] - 60), box["y"], steps=4); page.wait_for_timeout(80); page.mouse.move(x, y, steps=8); page.wait_for_timeout(140); page.mouse.up(); page.wait_for_timeout(320)
            drag_header_to(6, 400)
            ds_drag_left = dock_state()
            checks.add("v2-dock-drag-left-snap", ds_drag_left["hostMode"] == "left" and ds_drag_left["parsed"]["mode"] == "left" and ds_drag_left["hostLeft"] <= 20, "dragging header near left edge snaps to left dock and persists", json.dumps(ds_drag_left))
            page.reload(wait_until="load"); page.wait_for_timeout(450)
            ds_reload_left = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); let raw=null; try{raw=localStorage.getItem('dsh-session-minimap:dock');}catch(e){} return {left:h.getBoundingClientRect().left, top:h.getBoundingClientRect().top, mode:h.getAttribute('data-sm-dock'), raw:raw, scopes:h.shadowRoot.querySelectorAll('[data-sm-scope]').length}; }""")
            checks.add("v2-dock-reload-persist-left", ds_reload_left["mode"] == "left" and ds_reload_left["left"] <= 20 and ds_reload_left["scopes"] == 8, "left dock persists across page reload", json.dumps(ds_reload_left))

            # drag to middle -> floating persisted across reload
            drag_header_to(520, 360)
            ds_drag_float = dock_state()
            float_ok = ds_drag_float["hostMode"] == "float" and ds_drag_float["parsed"]["mode"] == "float" and abs(ds_drag_float["hostLeft"] - ds_drag_float["parsed"]["x"]) <= 2 and abs(ds_drag_float["hostTop"] - ds_drag_float["parsed"]["y"]) <= 2
            checks.add("v2-dock-drag-floating", float_ok, "dragging to the middle gives a floating panel with persisted x/y", json.dumps(ds_drag_float))
            page.screenshot(path=str(out_dir / "screenshots" / "fixture-v2-floating.png"), full_page=False)
            page.reload(wait_until="load"); page.wait_for_timeout(450)
            ds_reload_float = dock_state()
            checks.add("v2-dock-reload-persist-float", ds_reload_float["hostMode"] == "float" and ds_reload_float["parsed"]["mode"] == "float" and abs(ds_reload_float["hostLeft"] - ds_drag_float["parsed"]["x"]) <= 3 and abs(ds_reload_float["hostTop"] - ds_drag_float["parsed"]["y"]) <= 3, "floating position persists across page reload", json.dumps(ds_reload_float))

            # drag near right edge -> snap right; Escape cancels a drag
            drag_header_to(1434, 360)
            ds_drag_right = dock_state()
            checks.add("v2-dock-drag-right-snap", ds_drag_right["hostMode"] == "right" and ds_drag_right["parsed"]["mode"] == "right", "dragging near right edge snaps to right dock", json.dumps(ds_drag_right))
            box = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const t=root.querySelector('.title'); const r=t.getBoundingClientRect(); return {x:r.left+Math.min(r.width/2,36), y:r.top+r.height/2, left:h.getBoundingClientRect().left}; }""")
            page.mouse.move(box["x"], box["y"]); page.mouse.down(); page.mouse.move(box["x"] - 80, box["y"] + 20, steps=5); page.wait_for_timeout(120)
            page.keyboard.press("Escape"); page.wait_for_timeout(160); page.mouse.up(); page.wait_for_timeout(220)
            ds_escape = dock_state()
            checks.add("v2-dock-escape-cancel", ds_escape["hostMode"] == "right" and ds_escape["parsed"]["mode"] == "right" and abs(ds_escape["hostLeft"] - box["left"]) <= 3, "Escape cancels an in-progress drag and restores the previous dock", json.dumps({"beforeLeft": box["left"], "after": ds_escape}))

            # floating coords clamp on small viewport
            page.set_viewport_size({"width": 390, "height": 844}); page.wait_for_timeout(220)
            page.evaluate("""() => { localStorage.setItem('dsh-session-minimap:dock', JSON.stringify({mode:'float',x:2000,y:2000})); }""")
            page.reload(wait_until="load"); page.wait_for_timeout(450)
            clamp = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); let raw=null; try{raw=JSON.parse(localStorage.getItem('dsh-session-minimap:dock'));}catch(e){} return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height,vw:innerWidth,vh:innerHeight,mode:h.getAttribute('data-sm-dock'),raw:raw}; }""")
            checks.add("v2-dock-clamp-390", clamp["mode"] == "float" and clamp["left"] >= 0 and clamp["top"] >= 0 and clamp["right"] <= clamp["vw"] + 1 and clamp["bottom"] <= clamp["vh"] + 1 and clamp["width"] <= clamp["vw"] - 6 and clamp["raw"] and clamp["raw"]["x"] <= clamp["vw"] - 40 and clamp["raw"]["y"] <= clamp["vh"] - 40, "floating panel and stored coords clamp inside a 390px viewport", json.dumps(clamp))
            checks.add("v2-no-runtime-errors", len(errors) == 0, "no runtime errors across v2 verbose/time/dock scenarios", json.dumps(errors[:5]))
            page.close()

            # drag listeners are always removed (after drag and after dispose)
            page, errors = new_page(browser, 1440, 900, "turns=8")
            page.evaluate("""() => { window.__smDragAudit = {add:{},remove:{}}; for (const k of ['pointermove','pointerup','pointercancel']) { const a=window.addEventListener.bind(window), r=window.removeEventListener.bind(window); window.addEventListener = function(type, fn, opts){ if (k===type) window.__smDragAudit.add[type]=(window.__smDragAudit.add[type]||0)+1; return a(type, fn, opts); }; window.removeEventListener = function(type, fn, opts){ if (k===type) window.__smDragAudit.remove[type]=(window.__smDragAudit.remove[type]||0)+1; return r(type, fn, opts); }; } }""")
            box = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const t=h.shadowRoot.querySelector('.title'); const r=t.getBoundingClientRect(); return {x:r.left+30, y:r.top+r.height/2}; }""")
            page.mouse.move(box["x"], box["y"]); page.mouse.down(); page.mouse.move(box["x"] - 120, box["y"] + 60, steps=5); page.mouse.up(); page.wait_for_timeout(260)
            audit = page.evaluate("""() => { window.__smDispose(); const out = {audit: window.__smDragAudit, activeAfterDispose: null}; return out; }""")
            audit_ok = all(audit["audit"]["add"].get(k, 0) == audit["audit"]["remove"].get(k, 0) and audit["audit"]["add"].get(k, 0) >= 1 for k in ("pointermove", "pointerup", "pointercancel"))
            checks.add("v2-drag-listener-cleanup", audit_ok, "pointermove/pointerup/pointercancel listeners added for a drag are all removed", json.dumps(audit["audit"]))
            page.close()

            # ---------- v2 security / robustness (Council R1 B1/B2/B5/B6) ----------
            page, errors = new_page(browser, 1440, 900, "turns=8")
            payload = '<img src=x onerror="window.__smXss=1"><script>window.__smXss=2<\/script> 正常文本'
            page.evaluate("""(payload) => {
                const u = document.querySelector('[data-chat-flow-kind="user"][data-chat-turn="1"] .t');
                const a = document.querySelector('[data-chat-flow-kind="assistant-step"][data-chat-turn="1"] .t');
                if (u) u.textContent = payload;
                if (a) a.textContent = 'Reply ' + payload;
                window.__dshSessionMinimapV1.refresh();
            }""", payload)
            page.wait_for_timeout(350)
            page.locator('[data-sm-scope][data-turn="1"]').hover(); page.wait_for_timeout(180)
            xss = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; const tip=root.querySelector('[data-sm-tooltip]'); return {xss: window.__smXss||0, tipText:(tip.innerText||'').replaceAll(String.fromCharCode(10),' ').replaceAll(String.fromCharCode(9),' ').replace(/ +/g,' ').slice(0,260), imgInShadow: root.querySelectorAll('img').length, scriptInShadow: root.querySelectorAll('script').length, imgInHost: document.querySelectorAll('img').length}; }""")
            checks.add("v2-xss-text-safe", xss["xss"] == 0 and "<img" in xss["tipText"] and xss["imgInShadow"] == 0 and xss["scriptInShadow"] == 0 and xss["imgInHost"] == 0, "host HTML-like text renders as literal text in tooltip (no img/script execution)", json.dumps(xss, ensure_ascii=False))
            checks.add("v2-xss-no-errors", len(errors) == 0, "no runtime errors with HTML-like payload text", json.dumps(errors[:3]))
            page.close()

            # B2: date-only ISO and non-<time> [datetime] must not be treated as clocks
            page, errors = new_page(browser, 1440, 900, "turns=8")
            page.evaluate("""() => {
                const row = document.querySelector('[data-chat-flow-kind="user"][data-chat-turn="6"]');
                const c = row.querySelector('[data-clock="start"]'); if (c) c.remove();
                const t = document.createElement('time'); t.setAttribute('datetime', '2026-12-20'); row.appendChild(t);
                const sp = document.createElement('span'); sp.setAttribute('datetime', '2026-12-20T09:30:00'); row.appendChild(sp);
                window.__dshSessionMinimapV1.refresh();
            }""")
            page.wait_for_timeout(350)
            page.locator('[data-sm-scope][data-turn="6"] [data-sm-edge="start"]').hover(); page.wait_for_timeout(180)
            iso_bad = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const q=(s)=>{const e=root.querySelector(s); return e?e.textContent.trim():null;}; return {user:q('[data-sm-time="user"]'), reply:q('[data-sm-time="reply"]'), dur:q('[data-sm-duration]'), visible:(root.querySelector('[data-sm-tooltip]')||{getAttribute:()=>null}).getAttribute('data-visible')}; }""")
            checks.add("v2-iso-date-only-ignored", iso_bad["user"] is not None and ("未标注" in iso_bad["user"]) and iso_bad["dur"] is None and iso_bad["visible"] == "true", "date-only time[datetime] and non-time [datetime] are ignored as clocks (user shows unlabeled, no duration)", json.dumps(iso_bad, ensure_ascii=False))
            page.close()

            # malformed localStorage recovery
            page, errors = new_page(browser, 1440, 900, "turns=8")
            page.evaluate("""() => { localStorage.setItem('dsh-session-minimap:dock', '{bad json'); localStorage.setItem('dsh-session-minimap:collapsed', 'not-a-bool'); }""")
            page.reload(wait_until="load"); page.wait_for_timeout(450)
            rec1 = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const p=h.shadowRoot.querySelector('[data-sm-panel]'); return {mode:h.getAttribute('data-sm-dock'), state:p.getAttribute('data-state'), scopes:h.shadowRoot.querySelectorAll('[data-sm-scope]').length}; }""")
            page.evaluate("""() => { localStorage.setItem('dsh-session-minimap:dock', JSON.stringify({mode:'float', x:'NaN', y:1e309})); }""")
            page.reload(wait_until="load"); page.wait_for_timeout(450)
            rec2 = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {mode:h.getAttribute('data-sm-dock'), left:r.left, top:r.top, right:r.right, bottom:r.bottom, vw:innerWidth, vh:innerHeight, scopes:h.shadowRoot.querySelectorAll('[data-sm-scope]').length}; }""")
            rec_ok = rec1["mode"] == "right" and rec1["state"] == "expanded" and rec1["scopes"] == 8 and rec2["mode"] == "float" and rec2["left"] >= 0 and rec2["top"] >= 0 and rec2["right"] <= rec2["vw"] + 1 and rec2["bottom"] <= rec2["vh"] + 1 and rec2["scopes"] == 8
            checks.add("v2-malformed-storage-recovery", rec_ok, "malformed/invalid localStorage falls back safely and keeps panel in viewport", json.dumps({"badJson": rec1, "badFloat": rec2}))
            checks.add("v2-malformed-storage-no-errors", len(errors) == 0, "no runtime errors with malformed localStorage", json.dumps(errors[:3]))
            page.close()

            # mid-drag dispose cleans all drag listeners (incl. blur/lostpointercapture)
            page, errors = new_page(browser, 1440, 900, "turns=8")
            page.evaluate("""() => { window.__smDragAudit = {add:{},remove:{}}; for (const k of ['pointermove','pointerup','pointercancel','blur','lostpointercapture']) { const a=window.addEventListener.bind(window), r=window.removeEventListener.bind(window); window.addEventListener = function(type, fn, opts){ if (k===type) window.__smDragAudit.add[type]=(window.__smDragAudit.add[type]||0)+1; return a(type, fn, opts); }; window.removeEventListener = function(type, fn, opts){ if (k===type) window.__smDragAudit.remove[type]=(window.__smDragAudit.remove[type]||0)+1; return r(type, fn, opts); }; } }""")
            box = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const t=h.shadowRoot.querySelector('.title'); const r=t.getBoundingClientRect(); return {x:r.left+30, y:r.top+r.height/2}; }""")
            page.mouse.move(box["x"], box["y"]); page.mouse.down(); page.mouse.move(box["x"] - 100, box["y"] + 40, steps=4); page.wait_for_timeout(80)
            mid = page.evaluate("""() => { window.__dshSessionMinimapV1.dispose(); return {audit: window.__smDragAudit, host: !!document.getElementById('dsh-session-minimap')}; }""")
            page.mouse.up(); page.wait_for_timeout(160)
            mid_ok = mid["host"] is False and all(mid["audit"]["add"].get(k, 0) == mid["audit"]["remove"].get(k, 0) and mid["audit"]["add"].get(k, 0) >= 1 for k in ("pointermove", "pointerup", "pointercancel", "blur", "lostpointercapture"))
            checks.add("v2-mid-drag-dispose-cleanup", mid_ok, "mid-drag dispose removes pointermove/up/cancel + blur/lostpointercapture listeners and host", json.dumps(mid))
            checks.add("v2-mid-drag-dispose-no-errors", len(errors) == 0, "no runtime errors during mid-drag dispose", json.dumps(errors[:3]))
            page.close()

            # dispose clears jump timer + pin/flash timers + pending rAF
            page, errors = new_page(browser, 1440, 900, "turns=8")
            timer_audit = page.evaluate("""() => {
                window.__smTimerAudit = {timers:new Set(), rafs:new Set()};
                const st=window.setTimeout.bind(window), ct=window.clearTimeout.bind(window), rq=window.requestAnimationFrame.bind(window), cq=window.cancelAnimationFrame.bind(window);
                window.setTimeout=function(fn,ms){ const id=st(function(){ try{ window.__smTimerAudit.timers.delete(id); }catch(e){} if (typeof fn==='function') fn.apply(this, arguments); }, ms); window.__smTimerAudit.timers.add(id); return id; };
                window.clearTimeout=function(id){ window.__smTimerAudit.timers.delete(id); return ct(id); };
                window.requestAnimationFrame=function(fn){ const id=rq(function(t){ window.__smTimerAudit.rafs.delete(id); return fn(t); }); window.__smTimerAudit.rafs.add(id); return id; };
                window.cancelAnimationFrame=function(id){ window.__smTimerAudit.rafs.delete(id); return cq(id); };
                const root=document.getElementById('dsh-session-minimap').shadowRoot;
                const edge=root.querySelector('[data-sm-scope][data-turn="5"] [data-sm-edge="start"]');
                edge.click();
                const before={timers: window.__smTimerAudit.timers.size, rafs: window.__smTimerAudit.rafs.size};
                window.__dshSessionMinimapV1.dispose();
                return {before: before, afterTimers: window.__smTimerAudit.timers.size, afterRafs: window.__smTimerAudit.rafs.size};
            }""")
            checks.add("v2-dispose-clears-timers", timer_audit["before"]["timers"] >= 2 and timer_audit["afterTimers"] == 0 and timer_audit["afterRafs"] == 0, "dispose clears pending jump/pin/flash timers and rAF", json.dumps(timer_audit))
            checks.add("v2-dispose-clears-timers-no-errors", len(errors) == 0, "no runtime errors while auditing timer cleanup", json.dumps(errors[:3]))
            page.close()

            # 1MB single text node stays bounded and fast
            page, errors = new_page(browser, 1440, 900, "turns=8")
            big = page.evaluate("""() => {
                const huge = 'x'.repeat(1000000) + ' END';
                const u = document.querySelector('[data-chat-flow-kind="user"][data-chat-turn="1"] .t');
                const a = document.querySelector('[data-chat-flow-kind="assistant-step"][data-chat-turn="1"] .t');
                if (u) u.textContent = huge;
                if (a) a.textContent = huge;
                const t0 = performance.now();
                window.__dshSessionMinimapV1.refresh();
                const ms = performance.now() - t0;
                const root = document.getElementById('dsh-session-minimap').shadowRoot;
                const sc = root.querySelector('[data-sm-scope][data-turn="1"]');
                return {ms: ms, promptLen: sc ? (sc.innerText||'').length : -1, scopeText: sc ? (sc.innerText||'').replaceAll(String.fromCharCode(10), ' ').replaceAll(String.fromCharCode(9), ' ').replace(/ +/g, ' ').slice(0,240) : ''};
            }""")
            page.wait_for_timeout(120)
            page.locator('[data-sm-scope][data-turn="1"]').hover(); page.wait_for_timeout(200)
            big_tip = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const tip=root.querySelector('[data-sm-tooltip]'); const txt=(tip.innerText||'').replaceAll(String.fromCharCode(10),' ').replaceAll(String.fromCharCode(9),' ').replace(/ +/g,' ').trim(); return {tipLen: txt.length, sample: txt.slice(0,220), hasNoEnd: txt.indexOf('END') === -1}; }""")
            big_ok = big["ms"] <= 500 and big["promptLen"] > 0 and len(big["scopeText"]) <= 400 and big_tip["tipLen"] <= 700 and big_tip["hasNoEnd"]
            checks.add("v2-long-text-budget", big_ok, "1MB prompt/reply text stays bounded in preview/tooltip and refresh stays under 500ms", json.dumps({"refreshMs": round(big["ms"], 2), "scopeTextLen": len(big["scopeText"]), "tip": big_tip}, ensure_ascii=False))
            checks.add("v2-long-text-no-errors", len(errors) == 0, "no runtime errors with 1MB text nodes", json.dumps(errors[:3]))
            page.close()

            # dark theme contrast (UX R1 B7)
            page, errors = new_page(browser, 1440, 900, "turns=8")
            page.emulate_media(color_scheme="dark")
            page.reload(wait_until="load"); page.wait_for_timeout(450)
            page.locator('[data-sm-scope][data-turn="1"]').hover(); page.wait_for_timeout(200)
            dark_info = page.evaluate("""() => {
                const root=document.getElementById('dsh-session-minimap').shadowRoot;
                const rgb=(s)=>{const p=(s.match(/[0-9]+/g)||[]).slice(0,3).map(Number); return p.length===3?p:[0,0,0];};
                const lum=(c)=>{const f=(v)=>{v/=255; return v<=0.03928? v/12.92 : Math.pow((v+0.055)/1.055,2.4);}; return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]);};
                const ratio=(a,b)=>{const l1=lum(rgb(a)), l2=lum(rgb(b)); return Math.round(((Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05))*100)/100;};
                const cs=(el,p)=>getComputedStyle(el)[p];
                const mapwrap=root.querySelector('.mapwrap'), tip=root.querySelector('.tip-dur'), count=root.querySelector('.count'), empty=root.querySelector('.empty'), scope=root.querySelector('.scope');
                return {countBg:cs(count,'backgroundColor'), mapBg:cs(mapwrap,'backgroundColor'), scopeBg:cs(scope,'backgroundColor'), countContrast:ratio(cs(count,'color'),cs(count,'backgroundColor')), emptyContrast:ratio(cs(empty,'color'),cs(mapwrap,'backgroundColor')), tipContrast:ratio(cs(tip,'color'),cs(tip,'backgroundColor'))};
            }""")
            dark_ok = dark_info["countContrast"] >= 4.5 and dark_info["emptyContrast"] >= 4.5 and dark_info["tipContrast"] >= 4.5 and dark_info["mapBg"] != "rgb(251, 253, 255)"
            checks.add("v2-dark-theme-contrast", dark_ok, "dark theme uses dark surfaces and WCAG AA contrast for count/empty/tip-dur", json.dumps(dark_info))
            checks.add("v2-dark-theme-no-errors", len(errors) == 0, "no runtime errors in dark color scheme", json.dumps(errors[:3]))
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
            dense_info = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const scopes=[...root.querySelectorAll('[data-sm-scope]')]; const sizes={}; let promptVisible=0, minH=1e9; for(const s of scopes){ const sz=s.getAttribute('data-size')||'?'; sizes[sz]=(sizes[sz]||0)+1; const h=s.getBoundingClientRect().height; if(h<minH) minH=h; const body=s.querySelector('.body'); if(body && body.getBoundingClientRect().height>0 && (s.querySelector('.prev.prompt')||{}).textContent) promptVisible++; } return {sizes, promptVisible, minH: Math.round(minH*10)/10}; }""")
            checks.add("v2-dense-mid-blocks", dense_info["sizes"].get("tiny", 0) == 0 and dense_info["promptVisible"] >= 200 and dense_info["minH"] >= 60, "200-turn dense blocks are mid/tall with visible prompt previews (no tiny fallback)", json.dumps(dense_info))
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
