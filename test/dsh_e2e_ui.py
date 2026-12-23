#!/usr/bin/env python3
"""Drive isolated DSH web UI: create two real turns through the model, then verify dsh-session-minimap v3."""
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
REQUIRED_SHOTS = [
    "dsh-v3-01-floating-default.png",
    "dsh-v3-02-tooltip-date.png",
    "dsh-v3-03-search-results.png",
    "dsh-v3-04-minimal.png",
    "dsh-v3-05-collapsed.png",
    "dsh-v4-01-resized.png",
    "dsh-v4-02-preview-hover.png",
    "dsh-v4-03-preview-pinned.png",
]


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
            with open(log_path, "a", encoding="utf-8") as fh:
                fh.write(line + "\n")
        except Exception:
            pass
    def add(cid, ok, detail, evidence=""):
        checks.append({"id": cid, "status": "pass" if ok else "fail", "detail": detail, "evidence": evidence})
        log(("PASS " if ok else "FAIL ") + cid + " :: " + detail)
    def dismiss_notice(page):
        for _ in range(3):
            try:
                text = page.locator("body").inner_text(timeout=2000)
            except Exception:
                break
            low = text.lower()
            if not ("预览版" in text or "preview notice" in low or ("preview" in low and "continue" in low)):
                break
            clicked = False
            for label in ("继续", "Continue", "知道了", "Got it"):
                try:
                    b = page.get_by_role("button", name=label, exact=True)
                    if b.count() > 0 and b.first.is_visible():
                        b.first.click(timeout=3000)
                        clicked = True
                        break
                except Exception:
                    pass
            if not clicked:
                break
            page.wait_for_timeout(400)

    errors = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = None
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, ignore_https_errors=True)
            page = ctx.new_page()
            page.set_default_timeout(12000)
            try:
                page.emulate_media(reduced_motion="reduce")
            except Exception:
                pass
            page.on("pageerror", lambda e: errors.append("pageerror:" + str(e)[:300]))
            page.on("console", lambda m: errors.append("console:" + m.text[:300]) if m.type == "error" else None)
            log("STAGE goto")
            page.goto(url, wait_until="commit", timeout=30000)
            log("STAGE goto-commit")
            page.wait_for_selector('[contenteditable="true"], textarea', timeout=25000)
            log("STAGE composer-found")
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
                        except Exception:
                            pass
                if not candidates:
                    return None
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
                                    el.click(timeout=3000)
                                    return "button:" + sel
                            except Exception:
                                continue
                    except Exception:
                        continue
                best = None
                try:
                    btns = page.locator("button")
                    for i in range(btns.count()):
                        el = btns.nth(i)
                        try:
                            if not el.is_visible():
                                continue
                            b = el.bounding_box()
                            if not b or not composer_box:
                                continue
                            cx = b["x"] + b["width"] / 2.0
                            cy = b["y"] + b["height"] / 2.0
                            if composer_box["x"] - 20 <= cx <= composer_box["x"] + composer_box["width"] + 110 and composer_box["y"] - 20 <= cy <= composer_box["y"] + composer_box["height"] + 30:
                                if best is None or cx > best[1]:
                                    best = (i, cx)
                        except Exception:
                            continue
                    if best is not None:
                        btns.nth(best[0]).click(timeout=3000)
                        return "geometry-button"
                except Exception:
                    pass
                return None

            def send(prompt):
                comp = find_composer()
                if comp is None:
                    raise RuntimeError("composer not found")
                sel = '[contenteditable="true"]' if comp["kind"] == "contenteditable" else "textarea"
                loc = page.locator(sel).nth(comp["index"])
                loc.click(timeout=8000)
                page.wait_for_timeout(150)
                try:
                    loc.fill(prompt)
                except Exception:
                    page.keyboard.insert_text(prompt)
                page.wait_for_timeout(300)
                page.keyboard.press("Enter")
                page.wait_for_timeout(700)
                head = prompt[:40]
                try:
                    remaining = loc.inner_text(timeout=1500)
                except Exception:
                    remaining = ""
                cleared = head not in remaining
                method = "Enter"
                if not cleared:
                    clicked = try_click_send_button(comp.get("box"))
                    if clicked:
                        page.wait_for_timeout(700)
                        try:
                            remaining = loc.inner_text(timeout=1500)
                        except Exception:
                            remaining = ""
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
                page.wait_for_function("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h&&h.shadowRoot; return !!(r && r.querySelectorAll('[data-sm-scope]').length >= 2 && r.querySelector('[data-sm-search]') && r.querySelector('[data-sm-jump]') && r.querySelector('[data-sm-tools]')); }""", timeout=15000, polling=300)
            except Exception as exc:
                info["overlayWait"] = str(exc)[:160]
            log("STAGE inspect")
            page.screenshot(path=str(shots_dir / "dsh-v3-01-floating-default.png"), timeout=8000)

            dom = page.evaluate("""() => {
                const host = document.getElementById('dsh-session-minimap');
                const root = host && host.shadowRoot;
                const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
                const panel = root ? root.querySelector('[data-sm-panel]') : null;
                const scopes = root ? Array.from(root.querySelectorAll('[data-sm-scope]')).map(el => {
                    const r = el.getBoundingClientRect();
                    return { turn: el.getAttribute('data-turn'), active: el.getAttribute('data-active'), loaded: el.getAttribute('data-loaded'), h: Math.round(r.height), top: Math.round(r.top),
                        prompt: norm((el.querySelector('.prev.prompt') || {}).textContent || ''), hasResponse: !!el.querySelector('.prev.response'), hasDuration: !!el.querySelector('.prev.duration') };
                }) : [];
                const conv = document.querySelector('[data-conversation-content]');
                const scroll = conv ? (conv.querySelector('[data-conversation-scroll]') || null) : null;
                const vis = new Set();
                for (const n of (conv ? conv.querySelectorAll('[data-chat-turn]') : [])) { const r = n.getBoundingClientRect(); if (r.height > 0.5 && r.width > 0.5) vis.add(n.getAttribute('data-chat-turn')); }
                const guard = window.__dshSessionMinimapV1 || null;
                const panelRect = host ? host.getBoundingClientRect() : null;
                const convRect = conv ? conv.getBoundingClientRect() : null;
                return {
                    host: !!host, shadow: !!(host && host.shadowRoot),
                    guard: Object.keys(window).filter(k => /sessionMinimap/i.test(k)),
                    version: guard && guard.version,
                    panelState: panel && panel.getAttribute('data-state'),
                    panelDensity: panel && panel.getAttribute('data-density'),
                    panelDock: panel && panel.getAttribute('data-dock'),
                    hostDock: host && host.getAttribute('data-sm-dock'),
                    outline: host && host.getAttribute('data-sm-outline'),
                    countText: root && root.querySelector('[data-sm-count]') && root.querySelector('[data-sm-count]').textContent,
                    scopes, visibleTurns: Array.from(vis),
                    hasYouBar: !!(root && root.querySelector('[data-sm-you-bar]')),
                    hasReplyBar: !!(root && root.querySelector('[data-sm-reply-bar]')),
                    hasTools: !!(root && root.querySelector('[data-sm-tools]')),
                    hasJump: !!(root && root.querySelector('[data-sm-jump]')),
                    hasSearch: !!(root && root.querySelector('[data-sm-search]')),
                    hasDensityBtn: !!(root && root.querySelector('[data-sm-density-btn]')),
                    hasDockBtn: !!(root && root.querySelector('[data-sm-dock-btn]')),
                    youBeforeMap: (() => { const y = root && root.querySelector('[data-sm-you-bar]'); const m = root && root.querySelector('[data-sm-map-scroll]'); return !!(y && m && (y.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING)); })(),
                    replyAfterMap: (() => { const y = root && root.querySelector('[data-sm-reply-bar]'); const m = root && root.querySelector('[data-sm-map-scroll]'); return !!(y && m && (m.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING)); })(),
                    nativeHidden: (() => { const nav = conv && conv.querySelector('nav button[data-index]') ? conv.querySelector('nav button[data-index]').closest('nav') : null; return nav ? { marked: nav.getAttribute('data-dsh-session-minimap-native-rail'), display: getComputedStyle(nav).display } : null; })(),
                    insideConv: !!(panelRect && convRect && panelRect.left >= convRect.left - 1 && panelRect.right <= convRect.right + 1),
                    scroll: scroll ? { scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight, scrollTop: scroll.scrollTop } : null,
                };
            }""")
            info["dom"] = {k: dom.get(k) for k in ("version", "panelState", "panelDensity", "panelDock", "hostDock", "outline", "countText", "scopes", "visibleTurns", "nativeHidden", "insideConv", "scroll")}
            add("plugin-bundle-loaded", bool(dom["host"] and dom["shadow"] and dom["guard"]), "client bundle executed in real DSH", json.dumps(dom["guard"]))
            add("bundle-version-0.4.0", dom.get("version") == "0.4.0", "host bundle guard reports version 0.4.0", json.dumps({"version": dom.get("version"), "guard": dom.get("guard")}))
            add("overlay-mounted", dom["host"] and dom["shadow"], "shadow-DOM host mounted on real session page")
            add("scopes-match-turns", len(dom["scopes"]) >= 2 and len(dom["scopes"]) == len(dom["visibleTurns"]), "loaded scopes match visible turns", json.dumps({"scopes": len(dom["scopes"]), "visible": dom["visibleTurns"]}))
            add("outline-from-host", dom.get("outline") == "outline" and dom.get("countText", "").startswith(str(len(dom["scopes"]))), "real host turnOutline projection consumed (host data-sm-outline=outline)", json.dumps({"outline": dom.get("outline"), "count": dom.get("countText")}))
            add("native-rail-hidden", bool(dom.get("nativeHidden") is None or (dom["nativeHidden"].get("marked") == "1" and dom["nativeHidden"].get("display") == "none")), "native dense rail hidden or absent", json.dumps(dom.get("nativeHidden")))
            add("you-reply-bars", bool(dom["hasYouBar"] and dom["hasReplyBar"] and dom["youBeforeMap"] and dom["replyAfterMap"]), "YOU bar above map, REPLY bar below map")
            add("floating-default", bool(dom.get("panelDock") == "float" and dom.get("hostDock") == "float" and not dom["hasDockBtn"] and dom.get("insideConv")), "panel floats inside conversation by default; no dock button", json.dumps({k: dom.get(k) for k in ("panelDock", "hostDock", "hasDockBtn", "insideConv")}))
            add("tools-present", bool(dom["hasTools"] and dom["hasJump"] and dom["hasSearch"] and dom["hasDensityBtn"]), "Locate & Search section, jump slider, search box, density button present")
            add("default-density-clean", bool(dom.get("panelDensity") == "default" and all(not s["hasResponse"] and not s["hasDuration"] for s in dom["scopes"])), "default density blocks omit response/duration lines", json.dumps(dom["scopes"]))

            # Hover tooltip dates from real turnTimings
            page.locator('[data-sm-scope][data-turn="1"] [data-sm-edge="start"]').hover()
            page.wait_for_timeout(250)
            tip = page.evaluate("""() => {
                const root = document.getElementById('dsh-session-minimap').shadowRoot;
                const t = root.querySelector('[data-sm-tooltip]');
                const u = root.querySelector('[data-sm-time="user"]');
                const r = root.querySelector('[data-sm-time="reply"]');
                const d = root.querySelector('[data-sm-duration]');
                const now = new Date();
                const p2 = n => String(n).padStart(2, '0');
                const today = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate());
                return { visible: t && t.getAttribute('data-visible'), user: u && u.textContent, reply: r && r.textContent, duration: d && d.textContent, text: (t && t.textContent || '').slice(0, 420), today };
            }""")
            info["tooltip"] = tip
            info["debug"] = page.evaluate("""() => { const g=window.__dshSessionMinimapV1; const h=document.getElementById('dsh-session-minimap'); window.__dshSessionMinimapDebug = true; const out = {attr: h && h.getAttribute('data-sm-timings'), debug: g && g.controller && typeof g.controller.debug === 'function' ? g.controller.debug(true) : null}; window.__dshSessionMinimapDebug = false; return out; }""")
            page.screenshot(path=str(shots_dir / "dsh-v3-02-tooltip-date.png"), timeout=8000)
            date_re = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$")
            add("tooltip-real-dates", bool(tip.get("visible") == "true" and date_re.match(tip.get("user") or "") and date_re.match(tip.get("reply") or "") and (tip.get("user") or "").startswith(tip.get("today") + " ")), "tooltip YOU/REPLY show YYYY-MM-DD HH:mm from real turnTimings", json.dumps(tip, ensure_ascii=False))
            add("tooltip-duration", bool(tip.get("duration") and ("耗时" in tip["duration"] or "duration" in tip["duration"])), "tooltip shows duration pill from host timing data", json.dumps(tip.get("duration"), ensure_ascii=False))
            add("tooltip-previews", bool("Do not call any tools" in (tip.get("text") or "")), "tooltip contains real prompt preview", json.dumps((tip.get("text") or "")[:160], ensure_ascii=False))
            # v4: original LEFT fixed floating tooltip; pin docks outside map on the right (fallback left)
            pv = page.evaluate("""() => {
                const root = document.getElementById('dsh-session-minimap').shadowRoot;
                const t = root.querySelector('[data-sm-tooltip]');
                const wrap = root.querySelector('.mapwrap');
                const cs = getComputedStyle(t);
                const r = t.getBoundingClientRect(), mr = wrap.getBoundingClientRect();
                return { visible: t.getAttribute('data-visible'), inMapwrap: !!t.closest('.mapwrap'), position: cs.position,
                         right: Math.round(r.right), mapLeft: Math.round(mr.left),
                         replyLength: ((t.querySelector('[data-sm-preview-text="reply"]') || {}).textContent || '').length,
                         state: (root.querySelector('[data-sm-preview-state]') || {}).textContent || '',
                         tail: t.textContent.includes('MINIMAP_TURN_1_DONE') };
            }""")
            page.screenshot(path=str(shots_dir / "dsh-v4-02-preview-hover.png"), timeout=8000)
            info["v4Preview"] = pv
            add("v4-preview-floating-real", bool(pv["visible"] == "true" and pv["position"] == "fixed" and not pv["inMapwrap"] and pv["right"] <= pv["mapLeft"] + 8 and pv["replyLength"] >= 300), "hover shows the LEFT fixed floating tooltip (outside mapwrap) with >=300 chars of loaded reply text from real DOM", json.dumps({"visible": pv["visible"], "inMapwrap": pv["inMapwrap"], "position": pv["position"], "right": pv["right"], "mapLeft": pv["mapLeft"], "replyLength": pv["replyLength"]}))
            page.locator('[data-sm-tooltip] [data-sm-preview-pin]').click()
            page.mouse.move(5, 5)
            page.wait_for_timeout(350)
            pinned = page.evaluate("""() => {
                const root = document.getElementById('dsh-session-minimap').shadowRoot;
                const p = root.querySelector('[data-sm-pinned-preview]');
                const wrap = root.querySelector('.mapwrap');
                const r = p.getBoundingClientRect(), mr = wrap.getBoundingClientRect();
                return { visible: p.getAttribute('data-visible'), side: p.getAttribute('data-side'),
                         overlap: !(r.right <= mr.left || r.left >= mr.right || r.bottom <= mr.top || r.top >= mr.bottom),
                         state: (p.querySelector('[data-sm-preview-state]') || {}).textContent || '' };
            }""")
            page.screenshot(path=str(shots_dir / "dsh-v4-03-preview-pinned.png"), timeout=8000)
            page.keyboard.press("Escape")
            page.wait_for_timeout(250)
            after_esc = page.evaluate("""() => document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-pinned-preview]').getAttribute('data-visible')""")
            add("v4-preview-pin-close-real", bool(pinned.get("visible") == "true" and pinned.get("side") in ("right", "left") and not pinned.get("overlap") and after_esc == "false"), "pin docks the preview OUTSIDE mapwrap on the side, without overlapping the map; Escape closes it", json.dumps({"pinned": pinned, "afterEsc": after_esc}, ensure_ascii=False))
            r_before = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {w:Math.round(r.width),h:Math.round(r.height)}; }""")
            rb = page.locator('[data-sm-resize]').bounding_box()
            page.mouse.move(rb["x"] + rb["width"] / 2, rb["y"] + rb["height"] / 2)
            page.mouse.down()
            page.mouse.move(rb["x"] + rb["width"] / 2 + 64, rb["y"] + rb["height"] / 2 + 50, steps=6)
            page.wait_for_timeout(150)
            page.mouse.up()
            page.wait_for_timeout(300)
            r_after = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {w:Math.round(r.width), h:Math.round(r.height), stored:localStorage.getItem('dsh-session-minimap:size')}; }""")
            page.screenshot(path=str(shots_dir / "dsh-v4-01-resized.png"), timeout=8000)
            page.locator('[data-sm-resize]').focus()
            page.keyboard.press("Home")
            page.wait_for_timeout(300)
            r_reset = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {w:Math.round(r.width), h:Math.round(r.height), stored:localStorage.getItem('dsh-session-minimap:size')}; }""")
            info["v4Resize"] = {"before": r_before, "after": r_after, "reset": r_reset}
            add("v4-resize-real", bool(r_after["w"] >= r_before["w"] + 45 and r_after["h"] >= r_before["h"] + 30 and r_after.get("stored")), "real DSH: dragging the resize grip grows width & height and persists size", json.dumps(info["v4Resize"]))
            add("v4-resize-reset-real", bool(abs(r_reset["w"] - 224) <= 2 and r_reset["stored"] is None), "Home on the resize grip resets to default 224 width and clears size storage", json.dumps(r_reset))

            # Search: query "turn1" should match the turn 1 response excerpt
            page.locator('[data-sm-search]').fill("turn1")
            page.wait_for_timeout(350)
            sr = page.evaluate("""() => {
                const root = document.getElementById('dsh-session-minimap').shadowRoot;
                const res = Array.from(root.querySelectorAll('[data-sm-search-result]'));
                return { count: root.querySelector('[data-sm-search-count]').textContent, results: res.map(b => ({ turn: b.getAttribute('data-turn'), text: (b.textContent || '').slice(0, 200), marks: Array.from(b.querySelectorAll('mark')).map(m => m.textContent) })) };
            }""")
            info["search"] = sr
            page.screenshot(path=str(shots_dir / "dsh-v3-03-search-results.png"), timeout=8000)
            add("search-finds-turn", bool(len(sr["results"]) >= 1 and any(r["turn"] == "1" for r in sr["results"]) and any(r["marks"] for r in sr["results"])), "search matches turn start/end excerpt and shows highlighted result", json.dumps(sr, ensure_ascii=False))
            before_scroll = page.evaluate("() => { const s=document.querySelector('[data-conversation-content] [data-conversation-scroll]'); return s ? s.scrollTop : null; }")
            if sr["results"]:
                page.locator('[data-sm-search-result][data-turn="1"]').click()
                page.wait_for_timeout(650)
            after_jump = page.evaluate("""() => {
                const root = document.getElementById('dsh-session-minimap').shadowRoot;
                const s = document.querySelector('[data-conversation-content] [data-conversation-scroll]');
                const active = Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e => e.getAttribute('data-turn'));
                const readout = root.querySelector('[data-sm-jump-readout]').textContent;
                return { scrollTop: s ? Math.round(s.scrollTop) : null, active, readout };
            }""")
            add("search-result-jumps", bool("1" in (after_jump.get("active") or [])), "clicking search result jumps to and highlights turn 1", json.dumps({"before": before_scroll, "after": after_jump}))
            # Clear search
            page.locator('[data-sm-search-clear]').click()
            page.wait_for_timeout(200)
            cleared = page.evaluate("() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {value:root.querySelector('[data-sm-search]').value, results:root.querySelectorAll('[data-sm-search-result]').length}; }")
            add("search-clears", bool(cleared["value"] == "" and cleared["results"] == 0), "clear button empties query and results", json.dumps(cleared))

            # Jump slider to turn 2, then back to turn 1
            def set_slider(idx):
                page.evaluate("""(idx) => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const j=root.querySelector('[data-sm-jump]'); j.value=String(idx); j.dispatchEvent(new Event('input',{bubbles:true})); j.dispatchEvent(new Event('change',{bubbles:true})); }""", idx)
                page.wait_for_timeout(500)
                return page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {readout:root.querySelector('[data-sm-jump-readout]').textContent, active:Array.from(root.querySelectorAll('[data-sm-scope][data-active="true"]')).map(e=>e.getAttribute('data-turn')), max:root.querySelector('[data-sm-jump]').max, value:root.querySelector('[data-sm-jump]').value}; }""")
            sl2 = set_slider(1)
            sl1 = set_slider(0)
            add("jump-slider-works", bool("2" in (sl2.get("active") or []) and "1" in (sl1.get("active") or []) and sl2.get("max") == "1" and "T1" in sl1.get("readout", "")), "quick jump slider locates turn 2 and turn 1 and syncs readout", json.dumps({"to2": sl2, "to1": sl1}))

            # Density minimal toggle
            page.locator('[data-sm-density-btn]').click()
            page.wait_for_timeout(350)
            minimal = page.evaluate("""() => {
                const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot;
                return { density: root.querySelector('[data-sm-panel]').getAttribute('data-density'), width: Math.round(h.getBoundingClientRect().width), bodyCount: root.querySelectorAll('.body').length, btn: root.querySelector('[data-sm-density-btn]').textContent, ls: localStorage.getItem('dsh-session-minimap:density') };
            }""")
            add("density-minimal", bool(minimal.get("density") == "minimal" and minimal.get("width") <= 190 and minimal.get("bodyCount") == 0 and minimal.get("ls") == "minimal"), "Minimal density narrows panel and hides block previews", json.dumps(minimal, ensure_ascii=False))
            page.screenshot(path=str(shots_dir / "dsh-v3-04-minimal.png"), timeout=8000)
            page.locator('[data-sm-density-btn]').click()
            page.wait_for_timeout(300)
            density_back = page.evaluate("() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {density: root.querySelector('[data-sm-panel]').getAttribute('data-density'), width: Math.round(document.getElementById('dsh-session-minimap').getBoundingClientRect().width)}; }")
            add("density-default-toggle", bool(density_back.get("density") == "default" and density_back.get("width") >= 210), "density button toggles back to Default", json.dumps(density_back))

            # Highlight computed styles
            highlight = page.evaluate("""() => {
                const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot;
                const active = root.querySelector('[data-sm-scope][data-active="true"]');
                const normal = Array.from(root.querySelectorAll('[data-sm-scope]')).find(e => e.getAttribute('data-active') !== 'true');
                const thumb = root.querySelector('[data-sm-thumb]');
                const you = root.querySelector('[data-sm-you-bar]');
                const reply = root.querySelector('[data-sm-reply-bar]');
                const cs = (el) => el ? getComputedStyle(el) : null;
                const a = cs(active), n = cs(normal), t = cs(thumb), y = cs(you), r = cs(reply);
                return {
                    active: a ? {borderLeftWidth:a.borderLeftWidth, borderLeftColor:a.borderLeftColor, boxShadow:a.boxShadow, background:a.backgroundColor} : null,
                    normal: n ? {borderLeftWidth:n.borderLeftWidth, borderLeftColor:n.borderLeftColor, boxShadow:n.boxShadow} : null,
                    thumb: t ? {display:t.display, borderLeftWidth:t.borderLeftWidth, borderRightWidth:t.borderRightWidth, borderLeftColor:t.borderLeftColor, height: thumb.getBoundingClientRect().height} : null,
                    you: y ? {bg:y.backgroundColor, color:y.color, borderBottomWidth:y.borderBottomWidth} : null,
                    reply: r ? {bg:r.backgroundColor, color:r.color, borderTopWidth:r.borderTopWidth} : null,
                };
            }""")
            info["highlight"] = highlight
            add("active-highlight-strong", bool(highlight["active"] and highlight["active"]["borderLeftWidth"] in ("5px", "4px") and highlight["active"]["boxShadow"] != "none"), "active scope has thick accent border and box-shadow ring", json.dumps(highlight["active"]))
            add("thumb-highlight-strong", bool(highlight["thumb"] and highlight["thumb"]["display"] != "none" and highlight["thumb"]["borderLeftWidth"] == "4px" and highlight["thumb"]["borderRightWidth"] == "4px" and highlight["thumb"]["height"] >= 16), "viewport thumb visible with 4px bracket borders", json.dumps(highlight["thumb"]))
            add("start-end-highlight", bool(highlight["you"] and highlight["reply"] and highlight["you"]["bg"] != highlight["reply"]["bg"] and highlight["you"]["borderBottomWidth"] == "2px" and highlight["reply"]["borderTopWidth"] == "2px"), "START/END bars have vivid distinct backgrounds and 2px dividers", json.dumps({"you": highlight["you"], "reply": highlight["reply"]}))

            # Floating drag + reset + no left dock
            header_box = page.locator('[data-sm-header]').bounding_box()
            before_pos = page.evaluate("() => { const r=document.getElementById('dsh-session-minimap').getBoundingClientRect(); return {x:Math.round(r.left), y:Math.round(r.top)}; }")
            page.mouse.move(header_box["x"] + header_box["width"] / 2, header_box["y"] + header_box["height"] / 2)
            page.mouse.down()
            page.mouse.move(header_box["x"] + header_box["width"] / 2 - 110, header_box["y"] + header_box["height"] / 2 + 50, steps=6)
            page.mouse.up()
            page.wait_for_timeout(300)
            dragged = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {x:Math.round(r.left), y:Math.round(r.top), dock:h.getAttribute('data-sm-dock'), ls:localStorage.getItem('dsh-session-minimap:dock')}; }""")
            page.mouse.dblclick(header_box["x"] + header_box["width"] / 2 - 110, header_box["y"] + header_box["height"] / 2 + 50)
            page.wait_for_timeout(300)
            reset = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const r=h.getBoundingClientRect(); return {x:Math.round(r.left), y:Math.round(r.top), dock:h.getAttribute('data-sm-dock'), ls:localStorage.getItem('dsh-session-minimap:dock')}; }""")
            add("floating-drag-persist", bool(dragged["dock"] == "float" and (dragged["x"] != before_pos["x"] or dragged["y"] != before_pos["y"]) and '"mode":"float"' in (dragged["ls"] or "")), "header drag moves floating panel and persists float position", json.dumps({"before": before_pos, "dragged": dragged}))
            add("floating-reset", bool(reset["dock"] == "float" and reset["x"] == before_pos["x"] and reset["y"] == before_pos["y"]), "double-click header resets floating panel to default position", json.dumps({"reset": reset, "before": before_pos}))

            # Collapse / expand
            page.locator('[data-sm-toggle]').click()
            page.wait_for_timeout(350)
            collapsed = page.evaluate("""() => { const h=document.getElementById('dsh-session-minimap'); const root=h.shadowRoot; return {state:root.querySelector('[data-sm-panel]').getAttribute('data-state'), width:Math.round(h.getBoundingClientRect().width), height:Math.round(h.getBoundingClientRect().height), mini:root.querySelector('[data-sm-mini]').textContent, toolsDisplay:getComputedStyle(root.querySelector('[data-sm-tools]')).display}; }""")
            page.screenshot(path=str(shots_dir / "dsh-v3-05-collapsed.png"), timeout=8000)
            add("collapse-informative", bool(collapsed["state"] == "collapsed" and collapsed["width"] == 148 and collapsed["height"] == 40 and collapsed["mini"].startswith("T") and collapsed["toolsDisplay"] == "none"), "collapsed 148x40 pill shows active/total and hides tools", json.dumps(collapsed, ensure_ascii=False))
            page.locator('[data-sm-toggle]').click()
            page.wait_for_timeout(300)
            expanded = page.evaluate("() => document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-panel]').getAttribute('data-state')")
            add("collapse-expand", expanded == "expanded", "toggle re-expands the panel", expanded)

            # Accessibility labels and search keyboard
            page.locator('[data-sm-search]').fill("no-such-token-xyz")
            page.wait_for_timeout(300)
            no_match = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; return {count:root.querySelector('[data-sm-search-count]').textContent, results:root.querySelectorAll('[data-sm-search-result]').length}; }""")
            add("search-no-match", bool(no_match["results"] == 0 and ("无匹配" in no_match["count"] or "No matches" in no_match["count"])), "search reports no matches cleanly", json.dumps(no_match, ensure_ascii=False))
            page.locator('[data-sm-search]').press("Escape")
            page.wait_for_timeout(200)
            esc_cleared = page.evaluate("() => document.getElementById('dsh-session-minimap').shadowRoot.querySelector('[data-sm-search]').value")
            add("search-escape-clears", esc_cleared == "", "Escape clears the search box")
            a11y = page.evaluate("""() => { const root=document.getElementById('dsh-session-minimap').shadowRoot; const search=root.querySelector('[data-sm-search]'); const jump=root.querySelector('[data-sm-jump]'); const btn=root.querySelector('[data-sm-density-btn]'); return {searchLabel: search.getAttribute('aria-label'), jumpLabel: jump.getAttribute('aria-label'), densityLabel: btn.getAttribute('aria-label'), searchPlaceholder: search.getAttribute('placeholder'), resultsLive: root.querySelector('[data-sm-search-count]').getAttribute('aria-live')}; }""")
            add("a11y-labels", bool(a11y["searchLabel"] and a11y["jumpLabel"] and a11y["densityLabel"] and a11y["resultsLive"] == "polite"), "search/jump/density controls have accessible labels and live results", json.dumps(a11y, ensure_ascii=False))

            # Screenshot size gate
            sizes = {}
            for name in REQUIRED_SHOTS:
                p = shots_dir / name
                sizes[name] = p.stat().st_size if p.exists() else 0
            add("screenshots-size", all(v >= 15 * 1024 for v in sizes.values()), "all five v3 screenshots exist and are >= 15KB", json.dumps(sizes))
            add("no-console-errors", len(errors) == 0, "no pageerror/console errors in real session", json.dumps(errors[:8]))
            info["errors"] = errors[:8]
        except Exception as exc:
            info["fatal"] = str(exc)[:600]
            log("FATAL " + str(exc)[:400])
            try:
                if page is not None:
                    page.screenshot(path=str(shots_dir / "dsh-v3-fatal.png"), timeout=5000)
            except Exception:
                pass
            add("driver-fatal", False, "driver completed without fatal exception", str(exc)[:500])
        finally:
            try:
                browser.close()
            except Exception:
                pass
    report = {"ok": all(c["status"] == "pass" for c in checks), "checks": checks, "info": info}
    print("RESULT_JSON=" + json.dumps(report, ensure_ascii=False))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
