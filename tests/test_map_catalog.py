import json
import sqlite3
import tempfile
import unittest
from io import BytesIO
from pathlib import Path

from PIL import Image

from api.catalog import Catalog
from api.boroughs import OUTSIDE_NYC, borough
from api.common import ApiError


class MapCatalogTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name) / "places.sqlite"
        self.catalog = Catalog(path)
        stream = BytesIO()
        Image.new("RGB", (500, 280), "navy").save(stream, "JPEG")
        self.original = stream.getvalue()
        db = sqlite3.connect(path)
        try:
            db.executescript("""
                CREATE TABLE places(place_id PRIMARY KEY, name, category, primary_type,
                    longitude REAL, latitude REAL, short_address, matched_area, tagline, rating, approved);
                CREATE VIEW ready_places AS SELECT * FROM places WHERE approved=1;
                CREATE TABLE photos(place_id, slot INTEGER, mime_type, image BLOB);
            """)
            for pid, lat, approved in [("live", 40.72, 1), ("unlocated", None, 1), ("pending", 40.75, 0)]:
                db.execute("INSERT INTO places VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                           (pid, pid, "Art", "gallery", -74, lat, "Downtown", "NYC", "Small gallery", 4, approved))
                db.execute("INSERT INTO photos VALUES(?,1,'image/jpeg',?)", (pid, self.original))
            db.commit()
        finally:
            db.close()

    def test_map_feed_contains_only_located_approved_places(self):
        markers = self.catalog.markers()
        self.assertEqual([p["id"] for p in markers], ["live"])
        self.assertEqual(markers[0]["borough"], "Manhattan")
        self.assertEqual(markers[0]["photo"], "/api/v1/places/live/photos/1?size=marker")

    def test_borough_uses_coordinates_and_reviewed_waterfront_entrances(self):
        self.assertEqual(borough("midtown", -73.9857, 40.7484), "Manhattan")
        self.assertEqual(borough("refuge", -73.827487, 40.6239312), "Queens")
        self.assertEqual(borough("ChIJq6qq7jhawokRXcXDi48GHfs", -73.9987964, 40.6995733), "Brooklyn")
        self.assertIsNone(borough(OUTSIDE_NYC, -74.0491477, 40.7057531))

    def test_sample_never_publishes_description_provenance(self):
        sample = self.catalog.path.with_suffix(".json")
        sample.write_text(json.dumps([{
            "id": "demo",
            "description": "Public description",
            "sourceUrl": "https://example.com/private-description-source",
            "photos": [{"sourceUrl": "https://example.com/public-photo-credit"}],
        }]), encoding="utf-8")
        catalog = Catalog(self.catalog.path, sample)
        self.assertNotIn("sourceUrl", catalog.places("demo")[0])
        self.assertNotIn("sourceUrl", catalog.markers()[0])
        self.assertEqual(catalog.places("demo")[0]["photos"][0]["sourceUrl"],
                         "https://example.com/public-photo-credit")

    def test_marker_and_original_share_the_same_public_place(self):
        mime, thumb = self.catalog.photo("live", "1", marker=True)
        self.assertEqual(mime, "image/jpeg")
        with Image.open(BytesIO(thumb)) as image:
            self.assertEqual(image.size, (128, 128))
        self.assertEqual(self.catalog.photo("live", "1")[1], self.original)
        with self.assertRaises(ApiError):
            self.catalog.photo("pending", "1", marker=True)
