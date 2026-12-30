#!/usr/bin/env python3
"""
Sync locally rebuilt 3D Unboxing HTML ledgers into gosoviet-tablegame/public/unbox/.

Generates:
  - public/unbox/games/<slug>.html    (standalone 3D unboxing pages, injected with back-to-showroom link)
  - public/unbox/manifest.json        (lookup index by drive_id & bgg_id for app.js integration)
  - public/unbox/index.html           (multi-game 3D box shelf showroom at /unbox/)

Usage:
  /home/xingguansu/boardgame/venv/bin/python /home/xingguansu/boardgame/gosoviet-tablegame/scripts/sync_unbox_showroom.py
"""

from __future__ import annotations

import base64
import io
import json
import re
from pathlib import Path
from typing import Any, Dict, List

from PIL import Image

BOARDGAME_ROOT = Path("/home/xingguansu/boardgame")
REBUILT_DIR = BOARDGAME_ROOT / "ledger_workspace" / "rebuilt"
SITE_ROOT = BOARDGAME_ROOT / "gosoviet-tablegame"
UNBOX_DIR = SITE_ROOT / "public" / "unbox"
GAMES_OUT_DIR = UNBOX_DIR / "games"
SEED_JSON = SITE_ROOT / "public" / "data" / "seed_games.json"


def make_slug(name_en: str, fallback: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "-", (name_en or "").strip().lower()).strip("-")
    if len(s) >= 3:
        return s[:48].strip("-")
    return re.sub(r"[^a-zA-Z0-9]+", "-", fallback.lower()).strip("-")[:48] or "game"


def thumb_b64(img_path: Path, max_w: int = 340) -> str:
    try:
        im = Image.open(img_path)
        if im.mode not in ("RGB", "RGBA"):
            im = im.convert("RGBA")
        w, h = im.size
        if w > max_w:
            im = im.resize((max_w, max(1, int(h * max_w / w))), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, format="WEBP", quality=80, method=4)
        return "data:image/webp;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    except Exception:
        return ""


def find_cover_image(game_dir: Path, doc: Dict[str, Any]) -> str:
    assets_dir = game_dir / "assets"
    boards = doc.get("boards_and_tableaus") or []
    for bd in boards:
        lbl = str(bd.get("label") or "").lower()
        rel = bd.get("asset_file") or ""
        if rel and (assets_dir / rel).exists():
            if any(k in lbl for k in ("player", "个人", "主版图", "p1", "cover", "封面")):
                return thumb_b64(assets_dir / rel)
    for bd in boards:
        rel = bd.get("asset_file") or ""
        if rel and (assets_dir / rel).exists():
            return thumb_b64(assets_dir / rel)
    for dk in (doc.get("decks_and_cards") or []):
        for c in (dk.get("cards") or [])[:1]:
            rel = c.get("asset_file") or ""
            if rel and (assets_dir / rel).exists():
                return thumb_b64(assets_dir / rel)
    return ""


def inject_showroom_nav(html_text: str) -> str:
    """Add subtle return links to /unbox/ and eliminate empty src="" modal placeholders."""
    blank_px = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
    html_text = html_text.replace('id="m-front" src=""', f'id="m-front" src="{blank_px}"')
    html_text = html_text.replace('id="m-back" src=""', f'id="m-back" src="{blank_px}"')
    html_text = html_text.replace("IMGS[item.img] || ''", f"IMGS[item.img] || '{blank_px}'")
    html_text = html_text.replace("modalHasBack ? IMGS[item.back_img] : ''", f"modalHasBack ? IMGS[item.back_img] : '{blank_px}'")

    # 1. Add a quiet back-to-showroom bar at top-left of the closed box screen
    nav_css = """
.showroom-float-back {
  position: fixed;
  top: 16px;
  left: 20px;
  z-index: 45;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: rgba(251, 249, 244, 0.88);
  color: #2A241E;
  border: 1px solid #C4B9A5;
  padding: 6px 13px;
  border-radius: 999px;
  font-size: 12.5px;
  text-decoration: none;
  backdrop-filter: blur(8px);
  box-shadow: 0 3px 10px rgba(32,24,15,0.08);
  transition: all .16s;
}
.showroom-float-back:hover {
  background: #241F1B;
  color: #FAF5EB;
  border-color: #241F1B;
}
"""
    if ".showroom-float-back" not in html_text:
        html_text = html_text.replace("</style>", nav_css + "\n</style>", 1)

    float_link = '<a class="showroom-float-back" href="/unbox/">← 返回开盒展厅</a>\n'
    if 'href="/unbox/"' not in html_text:
        html_text = html_text.replace(
            '<section class="unbox-stage" id="unbox-stage">',
            '<section class="unbox-stage" id="unbox-stage">\n  ' + float_link,
            1,
        )
        # Also add a clean "展厅" button inside the top tabletop rail tools
        html_text = html_text.replace(
            '<div class="rail-tools">',
            '<div class="rail-tools">\n      <a class="tool-btn" style="text-decoration:none" href="/unbox/">← 开盒展厅</a>',
            1,
        )
    return html_text


def build_showroom_html(items: List[Dict[str, Any]], total_library_count: int) -> str:
    data_json = json.dumps(items, ensure_ascii=False).replace("</", "<\\/")
    ready_cnt = len(items)
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>GoSoviet 桌游库 · 3D 开盒摆桌展厅</title>
<style>
:root {{
  --bg: #E7DFD1;
  --paper: #FBF9F4;
  --ink: #1F1B16;
  --ink-2: #544D44;
  --muted: #827A6E;
  --line: #DDD5C7;
  --accent: #8E3727;
  --gold: #D4B475;
  --serif: "Songti SC", "STSong", "Noto Serif SC", Georgia, serif;
  --sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
}}
* {{ box-sizing: border-box; }}
body {{
  margin: 0;
  font-family: var(--sans);
  color: var(--ink);
  background: radial-gradient(ellipse at 50% 10%, #F2ECE0 0%, #E3D9C6 65%, #D2C5AE 100%);
  min-height: 100vh;
}}
header {{
  position: sticky;
  top: 0;
  z-index: 40;
  background: rgba(247, 243, 235, 0.94);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--line);
}}
.hdr-in {{
  max-width: 1260px;
  margin: 0 auto;
  padding: 14px 24px;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
}}
.hdr-left {{
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}}
.back-home {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: #241F1B;
  color: #FAF5EB;
  text-decoration: none;
  padding: 7px 14px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  transition: transform .15s, background .15s;
}}
.back-home:hover {{ background: #383028; transform: translateY(-1px); }}
.hdr-in h1 {{ margin: 0; font-family: var(--serif); font-size: 21px; }}
.hdr-sub {{ font-size: 12.5px; color: var(--muted); margin-top: 2px; }}
.search {{
  padding: 7px 12px;
  border: 1px solid #C4B9A5;
  border-radius: 5px;
  background: var(--paper);
  font-size: 13.5px;
  width: 240px;
}}
main {{
  max-width: 1260px;
  margin: 0 auto;
  padding: 32px 24px 80px;
}}
.intro-strip {{
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 14px 18px;
  margin-bottom: 28px;
  background: rgba(251, 249, 244, 0.8);
  border: 1px solid var(--line);
  border-radius: 8px;
  font-size: 13.5px;
  color: var(--ink-2);
}}
.shelf-grid {{
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 32px 26px;
}}
.game-box {{
  position: relative;
  display: flex;
  flex-direction: column;
  text-decoration: none;
  color: #F4EFE6;
  height: 332px;
  border-radius: 8px;
  padding: 16px 15px 14px;
  background: linear-gradient(155deg, #2C241E 0%, #1B1612 75%, #120E0C 100%);
  border: 1px solid rgba(212, 180, 117, 0.42);
  box-shadow:
    8px 8px 0 #16110E,
    9px 9px 0 rgba(212, 180, 117, 0.25),
    0 18px 34px rgba(32,24,15,0.28);
  transition: transform 0.25s cubic-bezier(.22,1,.36,1), box-shadow 0.25s;
}}
.game-box:hover {{
  transform: translateY(-8px) rotateX(4deg) rotateY(-3deg);
  box-shadow:
    11px 13px 0 #16110E,
    12px 14px 0 rgba(212,180,117,0.45),
    0 26px 46px rgba(32,24,15,0.36);
}}
.box-inner {{
  flex: 1;
  border: 1px solid rgba(212, 180, 117, 0.28);
  border-radius: 4px;
  padding: 12px 12px 10px;
  display: flex;
  flex-direction: column;
}}
.box-badge {{
  font-size: 10.5px;
  letter-spacing: 0.8px;
  color: var(--gold);
  margin-bottom: 6px;
  display: flex;
  justify-content: space-between;
}}
.game-box h3 {{
  margin: 0;
  font-family: var(--serif);
  font-size: 17.5px;
  line-height: 1.3;
  color: #FAF5EB;
}}
.box-en {{
  font-size: 11px;
  color: rgba(244,239,230,0.62);
  font-style: italic;
  font-family: Georgia, serif;
  margin: 3px 0 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
.box-art {{
  flex: 1;
  border-radius: 4px;
  background: rgba(0,0,0,0.25);
  border: 1px solid rgba(212,180,117,0.18);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 8px;
}}
.box-art img {{
  max-width: 100%;
  max-height: 132px;
  object-fit: contain;
  border-radius: 3px;
  box-shadow: 0 5px 14px rgba(0,0,0,0.45);
}}
.box-foot {{
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid rgba(212,180,117,0.2);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  white-space: nowrap;
  color: rgba(244,239,230,0.75);
}}
.open-tag {{ color: var(--gold); font-weight: 600; }}
</style>
</head>
<body>
<header>
  <div class="hdr-in">
    <div class="hdr-left">
      <a class="back-home" href="/">← 返回桌游库</a>
      <div>
        <h1>GoSoviet · 3D 开盒摆桌物理图鉴展厅</h1>
        <div class="hdr-sub">点击任意一盒游戏，自动掀起盒盖并将全部版图、牌库、单卡与指示物按类摆开在桌面上</div>
      </div>
    </div>
    <input class="search" id="q" type="text" placeholder="搜索已上线开盒游戏…" oninput="render()">
  </div>
</header>
<main>
  <div class="intro-strip">
    <span>当前已上线 <strong>{ready_cnt}</strong> 盒高清交互开盒图鉴（公开桌游库共 {total_library_count} 款，持续补全中）</span>
    <span>支持单卡 3D 正反面翻转、3D 网格精准裁边版图、圆片/六边形/旗帜实物外形指示物</span>
  </div>
  <section class="shelf-grid" id="grid"></section>
</main>
<script>
const ITEMS = {data_json};
function esc(s) {{
  return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}}
function render() {{
  const q = document.getElementById('q').value.trim().toLowerCase();
  const list = ITEMS.filter(x => !q || (x.name_zh + ' ' + x.name_en).toLowerCase().includes(q));
  document.getElementById('grid').innerHTML = list.map(x => `
    <a class="game-box" href="${{esc(x.url)}}">
      <div class="box-inner">
        <div class="box-badge">
          <span>${{esc(x.data_source || '高清实切')}}</span>
          <span>${{x.bom_count}} 类配件</span>
        </div>
        <h3>${{esc(x.name_zh)}}</h3>
        <div class="box-en">${{esc(x.name_en)}}</div>
        <div class="box-art">
          ${{x.cover ? '<img src="' + x.cover + '" alt="">' : ''}}
        </div>
        <div class="box-foot">
          <span>${{x.cards_count}} 卡 · ${{x.boards_count}} 板 · ${{x.tokens_count}} 物</span>
          <span class="open-tag">开盒摆桌 →</span>
        </div>
      </div>
    </a>`).join('');
}}
render();
</script>
</body>
</html>"""


def main() -> None:
    GAMES_OUT_DIR.mkdir(parents=True, exist_ok=True)
    # Clean old synced game htmls so removed games don't linger
    for old in GAMES_OUT_DIR.glob("*.html"):
        old.unlink()

    total_library_count = 265
    seed_bgg_by_drive: Dict[str, int] = {}
    if SEED_JSON.exists():
        try:
            seed_list = json.loads(SEED_JSON.read_text(encoding="utf-8"))
            # Match public site count (non-private games) so visitors see consistent numbers across pages
            total_library_count = sum(1 for sg in seed_list if not sg.get("private"))
            for sg in seed_list:
                did = sg.get("gdriveFolderId") or ""
                if not did and sg.get("gdriveFolderUrl"):
                    mm = re.search(r"/folders/([^/?#]+)", str(sg["gdriveFolderUrl"]))
                    if mm:
                        did = mm.group(1)
                if did and sg.get("bggId"):
                    seed_bgg_by_drive[did] = int(sg["bggId"])
        except Exception:
            pass

    showroom_items: List[Dict[str, Any]] = []
    manifest_items: List[Dict[str, Any]] = []
    used_slugs = set()

    for d in sorted(REBUILT_DIR.iterdir()):
        if not d.is_dir():
            continue
        jp = d / "physical_ledger.json"
        htmls = list(d.glob("*可视化总账.html"))
        if not jp.exists() or not htmls:
            continue
        doc = json.loads(jp.read_text(encoding="utf-8"))
        g = doc.get("game") or {}
        m = re.match(r"^M\d+_(.+?)__", d.name)
        drive_id = m.group(1) if m else d.name

        slug = make_slug(g.get("name_en", ""), drive_id)
        if slug in used_slugs:
            slug = f"{slug}-{drive_id[:6].lower()}"
        used_slugs.add(slug)

        src_html = htmls[0].read_text(encoding="utf-8")
        out_html_path = GAMES_OUT_DIR / f"{slug}.html"
        out_html_path.write_text(inject_showroom_nav(src_html), encoding="utf-8")

        total_cards = sum(int(dk.get("sliced_count") or len(dk.get("cards") or [])) for dk in (doc.get("decks_and_cards") or []))
        url = f"/unbox/games/{slug}.html?autounbox=1"
        cover = find_cover_image(d, doc)

        rec = {
            "slug": slug,
            "drive_id": drive_id,
            "bgg_id": int(g.get("bgg_id") or 0) or seed_bgg_by_drive.get(drive_id, 0),
            "name_zh": g.get("name_zh") or d.name,
            "name_en": g.get("name_en") or "",
            "data_source": g.get("data_source") or "",
            "bom_count": len(doc.get("components_bom") or []),
            "cards_count": total_cards,
            "boards_count": len(doc.get("boards_and_tableaus") or []),
            "tokens_count": len(doc.get("tokens_and_pieces") or []),
            "url": url,
            "size_kb": round(out_html_path.stat().st_size / 1024, 1),
        }
        manifest_items.append(rec)
        showroom_items.append({**rec, "cover": cover})

    manifest_path = UNBOX_DIR / "manifest.json"
    manifest_path.write_text(
        json.dumps({"count": len(manifest_items), "games": manifest_items}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    index_path = UNBOX_DIR / "index.html"
    index_path.write_text(build_showroom_html(showroom_items, total_library_count), encoding="utf-8")

    total_mb = sum(x["size_kb"] for x in manifest_items) / 1024.0
    print(f"[sync_unbox_showroom] Synced {len(manifest_items)} games ({total_mb:.2f} MB) -> {UNBOX_DIR}")
    for x in manifest_items:
        print(f"  - {x['name_zh']} ({x['slug']}.html, {x['size_kb']} KB, bgg={x['bgg_id']}, drive={x['drive_id']})")


if __name__ == "__main__":
    main()
