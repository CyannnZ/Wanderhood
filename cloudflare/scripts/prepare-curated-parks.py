"""Prepare reviewed NYC Parks places and CC-licensed covers for a targeted D1/R2 import.

This never writes to a database or Cloudflare. Review the generated SQL and images,
upload both images for each park to R2, then execute the SQL against D1.
"""

import argparse
import html
import io
import json
from pathlib import Path
import re
import sqlite3
from urllib.parse import urlencode, quote
from urllib.request import Request, urlopen

from PIL import Image
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[2]
HEADERS = {"User-Agent": "Wanderhood/1.0 (educational place catalog; https://github.com/CyannnZ/Wanderhood)"}


def fetch_json(url):
    with urlopen(Request(url, headers=HEADERS), timeout=30) as response:
        return json.load(response)


def clean(value):
    return html.unescape(re.sub(r"<[^>]+>", " ", value or "")).strip()


def sql(value):
    if value is None:
        return "NULL"
    if isinstance(value, (int, float)):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def prepare(manifest_path, snapshot_path, catalog_path, output):
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
    if snapshot.get("dataset") != "enfh-gkve" or snapshot.get("rowCount") != len(snapshot.get("rows", [])):
        raise ValueError("Expected a complete NYC Parks Properties API snapshot")
    official = {row.get("gispropnum"): row for row in snapshot["rows"]}
    catalog = sqlite3.connect(f"file:{catalog_path.resolve()}?mode=ro", uri=True)
    output.mkdir(parents=True, exist_ok=True)
    photo_sql, place_sql = [], []
    try:
        existing = {row[0].casefold() for row in catalog.execute("SELECT name FROM ready_places WHERE name IS NOT NULL")}
        for item in manifest:
            park_id = item["property_id"]
            row = official.get(park_id)
            if not row or row.get("retired") or row.get("signname") != item["name"]:
                raise ValueError(f"Missing, retired or renamed Parks property {park_id}")
            if item["name"].casefold() in existing or any(a.casefold() in existing for a in item.get("aliases", [])):
                raise ValueError(f"Already in local catalog: {item['name']}")
            point = shape(row["multipolygon"]).representative_point()
            if not shape(row["multipolygon"]).covers(point):
                raise ValueError(f"No interior point for {park_id}")
            title = "File:" + item["photo_title"]
            api_url = "https://commons.wikimedia.org/w/api.php?" + urlencode({
                "action": "query", "format": "json", "titles": title,
                "prop": "imageinfo", "iiprop": "url|extmetadata", "iiurlwidth": 1200,
            })
            page = next(iter(fetch_json(api_url)["query"]["pages"].values()))
            if "imageinfo" not in page:
                raise ValueError(f"Commons file missing: {title}")
            info = page["imageinfo"][0]
            meta = info["extmetadata"]
            license_name = clean(meta["LicenseShortName"]["value"])
            author = clean(meta["Artist"]["value"])
            if license_name != item["photo_license"] or author != item["photo_author"]:
                raise ValueError(f"Commons license or author changed: {title}")
            source_url = "https://commons.wikimedia.org/wiki/" + quote(title.replace(" ", "_"), safe="_-.")
            with urlopen(Request(info["thumburl"], headers=HEADERS), timeout=60) as response:
                photo_bytes = response.read(5_000_001)
            if len(photo_bytes) > 5_000_000:
                raise ValueError(f"Commons thumbnail exceeds 5 MB: {title}")
            with Image.open(io.BytesIO(photo_bytes)) as image:
                if image.format != "JPEG" or image.width < 960:
                    raise ValueError(f"Expected a landscape-ready JPEG: {title}")
                marker = image.copy()
            marker.thumbnail((480, 320), Image.Resampling.LANCZOS)
            cover = output / f"{park_id}-cover.jpg"
            marker_path = output / f"{park_id}-marker.jpg"
            cover.write_bytes(photo_bytes)
            marker.convert("RGB").save(marker_path, "JPEG", quality=78, optimize=True)
            object_key = f"parks/{park_id}/cover.jpg"
            marker_key = f"parks/{park_id}/marker.jpg"
            photo_sql.append("INSERT INTO photos (place_id,slot,object_key,mime_type,author,source_url,license,marker_key) VALUES (" +
                             ",".join(map(sql, (item["place_id"], 1, object_key, "image/jpeg", author,
                                                source_url, license_name + " (resized)", marker_key))) + ");")
            place_sql.append("INSERT INTO places (id,name,address,borough,category,longitude,latitude,rating,description,tagline,approved) VALUES (" +
                             ",".join(map(sql, (item["place_id"], item["name"], item["address"],
                                                item["borough"], item["category"], round(point.x, 8),
                                                round(point.y, 8), None, item["description"], item["tagline"], 1))) + ");")
            print(f"{park_id}: {item['name']} at {point.y:.6f},{point.x:.6f}; {cover.name}, {marker_path.name}")
        # Photos come first so an interrupted import cannot expose a place without a cover.
        (output / "parks.sql").write_text("\n".join(photo_sql + place_sql) + "\n", encoding="utf-8")
    finally:
        catalog.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=ROOT / "docs" / "curated-parks-2026-12-03.json")
    parser.add_argument("--snapshot", type=Path, default=ROOT / "data" / "parks-properties-snapshot.json")
    parser.add_argument("--catalog", type=Path, default=ROOT / "data" / "nyc_leisure.sqlite")
    parser.add_argument("--output", type=Path, default=ROOT / "cloudflare" / ".wrangler" / "park-staging")
    args = parser.parse_args()
    prepare(args.manifest, args.snapshot, args.catalog, args.output)
