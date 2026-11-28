"""Create the NYC catalog, verify its scope, and collect a small live ID sample."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import getpass
import os
from pathlib import Path
import sqlite3
from environment import load_env

from nyc_leisure_proxy import (
    BASELINE_TYPES, EXTRA_TYPES, MIDTOWN, MIN_RATING, NYC_PLACE, REGION,
    PlacesProxy, ProxyError,
)

DATABASE = Path(__file__).resolve().parents[1] / "data" / "nyc_leisure.sqlite"
TYPES = BASELINE_TYPES + EXTRA_TYPES
SCHEMA = """
CREATE TABLE IF NOT EXISTS scope (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    region_place TEXT NOT NULL,
    minimum_rating REAL NOT NULL,
    operating_status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS selected_primary_types (
    primary_type TEXT PRIMARY KEY NOT NULL
);
CREATE TABLE IF NOT EXISTS places (
    place_id TEXT PRIMARY KEY NOT NULL,
    matched_area TEXT NOT NULL,
    matched_at TEXT NOT NULL,
    name TEXT,
    short_address TEXT,
    primary_type TEXT,
    category TEXT,
    rating REAL CHECK(rating BETWEEN 0 AND 5),
    rating_source_url TEXT,
    description TEXT,
    tagline TEXT,
    content_source_url TEXT,
    content_license TEXT
);
CREATE TABLE IF NOT EXISTS photos (
    place_id TEXT NOT NULL REFERENCES places(place_id),
    slot INTEGER NOT NULL CHECK(slot IN (1,2,3)),
    source_url TEXT NOT NULL,
    author TEXT NOT NULL,
    license TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    image BLOB NOT NULL CHECK(length(image)>0),
    PRIMARY KEY(place_id,slot),
    UNIQUE(place_id,source_url)
);
"""


def initialize(db):
    db.execute("PRAGMA foreign_keys = ON")
    db.executescript(SCHEMA)
    scope = (NYC_PLACE, MIN_RATING, "OPERATING_STATUS_OPERATIONAL")
    with db:
        db.execute("BEGIN IMMEDIATE")
        columns = {row[1] for row in db.execute("PRAGMA table_info(places)")}
        for field, storage in (("longitude", "REAL"), ("latitude", "REAL"), ("coordinate_checked_at", "TEXT"),
                               ("description_source", "TEXT")):
            if field not in columns:
                db.execute(f"ALTER TABLE places ADD COLUMN {field} {storage}")
        db.execute("""CREATE TABLE IF NOT EXISTS backup AS
                      SELECT places.*, CAST(NULL AS TEXT) AS checked_at,
                             CAST(NULL AS TEXT) AS business_status, CAST(NULL AS TEXT) AS archived_at
                      FROM places WHERE 0""")
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS backup_place_id ON backup(place_id)")
        existing = db.execute("SELECT region_place, minimum_rating, operating_status FROM scope").fetchone()
        if existing is None:
            db.execute("INSERT INTO scope VALUES (1, ?, ?, ?)", scope)
            db.executemany("INSERT INTO selected_primary_types VALUES (?)", [(t,) for t in TYPES])
        selected = {row[0] for row in db.execute("SELECT primary_type FROM selected_primary_types")}
        if (existing is not None and existing != scope) or selected != set(TYPES):
            raise ValueError("Database scope differs from the NYC expanded selection")


def seed_sample(db, proxy):
    city_count = proxy.insights(REGION, TYPES)
    print(f"Current NYC count across {len(TYPES)} primary types: {city_count}", flush=True)
    n, ids = proxy.insights(MIDTOWN, TYPES, with_ids=True)
    checked = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with db:
        db.executemany(
            """INSERT INTO places(place_id,matched_area,matched_at)
               SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM backup WHERE place_id=?)
               ON CONFLICT(place_id) DO UPDATE SET matched_at=excluded.matched_at""",
            [(pid, "Midtown 300 m", checked, pid) for pid in ids],
        )
    print(f"Verified Place IDs in the Midtown sample: {n}")


def main():
    load_env()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["init", "sample", "status"])
    parser.add_argument("--database", type=Path, default=DATABASE)
    parser.add_argument("--public-test", action="store_true", help="Use the vendor's public key for the sample")
    args = parser.parse_args()
    if args.action == "status" and not args.database.is_file():
        parser.error("Database does not exist yet")
    try:
        if args.action == "status":
            connection = sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True)
        else:
            args.database.parent.mkdir(parents=True, exist_ok=True)
            connection = sqlite3.connect(args.database)
        with closing(connection) as db:
            if args.action != "status":
                initialize(db)
            if args.action == "sample":
                key = "DEBUG_KEY_FOR_TESTING" if args.public_test else (os.getenv("GMAPS_PROXY_KEY") or getpass.getpass("Proxy key: ")).strip()
                if not key:
                    parser.error("Empty proxy key")
                seed_sample(db, PlacesProxy(key))
            counts = db.execute("SELECT count(*),count(name),count(tagline) FROM places").fetchone()
            photos = db.execute("SELECT count(*) FROM photos").fetchone()[0]
            print(f"{args.database}\nIDs: {counts[0]}, names: {counts[1]}, taglines: {counts[2]}, photos: {photos}")
    except (ProxyError, sqlite3.Error, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
