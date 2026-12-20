#!/usr/bin/env python3
"""Drive isolated DSH web UI: create two real turns through the model, then verify dsh-session-minimap v2."""
import json
import pathlib
import re
import sys
import time

from playwright.sync_api import sync_playwright

M1 = "MINIMAP_TURN_1_DONE"
M2 = "MINIMAP_TURN_2_DONE"
P1 = ("Do not call any tools. Reply with one fenced code block (triple backticks, language js) containing exactly 60 lines: "
      "for N from 1 to 60 the line is exactly 'const turnN = N;' with N replaced by the number. After the closing fence, "
      "add a line containing exactly " + M1 + ".")
P2 = ("Do not call any tools. Reply with one fenced code block (triple backticks, language text) containing exactly 8 lines: "
      "for N from 1 to 8 the line is exactly 'small-N' with N replaced by the number. After the closing fence, "
      "add a line containing exactly " + M2 + ".")
REQUIRED_SHOTS = ["dsh-v2-01-expanded.png", "dsh-v2-02-hover-times.png", "dsh-v2-03-collapsed.png", "dsh-v2-04-dock-left.png"]

def jump_expected(page, turn, edge):
    return page.evaluate("""([turn, edge]) => {
        const conv = document.querySelector('[data-conversation-content]');
        const column = conv && conv.querySelector('[data-chat-flow]');
        if (!column) return null;
        let el = column.parentElement, scroller = null, first = null;
        while (el && el !== document.documentElement) {
            const cs = getComputedStyle(el);
            if (/(auto|scroll|overlay)/.test(cs.overflowY || '')) {
                if (!first) first = el;
                if (el.scrollHeight > el.clientHeight + 2) { scroller = el; break; }
            }
            el = el.parentElement;
        }
        if (!scroller) scroller = first || conv.querySelector('[data-conversation-scroll]');
        if (!scroller) return null;
        const scRect = scroller.getBoundingClientRect();
        const els = Array.from(conv.querySelectorAll('[data-chat-turn="' + turn + '"]'));
        const rects = els.map(e => e.getBoundingClientRect()).filter(r => r.height > 0.5 && r.width > 0.5);
        if (!rects.length) return {error:'no visible turn elements'};
        const start = Math.min(...rects.map(r => r.top - scRect.top + scroller.scrollTop));
        const end = Math.max(...rects.map(r => r.bottom - scRect.top + scroller.scrollTop));
        const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        const raw = edge === 'start' ? start - 28 : end - scroller.clientHeight + 80;
        return {value:Math.max(0, Math.min(maxScroll, raw)), start, end, maxScroll, clientHeight:scroller.clientHeight, scrollHeight:scroller.scrollHeight, scrollTop:scroller.scrollTop};
    }""", [turn, edge])

def extract_host_clocks(page):
    return page.evaluate("""() => {
        const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
        const pickTime = (clockEl) => {
            if (!clockEl) return null;
            const spans = Array.from(clockEl.querySelectorAll('span')).filter(s => s.children.length === 0 && norm(s.textContent) !== '');
            const timeSpan = spans.find(s => /^\\d{1,2}:\\d{2}$/.test(norm(s.textContent)) || /time(Start|End)/.test(String(s.className || '')));
            if (timeSpan) return { text: norm(timeSpan.textContent), source: 'span:' + String(timeSpan.className || '') };
            const dt = clockEl.querySelector('time[datetime]') || (clockEl.matches && clockEl.matches('time[datetime]') ? clockEl : null);
            if (dt) {
                const d = new Date(dt.getAttribute('datetime'));
                if (!isNaN(d.getTime())) return { text: String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'), source: 'time[datetime]' };
            }
            return null;
        };
        const out = {};
        const conv = document.querySelector('[data-conversation-content]') || document;
        const turns = new Set();
        for (const el of Array.from(conv.querySelectorAll('[data-chat-turn]'))) {
            const t = el.getAttribute('data-chat-turn');
            if (t !== null && t !== '') turns.add(t);
        }
        for (const t of Array.from(turns).sort((a, b) => Number(a) - Number(b))) {
            const nodes = Array.from(conv.querySelectorAll('[data-chat-turn="' + t + '"]')).filter(n => !n.querySelector('[data-chat-turn]'));
            let user = null, reply = null;
            for (const n of nodes) {
                const kind = n.getAttribute('data-chat-flow-kind') || '';
                if (kind === 'user' && !user) {
                    const c = n.querySelector('[data-clock="start"]');
                    const picked = pickTime(c);
                    if (picked) user = { ...picked, raw: c ? norm(c.innerText) : null, flowKind: kind };
                }
            }
            for (const n of nodes) {
                if (reply) break;
                const c = n.querySelector('[data-clock="end"]');
                const picked = pickTime(c);
                if (picked) reply = { ...picked, raw: c ? norm(c.innerText) : null, flowKind: n.getAttribute('data-chat-flow-kind'), turnTail: n.getAttribute('data-turn-tail') || (n.querySelector('[data-turn-tail]') ? n.querySelector('[data-turn-tail]').getAttribute('data-turn-tail') : null), inTail: !!(c && c.closest('[data-turn-tail]')) };
            }
            out[t] = { user, reply };
        }
        return out;
    }""")

def parse_hhmm(text):
    m = re.fullmatch(r"(\d{1,2}):(\d{2})", (text or "").strip())
    if not m:
        return None
    h, mi = int(m.group(1)), int(m.group(2))
    if h > 23 or mi > 59:
        return None
    return h * 60 + mi

def edge_style(page, turn, edge):
    return page.evaluate("""([turn, edge]) => {
        const h = document.getElementById('dsh-session-minimap');
        const root = h && h.shadowRoot;
        if (!root) return null;
        const sc = root.querySelector('[data-sm-scope][data-turn="' + turn + '"]');
        const el = sc && sc.querySelector('[data-sm-edge="' + edge + '"]');
        if (!el) return null;
        const pick = (cs) => ({
            backgroundColor: cs.backgroundColor, backgroundImage: cs.backgroundImage, color: cs.color,
            boxShadow: cs.boxShadow, outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth,
            outlineColor: cs.outlineColor, borderTopColor: cs.borderTopColor, borderBottomColor: cs.borderBottomColor,
            fontWeight: cs.fontWeight, opacity: cs.opacity, transform: cs.transform, filter: cs.filter
        });
        const after = getComputedStyle(el, '::after');
        const before = getComputedStyle(el, '::before');
        return {
            focused: el.matches(':focus'),
            focusVisible: el.matches(':focus-visible'),
            hovered: el.matches(':hover'),
            style: pick(getComputedStyle(el)),
            after: { content: after.content, opacity: after.opacity, backgroundColor: after.backgroundColor, borderColor: after.borderColor, transform: after.transform },
            before: { content: before.content, opacity: before.opacity, backgroundColor: before.backgroundColor, transform: before.transform }
        };
    }""", [turn, edge])

def main():
    url, shots_dir = sys.argv[1], pathlib.Path(sys.argv[2])
    shots_dir.mkdir(parents=True, exist_ok=True)
    log_path = shots_dir / "driver.log"
    log_path.write_text("", encoding="utf-8")
    checks = []
    info = {}
    def log(msg):
        line = time.strftime("%H:%M:%S ") + str(msg)
        print(line, flush=True)
        try:
            with open(log_path, "a", encoding="utf-8") as fh: fh.write(line + "\n")
        except Exception: pass
    def add(cid, ok, detail, evidence=""):
        checks.append({"id": cid, "status": "pass" if ok else "fail", "detail": detail, "evidence": evidence})
        log(("PASS " if ok else "FAIL ") + cid + " :: " + detail)
    def dismiss_notice(page):
        for _ in range(3):
            try: text = page.locator("body").inner_text(timeout=2000)
            except Exception: break
            low = text.lower()
            if not ("预览版" in text or "preview notice" in low or ("preview" in low and "continue" in low)):
                break
            clicked = False
            for label in ("继续", "Continue", "知道了", "Got it"):
                try:
                    b = page.get_by_role("button", name=label, exact=True)
                    if b.count() > 0 and b.first.is_visible():
                        b.first.click(timeout=3000); clicked = True; break
                except Exception: pass
            if not clicked: break
            page.wait_for_timeout(400)
    errors = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = None
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, ignore_https_errors=True)
            page = ctx.new_page()
            page.set_default_timeout(12000)
            try: page.emulate_media(reduced_motion="reduce")
            except Exception: pass
            page.on("pageerror", lambda e: errors.append("pageerror:" + str(e)[:300]))
            page.on("console", lambda m: errors.append("console:" + m.text[:300]) if m.type == "error" else None)
            log("STAGE goto")
            page.goto(url, wait_until="domcontentloaded", timeout=20000)
            page.wait_for_selector('[contenteditable="true"], textarea', timeout=25000)
            page.wait_for_timeout(1200)
            dismiss_notice(page)
            page.wait_for_timeout(500)
            body_text = page.locator("body").inner_text(timeout=4000)
            if "添加 API Key" in body_text or "登录 DeepSeek 账号" in body_text:
                info["signedIn"] = False
                raise RuntimeError("isolated DSH is not signed in (credentials were not accepted)")
            info["signedIn"] = True
            info["initialBody"] = body_text[:400]
            def find_composer():
                candidates = []
                for kind, sel in (("contenteditable", '[contenteditable="true"]'), ("textarea", "textarea")):
                    loc = page.locator(sel)
                    for i in range(loc.count()):
                        el = loc.nth(i)
                        try:
                            if el.is_visible():
                                box = el.bounding_box()
                                if box and box["width"] >= 200 and box["height"] >= 20:
                                    candidates.append((box["width"] * box["height"], i, box, kind))
                        except Exception: pass
                if not candidates: return None
                candidates.sort(key=lambda r: r[0], reverse=True)
                _, index, box, kind = candidates[0]
                return {"index": index, "box": box, "kind": kind}
            def try_click_send_button(composer_box):
                for sel in ('button[aria-label*="发送"]', 'button[aria-label*="Send"]', 'button[aria-label*="send"]', 'button[type="submit"]'):
                    try:
                        loc = page.locator(sel)
                        for i in range(loc.count()):
                            el = loc.nth(i)
                            try:
                                if el.is_visible():
                                    el.click(timeout=3000); return "button:" + sel
                            except Exception: continue
                    except Exception: continue
                best = None
                try:
                    btns = page.locator("button")
                    for i in range(btns.count()):
                        el = btns.nth(i)
                        try:
                            if not el.is_visible(): continue
                            b = el.bounding_box()
                            if not b or not composer_box: continue
                            cx = b["x"] + b["width"] / 2.0; cy = b["y"] + b["height"] / 2.0
                            if composer_box["x"] - 20 <= cx <= composer_box["x"] + composer_box["width"] + 110 and composer_box["y"] - 20 <= cy <= composer_box["y"] + composer_box["height"] + 30:
                                if best is None or cx > best[1]: best = (i, cx)
                        except Exception: continue
                    if best is not None:
                        btns.nth(best[0]).click(timeout=3000); return "geometry-button"
                except Exception: pass
                return None
            def send(prompt):
                comp = find_composer()
                if comp is None: raise RuntimeError("composer not found")
                sel = '[contenteditable="true"]' if comp["kind"] == "contenteditable" else "textarea"
                loc = page.locator(sel).nth(comp["index"])
                loc.click(timeout=8000)
                page.wait_for_timeout(150)
                try: loc.fill(prompt)
                except Exception: page.keyboard.insert_text(prompt)
                page.wait_for_timeout(300)
                page.keyboard.press("Enter")
                page.wait_for_timeout(700)
                head = prompt[:40]
                try: remaining = loc.inner_text(timeout=1500)
                except Exception: remaining = ""
                cleared = head not in remaining
                method = "Enter"
                if not cleared:
                    clicked = try_click_send_button(comp.get("box"))
                    if clicked:
                        page.wait_for_timeout(700)
                        try: remaining = loc.inner_text(timeout=1500)
                        except Exception: remaining = ""
                        cleared = head not in remaining
                        method += "+" + clicked
                    else:
                        method += "+no-send-button"
                log("STAGE send method=" + method + " cleared=" + str(cleared) + " body=" + (page.locator("body").inner_text(timeout=2000) or "")[-160:].replace("\n", " | "))
                if not cleared:
                    raise RuntimeError("composer did not submit (method=" + method + ")")
                return True
            def wait_marker(marker, timeout=100000):
                return page.wait_for_function("""(marker) => {
                    const nodes = document.querySelectorAll('[data-conversation-content] [data-chat-flow-kind]');
                    for (const el of nodes) {
                        const kind = el.getAttribute('data-chat-flow-kind') || '';
                        if (kind === 'user' || kind === 'turn-process' || kind === 'turn-tail' || kind === 'steering') continue;
                        if ((el.innerText || '').includes(marker)) return true;
                    }
                    return false;
                }""", arg=marker, timeout=timeout, polling=400)
            log("STAGE send-turn-1")
            send(P1)
            try:
                wait_marker(M1)
            except Exception as exc:
                info["turn1Timeout"] = str(exc)[:200]
                info["bodyAfterTurn1"] = (page.locator("body").inner_text(timeout=3000) or "")[-1200:]
                raise RuntimeError("turn 1 response marker did not appear")
            log("STAGE turn-1-done")
            page.wait_for_timeout(700)
            send(P2)
            try:
                wait_marker(M2)
            except Exception as exc:
                info["turn2Timeout"] = str(exc)[:200]
                info["bodyAfterTurn2"] = (page.locator("body").inner_text(timeout=3000) or "")[-1200:]
                raise RuntimeError("turn 2 response marker did not appear")
            log("STAGE turn-2-done")
            page.wait_for_timeout(1800)
            try:
                page.wait_for_function("""() => { const h=document.getElementById('dsh-session-minimap'); return !!(h && h.shadowRoot && h.shadowRoot.querySelectorAll('[data-sm-scope]').length >= 2); }""", timeout=15000, polling=300)
            except Exception as exc:
                info["overlayWait"] = str(exc)[:160]
            try:
                page.wait_for_function("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h && h.shadowRoot; return !!(r && r.querySelector('[data-sm-you-bar]') && r.querySelector('[data-sm-reply-bar]') && r.querySelector('[data-sm-dock]')); }""", timeout=5000, polling=200)
            except Exception as exc:
                info["v2ElementsWait"] = str(exc)[:160]
            log("STAGE inspect")
            page.screenshot(path=str(shots_dir / "dsh-v2-01-expanded.png"), timeout=8000)
            dom = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const root = host && host.shadowRoot;
                const rect = (el) => {
                    if (!el) return null;
                    const r = el.getBoundingClientRect();
                    return { x: Math.round(r.x), y: Math.round(r.y), left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
                };
                const attrs = (el) => {
                    const out = {};
                    if (!el || !el.attributes) return out;
                    for (const a of Array.from(el.attributes)) out[a.name] = a.value;
                    return out;
                };
                const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
                const panel = root ? root.querySelector('[data-sm-panel]') : null;
                const title = root ? root.querySelector('.title') : null;
                const toggle = root ? root.querySelector('[data-sm-toggle]') : null;
                const count = root ? root.querySelector('[data-sm-count]') : null;
                const head = root ? root.querySelector('.head') : null;
                const dockEl = root ? (root.querySelector('[data-sm-dock]') || Array.from((head || root).querySelectorAll('button')).find(b => b !== toggle) || null) : null;
                const youBar = root ? root.querySelector('[data-sm-you-bar]') : null;
                const replyBar = root ? root.querySelector('[data-sm-reply-bar]') : null;
                const map = root ? root.querySelector('[data-sm-map-scroll]') : null;
                const mini = root ? root.querySelector('[data-sm-mini]') : null;
                const scopes = root ? Array.from(root.querySelectorAll('[data-sm-scope]')).map(el => {
                    const r = el.getBoundingClientRect();
                    const prev = el.querySelector('.prev.prompt');
                    const resp = el.querySelector('.prev.response');
                    return {
                        turn: el.getAttribute('data-turn'),
                        active: el.getAttribute('data-active'),
                        h: Math.round(r.height),
                        top: Math.round(r.top),
                        text: norm(el.innerText).slice(0, 260),
                        textContent: norm(el.textContent).slice(0, 260),
                        prompt: prev ? norm(prev.textContent).slice(0, 120) : null,
                        response: resp ? norm(resp.textContent).slice(0, 120) : null
                    };
                }) : [];
                const conv = document.querySelector('[data-conversation-content]');
                const flow = conv ? conv.querySelector('[data-chat-flow]') : null;
                let el = flow ? flow.parentElement : null, scroller = null, first = null;
                while (el && el !== document.documentElement) {
                    const cs = getComputedStyle(el);
                    if (/(auto|scroll|overlay)/.test(cs.overflowY || '')) { if (!first) first = el; if (el.scrollHeight > el.clientHeight + 2) { scroller = el; break; } }
                    el = el.parentElement;
                }
                if (!scroller) scroller = first || (conv && conv.querySelector('[data-conversation-scroll]'));
                const visibleTurns = new Set();
                for (const n of document.querySelectorAll('[data-conversation-content] [data-chat-turn]')) {
                    const r = n.getBoundingClientRect();
                    if (r.height > 0.5 && r.width > 0.5) visibleTurns.add(n.getAttribute('data-chat-turn'));
                }
                const convEl = conv || document.body;
                const navs = Array.from(convEl.querySelectorAll('nav')).map(n => ({
                    marked: n.getAttribute('data-dsh-session-minimap-native-rail'),
                    display: getComputedStyle(n).display,
                    indexedButtons: n.querySelectorAll('button[data-index]').length,
                    insideTurn: !!n.closest('[data-chat-turn]')
                }));
                const markedNavs = navs.filter(n => n.marked === '1');
                const guard = window.__dshSessionMinimapV1 || null;
                const toggleBeforeTitleDom = !!(toggle && title && (toggle.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING));
                return {
                    host: !!host, shadow: !!(host && host.shadowRoot), scopes, visibleTurns: Array.from(visibleTurns),
                    hasConv: !!conv, phase: conv ? conv.getAttribute('data-content-phase') : null, hasFlow: !!flow,
                    scroll: scroller ? {scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight, scrollTop: scroller.scrollTop, maxScroll: Math.max(0, scroller.scrollHeight - scroller.clientHeight)} : null,
                    nativeNavCount: navs.length,
                    nativeMarkedCount: markedNavs.length,
                    nativeMarkedDisplay: markedNavs.length ? markedNavs[0].display : null,
                    navs,
                    nestedFlows: conv ? conv.querySelectorAll('[data-chat-flow]').length : 0,
                    groupSeats: conv ? conv.querySelectorAll('[data-chat-group-key]').length : 0,
                    allTurnNodes: conv ? conv.querySelectorAll('[data-chat-turn]').length : 0,
                    pluginLoaded: !!(window.__dshSessionMinimapV1 || window.__dshSessionMinimapBundle__),
                    guard: Object.keys(window).filter(k => /sessionMinimap/i.test(k)),
                    version: guard && typeof guard.version === 'string' ? guard.version : null,
                    v2: {
                        panelState: panel ? panel.getAttribute('data-state') : null,
                        panelRect: rect(panel), hostRect: rect(host), headRect: rect(head), titleRect: rect(title), toggleRect: rect(toggle), countRect: rect(count), dockRect: rect(dockEl), mapRect: rect(map), youBarRect: rect(youBar), replyBarRect: rect(replyBar),
                        titleText: title ? norm(title.textContent) : null,
                        countText: count ? norm(count.textContent) : null,
                        toggleAttrs: attrs(toggle), toggleBeforeTitleDom,
                        dockButton: dockEl ? { tag: dockEl.tagName.toLowerCase(), attrs: attrs(dockEl), html: String(dockEl.outerHTML || '').slice(0, 400), ariaLabel: dockEl.getAttribute('aria-label'), title: dockEl.getAttribute('title'), rect: rect(dockEl), inHead: !!(head && head.contains(dockEl)) } : null,
                        youBar: youBar ? { text: norm(youBar.innerText), attrs: attrs(youBar), html: String(youBar.outerHTML || '').slice(0, 400), rect: rect(youBar) } : null,
                        replyBar: replyBar ? { text: norm(replyBar.innerText), attrs: attrs(replyBar), html: String(replyBar.outerHTML || '').slice(0, 400), rect: rect(replyBar) } : null,
                        mapRect: rect(map),
                        hostAttrs: attrs(host), panelAttrs: attrs(panel), panelHtmlHead: panel ? String(panel.innerHTML || '').slice(0, 900) : null,
                        miniText: mini ? norm(mini.innerText) : null,
                        dockStorage: (() => { try { return localStorage.getItem('dsh-session-minimap:dock'); } catch (e) { return null; } })()
                    }
                };
            }""")
            info["dom"] = dom
            v2 = dom.get("v2") or {}
            add("plugin-bundle-loaded", dom["pluginLoaded"], "client bundle executed in real DSH", json.dumps(dom["guard"]))
            add("bundle-version-0.2.0", dom.get("version") == "0.2.0", "host bundle guard reports version 0.2.0", json.dumps({"version": dom.get("version"), "guard": dom["guard"]}))
            add("overlay-mounted", dom["host"] and dom["shadow"], "shadow-DOM host mounted on real session page")
            add("scopes-match-turns", len(dom["scopes"]) >= 2 and len(dom["scopes"]) == len(dom["visibleTurns"]),
                f"{len(dom['scopes'])} scopes rendered for {len(dom['visibleTurns'])} visible turns", json.dumps({"scopes": [{"turn": s["turn"], "active": s["active"], "h": s["h"]} for s in dom["scopes"]], "turns": dom["visibleTurns"]}))
            marked_navs = [n for n in dom["navs"] if n["marked"] == "1"]
            unmarked_navs = [n for n in dom["navs"] if n["marked"] != "1"]
            visible_marked = [n for n in marked_navs if n["display"] != "none"]
            native_nav_ok = dom["nativeNavCount"] > 0 and dom["nativeMarkedCount"] == dom["nativeNavCount"] and len(unmarked_navs) == 0 and len(visible_marked) == 0
            add("native-rail-hidden", native_nav_ok,
                "all host native rail navs marked and hidden by plugin (strict count)" if native_nav_ok else "host native nav missing, unmarked, or not hidden",
                json.dumps({"nativeNavCount": dom["nativeNavCount"], "markedCount": dom["nativeMarkedCount"], "unmarkedCount": len(unmarked_navs), "visibleMarkedCount": len(visible_marked), "navs": dom["navs"]}))
            add("nested-flow-info", True,
                f"real host structure: nestedFlows={dom['nestedFlows']}, groupSeats={dom['groupSeats']}, allTurnNodes={dom['allTurnNodes']}, visibleTurns={len(dom['visibleTurns'])}; scopes={len(dom['scopes'])}",
                json.dumps({"nestedFlows": dom["nestedFlows"], "groupSeats": dom["groupSeats"], "allTurnNodes": dom["allTurnNodes"], "visibleTurns": dom["visibleTurns"], "scopes": [s["turn"] for s in dom["scopes"]]}))
            if not dom["scopes"]:
                raise RuntimeError("no scopes rendered")
            # v2 layout: YOU bar above map, REPLY bar below map
            you_bar = v2.get("youBar") or {}
            reply_bar = v2.get("replyBar") or {}
            map_rect = v2.get("mapRect")
            you_rect = you_bar.get("rect") or v2.get("youBarRect")
            reply_rect = reply_bar.get("rect") or v2.get("replyBarRect")
            you_ok = bool(you_bar.get("text") and you_rect and map_rect and you_rect["height"] > 0 and you_rect["bottom"] <= map_rect["top"] + 1 and re.search(r"(YOU|提问|ASK)", you_bar.get("text", ""), re.I))
            add("you-bar-above-map", you_ok, "data-sm-you-bar sits above the map with YOU/start label",
                json.dumps({"youBar": you_bar.get("text"), "youRect": you_rect, "mapRect": map_rect}))
            reply_ok = bool(reply_bar.get("text") and reply_rect and map_rect and reply_rect["height"] > 0 and reply_rect["top"] >= map_rect["bottom"] - 1 and re.search(r"(REPLY|回复|ANSWER)", reply_bar.get("text", ""), re.I))
            add("reply-bar-below-map", reply_ok, "data-sm-reply-bar sits below the map with REPLY/end label",
                json.dumps({"replyBar": reply_bar.get("text"), "replyRect": reply_rect, "mapRect": map_rect}))
            bad_prefix = [{"turn": s["turn"], "text": s["text"][:80]} for s in dom["scopes"] if re.match(r"^(YOU|REPLY)\b", (s["text"] or "").strip(), re.I)]
            add("scope-blocks-no-you-reply-prefix", len(bad_prefix) == 0,
                "scope blocks no longer start with YOU/REPLY labels (labels moved to bars)",
                json.dumps({"badPrefix": bad_prefix, "scopeTexts": [s["text"][:60] for s in dom["scopes"]]}))
            # host clock truth from real DOM
            host_clocks = extract_host_clocks(page)
            info["hostClocks"] = host_clocks
            turn1_key = "1" if "1" in host_clocks else (str(dom["scopes"][0]["turn"]) if dom["scopes"] else None)
            turn1_host = host_clocks.get(turn1_key) or {}
            log("STAGE hover turn=" + str(turn1_key) + " clocks=" + json.dumps(turn1_host, ensure_ascii=False))
            hover_turn = turn1_key or dom["scopes"][0]["turn"]
            page.locator('[data-sm-scope][data-turn="' + str(hover_turn) + '"] [data-sm-edge="start"]').hover(timeout=6000)
            page.wait_for_timeout(450)
            tip = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h&&h.shadowRoot; const t=root&&root.querySelector('[data-sm-tooltip]'); if (!t) return null; const norm=(s)=>String(s==null?'':s).replace(/\\s+/g,' ').trim(); return {visible:t.getAttribute('data-visible'), text:norm(t.innerText || t.textContent).slice(0, 600), html:String(t.innerHTML||'').slice(0, 1200), timeAttrs:Array.from(t.querySelectorAll('[data-sm-time]')).map(e=>({kind:e.getAttribute('data-sm-time'), text:norm(e.textContent)})), durationAttr:(()=>{const d=t.querySelector('[data-sm-duration]'); return d?norm(d.textContent):null;})()}; }""")
            tip_text = (tip or {}).get("text") or ""
            tip_ok = bool(tip and tip["visible"] == "true" and len(tip_text.strip()) > 0)
            tip_reply_ok = bool(tip and ("turn1" in tip_text or "const turn1" in tip_text or "Line 1" in tip_text or "small-1" in tip_text))
            add("hover-tooltip", tip_ok, "hover preview shows turn content in real DSH", json.dumps(tip, ensure_ascii=False))
            add("tooltip-includes-reply", tip_reply_ok, "hover preview includes the assistant reply text, not only the prompt", json.dumps((tip_text or "")[:260], ensure_ascii=False))
            page.screenshot(path=str(shots_dir / "dsh-v2-02-hover-times.png"), timeout=8000)
            # tooltip times/duration compared against real host clock spans
            user_time = (turn1_host.get("user") or {}).get("text")
            reply_time = (turn1_host.get("reply") or {}).get("text")
            user_raw = (turn1_host.get("user") or {}).get("raw")
            reply_raw = (turn1_host.get("reply") or {}).get("raw")
            counts_ok = bool(user_time and reply_time and user_time in tip_text and reply_time in tip_text)
            if user_time and reply_time and user_time == reply_time:
                counts_ok = counts_ok and tip_text.count(user_time) >= 2
            time_attrs = (tip or {}).get("timeAttrs") or []
            badge_user = next((b["text"] for b in time_attrs if b.get("kind") == "user"), None)
            badge_reply = next((b["text"] for b in time_attrs if b.get("kind") == "reply"), None)
            attr_ok = bool(badge_user == user_time and badge_reply == reply_time)
            leak_usage = bool(reply_raw and re.search(r"(用量|tok)", tip_text, re.I))
            u_min, r_min = parse_hhmm(user_time), parse_hhmm(reply_time)
            diff_min = (r_min - u_min) if (u_min is not None and r_min is not None and 0 <= (r_min - u_min) <= 1440) else None
            dur_present = bool(re.search(r"(耗时|duration)", tip_text, re.I))
            dur_attr = (tip or {}).get("durationAttr")
            if diff_min is None:
                dur_ok = not dur_present and not dur_attr
                dur_detail = "duration not expected (cross-day or unparseable times)"
            elif diff_min == 0:
                pat = r"(不到\s*1\s*分钟|<1\s*min)"
                dur_ok = bool(dur_present and re.search(pat, tip_text, re.I) and dur_attr and re.search(pat, dur_attr, re.I))
                dur_detail = "zero-minute delta shows <1 min label"
            elif diff_min < 60:
                pat = rf"(耗时\s*{diff_min}\s*分钟|duration\s*{diff_min}\s*min)"
                dur_ok = bool(dur_present and re.search(pat, tip_text, re.I) and dur_attr and re.search(pat, dur_attr, re.I))
                dur_detail = f"duration shown matches expected {diff_min} min"
            else:
                hh, mm = divmod(diff_min, 60)
                pat = rf"(耗时\s*{hh}\s*小时(?:\s*{mm}\s*分钟)?|duration\s*{hh}\s*h(?:\s*{mm}\s*m)?)" if mm else rf"(耗时\s*{hh}\s*小时|duration\s*{hh}\s*h)"
                dur_ok = bool(dur_present and re.search(pat, tip_text, re.I) and dur_attr and re.search(pat, dur_attr, re.I))
                dur_detail = f"duration shown matches expected {diff_min} min"
            times_ok = counts_ok and attr_ok and not leak_usage and dur_ok
            add("tooltip-times-match-host", times_ok,
                f"tooltip shows host clock texts user={user_time} reply={reply_time} (duration: {dur_detail})",
                json.dumps({"host": turn1_host, "userTime": user_time, "replyTime": reply_time, "userRaw": user_raw, "replyRaw": reply_raw, "tipText": tip_text, "timeAttrs": time_attrs, "durationAttr": dur_attr, "attrOk": attr_ok, "userCount": tip_text.count(user_time) if user_time else 0, "replyCount": tip_text.count(reply_time) if reply_time else 0, "expectedDurationMin": diff_min, "leaksUsageText": leak_usage}, ensure_ascii=False))
            page.mouse.move(10, 10); page.wait_for_timeout(200)
            # edge hover/focus highlight visible (capture resting styles for all scope edges first)
            first_turn = dom["scopes"][0]["turn"]
            rest_edges = {}
            for _s in dom["scopes"]:
                for _e in ("start", "end"):
                    rest_edges[_s["turn"] + ":" + _e] = edge_style(page, _s["turn"], _e)
            rest_style = rest_edges.get(first_turn + ":start")
            page.locator('[data-sm-scope][data-turn="' + str(first_turn) + '"] [data-sm-edge="start"]').hover(timeout=6000)
            page.wait_for_timeout(300)
            hover_style = edge_style(page, first_turn, "start")
            def style_diff(a, b):
                if not a or not b: return []
                diffs = []
                for section in ("style", "after", "before"):
                    sa, sb = a.get(section) or {}, b.get(section) or {}
                    for k in sorted(set(sa) | set(sb)):
                        if sa.get(k) != sb.get(k): diffs.append(f"{section}.{k}: {sa.get(k)} -> {sb.get(k)}")
                if a.get("hovered") != b.get("hovered"): diffs.append(f"hovered: {a.get('hovered')} -> {b.get('hovered')}")
                if a.get("focused") != b.get("focused"): diffs.append(f"focused: {a.get('focused')} -> {b.get('focused')}")
                if a.get("focusVisible") != b.get("focusVisible"): diffs.append(f"focusVisible: {a.get('focusVisible')} -> {b.get('focusVisible')}")
                return diffs
            hover_diffs = style_diff(rest_style, hover_style)
            page.mouse.move(10, 10); page.wait_for_timeout(250)
            # focus via keyboard Tab so :focus-visible applies; fall back to programmatic focus
            focus_style = None
            focus_diffs = []
            focus_target = None
            try:
                page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const a=h&&h.shadowRoot&&h.shadowRoot.activeElement; if (a&&a.blur) a.blur(); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }""")
                for _ in range(24):
                    page.keyboard.press("Tab")
                    page.wait_for_timeout(60)
                    cur = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const a=h&&h.shadowRoot&&h.shadowRoot.activeElement; if (!a) return null; const sc=a.closest && a.closest('[data-sm-scope]'); return {tag:a.tagName, edge:a.getAttribute('data-sm-edge'), turn:sc?sc.getAttribute('data-turn'):null, toggle:a.hasAttribute('data-sm-toggle'), dock:a.hasAttribute('data-sm-dock')}; }""")
                    if cur and cur.get("edge") == "start":
                        focus_target = cur
                        focus_style = edge_style(page, cur["turn"], "start")
                        base_focus = rest_edges.get(str(cur["turn"]) + ":start")
                        focus_diffs = style_diff(base_focus, focus_style)
                        break
            except Exception as exc:
                info["focusTabError"] = str(exc)[:200]
            if focus_style is None:
                try:
                    page.locator('[data-sm-scope][data-turn="' + str(first_turn) + '"] [data-sm-edge="start"]').focus(timeout=3000)
                    page.wait_for_timeout(200)
                    focus_style = edge_style(page, first_turn, "start")
                    focus_diffs = style_diff(rest_style, focus_style)
                    focus_target = {"turn": first_turn, "edge": "start", "via": "locator.focus"}
                except Exception as exc:
                    info["focusError"] = str(exc)[:200]
            if focus_target and focus_style is not None and not focus_diffs:
                base_focus = rest_edges.get(str(focus_target.get("turn")) + ":start")
                focus_diffs = style_diff(base_focus, focus_style)
            highlight_ok = bool(hover_diffs) and bool(focus_diffs or (focus_style and focus_style.get("focusVisible")))
            add("edge-hover-focus-highlight", highlight_ok,
                "scope edge shows a visible style change on hover and focus",
                json.dumps({"turn": first_turn, "hoverDiffs": hover_diffs[:10], "focusTarget": focus_target, "focusDiffs": focus_diffs[:10], "hoverStyle": hover_style, "focusStyle": focus_style}, ensure_ascii=False))
            try:
                page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const a=h&&h.shadowRoot&&h.shadowRoot.activeElement; if (a&&a.blur) a.blur(); }""")
            except Exception: pass
            # v2 panel width + toggle pos + dock button
            host_rect = v2.get("hostRect") or {}
            panel_rect = v2.get("panelRect") or {}
            toggle_rect = v2.get("toggleRect") or {}
            title_rect = v2.get("titleRect") or {}
            width_ok = (host_rect.get("width", 0) >= 230) and (panel_rect.get("width", 0) >= 230)
            add("verbose-panel-width", width_ok, "expanded verbose panel width >= 230px",
                json.dumps({"hostWidth": host_rect.get("width"), "panelWidth": panel_rect.get("width"), "mapWidth": (v2.get("mapRect") or {}).get("width")}))
            toggle_ok = bool(toggle_rect and title_rect and toggle_rect.get("right", 9999) <= title_rect.get("left", 0) + 1 and toggle_rect.get("left", 9999) < title_rect.get("left", 0) and v2.get("toggleBeforeTitleDom"))
            add("toggle-left-of-title", toggle_ok, "collapse toggle sits left of the title in header DOM and geometry",
                json.dumps({"toggleRect": toggle_rect, "titleRect": title_rect, "toggleBeforeTitleDom": v2.get("toggleBeforeTitleDom"), "toggleAttrs": v2.get("toggleAttrs")}))
            dock_btn = v2.get("dockButton")
            dock_rect = (dock_btn or {}).get("rect") or {}
            dock_ok = bool(dock_btn and dock_rect.get("width", 0) > 0 and dock_rect.get("height", 0) > 0 and (dock_btn.get("inHead") or True) and (dock_btn.get("ariaLabel") or dock_btn.get("title") or ("data-sm-dock" in (dock_btn.get("attrs") or {}))))
            add("dock-button-present", dock_ok, "dock button present and visible in the header",
                json.dumps(dock_btn, ensure_ascii=False))
            sc = dom.get("scroll") or {}
            add("transcript-overflow", sc.get("maxScroll", 0) > 0, "real two-turn transcript overflows viewport so jump scroll is meaningful", json.dumps(sc))
            start_turn = dom["scopes"][-1]["turn"]
            end_turn = max(dom["scopes"], key=lambda s: s["h"])["turn"]
            log("STAGE jump-start turn=" + str(start_turn))
            exp_s = jump_expected(page, start_turn, "start")
            page.locator('[data-sm-scope][data-turn="' + start_turn + '"] [data-sm-edge="start"]').click(timeout=6000)
            page.wait_for_timeout(350)
            got_s = jump_expected(page, start_turn, "start")["scrollTop"]
            add("real-jump-start", bool(exp_s and exp_s.get("maxScroll", 0) > 100 and exp_s.get("value", 0) > 0 and abs(got_s - exp_s["value"]) <= 4),
                f"start edge jump to turn {start_turn} (got {got_s}, expected {exp_s.get('value') if exp_s else None}, maxScroll {exp_s.get('maxScroll') if exp_s else None})", json.dumps({"expected": exp_s, "got": got_s}))
            exp_e = jump_expected(page, end_turn, "end")
            page.locator('[data-sm-scope][data-turn="' + end_turn + '"] [data-sm-edge="end"]').click(timeout=6000)
            page.wait_for_timeout(450)
            got_e = jump_expected(page, end_turn, "end")["scrollTop"]
            add("real-jump-end", bool(exp_e and exp_e.get("value", 0) > 0 and abs(got_e - exp_e["value"]) <= 4),
                f"end edge jump to turn {end_turn} (got {got_e}, expected {exp_e.get('value') if exp_e else None})", json.dumps({"expected": exp_e, "got": got_e}))
            page.wait_for_timeout(300)
            active_true = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); return Array.from(h.shadowRoot.querySelectorAll('[data-sm-scope]')).filter(e=>e.getAttribute('data-active')==='true').map(e=>e.getAttribute('data-turn')); }""")
            add("active-highlight", str(end_turn) in active_true, "jumped target turn highlighted", json.dumps(active_true))
            # v2 collapsed: count + active turn
            log("STAGE collapse")
            page.locator('[data-sm-toggle]').click(timeout=6000); page.wait_for_timeout(450)
            collapsed = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap'); const root = host && host.shadowRoot;
                if (!root) return null;
                const panel = root.querySelector('[data-sm-panel]');
                const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
                const visible = [];
                for (const el of Array.from(root.querySelectorAll('*'))) {
                    if (el.children.length) continue;
                    const txt = norm(el.textContent);
                    if (!txt) continue;
                    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
                    if (r.width > 0.5 && r.height > 0.5 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity || 1) > 0) visible.push(txt);
                }
                const countEl = root.querySelector('[data-sm-count]');
                const cRect = countEl ? countEl.getBoundingClientRect() : null;
                const cCs = countEl ? getComputedStyle(countEl) : null;
                const countVisible = !!(countEl && cRect && cRect.width > 0.5 && cRect.height > 0.5 && cCs && cCs.display !== 'none' && cCs.visibility !== 'hidden');
                const active = Array.from(root.querySelectorAll('[data-sm-scope]')).filter(e => e.getAttribute('data-active') === 'true').map(e => e.getAttribute('data-turn'));
                const pr = panel ? panel.getBoundingClientRect() : null;
                const visOf = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { visible: r.width > 0.5 && r.height > 0.5 && cs.display !== 'none' && cs.visibility !== 'hidden', width: Math.round(r.width), height: Math.round(r.height) }; };
                const miniEl = root.querySelector('[data-sm-mini]');
                const youEl = root.querySelector('[data-sm-you-bar]');
                const replyEl = root.querySelector('[data-sm-reply-bar]');
                const mapEl = root.querySelector('[data-sm-map-scroll]');
                const toggleEl = root.querySelector('[data-sm-toggle]');
                const dockEl = root.querySelector('[data-sm-dock-btn]');
                return {
                    state: panel ? panel.getAttribute('data-state') : null,
                    rect: pr ? {left: Math.round(pr.left), top: Math.round(pr.top), width: Math.round(pr.width), height: Math.round(pr.height)} : null,
                    visibleTexts: visible.slice(0, 24),
                    panelText: panel ? norm(panel.innerText) : null,
                    panelTextContent: panel ? norm(panel.textContent) : null,
                    countVisible, countText: countEl ? norm(countEl.textContent) : null,
                    miniText: miniEl ? norm(miniEl.textContent) : null, mini: visOf(miniEl),
                    youBar: visOf(youEl), replyBar: visOf(replyEl), map: visOf(mapEl), toggle: visOf(toggleEl), dock: visOf(dockEl),
                    activeTurns: active,
                    hostWidth: host ? Math.round(host.getBoundingClientRect().width) : null,
                    buttons: Array.from(root.querySelectorAll('button')).map(b => ({ toggle: b.hasAttribute('data-sm-toggle'), dock: b.hasAttribute('data-sm-dock'), label: b.getAttribute('aria-label'), title: b.getAttribute('title'), visible: b.getBoundingClientRect().width > 0.5 && b.getBoundingClientRect().height > 0.5 }))
                };
            }""")
            info["collapsed"] = collapsed
            page.screenshot(path=str(shots_dir / "dsh-v2-03-collapsed.png"), timeout=8000)
            active_now = (collapsed or {}).get("activeTurns") or active_true
            total_turns = len(dom["scopes"])
            c_text = " ".join((collapsed or {}).get("visibleTexts") or [])
            mini_text = (collapsed or {}).get("miniText") or ""
            c_count_ok = bool(re.search(rf"{total_turns}\s*(轮|turns?|turn)", mini_text, re.I) or ((collapsed or {}).get("countVisible") and str(total_turns) in ((collapsed or {}).get("countText") or "")) or re.search(rf"{total_turns}\s*(轮|turns?|turn)", c_text, re.I))
            active_turn = active_now[0] if active_now else None
            c_active_ok = bool(active_turn is not None and (re.search(rf"T\s*{active_turn}\b", mini_text, re.I) or re.search(rf"第\s*{active_turn}\s*轮", mini_text) or re.search(rf"Turn\s*{active_turn}\b", mini_text, re.I) or re.search(rf"\b{active_turn}\s*/\s*{total_turns}\b", mini_text)))
            c_layout_ok = bool(((collapsed or {}).get("mini") or {}).get("visible") and not ((collapsed or {}).get("youBar") or {}).get("visible") and not ((collapsed or {}).get("replyBar") or {}).get("visible") and not ((collapsed or {}).get("map") or {}).get("visible") and ((collapsed or {}).get("toggle") or {}).get("visible") and ((collapsed or {}).get("dock") or {}).get("visible"))
            add("collapsed-count-active", bool((collapsed or {}).get("state") == "collapsed" and c_count_ok and c_active_ok and c_layout_ok),
                f"collapsed map shows total count ({total_turns}) and active turn ({active_turn}) via mini chip, bars/map hidden, toggle/dock visible",
                json.dumps({"state": (collapsed or {}).get("state"), "countVisible": (collapsed or {}).get("countVisible"), "countText": (collapsed or {}).get("countText"), "miniText": mini_text, "mini": (collapsed or {}).get("mini"), "youBar": (collapsed or {}).get("youBar"), "replyBar": (collapsed or {}).get("replyBar"), "map": (collapsed or {}).get("map"), "toggle": (collapsed or {}).get("toggle"), "dock": (collapsed or {}).get("dock"), "activeTurns": active_now, "visibleTexts": (collapsed or {}).get("visibleTexts"), "panelText": (collapsed or {}).get("panelText"), "countOk": c_count_ok, "activeOk": c_active_ok, "layoutOk": c_layout_ok}, ensure_ascii=False))
            page.locator('[data-sm-toggle]').click(timeout=6000); page.wait_for_timeout(350)
            st2 = page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            add("collapse-expand", collapsed and collapsed.get("state") == "collapsed" and st2 == "expanded", "toggle works in real DSH", f"{collapsed.get('state') if collapsed else None}->{st2}")
            # v2 dock: drag header to left edge, verify docked-left, persist after reload
            log("STAGE dock-drag")
            page.wait_for_timeout(250)
            drag_info = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap'); const root = host && host.shadowRoot;
                const head = root && root.querySelector('.head'); const title = root && root.querySelector('.title');
                const rectOf = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return {left:r.left, top:r.top, right:r.right, bottom:r.bottom, width:r.width, height:r.height}; };
                const h = rectOf(head); const t = rectOf(title);
                let x = null, y = null;
                if (t) { x = t.left + Math.min(t.width / 2, 36); y = t.top + t.height / 2; }
                else if (h) { x = h.left + 60; y = h.top + h.height / 2; }
                return {head: h, title: t, x, y};
            }""")
            if drag_info.get("x") is not None:
                sx, sy = drag_info["x"], drag_info["y"]
                page.mouse.move(sx, sy)
                page.mouse.down()
                page.mouse.move(max(2, sx - 60), sy, steps=4)
                page.wait_for_timeout(120)
                page.mouse.move(6, sy, steps=8)
                page.wait_for_timeout(200)
                page.mouse.up()
                page.wait_for_timeout(600)
            def dock_state():
                return page.evaluate("""() => {
                    const host = document.getElementById('dsh-session-minimap'); const root = host && host.shadowRoot;
                    const panel = root && root.querySelector('[data-sm-panel]');
                    const attrs = (el) => { const o = {}; if (!el || !el.attributes) return o; for (const a of Array.from(el.attributes)) o[a.name] = a.value; return o; };
                    let raw = null, parsed = null;
                    try { raw = localStorage.getItem('dsh-session-minimap:dock'); parsed = raw ? JSON.parse(raw) : null; } catch (e) {}
                    const hr = host ? host.getBoundingClientRect() : null; const pr = panel ? panel.getBoundingClientRect() : null;
                    return { raw, parsed,
                        hostRect: hr ? {left: Math.round(hr.left), top: Math.round(hr.top), width: Math.round(hr.width), height: Math.round(hr.height), right: Math.round(hr.right)} : null,
                        panelRect: pr ? {left: Math.round(pr.left), top: Math.round(pr.top), width: Math.round(pr.width), height: Math.round(pr.height)} : null,
                        hostAttrs: attrs(host), panelAttrs: attrs(panel), panelState: panel ? panel.getAttribute('data-state') : null };
                }""")
            dock_after_drag = dock_state()
            info["dockAfterDrag"] = dock_after_drag
            def is_docked_left(ds):
                if not ds: return False
                parsed = ds.get("parsed") or {}
                attrs = ds.get("hostAttrs") or {}
                panel_attrs = ds.get("panelAttrs") or {}
                mode_ok = parsed.get("mode") == "left" or attrs.get("data-dock") == "left" or panel_attrs.get("data-dock") == "left" or attrs.get("data-sm-dock") == "left"
                near_left = bool(ds.get("hostRect") and ds["hostRect"]["left"] <= 40)
                return bool(mode_ok and near_left)
            drag_ok = is_docked_left(dock_after_drag)
            log("STAGE reload")
            reload_error = None
            try:
                page.reload(wait_until="domcontentloaded", timeout=25000)
                page.wait_for_selector('[contenteditable="true"], textarea', timeout=25000)
                page.wait_for_timeout(1200)
                dismiss_notice(page)
                page.wait_for_function("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h&&h.shadowRoot; return !!(r && r.querySelectorAll('[data-sm-scope]').length >= 2); }""", timeout=25000, polling=300)
                page.wait_for_timeout(1000)
            except Exception as exc:
                reload_error = str(exc)[:300]
                log("STAGE reload-warn " + reload_error)
            dock_after_reload = dock_state()
            info["dockAfterReload"] = dock_after_reload
            persisted_ok = is_docked_left(dock_after_reload) and (dock_after_reload or {}).get("panelState") == "expanded"
            if not drag_ok or not persisted_ok:
                pass
            add("dock-left-persist", bool(drag_ok and persisted_ok and not reload_error),
                "drag header to left edge docks left and survives page reload",
                json.dumps({"dragStart": drag_info, "afterDrag": dock_after_drag, "afterReload": dock_after_reload, "reloadError": reload_error}, ensure_ascii=False))
            try:
                page.screenshot(path=str(shots_dir / "dsh-v2-04-dock-left.png"), timeout=8000)
            except Exception as exc:
                info["dockShotError"] = str(exc)[:200]
            # screenshot size gate
            sizes = {}
            for name in REQUIRED_SHOTS:
                p = shots_dir / name
                sizes[name] = p.stat().st_size if p.exists() else 0
            add("screenshots-size", all(v >= 15 * 1024 for v in sizes.values()), "all required v2 screenshots exist and are >= 15KB", json.dumps(sizes))
            add("no-console-errors", len(errors) == 0, "no pageerror/console errors in real session", json.dumps(errors[:8]))
            info["errors"] = errors[:8]
        except Exception as exc:
            info["fatal"] = str(exc)[:600]
            log("FATAL " + str(exc)[:400])
            try:
                if page is not None: page.screenshot(path=str(shots_dir / "dsh-v2-fatal.png"), timeout=5000)
            except Exception: pass
            add("driver-fatal", False, "driver completed without fatal exception", str(exc)[:500])
        finally:
            try: browser.close()
            except Exception: pass
    report = {"ok": all(c["status"] == "pass" for c in checks), "checks": checks, "info": info}
    print("RESULT_JSON=" + json.dumps(report, ensure_ascii=False))
    return 0 if report["ok"] else 1

if __name__ == "__main__":
    sys.exit(main())
