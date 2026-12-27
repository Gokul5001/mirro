"""Browser check: python3 test/browser.py (server must be running with EVAL_HOOKS=1 LLM_MOCK=1)."""
import json, os, sys, time, urllib.request
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:3000")


def call(method, path, token=None, body=None):
    req = urllib.request.Request(BASE + "/api" + path, method=method, data=json.dumps(body).encode() if body else None)
    req.add_header("content-type", "application/json")
    if token:
        req.add_header("authorization", "Bearer " + token)
    return json.load(urllib.request.urlopen(req))


session = call("POST", "/eval/session")
board, owner = session["board_id"], session["owner_token"]
count = lambda: len(call("GET", f"/boards/{board}/objects", owner)["objects"])
errors = []

with sync_playwright() as p:
    browser = p.chromium.launch()

    def open_as(token):
        page = browser.new_context(viewport={"width": 1200, "height": 750}).new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"{BASE}/board/{board}?token={token}")
        page.get_by_text("Live").wait_for()
        return page

    pages = [open_as(session["editor_token"]) for _ in range(6)]
    for i, page in enumerate(pages):
        page.get_by_role("button", name="🗒 Sticky").click()
        page.mouse.click(100 + i * 180, 300)
        page.locator(".stage textarea").fill(f"note from browser {i}")
        page.locator(".stage textarea").press("Escape")
    time.sleep(1)
    assert count() == 6, count()

    # undo only affects the user's own note
    pages[0].get_by_role("button", name="↶ Undo").click()
    pages[0].get_by_role("button", name="↶ Undo").click()
    time.sleep(0.5)
    assert count() == 5, count()
    pages[0].get_by_role("button", name="↷ Redo").click()

    # AI cluster through the UI, then undo
    pages[2].keyboard.press("Escape")
    pages[2].get_by_role("button", name="✨ AI").click()
    pages[2].get_by_role("button", name="Cluster all sticky notes").click()
    pages[2].get_by_role("button", name="Undo this AI edit").wait_for(timeout=15000)
    time.sleep(0.5)
    clustered = count()
    pages[2].screenshot(path="/tmp/clustered.png")
    pages[2].get_by_role("button", name="Undo this AI edit").click()
    time.sleep(0.8)
    assert count() == clustered - 2, (clustered, count())

    viewer = open_as(session["viewer_token"])
    assert viewer.get_by_role("button", name="🗒 Sticky").count() == 0

    # 2,000 objects: load time and panning frame rate
    existing = count()
    pages[3].get_by_role("button", name="✨ AI").wait_for()
    for i in range(2000 - existing):
        call("POST", f"/boards/{board}/objects", owner, {"type": "sticky", "x": (i % 50) * 180, "y": (i // 50) * 180, "text": f"item {i}"})
    fresh = browser.new_context(viewport={"width": 1400, "height": 900}).new_page()
    fresh.on("pageerror", lambda e: errors.append(str(e)))
    start = time.time()
    fresh.goto(f"{BASE}/board/{board}?token={owner}")
    fresh.wait_for_function(
        "() => { const c = document.querySelector('canvas'); if (!c) return false;"
        " const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data;"
        " for (let i = 3; i < d.length; i += 4000) if (d[i]) return true; return false }",
        polling=50,
    )
    print(f"2000-object load: {time.time() - start:.2f}s (local network)")
    for _ in range(8):
        fresh.keyboard.down("Control"); fresh.mouse.move(700, 450); fresh.mouse.wheel(0, 40); fresh.keyboard.up("Control")
    fresh.evaluate("window.__frames = 0; (function f(){ window.__frames++; requestAnimationFrame(f) })()")
    fresh.mouse.move(700, 450)
    t = time.time()
    for i in range(60):
        fresh.mouse.wheel(20 if i < 30 else -20, 10)
    time.sleep(1)
    print(f"panning: {fresh.evaluate('window.__frames') / (time.time() - t):.0f} fps (headless)")
    fresh.screenshot(path="/tmp/many.png")
    browser.close()

assert not errors, errors
print("browser checks passed")
