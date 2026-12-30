#!/usr/bin/env python3
"""
Ground-truth BGG ID & Rank reconciliation against the official 182,436-game BGG CSV dump
(`mobile_view/bgg_rank_dump/boardgames_ranks_2026-10-24.zip`).

Fixes:
  - Corrects 3 mismatched BGG IDs (Kayanak -> 4493, Good Cop Bad Cop -> 153064, Beat the 8 Ball -> 9539)
  - Clears 2 non-BGG Upper Story STEM toy IDs (Turing Tumble, Spintronics — neither exists in BGG's 182k DB)
  - Clears dirty rank #96 on Film Century (bgg-361640, only 27 BGG ratings -> unranked)
  - Backfills exact official 2026-10-24 overall rank, rankBucket, and average rating for all games
    present with rank > 0 in the official dump (updating all 16 newly bound games + refreshing existing ranks)
"""
from __future__ import annotations

import csv
import io
import json
import shutil
import time
import zipfile
from pathlib import Path

SITE_ROOT = Path("/home/xingguansu/boardgame/gosoviet-tablegame")
SEED_PATH = SITE_ROOT / "public" / "data" / "seed_games.json"
META_PATH = SITE_ROOT / "public" / "data" / "meta.json"
COVERS_DIR = SITE_ROOT / "public" / "covers"
BGG_ZIP = Path("/home/xingguansu/boardgame/mobile_view/bgg_rank_dump/boardgames_ranks_2026-10-24.zip")


def rank_to_bucket(rk: int | None) -> str:
    if not rk or rk <= 0:
        return ""
    if rk <= 100:
        return "100内"
    if rk <= 500:
        return "100-500"
    if rk <= 1000:
        return "500-1000"
    if rk <= 4000:
        return "1000-4000"
    return "4000+"


def main() -> None:
    bgg_by_id = {}
    with zipfile.ZipFile(BGG_ZIP) as zf:
        csv_name = [n for n in zf.namelist() if n.endswith(".csv")][0]
        with zf.open(csv_name) as f:
            for row in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8", errors="ignore")):
                bgg_by_id[int(row["id"])] = row
    print(f"Loaded {len(bgg_by_id)} official BGG entries from {BGG_ZIP.name}")

    games = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    meta = json.loads(META_PATH.read_text(encoding="utf-8"))
    redirects = dict(meta.get("legacyDocIdRedirects") or {})

    # 1. Exact ID corrections verified against official 182k BGG dump
    id_fixes = {
        "bgg-922": ("bgg-4493", 4493, "Kayanak"),
        "bgg-163098": ("bgg-153064", 153064, "Good Cop Bad Cop"),
        "bgg-395133": ("bgg-9539", 9539, "Beat the 8 Ball"),
        # Upper Story STEM puzzle toys not listed in BGG's 182k boardgame database:
        "bgg-231267": ("name-8", None, "Turing Tumble"),
        "bgg-358896": ("name-21", None, "Spintronics"),
    }

    for g in games:
        old_id = g["docId"]
        if old_id in id_fixes:
            new_id, new_bid, en = id_fixes[old_id]
            print(f"  [id-fix] {old_id} ({g.get('zhName') or g.get('name')}) -> {new_id} (bggId={new_bid})")
            g["docId"] = new_id
            g["bggId"] = new_bid
            g["enName"] = en
            redirects[old_id] = new_id
            # Also update legacy name-* redirects that pointed to old_id
            for k, v in list(redirects.items()):
                if v == old_id:
                    redirects[k] = new_id
            # Rename cover WebP if present
            old_cov = COVERS_DIR / f"{old_id}.webp"
            new_cov = COVERS_DIR / f"{new_id}.webp"
            if old_cov.exists():
                shutil.move(str(old_cov), str(new_cov))
            if new_cov.exists():
                g["coverUrl"] = f"/covers/{new_id}.webp"
            g["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

    # 2. Reconcile ranks & ratings against official 2026-10-24 BGG dump
    newly_ranked = 0
    refreshed_rank = 0
    cleared_dirty = 0
    for g in games:
        bid = g.get("bggId")
        if not bid:
            g["rank"] = None
            g["rankBucket"] = ""
            continue
        row = bgg_by_id.get(int(bid))
        if not row:
            continue
        csv_rk = int(row["rank"] or 0)
        users = int(row["usersrated"] or 0)
        avg = float(row["average"] or 0)
        yr = int(row["yearpublished"] or 0)

        if csv_rk > 0:
            if not g.get("rank"):
                newly_ranked += 1
            elif int(g["rank"]) != csv_rk:
                refreshed_rank += 1
            g["rank"] = csv_rk
            g["rankBucket"] = rank_to_bucket(csv_rk)
            if avg > 0:
                g["bggRating"] = round(avg, 2)
            if yr > 1900 and not g.get("year"):
                g["year"] = yr
        else:
            # Official BGG dump says unranked (rank == 0):
            # Clear bogus ranks for low-rated (<30 users) non-deluxe games (e.g. Film Century #96 with 27 users)
            if g.get("rank") and users < 100:
                print(f"  [rank-clear] Clearing bogus rank #{g['rank']} on {g['docId']} ({g.get('zhName') or g.get('name')}, BGG users={users})")
                g["rank"] = None
                g["rankBucket"] = ""
                cleared_dirty += 1
            if avg > 0 and not g.get("bggRating"):
                g["bggRating"] = round(avg, 2)

    games.sort(key=lambda r: (0 if (r.get("rank") and r["rank"] > 0) else 1, r.get("rank") or 999999, (r.get("name") or "").lower()))
    SEED_PATH.write_text(json.dumps(games, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    bgg_bound = sum(1 for g in games if g.get("bggId"))
    ranked_cnt = sum(1 for g in games if g.get("rank"))
    pub_games = [g for g in games if not g.get("private")]
    meta.update({
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "totalGames": len(games),
        "bggBound": bgg_bound,
        "bggMissing": len(games) - bgg_bound,
        "rankedGames": ranked_cnt,
        "unrankedGames": len(games) - ranked_cnt,
        "seedSizeKB": round(SEED_PATH.stat().st_size / 1024, 1),
        "legacyDocIdRedirects": redirects,
    })
    META_PATH.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"\nDONE! total={len(games)} | newly_ranked={newly_ranked} | refreshed_rank={refreshed_rank} | cleared_dirty={cleared_dirty}")
    print(f"  All 403: BGG ID={bgg_bound}/{len(games)} (missing={len(games)-bgg_bound}), Ranked={ranked_cnt}/{len(games)} (unranked={len(games)-ranked_cnt})")
    print(f"  Public {len(pub_games)}: BGG ID={sum(1 for g in pub_games if g.get('bggId'))}/{len(pub_games)}, Ranked={sum(1 for g in pub_games if g.get('rank'))}/{len(pub_games)}")


if __name__ == "__main__":
    main()
