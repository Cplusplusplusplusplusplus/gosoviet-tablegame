#!/usr/bin/env python3
"""
Build the visual-first 3-level catalog for GoSoviet Tablegame:
  Level 0 (Pentagon Shelf): Only true same-game multi-box families (Dungeon Fighter, A&A 1940, WarCraft);
                            all other spin-offs/reskins/different-mechanism games stand independently!
  Level 1 (Inside Game):    Base Box + Curated Major Official Expansions (with REAL BGG official box art!)
                            All 50 mini-expansions, promos, deluxe built-ins, and false positives cleaned out!
  Level 2 (Inside Box):     Component Rows (Card Decks / Boards / Tokens / Rulebooks) with sliced WebPs.
  Level 3 (Drill-down):     Every individual card, board, and token with exact quantity & real WebP!
"""
import json
import os
import re
import time
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from PIL import Image

REPO_ROOT = "/home/xingguansu/boardgame/gosoviet-tablegame"
SEED_PATH = os.path.join(REPO_ROOT, "public/data/seed_games.json")
META_PATH = os.path.join(REPO_ROOT, "public/data/meta.json")
DETAILS_DIR = os.path.join(REPO_ROOT, "public/data/details")
VISUALS_DIR = os.path.join(REPO_ROOT, "public/assets/visuals")
COVERS_DIR = os.path.join(REPO_ROOT, "public/covers")
REBUILT_DIR = "/home/xingguansu/boardgame/ledger_workspace/rebuilt"

# Per user requirement: ONLY these 3 are true multi-box same-game families;
# all other games with same IP/setting but different mechanics (e.g. Terraforming Mars vs Dice Game)
# stay cleanly separated as independent entries on the shelf!
FAMILY_RULES = [
    ("fam-dungeon-fighter", "地城勇士", {"zh_prefix": ["地城勇士"]}),
    ("fam-axis-allies", "Axis & Allies 1940", {"en_prefix": ["axis & allies:"]}),
    ("fam-warcraft", "魔兽争霸 (WarCraft)", {"en_prefix": ["warcraft:"]}),
]

# Curated Major Retail Expansions (verified official BGG expansion IDs).
# Key: base game's bggId (int).
# Value: list of (expansion_id, zh_name, bgg_expansion_id, match_keywords_for_rebuilt_decks)
CURATED_MAJOR_EXPANSIONS = {
    37111: [  # 太空堡垒卡拉狄加 Battlestar Galactica
        ("exp-pegasus", "飞马座扩 (Pegasus)", 43539, ["pegasus", "飞马座"]),
        ("exp-exodus", "逃离扩 (Exodus)", 85905, ["exodus", "逃离", "赛隆舰队"]),
        ("exp-daybreak", "黎明扩 (Daybreak)", 141648, ["daybreak", "黎明"]),
    ],
    182028: [  # 历史巨轮：人类文明新篇章 Through the Ages
        ("exp-leaders", "新领袖与奇迹扩", 280833, ["新领袖", "new leaders", "expansion", "扩展"]),
    ],
    342942: [  # 方舟动物园 Ark Nova
        ("exp-marine", "海洋世界扩", 368966, ["海洋", "marine", "expansion", "扩展"]),
    ],
    316554: [  # 沙丘：帝国 Dune: Imperium
        ("exp-ix", "伊克斯崛起 (Rise of Ix)", 342031, ["ix", "伊克斯"]),
        ("exp-immortality", "永生 (Immortality)", 367466, ["immortality", "永生"]),
    ],
    167791: [  # 重塑火星 Terraforming Mars
        ("exp-prelude", "序幕扩 (Prelude)", 247030, ["prelude", "序幕"]),
        ("exp-venus", "金星扩 (Venus Next)", 231965, ["venus", "金星"]),
        ("exp-colonies", "殖民地扩 (Colonies)", 255681, ["colonies", "殖民地"]),
        ("exp-turmoil", "动荡扩 (Turmoil)", 273473, ["turmoil", "动荡"]),
    ],
    220308: [  # 盖亚计划 Gaia Project
        ("exp-lost-fleet", "失落舰队 (The Lost Fleet)", 396802, ["lost fleet", "失落舰队"]),
    ],
    173346: [  # 七大奇迹：对决 7 Wonders Duel
        ("exp-pantheon", "万神殿 (Pantheon)", 202976, ["pantheon", "帕德农", "万神殿"]),
        ("exp-agora", "集市 (Agora)", 309116, ["agora", "集市", "元老院"]),
    ],
    177736: [  # 奥丁的盛宴 A Feast for Odin
        ("exp-norwegians", "挪威人扩 (The Norwegians)", 216788, ["norwegians", "挪威"]),
    ],
    124361: [  # 康考迪娅 Concordia
        ("exp-salsa", "盐扩 (Salsa)", 181084, ["salsa", "盐扩"]),
        ("exp-venus", "维纳斯 (Venus)", 256916, ["venus", "维纳斯"]),
    ],
    237182: [  # 茂林源记 Root
        ("exp-riverfolk", "河岸扩 (Riverfolk)", 241386, ["riverfolk", "河岸"]),
        ("exp-underworld", "地底扩 (Underworld)", 272637, ["underworld", "地底"]),
        ("exp-marauder", "掠夺者扩 (Marauder)", 330149, ["marauder", "掠夺者"]),
    ],
    175914: [  # 快餐连锁大亨 Food Chain Magnate
        ("exp-ketchup", "番茄酱机制大扩", 261526, ["ketchup", "番茄酱", "扩展"]),
    ],
    244521: [  # 郎中闯江湖 Quacks of Quedlinburg
        ("exp-witches", "草药女巫 (Herb Witches)", 269259, ["witches", "女巫"]),
        ("exp-alchemists", "炼金术师 (Alchemists)", 316597, ["alchemists", "炼金"]),
    ],
    132531: [  # 银河竞骰 Roll for the Galaxy
        ("exp-ambition", "野心扩 (Ambition)", 175754, ["ambition", "野心"]),
    ],
    257499: [  # 诡镇奇谈：版图游戏（第三版） Arkham Horror 3E
        ("exp-dead-night", "暗夜诡影 (Dead of Night)", 282308, ["dead of night", "暗夜"]),
        ("exp-dark-waves", "致命潮汐 (Under Dark Waves)", 304286, ["dark waves", "潮汐", "expansion", "扩展"]),
        ("exp-secrets", "隐秘之秘 (Secrets of the Order)", 331965, ["secrets", "隐秘"]),
    ],
    103343: [  # 权力的游戏：版图版（第二版）
        ("exp-mother-dragons", "龙母扩 (Mother of Dragons)", 257496, ["dragon", "龙母"]),
    ],
    10630: [  # 二战回忆录 Memoir '44
        ("exp-eastern", "东线战区 (Eastern Front)", 19245, ["eastern", "东线"]),
        ("exp-pacific", "太平洋战区 (Pacific Theater)", 21384, ["pacific", "太平洋"]),
        ("exp-mediterranean", "地中海战区 (Mediterranean)", 38320, ["mediterranean", "地中海"]),
    ],
    371433: [  # 恶夜杀机 Terrorscape
        ("exp-feral", "野性本能 (Feral Instincts)", 385269, ["feral", "野性"]),
        ("exp-amorphous", "无形危机 (Amorphous Peril)", 385270, ["amorphous", "无形"]),
        ("exp-immortals", "致命永生 (Lethal Immortals)", 385271, ["immortals", "永生"]),
    ],
    10547: [  # 山中小屋 Betrayal at House on the Hill
        ("exp-widows-walk", "寡妇步道 (Widow's Walk)", 198452, ["widow", "寡妇步道"]),
    ],
    163967: [  # 小小史诗星系 Tiny Epic Galaxies
        ("exp-beyond-black", "未知太空 (Beyond the Black)", 200544, ["beyond", "未知太空"]),
    ],
    264055: [  # 龙龙公园 Draftosaurus
        ("exp-marina", "码头扩 (Marina)", 320777, ["marina", "码头"]),
        ("exp-aerial", "飞行表演扩 (Aerial Show)", 320778, ["aerial", "飞行"]),
    ],
    202977: [  # 细胞工厂 Cytosis
        ("exp-virus", "病毒扩 (Virus)", 267318, ["virus", "病毒"]),
    ],
    183840: [  # Oh My Goods!
        ("exp-longsdale", "朗斯代尔起义", 209323, ["longsdale", "朗斯代尔"]),
    ],
    254386: [  # 浣熊大亨 Raccoon Tycoon
        ("exp-fat-cat", "肥猫扩 (Fat Cat)", 279770, ["fat cat", "肥猫"]),
    ],
    284217: [  # 妙手神医 Rush M.D.
        ("exp-icu", "ICU 扩", 307299, ["icu"]),
    ],
}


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


def fetch_official_bgg_expansion_cover(bgg_exp_id: int) -> str:
    """Download official BGG expansion box art into public/covers/exp-<id>.webp (idempotent)."""
    dst = os.path.join(COVERS_DIR, f"exp-{bgg_exp_id}.webp")
    rel_url = f"/covers/exp-{bgg_exp_id}.webp"
    if os.path.isfile(dst) and os.path.getsize(dst) > 500:
        return rel_url

    os.makedirs(COVERS_DIR, exist_ok=True)
    api_url = f"https://api.geekdo.com/api/geekitems?objectid={bgg_exp_id}&objecttype=thing"
    headers = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36", "Accept": "application/json"}
    try:
        req = urllib.request.Request(api_url, headers=headers)
        data = json.loads(urllib.request.urlopen(req, timeout=12).read())
        imgs = (data.get("item") or {}).get("images") or {}
        img_url = imgs.get("previewthumb") or imgs.get("square200") or imgs.get("thumb") or imgs.get("original")
        if not img_url:
            return ""
        img_req = urllib.request.Request(img_url, headers={"User-Agent": headers["User-Agent"]})
        raw = urllib.request.urlopen(img_req, timeout=15).read()
        tmp_path = dst + ".tmp"
        with open(tmp_path, "wb") as f:
            f.write(raw)
        with Image.open(tmp_path) as im:
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGB")
            im.thumbnail((360, 360), Image.Resampling.LANCZOS)
            im.save(dst, "WEBP", quality=78, method=4)
        os.remove(tmp_path)
        return rel_url
    except Exception as e:
        print(f"  [warn] cover fetch failed for exp BGG #{bgg_exp_id}: {e}")
        return ""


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
    by_drive, by_en, by_zh = {}, {}, {}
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

    matches = {}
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
                        g = by_en[nk]; break
                    if nk in by_zh:
                        g = by_zh[nk]; break
            except Exception:
                pass
        if g:
            matches[g["docId"]] = full
    return matches


def assign_families(games):
    fam_members = defaultdict(list)
    for g in games:
        zh = (g.get("zhName") or g.get("name") or "").strip()
        en = (g.get("enName") or "").strip()
        en_low = en.lower()
        assigned = None
        for fid, fname, rule in FAMILY_RULES:
            if "zh_prefix" in rule and any(zh.startswith(p) for p in rule["zh_prefix"]):
                assigned = (fid, fname); break
            if "en_prefix" in rule and any(en_low.startswith(p) for p in rule["en_prefix"]):
                assigned = (fid, fname); break
        if assigned:
            g["familyId"] = assigned[0]
            g["familyName"] = assigned[1]
            fam_members[assigned[0]].append(g)
        else:
            g["familyId"] = g["docId"]
            g["familyName"] = zh or en or g["docId"]
            g["boxRole"] = "base"

    for fid, members in fam_members.items():
        if len(members) == 1:
            members[0]["familyId"] = members[0]["docId"]
            members[0]["familyName"] = (members[0].get("zhName") or members[0].get("name") or "").strip()
            members[0]["boxRole"] = "base"
            continue

        def base_score(x):
            zh = (x.get("zhName") or x.get("name") or "")
            en = (x.get("enName") or "").lower()
            is_exp = 2 if ("expansion" in en or "扩展" in zh or "扩充" in zh) else 0
            is_var = 1 if any(k in zh for k in ["：", ":", "∶", "墓穴", "熔岩", "冰堡"]) else 0
            return (is_exp, is_var, x.get("rank") or 999999)

        members.sort(key=base_score)
        for idx, m in enumerate(members):
            en = (m.get("enName") or "").lower()
            zh = (m.get("zhName") or m.get("name") or "")
            if "expansion" in en or "扩展" in zh or "扩充" in zh:
                m["boxRole"] = "expansion"
            elif idx == 0:
                m["boxRole"] = "base"
            else:
                m["boxRole"] = "expansion" if fid == "fam-dungeon-fighter" else "variant"


def match_curated_edition(curated_list, text: str) -> str:
    """Only classify an asset into an expansion if it matches one of this game's curated major expansions."""
    if not curated_list:
        return "base"
    low = (text or "").lower()
    for exp_id, _exp_name, _exp_bgg, kws in curated_list:
        if any(kw in low for kw in kws):
            return exp_id
    return "base"


def process_rebuilt_game(g, rebuilt_path, thumb_jobs, exp_covers):
    doc_id = g["docId"]
    pl_path = os.path.join(rebuilt_path, "physical_ledger.json")
    assets_src = os.path.join(rebuilt_path, "assets")
    led = json.load(open(pl_path))

    curated_exps = CURATED_MAJOR_EXPANSIONS.get(int(g.get("bggId") or 0), [])
    editions_map = {
        "base": {"id": "base", "name": "基础版", "role": "base", "coverUrl": g.get("coverUrl") or "", "bggId": g.get("bggId"), "cardsCount": 0, "boardsCount": 0, "tokensCount": 0}
    }
    for exp_id, exp_name, exp_bgg, _kws in curated_exps:
        editions_map[exp_id] = {
            "id": exp_id,
            "name": exp_name,
            "role": "expansion",
            "bggId": exp_bgg,
            "coverUrl": exp_covers.get(exp_bgg) or "",
            "cardsCount": 0,
            "boardsCount": 0,
            "tokensCount": 0,
        }

    preview_imgs = []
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
        ed_id = match_curated_edition(curated_exps, f"{b.get('label','')} {b.get('bom_name','')}")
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
        ed_id = match_curated_edition(curated_exps, f"{t.get('label','')} {t.get('bom_name','')}")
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

    decks_out = []
    card_seq = 0
    for d_idx, dk in enumerate(led.get("decks_and_cards") or []):
        ed_id = match_curated_edition(curated_exps, f"{dk.get('edition','')} {dk.get('title','')}")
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

    bom_out = []
    for i, b in enumerate(led.get("components_bom") or []):
        bid = b.get("id") or f"BOM_{i+1:02d}"
        cat = b.get("category") or "配件"
        nm = b.get("name_zh") or b.get("name_en") or f"配件 #{i+1}"
        kind = classify_bom_kind(cat, nm)
        ed_id = match_curated_edition(curated_exps, f"{b.get('edition_scope','')} {nm}")
        bom_out.append({
            "id": bid, "name": nm, "category": cat, "kind": kind,
            "qty": b.get("qty_display") or (f"×{b['qty_rulebook']}" if b.get("qty_rulebook") else ""),
            "spec": b.get("spec") or "", "edition": ed_id,
        })

    editions_list = [editions_map["base"]] + [editions_map[e[0]] for e in curated_exps]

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

    g["hasRealVisuals"] = detail_payload["hasRealAssets"]
    g["visualCounts"] = {
        "boards": len(boards_out),
        "tokens": len(tokens_out),
        "decks": len(decks_out),
        "cards": sum(dk["qty"] for dk in decks_out),
    }
    if preview_imgs:
        g["previewImgs"] = preview_imgs[:3]
    if curated_exps:
        g["internalExpansions"] = [
            {
                "id": editions_map[e[0]]["id"],
                "name": editions_map[e[0]]["name"],
                "bggId": e[2],
                "coverUrl": editions_map[e[0]]["coverUrl"],
                "cardsCount": editions_map[e[0]]["cardsCount"],
                "boardsCount": editions_map[e[0]]["boardsCount"],
                "tokensCount": editions_map[e[0]]["tokensCount"],
            }
            for e in curated_exps
        ]


def attach_curated_expansions_non_rebuilt(g, exp_covers):
    if g.get("hasRealVisuals"):
        return
    curated_exps = CURATED_MAJOR_EXPANSIONS.get(int(g.get("bggId") or 0), [])
    if not curated_exps:
        return
    g["internalExpansions"] = [
        {
            "id": exp_id,
            "name": exp_name,
            "bggId": exp_bgg,
            "coverUrl": exp_covers.get(exp_bgg) or "",
        }
        for exp_id, exp_name, exp_bgg, _kws in curated_exps
    ]


def main():
    games = json.load(open(SEED_PATH))
    assign_families(games)

    # 1. Download all official BGG box art covers for curated major expansions!
    all_exp_bggs = sorted({e[2] for exps in CURATED_MAJOR_EXPANSIONS.values() for e in exps})
    print(f"Fetching/checking {len(all_exp_bggs)} official BGG expansion covers...")
    exp_covers = {}
    with ThreadPoolExecutor(max_workers=6) as ex:
        results = list(ex.map(lambda bid: (bid, fetch_official_bgg_expansion_cover(bid)), all_exp_bggs))
    for bid, url in results:
        if url:
            exp_covers[bid] = url
    print(f"Official expansion covers ready: {len(exp_covers)}/{len(all_exp_bggs)}")

    rebuilt_matches = match_rebuilt_dirs(games)
    print(f"Matched {len(rebuilt_matches)} rebuilt visual games out of {len(games)} total.")

    thumb_jobs = []
    for g in games:
        g.pop("hasRealVisuals", None)
        g.pop("visualCounts", None)
        g.pop("previewImgs", None)
        g.pop("internalExpansions", None)
        if g["docId"] in rebuilt_matches:
            process_rebuilt_game(g, rebuilt_matches[g["docId"]], thumb_jobs, exp_covers)
        else:
            attach_curated_expansions_non_rebuilt(g, exp_covers)

    print(f"Checking/generating {len(thumb_jobs)} WebP thumbnails...")
    ok = 0
    with ThreadPoolExecutor(max_workers=8) as ex:
        for res in ex.map(lambda j: make_thumbnail(*j), thumb_jobs):
            if res:
                ok += 1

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
        meta["expansionCoversReady"] = len(exp_covers)
        with open(META_PATH, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=2)

    print(f"Done! thumbs={ok}/{len(thumb_jobs)}, families={len(fams)} (multi-box={multi_fams}), realVisualGames={with_real_vis}, curatedExpGames={with_int_exp}")


if __name__ == "__main__":
    main()
