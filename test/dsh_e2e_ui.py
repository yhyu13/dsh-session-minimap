#!/usr/bin/env python3
"""Drive isolated DSH web UI: create two real turns through the model, then verify dsh-session-minimap."""
import json
import pathlib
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
            log("STAGE inspect")
            page.screenshot(path=str(shots_dir / "dsh-01-session.png"), timeout=8000)
            dom = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const root = host && host.shadowRoot;
                const scopes = root ? Array.from(root.querySelectorAll('[data-sm-scope]')).map(el => ({turn: el.getAttribute('data-turn'), active: el.getAttribute('data-active'), h: Math.round(el.getBoundingClientRect().height)})) : [];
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
                    guard: Object.keys(window).filter(k => /sessionMinimap/i.test(k))
                };
            }""")
            info["dom"] = dom
            add("plugin-bundle-loaded", dom["pluginLoaded"], "client bundle executed in real DSH", json.dumps(dom["guard"]))
            add("overlay-mounted", dom["host"] and dom["shadow"], "shadow-DOM host mounted on real session page")
            add("scopes-match-turns", len(dom["scopes"]) >= 2 and len(dom["scopes"]) == len(dom["visibleTurns"]),
                f"{len(dom['scopes'])} scopes rendered for {len(dom['visibleTurns'])} visible turns", json.dumps({"scopes": dom["scopes"], "turns": dom["visibleTurns"]}))
            marked_ok = dom["nativeNavCount"] > 0 and dom["nativeMarkedCount"] > 0 and dom["nativeMarkedDisplay"] == "none"
            add("native-rail-hidden", marked_ok,
                "host native rail nav marked and hidden by plugin" if marked_ok else "host native nav missing or not marked/hidden",
                json.dumps({"nativeNavCount": dom["nativeNavCount"], "navs": dom["navs"], "markedCount": dom["nativeMarkedCount"], "markedDisplay": dom["nativeMarkedDisplay"]}))
            add("nested-flow-info", True,
                f"real host structure: nestedFlows={dom['nestedFlows']}, groupSeats={dom['groupSeats']}, allTurnNodes={dom['allTurnNodes']}, visibleTurns={len(dom['visibleTurns'])}; scopes={len(dom['scopes'])}",
                json.dumps({"nestedFlows": dom["nestedFlows"], "groupSeats": dom["groupSeats"], "allTurnNodes": dom["allTurnNodes"], "visibleTurns": dom["visibleTurns"], "scopes": [s["turn"] for s in dom["scopes"]]}))
            if not dom["scopes"]:
                raise RuntimeError("no scopes rendered")
            first_turn = dom["scopes"][0]["turn"]
            log("STAGE hover")
            page.locator('[data-sm-scope][data-turn="' + first_turn + '"] [data-sm-edge="start"]').hover(timeout=6000)
            page.wait_for_timeout(350)
            tip = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const t=h.shadowRoot.querySelector('[data-sm-tooltip]'); return t ? {visible:t.getAttribute('data-visible'), text:(t.textContent||'').slice(0,260)} : null; }""")
            tip_ok = bool(tip and tip["visible"] == "true" and len(tip["text"].strip()) > 0)
            tip_reply_ok = bool(tip and ("turn1" in tip["text"] or "const turn1" in tip["text"] or "Line 1" in tip["text"]))
            add("hover-tooltip", tip_ok, "hover preview shows turn content in real DSH", json.dumps(tip, ensure_ascii=False))
            add("tooltip-includes-reply", tip_reply_ok, "hover preview includes the assistant reply text, not only the prompt", json.dumps(tip["text"][:220] if tip else None, ensure_ascii=False))
            page.screenshot(path=str(shots_dir / "dsh-02-hover.png"), timeout=8000)
            page.mouse.move(10, 10); page.wait_for_timeout(150)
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
            page.screenshot(path=str(shots_dir / "dsh-03-jumped-end.png"), timeout=8000)
            active_true = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); return Array.from(h.shadowRoot.querySelectorAll('[data-sm-scope]')).filter(e=>e.getAttribute('data-active')==='true').map(e=>e.getAttribute('data-turn')); }""")
            add("active-highlight", str(end_turn) in active_true, "jumped target turn highlighted", json.dumps(active_true))
            log("STAGE collapse")
            page.locator('[data-sm-toggle]').click(timeout=6000); page.wait_for_timeout(300)
            st1 = page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            page.locator('[data-sm-toggle]').click(timeout=6000); page.wait_for_timeout(300)
            st2 = page.evaluate("document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            add("collapse-expand", st1 == "collapsed" and st2 == "expanded", "toggle works in real DSH", f"{st1}->{st2}")
            add("no-console-errors", len(errors) == 0, "no pageerror/console errors in real session", json.dumps(errors[:8]))
            info["errors"] = errors[:8]
        except Exception as exc:
            info["fatal"] = str(exc)[:600]
            log("FATAL " + str(exc)[:400])
            try:
                if page is not None: page.screenshot(path=str(shots_dir / "dsh-fatal.png"), timeout=5000)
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
