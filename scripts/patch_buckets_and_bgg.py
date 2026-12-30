#!/usr/bin/env python3
"""
Normalize 'american' -> 'ameri' buckets, bind all verified BGG IDs, merge the 5 duplicate
name-* entries into their canonical bgg-* entries, and export missing WebP covers from 桌游资源库.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Dict

from PIL import Image, ImageOps

SITE_ROOT = Path("/home/xingguansu/boardgame/gosoviet-tablegame")
SEED_PATH = SITE_ROOT / "public" / "data" / "seed_games.json"
META_PATH = SITE_ROOT / "public" / "data" / "meta.json"
COVERS_DIR = SITE_ROOT / "public" / "covers"
LIB_ROOT = Path("/home/xingguansu/boardgame/桌游资源库")

# Verified BGG IDs + official English names + local 桌游资源库 folder for cover lookup
VERIFIED_MAP: Dict[str, Dict[str, Any]] = {
    # 18 newly bound verified BGG games
    "name-2": {"bggId": 350637, "enName": "Regroup! Chicken Army", "lib": "全军出鸡 My Shelfie"},
    "name-3": {"bggId": 922, "enName": "Kayanak", "lib": "冰上钓鱼"},
    "name-8": {"bggId": 231267, "enName": "Turing Tumble", "lib": "图灵反转 Turing Tumble"},
    "name-9": {"bggId": 357028, "enName": "Dungeon Fighter: Second Edition", "lib": "地城勇士"},
    "name-10": {"bggId": 111341, "enName": "The Great Zimbabwe", "lib": "大津巴布韦 The Great Zimbabwe"},
    "name-tcg": {"bggId": 2165, "enName": "Pokémon Trading Card Game", "lib": "宝可梦TCG"},
    "name-12": {"bggId": 366456, "enName": "My Shelfie", "lib": "我的书柜 My Shelfie"},
    "name-1400": {"bggId": 300300, "enName": "Chronicles of Crime: 1400", "lib": "推理事件簿：1400 Chronicles of Crime：1400"},
    "name-14": {"bggId": 163098, "enName": "Good Cop Bad Cop", "lib": "无间风云 good cop bad cop"},
    "name-16": {"bggId": 395133, "enName": "Beat the 8 Ball", "lib": "极限一发 beats the 8 ball"},
    "name-17": {"bggId": 350948, "enName": "Familiar Tales", "lib": "森灵传记 Familiar Tales"},
    "name-19": {"bggId": 212445, "enName": "Blood Bowl (2016 Edition)", "lib": "热血超级杯 Blood Bowl：2016 Edition"},
    "name-20": {"bggId": 1382, "enName": "Winner's Circle", "lib": "皇家赛马场 royal turf"},
    "name-21": {"bggId": 358896, "enName": "Spintronics", "lib": "自旋电路 Spintronics"},
    "name-22": {"bggId": 207016, "enName": "Flick 'em Up!: Dead of Winter", "lib": "荒野大弹客：死亡寒冬 flick’em up：dead of winter"},
    "name-23": {"bggId": 17025, "enName": "Poison", "lib": "药到病除 Poison"},
    "name-25": {"bggId": 194517, "enName": "Super Fantasy Brawl", "lib": "超级梦幻大乱斗 Super Fantasy Brawl"},
    "name-27": {"bggId": 346937, "enName": "Dragon Inferno", "lib": "龙城争夺战"},
    # 5 duplicates of existing canonical bgg-* entries (will merge & deduplicate)
    "name-4": {"bggId": 177524, "enName": "ICECOOL", "lib": "冰酷企鹅"},
    "name-6": {"bggId": 227072, "enName": "The Chameleon", "lib": "变色龙 The Chameleon"},
    "name-18": {"bggId": 102794, "enName": "Caverna: The Cave Farmers", "lib": "洞穴农夫 Caverna：The Cave Farmers"},
    "name-24": {"bggId": 331401, "enName": "Dog Park", "lib": "萌犬公园 Dog Park"},
    "name-26": {"bggId": 293889, "enName": "Fallout Shelter: The Board Game", "lib": "辐射避难所 Fallout Shelter：The Board Game"},
    # 6 domestic Chinese indie / STEM games genuinely not listed on BGG (keep bggId=None, bind English title + cover)
    "name": {"bggId": None, "enName": "Wanted and Recruit", "lib": "乌托邦里的赏金猎人"},
    "name-5": {"bggId": None, "enName": "Animal Bumper Car", "lib": "动物碰碰车"},
    "name-7": {"bggId": None, "enName": "Antique Street", "lib": "古玩街"},
    "name-11": {"bggId": None, "enName": "My Favorite Demon King", "lib": "我推的魔王"},
    "name-13": {"bggId": None, "enName": "I Am Survivor", "lib": "我要活下去"},
    "name-15": {"bggId": None, "enName": "Bridge or Bust", "lib": "智桥闯关 bridge or bust"},
}


def find_cover(lib_name: str) -> Path | None:
    d = LIB_ROOT / lib_name
    if not d.is_dir():
        return None
    for ext in (".jpg", ".jpeg", ".png", ".webp"):
        p = d / f"封面图{ext}"
        if p.is_file():
            return p
    return None


def convert_to_webp(src: Path, dst: Path, max_width: int = 320, quality: int = 78) -> bool:
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im)
        if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
            bg = Image.new("RGB", im.size, (25, 29, 38))
            rgba = im.convert("RGBA")
            bg.paste(rgba, mask=rgba.split()[3])
            im = bg
        elif im.mode != "RGB":
            im = im.convert("RGB")
        w, h = im.size
        if w > max_width:
            im = im.resize((max_width, max(1, round(h * max_width / w))), Image.Resampling.LANCZOS)
        dst.parent.mkdir(parents=True, exist_ok=True)
        im.save(dst, "WEBP", quality=quality, method=6)
    return True


def main() -> None:
    games = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    by_id = {g["docId"]: g for g in games}
    redirects: Dict[str, str] = {}
    merged_dups = 0
    bound_new = 0
    covers_added = 0
    ameri_fixed = 0

    # 1. Normalize buckets first on all records
    for g in games:
        if g.get("bucket") == "american":
            g["bucket"] = "ameri"
            ameri_fixed += 1

    # 2. Apply verified BGG bindings, merge duplicates, and export covers
    to_remove = set()
    for old_id, info in VERIFIED_MAP.items():
        if old_id not in by_id:
            continue
        g = by_id[old_id]
        bid = info["bggId"]
        en = info["enName"]
        lib_name = info["lib"]

        if bid:
            target_id = f"bgg-{bid}"
            redirects[old_id] = target_id
            if target_id in by_id and target_id != old_id:
                # Merge into existing canonical bgg-* record without losing owned/location/notes
                canon = by_id[target_id]
                if g.get("status") == "own" and not canon.get("status"):
                    canon["status"] = "own"
                if g.get("location") and not canon.get("location"):
                    canon["location"] = g["location"]
                if g.get("locations"):
                    canon["locations"] = sorted(set((canon.get("locations") or []) + g["locations"]))
                if g.get("notes") and not canon.get("notes"):
                    canon["notes"] = g["notes"]
                if g.get("gdriveFolderUrl") and not canon.get("gdriveFolderUrl"):
                    canon["gdriveFolderUrl"] = g["gdriveFolderUrl"]
                    canon["gdriveFolderId"] = g.get("gdriveFolderId", "")
                if not canon.get("enName"):
                    canon["enName"] = en
                canon["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                to_remove.add(old_id)
                merged_dups += 1
                continue
            else:
                g["docId"] = target_id
                g["bggId"] = bid
                g["enName"] = en
                if not g.get("libraryName"):
                    g["libraryName"] = lib_name
                g["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                by_id[target_id] = g
                bound_new += 1
        else:
            # Domestic Chinese indie / STEM game without BGG page
            g["enName"] = en
            if not g.get("libraryName"):
                g["libraryName"] = lib_name
            g["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

        # Export WebP cover if missing
        cur_id = g["docId"]
        if not g.get("coverUrl"):
            cov_src = find_cover(lib_name)
            if cov_src:
                dst = COVERS_DIR / f"{cur_id}.webp"
                if convert_to_webp(cov_src, dst):
                    g["coverUrl"] = f"/covers/{cur_id}.webp"
                    covers_added += 1

    final_games = [g for g in games if g["docId"] not in to_remove]

    # 3. Sanity-validate BGG overall ranks (prevent polluted sub-ranks / duplicate overall ranks)
    from collections import Counter as _RankCounter
    rank_counts = _RankCounter(int(g["rank"]) for g in final_games if g.get("rank"))
    dirty_ranks_cleared = 0
    for g in final_games:
        r = g.get("rank")
        if not r:
            continue
        r_int = int(r)
        jr = (g.get("jishi") or {}).get("jrank")
        is_dup = rank_counts[r_int] > 1
        # A genuine BGG Top-1000 game never lacks weight unless it's a verified brand-new blockbuster (e.g. jrank <= 500)
        is_suspicious_top = (r_int <= 1000 and not g.get("weight") and (not jr or int(jr) > 1000))
        if is_dup or is_suspicious_top:
            print(f"  [rank-guard] Clearing anomalous rank #{r_int} on {g['docId']} ({g.get('zhName') or g.get('name')})")
            g["rank"] = None
            g["rankBucket"] = ""
            dirty_ranks_cleared += 1

    # Ensure deterministic unique docIds & clean sort
    seen = set()
    for g in final_games:
        assert g["docId"] not in seen, f"Duplicate docId: {g['docId']}"
        seen.add(g["docId"])
    final_games.sort(key=lambda r: (0 if (r.get("rank") and r["rank"] > 0) else 1, r.get("rank") or 999999, (r.get("name") or "").lower()))

    SEED_PATH.write_text(json.dumps(final_games, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # Update meta.json
    meta = json.loads(META_PATH.read_text(encoding="utf-8")) if META_PATH.exists() else {}
    covers_bytes = sum(p.stat().st_size for p in COVERS_DIR.glob("*.webp"))
    bgg_bound = sum(1 for g in final_games if g.get("bggId"))
    covers_ok = sum(1 for g in final_games if g.get("coverUrl"))
    meta.update({
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "totalGames": len(final_games),
        "ownedGames": sum(1 for g in final_games if g.get("status") == "own"),
        "bggBound": bgg_bound,
        "bggMissing": len(final_games) - bgg_bound,
        "coversExported": covers_ok,
        "coversMissing": len(final_games) - covers_ok,
        "coversTotalMB": round(covers_bytes / 1024 / 1024, 2),
        "seedSizeKB": round(SEED_PATH.stat().st_size / 1024, 1),
        "locations": sorted({g["location"] for g in final_games if g.get("location")}),
        "legacyDocIdRedirects": redirects,
    })
    META_PATH.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    from collections import Counter
    print(f"Done! total={len(final_games)} | ameri_fixed={ameri_fixed} | bound_new={bound_new} | merged_dups={merged_dups} | covers_added={covers_added}")
    print("Buckets:", Counter(g.get("bucket") for g in final_games))
    print(f"BGG bound: {bgg_bound}/{len(final_games)} (missing: {len(final_games)-bgg_bound})")
    print(f"Covers present: {covers_ok}/{len(final_games)}")


if __name__ == "__main__":
    main()
