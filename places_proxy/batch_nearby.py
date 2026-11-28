"""Fill pending NYC place details from a bounded batch of Nearby Search requests."""

import argparse
from contextlib import closing
import os
import sqlite3

from catalog import DATABASE, TYPES, initialize
from crawl import PacedProxy, SCHEMA, matches_scope, save_place
from environment import load_env
from nyc_leisure_proxy import DETAIL_FIELDS, KEY_ENV, ProxyError


AREAS = (
    ("Astoria", 40.7680, -73.9234),
    ("Flushing", 40.7596, -73.8300),
    ("Jackson Heights", 40.7487, -73.8847),
    ("Prospect Heights", 40.6747, -73.9707),
    ("Williamsburg", 40.7142, -73.9609),
    ("Park Slope", 40.6718, -73.9807),
    ("Upper West Side", 40.7841, -73.9775),
    ("Harlem", 40.8102, -73.9460),
    ("Fordham", 40.8620, -73.8893),
    ("St. George", 40.6421, -74.0786),
)
FIELDS = ",".join(f"places.{field}" for field in [*DETAIL_FIELDS.split(","), "location"])


def collect_area(db, proxy, area):
    name, latitude, longitude = area
    result = proxy.request("/v1/places:searchNearby", mask=FIELDS, body={
        "includedPrimaryTypes": list(TYPES), "maxResultCount": 20, "rankPreference": "DISTANCE",
        "locationRestriction": {"circle": {
            "center": {"latitude": latitude, "longitude": longitude}, "radius": 950.0,
        }},
    })
    records = result.get("places", [])
    accepted = 0
    for place in records:
        pid = place.get("id")
        if not pid or not (place.get("displayName") or {}).get("text") or not matches_scope(place):
            continue
        with db:
            db.execute("BEGIN IMMEDIATE")
            pending = db.execute(
                """SELECT 1 FROM places LEFT JOIN crawl_places USING(place_id)
                   WHERE places.place_id = ? AND crawl_places.place_id IS NULL""", (pid,),
            ).fetchone()
            if pending:
                save_place(db, proxy, 1, 1, pid, look_up=lambda: place, report=False)
                accepted += 1
    print(f"{name}: {len(records)} returned, {accepted} new exact-ID matches saved", flush=True)
    return accepted


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=len(AREAS), choices=range(1, len(AREAS) + 1))
    args = parser.parse_args()
    load_env()
    key = os.getenv(KEY_ENV, "").strip()
    if not key or key == "DEBUG_KEY_FOR_TESTING":
        parser.error(f"Set {KEY_ENV} to the production proxy card number")
    proxy = PacedProxy(key, interval=5, request_limit=args.limit)
    saved = 0
    try:
        with closing(sqlite3.connect(DATABASE, timeout=30)) as db:
            initialize(db)
            db.executescript(SCHEMA)
            for area in AREAS[:args.limit]:
                try:
                    saved += collect_area(db, proxy, area)
                except ProxyError as error:
                    print(f"{area[0]}: {error}", flush=True)
                    if error.status in (401, 403, 429) or error.hint:
                        break
    finally:
        print(f"Nearby requests: {proxy.requests}, new exact-ID matches saved: {saved}", flush=True)


if __name__ == "__main__":
    main()
