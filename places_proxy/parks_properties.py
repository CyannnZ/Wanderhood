"""Fetch NYC Parks properties and conservatively join them to catalog parks.

The fetch command saves a dated, local API snapshot. The merge command is a
read-only preview unless --apply is supplied. Neither command rewrites place
descriptions, ratings, photos, or the crawler's original search provenance.
"""

import argparse
import csv
from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sqlite3
import sys
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from shapely import make_valid
from shapely.geometry import Point, shape
from shapely.strtree import STRtree

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from api.provenance import add_source, migrate_sources  # noqa: E402

DATASET = "enfh-gkve"
DATABASE = ROOT / "data" / "nyc_leisure.sqlite"
DATASET_URL = f"https://data.cityofnewyork.us/Recreation/Parks-Properties/{DATASET}"
API_URL = f"https://data.cityofnewyork.us/resource/{DATASET}.json"
SNAPSHOT = ROOT / "data" / "parks-properties-snapshot.json"
REVIEW = ROOT / "data" / "parks-match-review.csv"
FIELDS = "objectid,gispropnum,signname,name311,borough,typecategory,acres,retired,multipolygon"
PARK_TYPES = {"park", "city_park", "state_park", "national_park", "nature_preserve", "botanical_garden"}
MATCH_SCHEMA = """
CREATE TABLE IF NOT EXISTS park_matches (
    place_id TEXT PRIMARY KEY REFERENCES places(place_id) ON DELETE CASCADE,
    property_id TEXT NOT NULL,
    official_name TEXT NOT NULL,
    acres REAL,
    typecategory TEXT,
    source_url TEXT NOT NULL,
    matched_at TEXT NOT NULL
);
"""


def name_key(value):
    return " ".join(re.findall(r"[a-z0-9]+", (value or "").casefold().replace("&", " and ")))


def fetch_properties(opener=urlopen, page_size=100):
    """Read all current rows using stable object IDs, without an API token."""
    rows, last_id = [], 0
    while True:
        query = urlencode({"$select": FIELDS, "$where": f"objectid>{last_id}",
                           "$order": "objectid", "$limit": page_size})
        request = Request(f"{API_URL}?{query}", headers={"User-Agent": "Wanderhood-research/1.0"})
        with opener(request, timeout=30) as response:
            payload = response.read(30_000_001)
        if len(payload) > 30_000_000:
            raise ValueError("NYC Parks API page exceeded the size limit")
        page = json.loads(payload)
        if not isinstance(page, list):
            raise ValueError("NYC Parks API did not return a list")
        if not page:
            break
        ids = [int(row["objectid"]) for row in page]
        if ids != sorted(set(ids)) or ids[0] <= last_id:
            raise ValueError("NYC Parks API object IDs are missing, repeated, or out of order")
        rows.extend(page)
        last_id = ids[-1]
        if len(page) < page_size:
            break
    if not rows:
        raise ValueError("NYC Parks API returned no properties")
    return rows


def save_snapshot(path, rows):
    snapshot = {"dataset": DATASET, "sourceUrl": DATASET_URL,
                "retrievedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "rowCount": len(rows), "rows": rows}
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    try:
        temporary.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def load_snapshot(path):
    snapshot = json.loads(path.read_text(encoding="utf-8"))
    if snapshot.get("dataset") != DATASET or not isinstance(snapshot.get("rows"), list):
        raise ValueError("Expected a NYC Parks Properties API snapshot")
    if snapshot.get("rowCount") != len(snapshot["rows"]) or not snapshot["rows"]:
        raise ValueError("NYC Parks snapshot row count is inconsistent")
    return snapshot


def property_index(rows):
    properties, geometries = [], []
    for row in rows:
        if str(row.get("retired", "")).casefold() in {"true", "1"}:
            continue
        if not row.get("multipolygon") or not row.get("objectid"):
            continue
        try:
            geometry = make_valid(shape(row["multipolygon"]))
        except (TypeError, ValueError, KeyError):
            continue
        if geometry.is_empty or not geometry.is_valid:
            continue
        official_name = row.get("signname") or row.get("name311")
        if not name_key(official_name):
            continue
        properties.append(row)
        geometries.append(geometry)
    if not geometries:
        raise ValueError("NYC Parks snapshot has no usable property polygons")
    return properties, STRtree(geometries)


def match_places(places, properties, tree):
    """Require a park type, an identical normalized name, and point containment."""
    matches, ambiguous = [], []
    for place in places:
        if place["primary_type"] not in PARK_TYPES:
            continue
        longitude, latitude = place["longitude"], place["latitude"]
        if longitude is None or latitude is None or not (-75 < longitude < -73 and 40 < latitude < 42):
            continue
        key = name_key(place["name"])
        if not key:
            continue
        point = Point(longitude, latitude)
        candidates = []
        for index in tree.query(point, predicate="intersects"):
            row = properties[int(index)]
            if key in {name_key(row.get("signname")), name_key(row.get("name311"))}:
                candidates.append(row)
        if not candidates:
            continue
        property_ids = {row.get("gispropnum") or str(row["objectid"]) for row in candidates}
        if len(property_ids) != 1:
            ambiguous.append(place["place_id"])
            continue
        row = min(candidates, key=lambda item: int(item["objectid"]))
        acres = row.get("acres")
        try:
            acres = float(acres) if acres is not None else None
        except (TypeError, ValueError):
            acres = None
        if acres is not None and acres <= 0:
            acres = None
        source_url = f"{API_URL}?" + urlencode({"objectid": int(row["objectid"])})
        matches.append((place["place_id"], str(next(iter(property_ids))),
                        row.get("signname") or row.get("name311"), acres,
                        row.get("typecategory"), source_url))
    return matches, ambiguous


def preview_or_apply(database, snapshot, review, apply=False):
    properties, tree = property_index(snapshot["rows"])
    if not database.is_file():
        raise FileNotFoundError(f"Catalog not found: {database}")
    mode = "rw" if apply else "ro"
    with closing(sqlite3.connect(database.resolve().as_uri() + f"?mode={mode}", uri=True)) as db:
        db.row_factory = sqlite3.Row
        places = list(db.execute("""SELECT place_id,name,primary_type,longitude,latitude
                                    FROM ready_places WHERE name IS NOT NULL ORDER BY place_id"""))
        matches, ambiguous = match_places(places, properties, tree)
        review.parent.mkdir(parents=True, exist_ok=True)
        with review.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(("place_id", "parks_property_id", "official_name", "acres", "typecategory", "source_url"))
            writer.writerows(matches)
        if apply:
            checked_at = snapshot["retrievedAt"]
            with db:
                db.executescript(MATCH_SCHEMA)
                migrate_sources(db)
                db.execute("DELETE FROM park_matches")
                db.execute("DELETE FROM poi_sources WHERE provider=? AND source_role='supporting'", ("NYC Parks Properties",))
                db.executemany("INSERT INTO park_matches VALUES (?,?,?,?,?,?,?)",
                               [(*row, checked_at) for row in matches])
                for place_id, _, _, _, _, source_url in matches:
                    add_source(db, place_id, source_url, "supporting", provider="NYC Parks Properties",
                               title="NYC Parks Properties")
    return {"catalogPlaces": len(places), "parksProperties": len(properties),
            "matchedPlaces": len(matches), "ambiguousPlaces": len(ambiguous),
            "reviewCsv": str(review), "applied": apply}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("fetch", "merge"))
    parser.add_argument("--snapshot", type=Path, default=SNAPSHOT)
    parser.add_argument("--database", type=Path, default=DATABASE)
    parser.add_argument("--review", type=Path, default=REVIEW)
    parser.add_argument("--apply", action="store_true", help="Write reviewed park matches and source links to SQLite")
    args = parser.parse_args()
    if args.action == "fetch":
        if args.apply:
            parser.error("--apply is only valid with merge")
        rows = fetch_properties()
        save_snapshot(args.snapshot, rows)
        print(json.dumps({"dataset": DATASET, "rows": len(rows), "snapshot": str(args.snapshot)}))
    else:
        result = preview_or_apply(args.database, load_snapshot(args.snapshot), args.review, args.apply)
        print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
