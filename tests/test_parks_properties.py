"""Regression checks for the third-source API snapshot and conservative join."""

import json
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from urllib.parse import parse_qs, urlsplit

from places_proxy.parks_properties import (DATASET, fetch_properties, load_snapshot,
                                           preview_or_apply, save_snapshot)


def property_row(objectid, name="Sample Park", property_id="M123", west=-74.01):
    return {"objectid": str(objectid), "gispropnum": property_id, "signname": name,
            "borough": "M", "acres": "2.5", "typecategory": "Neighborhood Park",
            "retired": False, "multipolygon": {"type": "MultiPolygon", "coordinates": [[[
                [west, 40.70], [west + .02, 40.70], [west + .02, 40.72],
                [west, 40.72], [west, 40.70]]]]}}


class FakeResponse:
    def __init__(self, rows):
        self.payload = json.dumps(rows).encode()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def read(self, _):
        return self.payload


class ParksPropertiesTests(unittest.TestCase):
    def test_fetch_paginates_by_official_object_id(self):
        rows = [property_row(1), property_row(2), property_row(3)]
        cursors = []

        def opener(request, timeout):
            self.assertEqual(timeout, 30)
            query = parse_qs(urlsplit(request.full_url).query)
            cursor = int(query["$where"][0].split(">")[1])
            cursors.append(cursor)
            return FakeResponse([r for r in rows if int(r["objectid"]) > cursor][:2])

        self.assertEqual(fetch_properties(opener, page_size=2), rows)
        self.assertEqual(cursors, [0, 2])

    def test_merge_requires_name_and_polygon_and_does_not_rewrite_places(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            database, snapshot_path, review = root / "places.sqlite", root / "parks.json", root / "review.csv"
            db = sqlite3.connect(database)
            try:
                db.executescript("""
                    CREATE TABLE places(place_id TEXT PRIMARY KEY, name TEXT, primary_type TEXT,
                        longitude REAL, latitude REAL, description TEXT, description_source TEXT,
                        content_source_url TEXT, content_license TEXT);
                    CREATE VIEW ready_places AS SELECT * FROM places;
                """)
                db.executemany("INSERT INTO places(place_id,name,primary_type,longitude,latitude,description) VALUES(?,?,?,?,?,?)", [
                    ("match", "Sample Park", "park", -74, 40.71, "Existing description"),
                    ("wrong-name", "Other Park", "park", -74, 40.71, "Keep this"),
                    ("outside", "Sample Park", "park", -73.95, 40.71, "Keep this"),
                    ("gallery", "Sample Park", "art_gallery", -74, 40.71, "Keep this"),
                ])
                db.commit()
            finally:
                db.close()
            save_snapshot(snapshot_path, [property_row(1)])
            snapshot = load_snapshot(snapshot_path)
            self.assertEqual(snapshot["dataset"], DATASET)
            dry = preview_or_apply(database, snapshot, review)
            self.assertEqual(dry["matchedPlaces"], 1)
            with closing(sqlite3.connect(database)) as db:
                self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE name='park_matches'").fetchone())
            applied = preview_or_apply(database, snapshot, review, apply=True)
            self.assertTrue(applied["applied"])
            preview_or_apply(database, snapshot, review, apply=True)
            with closing(sqlite3.connect(database)) as db:
                self.assertEqual(db.execute("SELECT place_id,property_id,acres FROM park_matches").fetchall(),
                                 [("match", "M123", 2.5)])
                self.assertEqual(db.execute("SELECT provider,source_role FROM poi_sources").fetchall(),
                                 [("NYC Parks Properties", "supporting")])
                self.assertEqual(db.execute("SELECT description FROM places WHERE place_id='match'").fetchone()[0],
                                 "Existing description")
            self.assertIn("Sample Park", review.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
