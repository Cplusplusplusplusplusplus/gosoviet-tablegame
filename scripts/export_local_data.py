#!/usr/bin/env python3
"""Export merged local boardgame collection + rich metadata + compressed WebP covers
into public/data/seed_games.json, public/data/meta.json, and public/covers/*.webp.

Read-only on /home/xingguansu/boardgame/mobile_view, /data, /tts_processed, /桌游资源库.
Run with: /home/xingguansu/boardgame/venv/bin/python scripts/export_local_data.py
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

SCRIPT_DIR = Path(__file__).resolve().parent
APP_ROOT = SCRIPT_DIR.parent
BOARDGAME_ROOT = APP_ROOT.parent
MOBILE_VIEW = BOARDGAME_ROOT / "mobile_view"
DATA_DIR = BOARDGAME_ROOT / "data"
LIB_ROOT = BOARDGAME_ROOT / "桌游资源库"
TTS_ROOT = BOARDGAME_ROOT / "tts_processed"
DRIVE_INDEX_PATH = BOARDGAME_ROOT / "notebooklm_backfill" / "drive_root_index.json"

OUT_DATA_DIR = APP_ROOT / "public" / "data"
OUT_COVERS_DIR = APP_ROOT / "public" / "covers"

sys.path.insert(0, str(MOBILE_VIEW))
import collection as local_collection  # noqa: E402

IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic", ".heif", ".tif", ".tiff", ".avif")


def norm_text(s: str) -> str:
    if not s:
        return ""
    s = s.lower().strip()
    s = re.sub(r"[：:·•・\-—–_（）()\[\]【】'\"’“”`~!@#$%^&*+=,./<>?\\|\s]+", "", s)
    return s


def extract_paren_parts(name: str) -> list[str]:
    """Split '中文名 (English Name)' into candidate normalized keys."""
    out = []
    if not name:
        return out
    out.append(name)
    m = re.match(r"^\s*(.+?)\s*[（(]([^()（）]+)[)）]\s*$", name)
    if m:
        out.append(m.group(1).strip())
        out.append(m.group(2).strip())
    return [x for x in out if x]


def sanitize_doc_id(bgg_id: int, key: str, seen: set[str]) -> str:
    if bgg_id and bgg_id > 0:
        base = f"bgg-{bgg_id}"
    else:
        raw = (key or "game").lower()
        raw = re.sub(r"[^a-z0-9\-]+", "-", raw).strip("-")
        if not raw:
            import hashlib
            raw = "g-" + hashlib.md5((key or "game").encode("utf-8")).hexdigest()[:10]
        base = raw[:60]
    candidate = base
    i = 2
    while candidate in seen:
        candidate = f"{base}-{i}"
        i += 1
    seen.add(candidate)
    return candidate


def load_json_safe(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        print(f"[warn] failed to load {path}: {exc}")
        return default


def find_local_cover(game: dict[str, Any], lib_entry: dict[str, Any] | None) -> Path | None:
    shelf = game.get("shelf") or {}
    # 1. mobile_view/thumbs/<basename> from shelf.library_cover
    lib_cov = str(shelf.get("library_cover") or "")
    if lib_cov.startswith("/thumbs/"):
        p = MOBILE_VIEW / "thumbs" / Path(lib_cov.split("?", 1)[0]).name
        if p.is_file():
            return p
    # 2. data/_gs_covers/<basename> from game.cover
    cov = str(game.get("cover") or "")
    if cov.startswith("/covers/"):
        p = DATA_DIR / "_gs_covers" / Path(cov.split("?", 1)[0]).name
        if p.is_file():
            return p
    # Also try bgg_id thumb directly
    bgg_id = int(game.get("bgg_id") or 0)
    if bgg_id > 0:
        p = DATA_DIR / "_gs_covers" / f"{bgg_id}_thumb.jpg"
        if p.is_file():
            return p
    # 3. 桌游资源库/<folder>/封面图.*
    folder_candidates = []
    if shelf.get("library_name"):
        folder_candidates.append(str(shelf["library_name"]))
    if lib_entry and lib_entry.get("name"):
        folder_candidates.append(str(lib_entry["name"]))
    for fname in folder_candidates:
        fp = LIB_ROOT / fname
        if not fp.is_dir():
            continue
        for ext in IMAGE_EXTS:
            cand = fp / f"封面图{ext}"
            if cand.is_file():
                return cand
        cov_dir = fp / "封面"
        if cov_dir.is_dir():
            for child in sorted(cov_dir.iterdir()):
                if child.is_file() and child.suffix.lower() in IMAGE_EXTS:
                    return child
    return None


def convert_to_webp(src: Path, dst: Path, max_width: int = 320, quality: int = 78) -> bool:
    try:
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
                nh = max(1, round(h * max_width / w))
                im = im.resize((max_width, nh), Image.Resampling.LANCZOS)
            dst.parent.mkdir(parents=True, exist_ok=True)
            im.save(dst, "WEBP", quality=quality, method=6)
        return True
    except Exception as exc:
        print(f"[warn] cover convert failed {src} -> {dst}: {exc}")
        return False


def main() -> None:
    t0 = time.time()
    OUT_DATA_DIR.mkdir(parents=True, exist_ok=True)
    OUT_COVERS_DIR.mkdir(parents=True, exist_ok=True)

    # Clear previous generated covers? Keep deterministic overwrite.
    col = local_collection.Collection()
    col.load()
    raw_games = col.public_view()
    print(f"[info] loaded {len(raw_games)} merged games from mobile_view/collection.py")

    # Jishi catalog index
    jishi_cat = load_json_safe(MOBILE_VIEW / "jishi_catalog.json", {}) or {}
    jishi_by_bgg: dict[int, dict[str, Any]] = {}
    jishi_by_gid: dict[str, dict[str, Any]] = {}
    jishi_by_zh: dict[str, dict[str, Any]] = {}
    for gid, entry in jishi_cat.items():
        if not isinstance(entry, dict):
            continue
        gid_str = str(entry.get("gid") or gid)
        jishi_by_gid[gid_str] = entry
        try:
            bgg = int(entry.get("bgg") or 0)
        except (TypeError, ValueError):
            bgg = 0
        if bgg > 0 and bgg not in jishi_by_bgg:
            jishi_by_bgg[bgg] = entry
        zh = norm_text(str(entry.get("zh") or ""))
        if zh and zh not in jishi_by_zh:
            jishi_by_zh[zh] = entry

    # Library index
    lib_json = load_json_safe(MOBILE_VIEW / "library.json", {}) or {}
    lib_by_bgg: dict[int, dict[str, Any]] = {}
    lib_by_name: dict[str, dict[str, Any]] = {}
    for lg in lib_json.get("games") or []:
        try:
            bgg = int(lg.get("bgg") or 0)
        except (TypeError, ValueError):
            bgg = 0
        if bgg > 0 and bgg not in lib_by_bgg:
            lib_by_bgg[bgg] = lg
        nm = str(lg.get("name") or "")
        if nm:
            lib_by_name[nm] = lg
            lib_by_name[norm_text(nm)] = lg

    # Google Drive root folders index
    drive_index = load_json_safe(DRIVE_INDEX_PATH, []) or []
    drive_by_key: dict[str, dict[str, str]] = {}
    for item in drive_index:
        if item.get("mimeType") != "application/vnd.google-apps.folder":
            continue
        name = str(item.get("name") or "")
        fid = str(item.get("id") or "")
        if not fid or not name or name.startswith("00_"):
            continue
        info = {"id": fid, "name": name, "url": f"https://drive.google.com/drive/folders/{fid}"}
        for cand in extract_paren_parts(name):
            nk = norm_text(cand)
            if nk and nk not in drive_by_key:
                drive_by_key[nk] = info

    # TTS registry + mod_index enrichment
    tts_reg = load_json_safe(TTS_ROOT / "_registry.json", {}) or {}
    tts_by_key: dict[str, list[dict[str, Any]]] = {}
    for mod in tts_reg.get("mods") or []:
        if not isinstance(mod, dict):
            continue
        game_name = str(mod.get("game_name") or "")
        if not game_name:
            continue
        proc_dir = Path(str(mod.get("processed_dir") or ""))
        mod_idx_path = proc_dir / "mod_index.json"
        mi = load_json_safe(mod_idx_path, {}) if mod_idx_path.is_file() else {}
        stats = (mi or {}).get("stats") or {}
        deck_count = int(stats.get("decks_count") or len((mi or {}).get("decks") or {}))
        card_count = int(stats.get("cards_count") or 0)
        image_count = int(stats.get("images_count") or len((mi or {}).get("images") or []))
        raw_models_count = int(stats.get("raw_models_count") or len((mi or {}).get("raw_models") or []))
        mod_summary = {
            "workshopId": str(mod.get("workshop_id") or ""),
            "modFolder": str(mod.get("mod_folder") or ""),
            "saveName": str(mod.get("save_name") or ""),
            "language": str(mod.get("language") or ""),
            "category": str(mod.get("source_category") or ""),
            "extracted": mod_idx_path.is_file(),
            "deckCount": deck_count,
            "cardCount": card_count,
            "imageCount": image_count,
            "rawModelsCount": raw_models_count,
            "gdriveRawPath": str(mod.get("gdrive_raw_target") or ""),
            "gdriveProcessedPath": str(mod.get("gdrive_processed_target") or ""),
        }
        seen_keys_for_mod: set[str] = set()
        for cand in extract_paren_parts(game_name) + [str(mod.get("save_name") or "")]:
            nk = norm_text(cand)
            if nk and nk not in seen_keys_for_mod:
                seen_keys_for_mod.add(nk)
                tts_by_key.setdefault(nk, []).append(mod_summary)

    seen_doc_ids: set[str] = set()
    exported_games: list[dict[str, Any]] = []
    covers_ok = 0
    covers_missing = 0
    drive_matched = 0
    tts_matched = 0
    rulebooks_total = 0
    models3d_total = 0

    for g in raw_games:
        bgg_id = int(g.get("bgg_id") or 0)
        key = str(g.get("key") or "")
        doc_id = sanitize_doc_id(bgg_id, key, seen_doc_ids)
        shelf = g.get("shelf") or {}

        # Match Jishi
        jishi_gid = str(g.get("jishi_gid") or "")
        jishi = None
        if jishi_gid and jishi_gid in jishi_by_gid:
            jishi = jishi_by_gid[jishi_gid]
        elif bgg_id > 0 and bgg_id in jishi_by_bgg:
            jishi = jishi_by_bgg[bgg_id]
        else:
            for nm in (g.get("name"), g.get("name_original"), shelf.get("library_name")):
                nk = norm_text(str(nm or ""))
                if nk and nk in jishi_by_zh:
                    jishi = jishi_by_zh[nk]
                    break

        # Match Library folder
        lib_entry = None
        lib_name = str(shelf.get("library_name") or "")
        if lib_name and lib_name in lib_by_name:
            lib_entry = lib_by_name[lib_name]
        elif bgg_id > 0 and bgg_id in lib_by_bgg:
            lib_entry = lib_by_bgg[bgg_id]
        elif lib_name and norm_text(lib_name) in lib_by_name:
            lib_entry = lib_by_name[norm_text(lib_name)]

        # Match Google Drive folder
        drive_info = None
        candidate_names = [
            str(g.get("name") or ""),
            str(g.get("name_original") or ""),
            str((jishi or {}).get("zh") or ""),
            lib_name,
        ]
        for nm in candidate_names:
            for part in extract_paren_parts(nm):
                nk = norm_text(part)
                if nk and nk in drive_by_key:
                    drive_info = drive_by_key[nk]
                    break
            if drive_info:
                break
        if drive_info:
            drive_matched += 1
        drive_url = drive_info["url"] if drive_info else ""

        # Match TTS mods (dedupe by workshopId)
        mods_map: dict[str, dict[str, Any]] = {}
        for nm in candidate_names:
            for part in extract_paren_parts(nm):
                nk = norm_text(part)
                if nk and nk in tts_by_key:
                    for ms in tts_by_key[nk]:
                        wid = ms.get("workshopId") or ms.get("modFolder")
                        if wid and wid not in mods_map:
                            mods_map[wid] = ms
        tts_mods = list(mods_map.values())
        if tts_mods:
            tts_matched += 1
        tts_data = {
            "hasTts": bool(tts_mods),
            "modCount": len(tts_mods),
            "extractedCount": sum(1 for m in tts_mods if m.get("extracted")),
            "totalDecks": sum(m.get("deckCount", 0) for m in tts_mods),
            "totalCards": sum(m.get("cardCount", 0) for m in tts_mods),
            "totalImages": sum(m.get("imageCount", 0) for m in tts_mods),
            "mods": tts_mods,
        }

        # Library files -> rulebooks / stickers / models3d / photoCount
        rulebooks = []
        stickers_count = 0
        photo_count = 0
        models3d = []
        if lib_entry:
            counts = lib_entry.get("counts") or {}
            stickers_count = int(counts.get("贴条类") or 0)
            photo_count = int(counts.get("照片类") or 0)
            for f in lib_entry.get("files") or []:
                cat = str(f.get("cat") or "")
                fname = str(f.get("name") or "")
                if not fname:
                    continue
                if cat == "文档类":
                    rulebooks.append({
                        "name": fname,
                        "sizeBytes": int(f.get("size") or 0),
                        "ext": str(f.get("ext") or "").lower(),
                        "pages": int(f.get("pages") or 0),
                        "driveUrl": drive_url,
                    })
                elif cat == "3D模型类":
                    models3d.append({
                        "name": fname,
                        "format": str(f.get("ext") or "").lstrip(".").lower(),
                        "previewUrl": "",
                        "driveUrl": drive_url,
                        "printStatus": "unprinted",
                        "notes": "",
                    })
        rulebooks_total += len(rulebooks)
        models3d_total += len(models3d)

        # Cover WebP conversion
        cover_src = find_local_cover(g, lib_entry)
        cover_url = ""
        if cover_src:
            dst = OUT_COVERS_DIR / f"{doc_id}.webp"
            if convert_to_webp(cover_src, dst, max_width=320, quality=78):
                cover_url = f"/covers/{doc_id}.webp"
                covers_ok += 1
            else:
                covers_missing += 1
        else:
            covers_missing += 1

        # Display titles
        name = str(g.get("name") or g.get("name_original") or doc_id)
        zh_name = str((jishi or {}).get("zh") or "")
        en_name = str(g.get("name_original") or "")
        if not zh_name and re.search(r"[\u4e00-\u9fff]", name):
            zh_name = name
        if en_name == zh_name:
            en_name = ""

        # Storage notes seed
        storage_bits = []
        if g.get("organizer"):
            storage_bits.append("已有收纳盒/内衬")
        if g.get("sleeves"):
            storage_bits.append("已套牌套")
        if g.get("upgrades"):
            storage_bits.append("已有配件升级")

        rec: dict[str, Any] = {
            "docId": doc_id,
            "key": key,
            "bggId": bgg_id,
            "name": name,
            "zhName": zh_name,
            "enName": en_name,
            "year": int(g.get("year") or (jishi or {}).get("year") or 0) or None,
            "status": str(g.get("status") or ""),
            "quantity": int(g.get("quantity") or 0),
            "location": str(g.get("location") or ""),
            "locations": list(g.get("locations") or []),
            "edition": str(g.get("edition") or ""),
            "notes": str(g.get("notes") or ""),
            "detail": str(g.get("detail") or ""),
            "sleeves": bool(g.get("sleeves")),
            "organizer": bool(g.get("organizer")),
            "upgrades": bool(g.get("upgrades")),
            "expansions": list(g.get("expansions") or []),
            "tags": list(g.get("tags") or []),
            "flags": list(g.get("flags") or []),
            "private": bool(g.get("private")),
            "manual": bool(g.get("manual")),
            "minPlayers": g.get("min_players"),
            "maxPlayers": g.get("max_players"),
            "playTimeMin": g.get("play_time_min") or ((jishi or {}).get("ptime") or None),
            "weight": g.get("weight"),
            "bggRating": g.get("bgg_rating"),
            "coverUrl": cover_url,
            "bucket": "ameri" if str(shelf.get("bucket") or "") == "american" else str(shelf.get("bucket") or "other"),
            "difficulty": str(shelf.get("difficulty") or ""),
            "rank": shelf.get("rank_real") or shelf.get("rank") or None,
            "rankBucket": str(shelf.get("rank_bucket") or ""),
            "bestPlayers": shelf.get("players") or None,
            "playerRange": str(shelf.get("player_range") or ""),
            "categories": list(shelf.get("categories") or []),
            "mechanics": list(shelf.get("mechanics") or []),
            "bucketReason": str(shelf.get("reason") or ""),
            "libraryName": lib_name,
            "stickersCount": stickers_count,
            "photoCount": photo_count,
            "jishi": {
                "gid": str((jishi or {}).get("gid") or jishi_gid),
                "zh": str((jishi or {}).get("zh") or ""),
                "jrank": (jishi or {}).get("jrank"),
                "diff": (jishi or {}).get("diff"),
                "tags": list((jishi or {}).get("tags") or []),
                "mode": str((jishi or {}).get("mode") or ""),
                "theme": str((jishi or {}).get("theme") or ""),
                "price": str((jishi or {}).get("price") or ""),
                "publisher": str((jishi or {}).get("publisher") or ""),
                "designer": str((jishi or {}).get("designer") or ""),
                "url": str((jishi or {}).get("url") or ""),
            } if jishi or jishi_gid else None,
            "gdriveFolderId": drive_info["id"] if drive_info else "",
            "gdriveFolderUrl": drive_url,
            "rulebooks": rulebooks,
            "customLinks": [],
            "ttsData": tts_data,
            # Day-1 extensible schema for physical specs, components, 3D models & gallery
            "physical": {
                "boxDimsMm": "",
                "weightGrams": None,
                "sleeveSpecs": [],
                "storageNotes": " · ".join(storage_bits),
                "componentSummary": "",
            },
            "components": [],
            "models3d": models3d,
            "gallery": [],
            "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        exported_games.append(rec)

    # Guard against polluted sub-ranks or duplicate overall BGG ranks
    from collections import Counter as _RankCounter
    _rc = _RankCounter(int(r["rank"]) for r in exported_games if r.get("rank"))
    for _r in exported_games:
        _rk = _r.get("rank")
        if not _rk:
            continue
        _rk_i = int(_rk)
        _jr = (_r.get("jishi") or {}).get("jrank")
        if _rc[_rk_i] > 1 or (_rk_i <= 1000 and not _r.get("weight") and (not _jr or int(_jr) > 1000)):
            _r["rank"] = None
            _r["rankBucket"] = ""

    # Sort neatly by rank (known first) then name
    exported_games.sort(key=lambda r: (0 if (r["rank"] and r["rank"] > 0) else 1, r["rank"] or 999999, r["name"].lower()))

    covers_bytes = sum(p.stat().st_size for p in OUT_COVERS_DIR.glob("*.webp"))
    seed_path = OUT_DATA_DIR / "seed_games.json"
    seed_path.write_text(json.dumps(exported_games, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    meta = {
        "schemaVersion": 1,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "totalGames": len(exported_games),
        "ownedGames": sum(1 for g in exported_games if g["status"] == "own"),
        "coversExported": covers_ok,
        "coversMissing": covers_missing,
        "coversTotalMB": round(covers_bytes / 1024 / 1024, 2),
        "driveMatched": drive_matched,
        "ttsMatched": tts_matched,
        "gamesWithRulebooks": sum(1 for g in exported_games if g["rulebooks"]),
        "rulebooksTotal": rulebooks_total,
        "models3dTotal": models3d_total,
        "seedSizeKB": round(seed_path.stat().st_size / 1024, 1),
        "locations": sorted({g["location"] for g in exported_games if g["location"]}),
    }
    (OUT_DATA_DIR / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    elapsed = time.time() - t0
    print(f"[done] exported {len(exported_games)} games in {elapsed:.1f}s")
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
