import json
import sqlite3
from io import BytesIO
from contextlib import closing
from urllib.parse import quote

from .common import ApiError, identifier
from .boroughs import OUTSIDE_NYC, borough


class Catalog:
    """Read approved POIs without initializing or modifying the crawler database."""

    def __init__(self, path, sample=None):
        self.path = path
        self.sample = None
        if sample:
            self.sample = json.loads(sample.read_text(encoding="utf-8"))
            for place in self.sample:
                place.pop("sourceUrl", None)

    def markers(self):
        if self.sample is not None:
            return self.sample
        if not self.path.is_file():
            return []
        with closing(sqlite3.connect(self.path.as_uri() + "?mode=ro", uri=True)) as db:
            fields = {r[1] for r in db.execute("PRAGMA table_info(ready_places)")}
            if not {"longitude", "latitude"} <= fields:
                return []
            db.row_factory = sqlite3.Row
            rows = db.execute("""SELECT place_id AS id, name, COALESCE(category,primary_type) AS category,
                                longitude, latitude, short_address AS address, tagline, rating
                                FROM ready_places WHERE name IS NOT NULL AND longitude BETWEEN -180 AND 180
                                AND latitude BETWEEN -85.05 AND 85.05 AND place_id<>? ORDER BY place_id""", (OUTSIDE_NYC,))
            return [dict(row, borough=borough(row["id"], row["longitude"], row["latitude"]),
                         photo=f"/api/v1/places/{quote(row['id'], safe='')}/photos/1?size=marker") for row in rows]

    def places(self, place_id=None, bbox=None):
        if self.sample is not None:
            rows = self.sample
            if place_id is not None:
                rows = [p for p in rows if p["id"] == place_id]
            if bbox:
                w, s, e, n = bbox
                rows = [p for p in rows if w <= p["longitude"] <= e and s <= p["latitude"] <= n]
            return rows
        if not self.path.is_file():
            return []
        with closing(sqlite3.connect(self.path.as_uri() + "?mode=ro", uri=True)) as db:
            db.row_factory = sqlite3.Row
            fields = {r["name"] for r in db.execute("pragma table_info(ready_places)")}
            if not fields:
                return []
            located = {"longitude", "latitude"} <= fields
            if not located and place_id is None:
                return []
            where, args = ["name IS NOT NULL"], []
            if place_id is not None:
                where.append("place_id=?")
                args.append(place_id)
            else:
                where.append("longitude BETWEEN -180 AND 180 AND latitude BETWEEN -85.05 AND 85.05")
                where.append("place_id<>?")
                args.append(OUTSIDE_NYC)
            if bbox:
                where.append("longitude BETWEEN ? AND ? AND latitude BETWEEN ? AND ?")
                args.extend((bbox[0], bbox[2], bbox[1], bbox[3]))
            sql = "SELECT * FROM ready_places WHERE " + " AND ".join(where) + " ORDER BY place_id"
            result = {}
            for row in db.execute(sql, args):
                pid = row["place_id"]
                description = row["description"]
                if "description_source" in fields and row["description_source"] == "catalog_fields":
                    description = None
                result[pid] = dict(id=pid, name=row["name"], address=row["short_address"],
                                   borough=borough(pid, row["longitude"], row["latitude"]) if located else None,
                                   category=row["category"] or row["primary_type"],
                                   longitude=row["longitude"] if located else None,
                                   latitude=row["latitude"] if located else None, rating=row["rating"],
                                   description=description, tagline=row["tagline"],
                                   photo=None, photos=[])
            if result:
                photo_sql = "SELECT place_id, slot, author, source_url, license FROM photos"
                photo_args = []
                if place_id:
                    photo_sql += " WHERE place_id=?"
                    photo_args.append(place_id)
                else:
                    photo_sql += " WHERE slot=1"
                for photo in db.execute(photo_sql + " ORDER BY place_id, slot", photo_args):
                    pid = photo["place_id"]
                    if pid not in result:
                        continue
                    url = f"/api/v1/places/{quote(pid, safe='')}/photos/{photo['slot']}"
                    result[pid]["photos"].append(dict(url=url, author=photo["author"],
                                                       sourceUrl=photo["source_url"], license=photo["license"]))
                    if photo["slot"] == 1:
                        result[pid]["photo"] = url
            return list(result.values())

    def photo(self, pid, slot, *, marker=False):
        if self.sample is None and self.path.is_file() and slot in ("1", "2", "3"):
            with closing(sqlite3.connect(self.path.as_uri() + "?mode=ro", uri=True)) as db:
                if db.execute("SELECT 1 FROM sqlite_master WHERE name='ready_places'").fetchone():
                    row = db.execute("""SELECT mime_type,image FROM photos JOIN ready_places USING(place_id)
                                        WHERE place_id=? AND slot=?""", (identifier(pid), slot)).fetchone()
                    if row and row[0] in ("image/jpeg", "image/png", "image/webp", "image/gif"):
                        if marker:
                            from PIL import Image, ImageOps
                            with Image.open(BytesIO(row[1])) as image:
                                image.draft("RGB", (256, 256))
                                thumb = ImageOps.fit(ImageOps.exif_transpose(image).convert("RGB"), (128, 128))
                                buffer = BytesIO()
                                thumb.save(buffer, format="JPEG", quality=80)
                                return "image/jpeg", buffer.getvalue()
                        return row
        raise ApiError(404, "Photo unavailable.")
