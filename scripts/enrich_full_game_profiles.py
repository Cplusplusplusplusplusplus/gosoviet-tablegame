#!/usr/bin/env python3
"""
Enrich all 403 games in gosoviet-tablegame/public/data/seed_games.json with comprehensive
local data (zero API quota):
  1. 390 cached physical ledgers (`ledger_workspace/m1_cache/ledgers/` + `rebuilt/`):
       - components (BOM: category, name, qty, spec, ruleAnchor)
       - physical.sleeveSpecs (deck, sizeMm, count, standard, source)
       - physical.componentSummary (total_cards_summary)
       - gameplayIcons (symbol, name, meaning, ruleRef)
  2. Official 182,436-game BGG dump (`boardgames_ranks_2026-10-24.zip`):
       - bggStats: rank, average, bayesAverage, usersRated, subRanks (策略榜/美式榜/家庭榜/聚会榜/战棋榜/抽象榜/儿童榜)
  3. `mobile_view/bgg_meta.json` (426 games):
       - minAge, designers, publishers, categories, mechanics, subdomains
  4. `mobile_view/jishi_catalog.json` (3,827 games):
       - jishi mode, theme, diff, ptime, tags, designer, publisher, jrank, url
  5. Any local `media_assets_manifest.json` (`m4_cache/` or `m5_outputs/`):
       - howToPlay: hook, coreFlow, commonMistakes, videos
"""
from __future__ import annotations

import csv
import io
import json
import re
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional

BOARDGAME_ROOT = Path("/home/xingguansu/boardgame")
SITE_ROOT = BOARDGAME_ROOT / "gosoviet-tablegame"
SEED_PATH = SITE_ROOT / "public" / "data" / "seed_games.json"
META_PATH = SITE_ROOT / "public" / "data" / "meta.json"

M1_LEDGERS_DIR = BOARDGAME_ROOT / "ledger_workspace" / "m1_cache" / "ledgers"
REBUILT_DIR = BOARDGAME_ROOT / "ledger_workspace" / "rebuilt"
M4_CACHE_DIR = BOARDGAME_ROOT / "ledger_workspace" / "m4_cache"
M5_OUT_DIR = BOARDGAME_ROOT / "ledger_workspace" / "m5_outputs"
BGG_ZIP = BOARDGAME_ROOT / "mobile_view" / "bgg_rank_dump" / "boardgames_ranks_2026-10-24.zip"
BGG_META_PATH = BOARDGAME_ROOT / "mobile_view" / "bgg_meta.json"
JISHI_CAT_PATH = BOARDGAME_ROOT / "mobile_view" / "jishi_catalog.json"

SUBRANK_LABELS = [
    ("strategygames_rank", "策略榜"),
    ("thematic_rank", "美式榜"),
    ("familygames_rank", "家庭榜"),
    ("partygames_rank", "聚会榜"),
    ("wargames_rank", "战棋榜"),
    ("abstracts_rank", "抽象榜"),
    ("childrensgames_rank", "儿童榜"),
    ("cgs_rank", "集换卡榜"),
]


def norm_key(s: str) -> str:
    return re.sub(r"[\s:：·•・\-—–_（）()\[\]【】'\"’“”,./<>?\\|]+", "", str(s or "").lower())


def load_bgg_dump() -> Dict[int, Dict[str, str]]:
    out: Dict[int, Dict[str, str]] = {}
    if not BGG_ZIP.exists():
        return out
    with zipfile.ZipFile(BGG_ZIP) as zf:
        csv_name = [n for n in zf.namelist() if n.endswith(".csv")][0]
        with zf.open(csv_name) as f:
            for row in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8", errors="ignore")):
                out[int(row["id"])] = row
    return out


def parse_ledger_file(path: Path) -> Optional[Dict[str, Any]]:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(raw, dict):
        return None

    # Handle v1.0.0 schema vs legacy cfg_v0 / L3-* variants
    if raw.get("schema_version") == "1.0.0" and isinstance(raw.get("game"), dict):
        g = raw["game"]
        bom = []
        for b in raw.get("components_bom") or []:
            if not isinstance(b, dict):
                continue
            bom.append({
                "category": str(b.get("category") or "配件").strip(),
                "name": str(b.get("name_zh") or b.get("name") or "").strip(),
                "qty": str(b.get("qty_display") or b.get("qty") or "").strip(),
                "spec": str(b.get("spec") or "").strip(),
                "ruleAnchor": str(b.get("rule_anchor") or "").strip()[:140],
            })
        sleeves = []
        for s in raw.get("card_specs") or []:
            if not isinstance(s, dict):
                continue
            sleeves.append({
                "deck": str(s.get("deck") or "卡牌").strip(),
                "sizeMm": str(s.get("size_mm") or "").strip(),
                "count": s.get("card_count") or str(s.get("count") or "").strip(),
                "note": " · ".join(x for x in (str(s.get("standard") or "").strip(), str(s.get("source") or "").strip()) if x)[:120],
            })
        icons = []
        for ic in raw.get("iconography") or []:
            if not isinstance(ic, dict):
                continue
            icons.append({
                "symbol": str(ic.get("symbol") or "").strip()[:48],
                "name": str(ic.get("name_zh") or ic.get("name") or "").strip()[:60],
                "meaning": str(ic.get("meaning") or "").strip()[:220],
                "ruleRef": str(ic.get("rule_ref") or "").strip()[:120],
            })
        rows = []
        for r in raw.get("card_table_rows") or []:
            if isinstance(r, dict):
                rows.append({
                    "id": str(r.get("id") or "").strip(),
                    "name": str(r.get("name") or "").strip(),
                    "qty": str(r.get("qty") or "").strip(),
                    "deck": str(r.get("deck") or "").strip(),
                    "effect": str(r.get("effect") or "").strip()[:260],
                })
        return {
            "name_zh": str(g.get("name_zh") or ""),
            "name_en": str(g.get("name_en") or ""),
            "bgg_id": int(g.get("bgg_id") or 0),
            "players": str(g.get("players") or ""),
            "playtime": str(g.get("playtime") or ""),
            "summary": str(g.get("total_cards_summary") or ""),
            "bom": bom,
            "sleeves": sleeves,
            "icons": icons,
            "card_table_rows": rows,
        }

    src = raw.get("cfg") if isinstance(raw.get("cfg"), dict) else raw
    bom = []
    for b in src.get("bom") or src.get("components_bom") or []:
        if not isinstance(b, dict):
            continue
        name = str(b.get("name") or b.get("name_zh") or b.get("item") or "").strip()
        if not name:
            continue
        bom.append({
            "category": str(b.get("category") or "配件").strip(),
            "name": name,
            "qty": str(b.get("qty") or b.get("qty_display") or b.get("count") or "").strip(),
            "spec": str(b.get("spec") or b.get("note") or "").strip()[:180],
            "ruleAnchor": str(b.get("rule_anchor") or "").strip()[:140],
        })
    sleeves = []
    for s in src.get("sleeves") or src.get("card_specs") or []:
        if not isinstance(s, dict):
            continue
        cnt_raw = s.get("count") or s.get("card_count") or ""
        m_int = re.search(r"\d+", str(cnt_raw))
        cnt_val = int(m_int.group(0)) if m_int else str(cnt_raw).strip()
        sleeves.append({
            "deck": str(s.get("deck") or s.get("name") or "卡牌").strip()[:80],
            "sizeMm": str(s.get("size_mm") or s.get("size") or "").strip()[:40],
            "count": cnt_val,
            "note": " · ".join(x for x in (str(s.get("standard") or "").strip(), str(s.get("source") or "").strip()) if x)[:120],
        })
    icons = []
    for ic in src.get("icons") or src.get("iconography") or []:
        if not isinstance(ic, dict):
            continue
        meaning = str(ic.get("meaning") or ic.get("desc") or "").strip()
        name = str(ic.get("name") or ic.get("name_zh") or "").strip()
        if not (meaning or name):
            continue
        icons.append({
            "symbol": str(ic.get("symbol") or ic.get("icon") or "").strip()[:48],
            "name": name[:60],
            "meaning": meaning[:220],
            "ruleRef": str(ic.get("rule_ref") or ic.get("rule_anchor") or "").strip()[:120],
        })
    rows = []
    for r in src.get("card_table_rows") or []:
        if isinstance(r, dict):
            rows.append({
                "id": str(r.get("id") or "").strip(),
                "name": str(r.get("name") or "").strip(),
                "qty": str(r.get("qty") or "").strip(),
                "deck": str(r.get("deck") or "").strip(),
                "effect": str(r.get("effect") or "").strip()[:260],
            })
    return {
        "name_zh": str(src.get("title_zh") or src.get("game_cn") or src.get("name_zh") or ""),
        "name_en": str(src.get("title_en") or src.get("game_en") or src.get("name_en") or ""),
        "bgg_id": int(re.sub(r"\D+", "", str(src.get("bgg_id") or "0")) or 0),
        "players": str(src.get("players") or ""),
        "playtime": str(src.get("playtime") or ""),
        "summary": str(src.get("total_cards_summary") or src.get("sleeve_source") or ""),
        "bom": bom,
        "sleeves": sleeves,
        "icons": icons,
        "card_table_rows": rows,
    }


def load_all_ledgers() -> tuple[Dict[str, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    by_drive: Dict[str, Dict[str, Any]] = {}
    by_name: Dict[str, Dict[str, Any]] = {}

    # 1. Load m1_cache/ledgers (390 games)
    if M1_LEDGERS_DIR.is_dir():
        for p in sorted(M1_LEDGERS_DIR.glob("*.json")):
            did = p.name.split("__", 1)[0]
            parsed = parse_ledger_file(p)
            if not parsed:
                continue
            by_drive[did] = parsed
            for nm in (parsed["name_zh"], parsed["name_en"]):
                nk = norm_key(nm)
                if len(nk) >= 2 and nk not in by_name:
                    by_name[nk] = parsed

    # 2. Override with rebuilt v1.0.0 ledgers (higher quality, M5-anchored!)
    if REBUILT_DIR.is_dir():
        for d in sorted(REBUILT_DIR.iterdir()):
            jp = d / "physical_ledger.json"
            if not jp.is_file():
                continue
            m = re.match(r"^M\d+_(.+?)__", d.name)
            did = m.group(1) if m else ""
            parsed = parse_ledger_file(jp)
            if not parsed:
                continue
            if did:
                by_drive[did] = parsed
            for nm in (parsed["name_zh"], parsed["name_en"]):
                nk = norm_key(nm)
                if len(nk) >= 2:
                    by_name[nk] = parsed

    return by_drive, by_name


def load_video_manifests() -> Dict[str, Dict[str, Any]]:
    """Load any local media_assets_manifest.json with hook / core_flow / common_mistakes / videos."""
    by_drive: Dict[str, Dict[str, Any]] = {}
    for root in (M4_CACHE_DIR, M5_OUT_DIR):
        if not root.is_dir():
            continue
        for mp in root.rglob("media_assets_manifest.json"):
            try:
                d = json.loads(mp.read_text(encoding="utf-8"))
                fid = str(d.get("folder_id") or "").strip()
                if fid and (d.get("core_flow") or d.get("hook") or d.get("videos")):
                    by_drive[fid] = {
                        "hook": str(d.get("hook") or "").strip(),
                        "coreFlow": [str(x).strip() for x in (d.get("core_flow") or []) if str(x).strip()],
                        "commonMistakes": [str(x).strip() for x in (d.get("common_mistakes") or []) if str(x).strip()],
                        "videos": [
                            {
                                "lang": v.get("lang", ""),
                                "platform": v.get("platform", ""),
                                "title": v.get("title", ""),
                                "creator": v.get("creator", ""),
                                "url": v.get("url", ""),
                            }
                            for v in (d.get("videos") or [])[:6]
                            if isinstance(v, dict) and v.get("url")
                        ],
                    }
            except Exception:
                continue
    return by_drive


def main() -> None:
    games = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    bgg_dump = load_bgg_dump()
    bgg_meta = json.loads(BGG_META_PATH.read_text(encoding="utf-8")) if BGG_META_PATH.exists() else {}
    jishi_cat = json.loads(JISHI_CAT_PATH.read_text(encoding="utf-8")) if JISHI_CAT_PATH.exists() else {}
    ledgers_by_drive, ledgers_by_name = load_all_ledgers()
    manifests_by_drive = load_video_manifests()

    # Build jishi lookup by bgg id and normalized zh
    jishi_by_bgg: Dict[int, Dict[str, Any]] = {}
    for jv in jishi_cat.values():
        if isinstance(jv, dict) and jv.get("bgg"):
            try:
                jishi_by_bgg[int(jv["bgg"])] = jv
            except Exception:
                pass

    stats_bom = 0
    stats_icons = 0
    stats_sleeves = 0
    stats_bgg_rich = 0
    stats_howto = 0
    stats_card_tables = 0
    details_dir = SITE_ROOT / "public" / "data" / "details"
    details_dir.mkdir(parents=True, exist_ok=True)

    for g in games:
        bid = int(g.get("bggId") or 0)
        did = str(g.get("gdriveFolderId") or "").strip()
        if not did and g.get("gdriveFolderUrl"):
            mm = re.search(r"/folders/([^/?#]+)", str(g["gdriveFolderUrl"]))
            if mm:
                did = mm.group(1)

        # 1. Enrich BGG official stats (rank, average, bayes, users, sub-ranks) & bgg_meta (age, designers, publishers)
        bgg_row = bgg_dump.get(bid) if bid else None
        bm = bgg_meta.get(str(bid)) if bid else None

        sub_ranks = []
        if bgg_row:
            for col, lbl in SUBRANK_LABELS:
                val = str(bgg_row.get(col) or "").strip()
                if val.isdigit() and int(val) > 0:
                    sub_ranks.append({"label": lbl, "rank": int(val)})
            avg = float(bgg_row.get("average") or 0)
            bayes = float(bgg_row.get("bayesaverage") or 0)
            users = int(bgg_row.get("usersrated") or 0)
            g["bggStats"] = {
                "usersRated": users,
                "average": round(avg, 2) if avg > 0 else (g.get("bggRating") or None),
                "bayesAverage": round(bayes, 2) if bayes > 0 else None,
                "subRanks": sub_ranks,
            }
            if avg > 0 and not g.get("bggRating"):
                g["bggRating"] = round(avg, 2)
            stats_bgg_rich += 1

        if isinstance(bm, dict):
            if bm.get("min_age") and not g.get("minAge"):
                g["minAge"] = int(bm["min_age"])
            if bm.get("designers"):
                g["designers"] = [str(x) for x in bm["designers"][:5]]
            if bm.get("publishers"):
                g["publishers"] = [str(x) for x in bm["publishers"][:4]]
            if bm.get("categories") and not g.get("categories"):
                g["categories"] = [str(x) for x in bm["categories"][:8]]
            if bm.get("mechanics") and not g.get("mechanics"):
                g["mechanics"] = [str(x) for x in bm["mechanics"][:12]]
            if bm.get("min_players") and not g.get("minPlayers"):
                g["minPlayers"] = int(bm["min_players"])
            if bm.get("max_players") and not g.get("maxPlayers"):
                g["maxPlayers"] = int(bm["max_players"])

        # Jishi fallback enrichment
        jc = jishi_by_bgg.get(bid) if bid else None
        if jc and not g.get("jishi"):
            g["jishi"] = {
                "gid": str(jc.get("gid") or ""),
                "zh": str(jc.get("zh") or ""),
                "jrank": jc.get("jrank"),
                "diff": jc.get("diff"),
                "tags": list(jc.get("tags") or []),
                "mode": str(jc.get("mode") or ""),
                "theme": str(jc.get("theme") or ""),
                "price": str(jc.get("price") or ""),
                "publisher": str(jc.get("publisher") or ""),
                "designer": str(jc.get("designer") or ""),
                "url": str(jc.get("url") or ""),
            }

        # 2. Enrich physical ledger BOM, sleeves, and gameplay icons!
        led = ledgers_by_drive.get(did) if did else None
        if not led:
            for nm in (g.get("zhName"), g.get("name"), g.get("enName")):
                nk = norm_key(nm or "")
                if nk and nk in ledgers_by_name:
                    led = ledgers_by_name[nk]
                    break

        if led:
            phy = g.setdefault("physical", {
                "boxDimsMm": "", "weightGrams": None, "sleeveSpecs": [], "storageNotes": "", "componentSummary": ""
            })
            if led["summary"] and not phy.get("componentSummary"):
                phy["componentSummary"] = led["summary"][:280]
            if led["sleeves"]:
                phy["sleeveSpecs"] = led["sleeves"][:12]
                stats_sleeves += 1
            if led["bom"]:
                g["components"] = led["bom"][:24]
                stats_bom += 1
            if led["icons"]:
                g["gameplayIcons"] = led["icons"][:16]
                stats_icons += 1
            if led.get("card_table_rows"):
                rows = led["card_table_rows"]
                g["cardTableCount"] = len(rows)
                (details_dir / f"{g['docId']}.json").write_text(
                    json.dumps({"docId": g["docId"], "cardTableRows": rows}, ensure_ascii=False, separators=(",", ":")),
                    encoding="utf-8",
                )
                stats_card_tables += 1
            if led["players"] and not g.get("playerRange"):
                g["playerRange"] = led["players"]

        # 3. Enrich How-to-Play manifest if available locally
        if did and did in manifests_by_drive:
            g["howToPlay"] = manifests_by_drive[did]
            stats_howto += 1

    SEED_PATH.write_text(json.dumps(games, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # Update meta.json
    meta = json.loads(META_PATH.read_text(encoding="utf-8"))
    meta.update({
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "totalGames": len(games),
        "seedSizeKB": round(SEED_PATH.stat().st_size / 1024, 1),
    })
    META_PATH.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    print(
        f"Enriched {len(games)} games -> seed_games.json ({meta['seedSizeKB']} KB):\n"
        f"  BOM components : {stats_bom}/{len(games)}\n"
        f"  Gameplay icons : {stats_icons}/{len(games)}\n"
        f"  Sleeve specs   : {stats_sleeves}/{len(games)}\n"
        f"  BGG rich stats : {stats_bgg_rich}/{len(games)}\n"
        f"  Card tables    : {stats_card_tables}/{len(games)} (saved to public/data/details/)\n"
        f"  How-to-play    : {stats_howto}/{len(games)}"
    )


if __name__ == "__main__":
    main()
