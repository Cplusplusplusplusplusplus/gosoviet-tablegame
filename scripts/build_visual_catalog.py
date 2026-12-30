#!/usr/bin/env python3
"""
Build the visual-first 3-level catalog for GoSoviet Tablegame:
  Level 0 (Pentagon Shelf): Game Families / Classes (merging sibling versions, reskins & expansions)
  Level 1 (Inside Class):   Concrete Boxes side-by-side (Base / Expansions / Variants) with artwork
  Level 2 (Inside Box):     Component Rows (Rulebooks / Boards / Card Decks / Tokens / Icons) with thumbnails
  Level 3 (Drill-down):     Every individual card, board, and token with exact quantity & real sliced WebP!

Idempotent & incremental: re-run anytime `task-741` (M2/M3) finishes more games to sync their new sliced visuals.
"""
import glob
import json
import os
import re
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from PIL import Image

REPO_ROOT = "/home/xingguansu/boardgame/gosoviet-tablegame"
SEED_PATH = os.path.join(REPO_ROOT, "public/data/seed_games.json")
META_PATH = os.path.join(REPO_ROOT, "public/data/meta.json")
DETAILS_DIR = os.path.join(REPO_ROOT, "public/data/details")
VISUALS_DIR = os.path.join(REPO_ROOT, "public/assets/visuals")
REBUILT_DIR = "/home/xingguansu/boardgame/ledger_workspace/rebuilt"

# Curated zero-false-positive Game Families across the 403-game library.
# Each tuple: (family_id, family_title_zh, match_fn_spec)
# Matching uses explicit bggIds or exact docIds/title prefixes so unrelated games never merge.
FAMILY_RULES = [
    ("fam-terraforming-mars", "重塑火星", {"en_prefix": ["terraforming mars"]}),
    ("fam-7-wonders", "七大奇迹", {"zh_prefix": ["七大奇迹"]}),
    ("fam-lotr", "魔戒", {"zh_prefix": ["魔戒"]}),
    ("fam-galaxy", "银河竞逐", {"zh_exact": ["银河竞逐", "银河竞骰"]}),
    ("fam-endeavor", "奋进号", {"zh_prefix": ["奋进号"]}),
    ("fam-agot", "权力的游戏", {"zh_prefix": ["权力的游戏"]}),
    ("fam-chronicles-of-crime", "推理事件簿", {"zh_prefix": ["推理事件簿"]}),
    ("fam-codenames", "行动代号", {"zh_prefix": ["行动代号"]}),
    ("fam-camel-up", "狂野骆驼", {"zh_prefix": ["狂野骆驼"]}),
    ("fam-santorini", "圣托里尼", {"zh_prefix": ["圣托里尼"]}),
    ("fam-survive", "逃离系列 (Survive)", {"en_prefix": ["survive:"]}),
    ("fam-flick-em-up", "荒野大弹客", {"zh_prefix": ["荒野大弹客"]}),
    ("fam-vast", "广阔 (Vast)", {"zh_prefix": ["广阔"]}),
    ("fam-warhammer", "战锤", {"zh_prefix": ["战锤"]}),
    ("fam-blood-bowl", "热血超级杯", {"zh_prefix": ["热血超级杯"]}),
    ("fam-axis-allies", "Axis & Allies 1940", {"en_prefix": ["axis & allies:"]}),
    ("fam-warcraft", "魔兽争霸 (WarCraft)", {"en_prefix": ["warcraft:"]}),
    ("fam-bios", "生物 (Bios)", {"en_prefix": ["bios:"]}),
    ("fam-dungeon-fighter", "地城勇士", {"zh_prefix": ["地城勇士"]}),
    ("fam-era-medieval", "中世纪", {"zh_prefix": ["中世纪"]}),
    ("fam-blokus", "角斗士棋 (Blokus)", {"zh_prefix": ["角斗士"]}),
    ("fam-turing", "图灵系列", {"zh_exact": ["图灵机", "图灵反转"]}),
    ("fam-werewolf", "终极狼人", {"zh_exact": ["一夜终极狼人", "狼人真言"]}),
]


def norm_key(s: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", (s or "").lower())


def classify_bom_kind(category: str, name: str) -> str:
    cat = (category or "").lower()
    nm = (name or "").lower()
    if any(k in cat for k in ["规则", "手册", "rulebook", "指南"]):
        return "rulebook"
    if any(k in cat for k in ["版图", "面板", "地图", "棋盘", "板块", "board", "mat", "map", "tile"]):
        return "board"
    if any(k in cat for k in ["卡", "牌", "deck", "card"]):
        return "deck"
    if any(k in cat for k in ["指示物", "木质", "骰子", "模型", "立体", "token", "dice", "mini", "方块"]):
        return "token"
    if any(k in nm for k in ["规则书", "手册", "rulebook"]):
        return "rulebook"
    if any(k in nm for k in ["版图", "面板", "地图", "棋盘", "板块", "board", "mat", "轨道"]):
        return "board"
    if any(k in nm for k in ["卡", "牌", "deck", "card"]):
        return "deck"
    return "token"


def detect_edition_tag(text: str) -> tuple[str, str]:
    """Return (edition_id, edition_label) if text clearly references an expansion, else ('base', '基础版')."""
    t = (text or "").strip()
    low = t.lower()
    # Named expansions first
    if "新领袖" in t or "new leaders" in low:
        return ("exp-leaders", "新领袖与奇迹扩")
    if "海洋扩" in t or "海洋世界" in t or "marine worlds" in low:
        return ("exp-marine", "海洋世界扩")
    if "企业时代" in t or "corporate era" in low:
        return ("exp-corp", "企业时代扩")
    if "金星扩" in t or "venus next" in low:
        return ("exp-venus", "金星扩")
    if "殖民地" in t and "扩" in t:
        return ("exp-colonies", "殖民地扩")
    if "动荡" in t and "扩" in t:
        return ("exp-turmoil", "动荡扩")
    if "可选牌" in t or "扩展牌库" in t:
        return ("exp-cards", "扩展/可选牌库")
    if "扩展" in t or "扩充" in t or "expansion" in low or re.search(r"扩[\s\)）\]]*$", t):
        # Extract concise expansion label if present
        m = re.search(r"·\s*([^·\(\)]+扩[^·\(\)]*)", t)
        if m:
            lbl = m.group(1).strip()
            return ("exp-" + norm_key(lbl)[:16], lbl)
        return ("exp-main", "扩展包")
    return ("base", "基础版")


def make_thumbnail(src_path: str, dst_path: str, max_w: int, max_h: int, quality: int = 68) -> bool:
    if os.path.isfile(dst_path) and os.path.getsize(dst_path) > 0:
        return True
    if not os.path.isfile(src_path):
        return False
    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    try:
        with Image.open(src_path) as im:
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGBA" if "transparency" in im.info else "RGB")
            im.thumbnail((max_w, max_h), Image.Resampling.LANCZOS)
            im.save(dst_path, "WEBP", quality=quality, method=4)
        return True
    except Exception:
        return False


def match_rebuilt_dirs(games):
    by_drive = {}
    by_en = {}
    by_zh = {}
    for g in games:
        did = g.get("gdriveFolderId") or ""
        if not did and g.get("gdriveFolderUrl"):
            m = re.search(r"/folders/([^/?#]+)", g["gdriveFolderUrl"])
            if m:
                did = m.group(1)
        if did:
            by_drive[did] = g
        en = norm_key(g.get("enName") or "")
        zh = norm_key(g.get("zhName") or g.get("name") or "")
        if len(en) >= 4:
            by_en[en] = g
        if len(zh) >= 2:
            by_zh[zh] = g

    matches = {}  # docId -> rebuilt_dir_path
    if not os.path.isdir(REBUILT_DIR):
        return matches

    for dirname in sorted(os.listdir(REBUILT_DIR)):
        full = os.path.join(REBUILT_DIR, dirname)
        pl = os.path.join(full, "physical_ledger.json")
        if not os.path.isfile(pl):
            continue
        m = re.match(r"^M\d+_(.+?)__(.+)$", dirname)
        did = m.group(1) if m else ""
        g = by_drive.get(did)
        if not g:
            try:
                led = json.load(open(pl))
                gm = led.get("game") or {}
                for cand in [gm.get("title_en"), gm.get("title_zh")]:
                    nk = norm_key(cand or "")
                    if nk in by_en:
                        g = by_en[nk]
                        break
                    if nk in by_zh:
                        g = by_zh[nk]
                        break
                if not g:
                    # Substring fallback on English title
                    en_cand = norm_key(gm.get("title_en") or "")
                    zh_cand = norm_key(gm.get("title_zh") or "")
                    for k, obj in by_en.items():
                        if len(en_cand) >= 6 and (en_cand in k or k in en_cand):
                            g = obj
                            break
                    if not g and len(zh_cand) >= 3:
                        for k, obj in by_zh.items():
                            if zh_cand in k or k in zh_cand:
                                g = obj
                                break
            except Exception:
                pass
        if g:
            matches[g["docId"]] = full
    return matches


def assign_families(games):
    """Assign familyId, familyName, boxRole ('base' | 'expansion' | 'variant') to every game."""
    fam_members = defaultdict(list)

    for g in games:
        zh = (g.get("zhName") or g.get("name") or "").strip()
        en = (g.get("enName") or "").strip()
        en_low = en.lower()
        assigned = None
        for fid, fname, rule in FAMILY_RULES:
            if "zh_exact" in rule and zh in rule["zh_exact"]:
                assigned = (fid, fname)
                break
            if "zh_prefix" in rule and any(zh.startswith(p) for p in rule["zh_prefix"]):
                assigned = (fid, fname)
                break
            if "en_prefix" in rule and any(en_low.startswith(p) for p in rule["en_prefix"]):
                assigned = (fid, fname)
                break
        if assigned:
            g["familyId"] = assigned[0]
            g["familyName"] = assigned[1]
            fam_members[assigned[0]].append(g)
        else:
            g["familyId"] = g["docId"]
            g["familyName"] = zh or en or g["docId"]
            g["boxRole"] = "base"

    # For multi-member families, determine base vs expansion vs variant
    for fid, members in fam_members.items():
        if len(members) == 1:
            members[0]["familyId"] = members[0]["docId"]
            members[0]["familyName"] = (members[0].get("zhName") or members[0].get("name") or "").strip()
            members[0]["boxRole"] = "base"
            continue
        # Sort: shortest title without "expansion/扩/卡牌版/骰/对决/建筑师/纽约/1400/1900" first, then best rank
        def base_score(x):
            zh = (x.get("zhName") or x.get("name") or "")
            en = (x.get("enName") or "").lower()
            is_exp = 2 if ("expansion" in en or "扩展" in zh or "扩充" in zh) else 0
            is_var = 1 if any(k in zh for k in ["：", ":", "版", "骰", "对决", "二重奏", "1400", "1900", "纽约", "冰堡", "深海"]) else 0
            rank = x.get("rank") or 999999
            return (is_exp, is_var, rank)

        members.sort(key=base_score)
        for idx, m in enumerate(members):
            en = (m.get("enName") or "").lower()
            zh = (m.get("zhName") or m.get("name") or "")
            if "expansion" in en or "扩展" in zh or "扩充" in zh:
                m["boxRole"] = "expansion"
            elif idx == 0:
                m["boxRole"] = "base"
            else:
                m["boxRole"] = "variant"


def process_rebuilt_game(g, rebuilt_path, thumb_jobs):
    """Build rich visual detail JSON from a rebuilt M2/M3 physical_ledger.json and queue thumbnail tasks."""
    doc_id = g["docId"]
    pl_path = os.path.join(rebuilt_path, "physical_ledger.json")
    assets_src = os.path.join(rebuilt_path, "assets")
    led = json.load(open(pl_path))

    # Build card decks with real sliced images
    decks_out = []
    editions_map = {"base": {"id": "base", "name": "基础版", "role": "base", "cardsCount": 0, "boardsCount": 0, "tokensCount": 0}}
    preview_imgs = []

    def reg_ed(ed_id, ed_name):
        if ed_id not in editions_map:
            editions_map[ed_id] = {
                "id": ed_id,
                "name": ed_name,
                "role": "expansion" if ed_id != "base" else "base",
                "cardsCount": 0,
                "boardsCount": 0,
                "tokensCount": 0,
            }

    # Queue thumbs & collect boards
    boards_out = []
    for idx, b in enumerate(led.get("boards_and_tableaus") or []):
        rel = b.get("asset_file") or ""
        url = ""
        if rel:
            src = os.path.join(assets_src, rel)
            out_name = f"b_{idx:03d}.webp"
            dst = os.path.join(VISUALS_DIR, doc_id, out_name)
            if os.path.isfile(src):
                thumb_jobs.append((src, dst, 340, 340, 70))
                url = f"/assets/visuals/{doc_id}/{out_name}"
                if len(preview_imgs) < 4:
                    preview_imgs.append(url)
        ed_id, ed_name = detect_edition_tag(f"{b.get('label','')} {b.get('bom_name','')}")
        reg_ed(ed_id, ed_name)
        editions_map[ed_id]["boardsCount"] += 1
        boards_out.append({
            "id": b.get("board_id") or f"BRD_{idx+1:02d}",
            "name": b.get("label") or f"版图 #{idx+1}",
            "qty": 1,
            "img": url,
            "bomId": b.get("bom_id") or "",
            "bomName": b.get("bom_name") or "",
            "edition": ed_id,
            "res": b.get("resolution") or "",
        })

    # Queue thumbs & collect tokens
    tokens_out = []
    for idx, t in enumerate(led.get("tokens_and_pieces") or []):
        rel = t.get("asset_file") or ""
        url = ""
        if rel:
            src = os.path.join(assets_src, rel)
            out_name = f"t_{idx:03d}.webp"
            dst = os.path.join(VISUALS_DIR, doc_id, out_name)
            if os.path.isfile(src):
                thumb_jobs.append((src, dst, 220, 220, 70))
                url = f"/assets/visuals/{doc_id}/{out_name}"
                if len(preview_imgs) < 4:
                    preview_imgs.append(url)
        ed_id, ed_name = detect_edition_tag(f"{t.get('label','')} {t.get('bom_name','')}")
        reg_ed(ed_id, ed_name)
        editions_map[ed_id]["tokensCount"] += 1
        tokens_out.append({
            "id": t.get("id") or f"TOK_{idx+1:02d}",
            "name": t.get("label") or f"指示物 #{idx+1}",
            "qty": int(t.get("count") or t.get("qty") or 1) if str(t.get("count") or t.get("qty") or "1").isdigit() else 1,
            "img": url,
            "bomId": t.get("bom_id") or "",
            "bomName": t.get("bom_name") or "",
            "edition": ed_id,
        })

    # Queue thumbs & collect decks & every single card
    # For very large games like Frosthaven (1737 cards), still thumbnail all unique faces cleanly at 200px!
    card_seq = 0
    for d_idx, dk in enumerate(led.get("decks_and_cards") or []):
        ed_id, ed_name = detect_edition_tag(f"{dk.get('edition','')} {dk.get('title','')}")
        reg_ed(ed_id, ed_name)
        cards_list = []
        cover_img = ""
        total_copies = 0
        for c in dk.get("cards") or []:
            rel = c.get("asset_file") or ""
            url = ""
            if rel:
                src = os.path.join(assets_src, rel)
                out_name = f"c_{card_seq:04d}.webp"
                card_seq += 1
                dst = os.path.join(VISUALS_DIR, doc_id, out_name)
                if os.path.isfile(src):
                    thumb_jobs.append((src, dst, 210, 300, 66))
                    url = f"/assets/visuals/{doc_id}/{out_name}"
                    if not cover_img:
                        cover_img = url
                    if len(preview_imgs) < 4:
                        preview_imgs.append(url)
            qty = int(c.get("copy_count") or 1)
            total_copies += qty
            cards_list.append({
                "id": f"{dk.get('deck_id','D')}-{int(c.get('index',0)):02d}",
                "name": (c.get("label") or "").strip() or f"Card #{c.get('index','')}",
                "qty": qty,
                "img": url,
                "kind": c.get("card_kind") or "",
                "effect": (c.get("effect_ocr") or "")[:220],
            })
        editions_map[ed_id]["cardsCount"] += total_copies
        decks_out.append({
            "id": dk.get("deck_id") or f"DECK_{d_idx+1:02d}",
            "name": (dk.get("title") or f"牌库 #{d_idx+1}").strip(),
            "qty": total_copies or len(cards_list),
            "uniqueCount": len(cards_list),
            "edition": ed_id,
            "bomId": dk.get("bom_id") or "",
            "coverImg": cover_img,
            "cards": cards_list,
        })

    # Attach sample thumbnails to each BOM entry
    bom_out = []
    for i, b in enumerate(led.get("components_bom") or []):
        bid = b.get("id") or f"BOM_{i+1:02d}"
        cat = b.get("category") or "配件"
        nm = b.get("name_zh") or b.get("name_en") or f"配件 #{i+1}"
        kind = classify_bom_kind(cat, nm)
        ed_id, ed_name = detect_edition_tag(f"{b.get('edition_scope','')} {nm}")
        reg_ed(ed_id, ed_name)

        thumbs = []
        if kind == "board":
            thumbs = [x["img"] for x in boards_out if x["img"] and (x["bomId"] == bid or not x["bomId"])][:4]
            if not thumbs:
                thumbs = [x["img"] for x in boards_out if x["img"]][:4]
        elif kind == "deck":
            thumbs = [dk["coverImg"] for dk in decks_out if dk["coverImg"] and (dk["bomId"] == bid or not dk["bomId"])][:4]
            if not thumbs:
                thumbs = [dk["coverImg"] for dk in decks_out if dk["coverImg"]][:4]
        elif kind == "token":
            thumbs = [x["img"] for x in tokens_out if x["img"] and (x["bomId"] == bid or not x["bomId"])][:4]
            if not thumbs:
                thumbs = [x["img"] for x in tokens_out if x["img"]][:4]

        bom_out.append({
            "id": bid,
            "name": nm,
            "category": cat,
            "kind": kind,
            "qty": b.get("qty_display") or (f"×{b['qty_rulebook']}" if b.get("qty_rulebook") else ""),
            "spec": b.get("spec") or "",
            "edition": ed_id,
            "thumbs": thumbs,
        })

    # If a game has BOTH generic 'exp-main' AND exactly one named expansion (e.g. 'exp-leaders'),
    # merge generic 'exp-main' assets cleanly into that named expansion!
    named_exps = [k for k in editions_map.keys() if k not in ("base", "exp-main")]
    if "exp-main" in editions_map and len(named_exps) == 1:
        target_ed = named_exps[0]
        for arr in (boards_out, tokens_out, decks_out, bom_out):
            for item in arr:
                if item.get("edition") == "exp-main":
                    item["edition"] = target_ed
        editions_map[target_ed]["cardsCount"] += editions_map["exp-main"]["cardsCount"]
        editions_map[target_ed]["boardsCount"] += editions_map["exp-main"]["boardsCount"]
        editions_map[target_ed]["tokensCount"] += editions_map["exp-main"]["tokensCount"]
        del editions_map["exp-main"]

    # Keep only editions that actually have items (always keep base)
    editions_list = [editions_map["base"]] + [
        v for k, v in editions_map.items()
        if k != "base" and (v["cardsCount"] + v["boardsCount"] + v["tokensCount"] > 0)
    ]

    # Merge existing cardTableRows if present
    existing_rows = []
    detail_path = os.path.join(DETAILS_DIR, f"{doc_id}.json")
    if os.path.isfile(detail_path):
        try:
            existing_rows = json.load(open(detail_path)).get("cardTableRows") or []
        except Exception:
            pass

    detail_payload = {
        "docId": doc_id,
        "hasRealAssets": bool(boards_out or tokens_out or any(dk["coverImg"] for dk in decks_out)),
        "editions": editions_list,
        "boards": boards_out,
        "tokens": tokens_out,
        "decks": decks_out,
        "componentsBom": bom_out,
        "cardTableRows": existing_rows,
    }
    os.makedirs(DETAILS_DIR, exist_ok=True)
    with open(detail_path, "w", encoding="utf-8") as f:
        json.dump(detail_payload, f, ensure_ascii=False, separators=(",", ":"))

    # Update summary flags on seed_games entry
    g["hasRealVisuals"] = detail_payload["hasRealAssets"]
    g["visualCounts"] = {
        "boards": len(boards_out),
        "tokens": len(tokens_out),
        "decks": len(decks_out),
        "cards": sum(dk["qty"] for dk in decks_out),
    }
    if preview_imgs:
        g["previewImgs"] = preview_imgs[:3]
    if len(editions_list) > 1:
        g["internalExpansions"] = [
            {"id": e["id"], "name": e["name"], "cardsCount": e["cardsCount"], "boardsCount": e["boardsCount"], "tokensCount": e["tokensCount"]}
            for e in editions_list[1:]
        ]


def enrich_non_rebuilt_expansions(g):
    """For games not yet rebuilt by M2/M3, detect real internal expansions from cardTableRows/BOM/sleeves."""
    if g.get("hasRealVisuals"):
        return
    doc_id = g["docId"]
    detail_path = os.path.join(DETAILS_DIR, f"{doc_id}.json")
    rows = []
    if os.path.isfile(detail_path):
        try:
            rows = json.load(open(detail_path)).get("cardTableRows") or []
        except Exception:
            rows = []

    editions_found = {}
    for c in g.get("components") or []:
        ed_id, ed_name = detect_edition_tag(f"{c.get('name','')} {c.get('qty','')}")
        if ed_id != "base":
            editions_found[ed_id] = ed_name
    for r in rows:
        ed_id, ed_name = detect_edition_tag(r.get("deck") or "")
        if ed_id != "base":
            editions_found[ed_id] = ed_name
    if editions_found:
        g["internalExpansions"] = [
            {"id": k, "name": v} for k, v in list(editions_found.items())[:4]
        ]


def main():
    games = json.load(open(SEED_PATH))
    assign_families(games)
    rebuilt_matches = match_rebuilt_dirs(games)
    print(f"Matched {len(rebuilt_matches)} rebuilt visual games out of {len(games)} total.")

    thumb_jobs = []
    for g in games:
        g.pop("hasRealVisuals", None)
        g.pop("visualCounts", None)
        g.pop("previewImgs", None)
        g.pop("internalExpansions", None)
        if g["docId"] in rebuilt_matches:
            process_rebuilt_game(g, rebuilt_matches[g["docId"]], thumb_jobs)
        else:
            enrich_non_rebuilt_expansions(g)

    print(f"Generating/checking {len(thumb_jobs)} WebP visual thumbnails in parallel...")
    ok = 0
    with ThreadPoolExecutor(max_workers=8) as ex:
        for res in ex.map(lambda j: make_thumbnail(*j), thumb_jobs):
            if res:
                ok += 1

    # Compute total visuals disk size
    vis_bytes = 0
    vis_files = 0
    if os.path.isdir(VISUALS_DIR):
        for r, _, fs in os.walk(VISUALS_DIR):
            for fn in fs:
                vis_files += 1
                vis_bytes += os.path.getsize(os.path.join(r, fn))

    # Count distinct families
    fams = defaultdict(list)
    for g in games:
        fams[g["familyId"]].append(g["docId"])
    multi_fams = sum(1 for v in fams.values() if len(v) > 1)
    with_int_exp = sum(1 for g in games if g.get("internalExpansions"))
    with_real_vis = sum(1 for g in games if g.get("hasRealVisuals"))

    with open(SEED_PATH, "w", encoding="utf-8") as f:
        json.dump(games, f, ensure_ascii=False, separators=(",", ":"))

    if os.path.isfile(META_PATH):
        meta = json.load(open(META_PATH))
        meta["totalFamilies"] = len(fams)
        meta["multiBoxFamilies"] = multi_fams
        meta["realVisualGames"] = with_real_vis
        meta["internalExpansionGames"] = with_int_exp
        with open(META_PATH, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=2)

    print(f"Done! thumbnails ok={ok}/{len(thumb_jobs)}, disk={vis_files} files / {vis_bytes/1024/1024:.2f} MB")
    print(f"Families={len(fams)} (multi-box={multi_fams}), realVisualGames={with_real_vis}, internalExpansions={with_int_exp}")


if __name__ == "__main__":
    main()
