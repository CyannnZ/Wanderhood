"""Collect the expanded NYC Places catalog into a resumable local SQLite file."""

import argparse
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import closing
from datetime import datetime, timezone
import getpass
from hashlib import sha256
import json
from math import inf
import os
from pathlib import Path
import re
import sqlite3
from threading import Lock, local
from time import monotonic, sleep
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener
import warnings

from catalog import DATABASE, TYPES, initialize
from environment import load_env
from nyc_areas import borough_identity, read_boroughs, split, square_meters, subdivisions
from nyc_leisure_proxy import (
    DIRECT_KEY_ENV, KEY_ENV, MIN_RATING, REGION, DirectPlaces, NoRedirects, PlacesProxy, ProxyError, photo_refs,
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS crawl_areas (
    area_id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK(state IN ('done','split','too_small'))
);
CREATE TABLE IF NOT EXISTS crawl_places (
    place_id TEXT PRIMARY KEY REFERENCES places(place_id),
    result TEXT NOT NULL CHECK(result IN ('saved','ineligible','unavailable')),
    checked_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pending_photos (
    place_id TEXT PRIMARY KEY REFERENCES places(place_id),
    last_error TEXT
);
CREATE TABLE IF NOT EXISTS deferred_details (
    place_id TEXT PRIMARY KEY REFERENCES places(place_id),
    checked_at TEXT NOT NULL
);
CREATE VIEW IF NOT EXISTS ready_places AS
    SELECT places.*, crawl_places.checked_at, 'OPERATIONAL' AS business_status
    FROM places JOIN crawl_places USING(place_id)
    WHERE crawl_places.result = 'saved';
"""
BOUNDARIES = DATABASE.with_name("nyc_boroughs.geojson")
NYC_COUNT_REFERENCE = 7_293


class PacedProxy(PlacesProxy):
    """Share a request-start rate across workers and keep one opener per thread."""

    def __init__(self, key, interval=2.5, *, client_type=PlacesProxy, request_limit=None):
        super().__init__(key)
        self.interval = interval
        self.route = "Google direct" if client_type is DirectPlaces else "proxy"
        self.request_limit = request_limit
        self.requests = 0
        self._client_type = client_type
        self._last_request = 0
        self._lock = Lock()
        self._worker = local()

    def request(self, *args, **kwargs):
        with self._lock:
            if self.request_limit is not None and self.requests >= self.request_limit:
                raise ProxyError(f"{self.route} reached its {self.request_limit:,}-request limit", hint="request limit")
            delay = self.interval - (monotonic() - self._last_request)
            if delay > 0:
                sleep(delay)
            self._last_request = monotonic()
            self.requests += 1
        if not hasattr(self._worker, "client"):
            self._worker.client = self._client_type(self.key)
        return self._worker.client.request(*args, **kwargs)


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def retry(operation):
    delay = 0
    for next_delay in (2, 5, 12, None):
        if delay:
            sleep(delay)
        try:
            return operation()
        except ProxyError as error:
            retryable = error.status in (429, 500, 502, 503, 504) or error.hint == "rate limit"
            if next_delay is None or not retryable or error.hint == "quota or balance":
                raise
            delay = max(next_delay, error.retry_after or 0)
            if delay > 60:
                raise


def discover(db, proxy, boroughs):
    namespace = borough_identity(boroughs)
    stack = [(name, geometry) for name, geometry in reversed(list(sorted(boroughs.items())))]
    while stack:
        name, geometry = stack.pop()
        for polygon, location in subdivisions(geometry):
            digest = sha256(polygon.normalize().wkb).hexdigest()
            area_id = f"{namespace}:{name}:{digest}"
            existing = db.execute("SELECT state FROM crawl_areas WHERE area_id=?", (area_id,)).fetchone()
            if existing and existing[0] != "split":
                continue
            if location is None:
                with db:
                    db.execute("INSERT OR IGNORE INTO crawl_areas VALUES (?, 'too_small')", (area_id,))
                continue

            if existing:
                stack.extend((name, part) for part in split(polygon))
                continue
            count = retry(lambda: proxy.insights(location, TYPES))
            if count > 100:
                if square_meters(polygon) < 3_200:
                    raise ProxyError(f"{name}: {count} places in a tile too small to split again")
                with db:
                    db.execute("INSERT OR IGNORE INTO crawl_areas VALUES (?, 'split')", (area_id,))
                stack.extend((name, part) for part in split(polygon))
                print(f"{name}: splitting a search area with {count} matches", flush=True)
                continue

            ids = []
            if count:
                _, ids = retry(lambda: proxy.insights(location, TYPES, with_ids=True))
            with db:
                db.executemany(
                    """INSERT OR IGNORE INTO places(place_id,matched_area,matched_at)
                       SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM backup WHERE place_id=?)""",
                    [(pid, name, utc_now(), pid) for pid in ids],
                )
                db.execute("INSERT OR IGNORE INTO crawl_areas VALUES (?, 'done')", (area_id,))
            if ids:
                print(f"{name}: {len(ids)} candidates from a search area", flush=True)


def photo_bytes(uri):
    host = urlsplit(uri).hostname or ""
    if not host.endswith((".googleusercontent.com", ".ggpht.com")):
        raise ProxyError("Unexpected host in Google photo URL")
    try:
        with build_opener(NoRedirects()).open(Request(uri), timeout=30) as response:
            mime = response.headers.get_content_type()
            data = response.read(12_000_001)
    except HTTPError as error:
        error.close()
        raise ProxyError(f"Photo download: HTTP {error.code}", status=error.code) from None
    except (OSError, URLError):
        raise ProxyError("Photo download timed out or could not connect", status=503) from None
    if len(data) > 12_000_000 or not data or mime not in {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"}:
        raise ProxyError("Unexpected photo format or size")
    return mime, data


def source_link(place):
    return "https://www.google.com/maps/search/?" + urlencode({
        "api": 1, "query": place["displayName"]["text"], "query_place_id": place["id"],
    })


class PartialGallery(ProxyError):
    def __init__(self, failure, rows):
        super().__init__(str(failure), status=failure.status, hint=failure.hint, retry_after=failure.retry_after)
        self.rows = rows[:1]


def download_photos(proxy, place):
    refs = photo_refs(place)
    desired = 3 if len(refs) >= 3 else 1
    rows, seen = [], set()
    rejected_media = None
    rejected = 0
    for ref in refs:
        try:
            uri = retry(lambda: proxy.photo(ref["name"]))
            mime, data = retry(lambda: photo_bytes(uri))
        except ProxyError as error:
            if error.status in (404, 410):
                continue
            if error.status == 400:
                if rejected_media is None:
                    rejected_media = error
                continue
            if error.status == 403:
                rejected_media = error
                rejected += 1
                if rejected < 2:
                    continue
                break
            raise PartialGallery(error, rows) from None
        fingerprint = sha256(data).digest()
        if fingerprint in seen or any(row[2] == uri for row in rows):
            continue
        seen.add(fingerprint)
        authors = ref.get("authorAttributions", [])
        credit = json.dumps(authors, ensure_ascii=False) if authors else "Google Maps"
        rows.append((place["id"], len(rows) + 1, uri, credit, "Google Maps Platform", mime, data))
        if len(rows) == desired:
            break
    if len(rows) < desired and rejected_media:
        raise PartialGallery(rejected_media, rows)
    return rows if len(rows) == 3 else rows[:1]


def short_tagline(description, category):
    text = " ".join((description or "").split())
    if not text:
        return category
    sentence = re.split(r"(?<=[.!?])\s+(?=[A-Z])", text, maxsplit=1)[0].rstrip(".!?")
    clause = re.split(r"\s*[;:—]\s*|,\s+", sentence, maxsplit=1)[0]
    words = clause.split()[:9]
    while words and (len(" ".join(words)) > 70 or words[-1].lower() in {
        "a", "an", "the", "for", "with", "and", "or", "to", "of", "in", "on", "at", "its", "that",
    }):
        words.pop()
    phrase = " ".join(words).rstrip(",-")
    return phrase if len(words) >= 3 else category


def store_coordinates(db, place_id, location):
    lon, lat = location.get("longitude"), location.get("latitude")
    if type(lon) in (float,int) and type(lat) in (float,int) and -180 <= lon <= 180 and -85.05 <= lat <= 85.05:
        db.execute("UPDATE places SET longitude=?, latitude=?, coordinate_checked_at=? WHERE place_id=?",
                   (lon,lat,utc_now(),place_id))
    else:
        db.execute("UPDATE places SET coordinate_checked_at=? WHERE place_id=?", (utc_now(),place_id))


def backfill_coordinates(db, proxy, limit):
    ids = db.execute("""SELECT place_id FROM places JOIN crawl_places USING(place_id)
                        WHERE result='saved' AND (latitude IS NULL OR longitude IS NULL)
                        ORDER BY coordinate_checked_at, place_id LIMIT ?""",(limit,)).fetchall()
    for (pid,) in ids:
        try:
            place = retry(lambda: proxy.request(f"/v1/places/{pid}", mask="id,location"))
        except ProxyError as error:
            if error.status != 404:
                raise
            place = {}
        if place and place.get("id") != pid:
            raise ProxyError("Unexpected Place ID during coordinate backfill")
        with db:
            store_coordinates(db,pid,place.get("location") or {})
    print(f"Checked coordinates for {len(ids)} saved places.", flush=True)


def fetch_place(proxy, place_id):
    return retry(lambda: proxy.details(place_id, extra_fields="location"))


def matches_scope(place):
    rating = place.get("rating")
    return (isinstance(rating, (int, float)) and MIN_RATING <= rating <= 5
            and place.get("businessStatus") == "OPERATIONAL"
            and place.get("primaryType") in TYPES)


def detail_requests(proxy, ids, workers, alternate, paused):
    if workers == 1 and alternate is None:
        for pid in ids:
            yield pid, proxy, lambda pid=pid: fetch_place(proxy, pid)
        return
    routes = (proxy, alternate) if alternate is not None else (proxy,) * workers
    yield from concurrent_requests(routes, ids, paused, fetch_place)


def concurrent_requests(routes, ids, paused, fetch):
    with ThreadPoolExecutor(max_workers=len(routes)) as pool:
        ids = iter(ids)
        queued = {}
        exhausted = False
        while queued or not exhausted:
            occupied = {lane for _, lane in queued.values()}
            available_in = []
            now = monotonic()
            for lane, route in enumerate(routes):
                if exhausted or lane in occupied:
                    continue
                delay = paused.get(route, 0) - now
                if delay == inf:
                    continue
                if delay > 0:
                    available_in.append(delay)
                    continue
                pid = next(ids, None)
                if pid is None:
                    exhausted = True
                    break
                queued[pool.submit(fetch, route, pid)] = (pid, lane)
            timeout = min(available_in, default=None)
            if not queued:
                if timeout is None:
                    break
                sleep(timeout)
                continue
            done, _ = wait(queued, timeout=timeout, return_when=FIRST_COMPLETED)
            for future in done:
                pid, lane = queued.pop(future)
                yield pid, routes[lane], future.result


def save_place(db, proxy, position, total, place_id, *, look_up=None, report=True):
    try:
        place = look_up() if look_up else fetch_place(proxy, place_id)
    except ProxyError as error:
        if error.status != 404:
            raise
        place = None
    eligible = bool(place and matches_scope(place))
    result = "saved" if eligible else "ineligible" if place else "unavailable"
    if eligible:
        rating = place["rating"]
        name = place["displayName"]["text"]
        primary = place.get("primaryType")
        category = place.get("primaryTypeDisplayName", {}).get("text")
        category = category or (primary.replace("_", " ").capitalize() if primary else None)
        address = place.get("shortFormattedAddress") or place.get("formattedAddress")
        description = place.get("editorialSummary", {}).get("text")
        link = source_link(place)
        existing_photos = db.execute("SELECT 1 FROM photos WHERE place_id=? LIMIT 1", (place_id,)).fetchone()
    with db:
        if eligible:
            store_coordinates(db,place_id,place.get("location") or {})
            db.execute(
                """UPDATE places SET name=coalesce(name,?), short_address=coalesce(short_address,?),
                     primary_type=?, category=?, rating=?, rating_source_url=?,
                     description=coalesce(description,?), tagline=coalesce(tagline,?),
                     content_source_url=coalesce(content_source_url,?), content_license=coalesce(content_license,?)
                   WHERE place_id=?""",
                (name, address, primary, category, rating, link, description, short_tagline(description, category),
                 link, "Google Maps Platform", place_id),
            )
            if not existing_photos and photo_refs(place):
                db.execute("INSERT OR IGNORE INTO pending_photos(place_id) VALUES (?)", (place_id,))
        db.execute("INSERT OR IGNORE INTO crawl_places VALUES (?,?,?)", (place_id, result, utc_now()))
        db.execute("DELETE FROM deferred_details WHERE place_id=?", (place_id,))
    if report and (position == 1 or position % 25 == 0 or position == total):
        print(f"Processed {position}/{total}: {result}", flush=True)
    return place if eligible and not existing_photos else None


def fetch_gallery(proxy, place_id, place=None):
    try:
        if place is None:
            try:
                place = retry(lambda: proxy.details(place_id, photos_only=True))
            except ProxyError as error:
                return [], None if error.status == 404 else error
        return download_photos(proxy, place), None
    except PartialGallery as error:
        return error.rows, error
    except ProxyError as error:
        return [], error


def write_gallery(db, place_id, rows, error):
    inserted = 0
    with db:
        db.execute("BEGIN IMMEDIATE")
        existing = db.execute(
            "SELECT slot, source_url, image FROM photos WHERE place_id=? ORDER BY slot", (place_id,),
        ).fetchall()
        slots = {slot for slot, _, _ in existing}
        urls = {uri for _, uri, _ in existing}
        hashes = {sha256(image).digest() for _, _, image in existing}
        desired = 3 if len(rows) == 3 else 1
        for _, _, uri, author, license_name, mime, data in rows:
            digest = sha256(data).digest()
            if uri in urls or digest in hashes:
                continue
            slot = next((number for number in range(1, desired + 1) if number not in slots), None)
            if slot is None:
                break
            db.execute("INSERT INTO photos VALUES (?,?,?,?,?,?,?)",
                       (place_id, slot, uri, author, license_name, mime, data))
            slots.add(slot)
            urls.add(uri)
            hashes.add(digest)
            inserted += 1
        if error:
            message = f"HTTP {error.status}" if error.status else error.hint or "unexpected media response"
            db.execute("UPDATE pending_photos SET last_error=? WHERE place_id=?", (message, place_id))
        else:
            db.execute("DELETE FROM pending_photos WHERE place_id=?", (place_id,))
    return inserted


def save_pending_photos(db, proxy, place_id, place=None):
    rows, error = fetch_gallery(proxy, place_id, place)
    write_gallery(db, place_id, rows, error)
    if error:
        print(f"Photo job retained for {place_id}: {error}", flush=True)
    return not error or error.status not in (401, 403, 429, 500, 502, 503, 504)


def collect_pending_photos(db, proxy, limit, workers=1, alternate=None):
    ids = [pid for (pid,) in db.execute(
        "SELECT place_id FROM pending_photos ORDER BY last_error IS NOT NULL, place_id LIMIT ?", (limit,),
    )]
    routes = (proxy,) * workers + ((alternate,) * workers if alternate is not None else ())
    print(f"Photo queue: processing up to {len(ids):,} places with {len(routes)} worker(s).", flush=True)
    streak = dict.fromkeys(routes, 0)
    cooldowns = dict.fromkeys(routes, 0)
    recovered = dict.fromkeys(routes, 0)
    initial = {route: route.interval for route in routes if isinstance(route, PacedProxy)}
    paused = {}
    total_images = 0
    last_error = None
    with closing(concurrent_requests(routes, ids, paused, fetch_gallery)) as requests:
        for position, (pid, route, result) in enumerate(requests, 1):
            rows, error = result()
            total_images += write_gallery(db, pid, rows, error)
            label = getattr(route, "route", "proxy")
            if error:
                last_error = error
                print(f"Photo job retained for {pid} ({label}): {error}", flush=True)
            if paused.get(route, 0) <= monotonic():
                exhausted = route is alternate and route.requests >= route.request_limit
                denied = error and (error.status == 401 or error.hint == "quota or balance" or
                                    (route is alternate and error.hint == "key, endpoint permission or billing"))
                if exhausted or denied:
                    paused[route] = inf
                    reason = f"reached its {route.request_limit:,}-request limit" if exhausted else str(error)
                    print(f"{label} photo route stopped: {reason}", flush=True)
                elif error and not rows and error.status in (400, 403, 429, 500, 502, 503, 504):
                    streak[route] += 1
                    if streak[route] >= 2:
                        delay = max((30, 60, 120, inf)[cooldowns[route]], error.retry_after or 0)
                        if delay > 300:
                            paused[route] = inf
                            print(f"{label} photo route stopped after repeated failures: {error}", flush=True)
                        else:
                            paused[route] = monotonic() + delay
                            cooldowns[route] += 1
                            streak[route] = recovered[route] = 0
                            if route in initial:
                                route.interval = min(5, route.interval + 0.75)
                            print(f"{label} photo route cooling down for {delay} seconds.", flush=True)
                else:
                    streak[route] = 0
                    if not error:
                        cooldowns[route] = 0
                        if route in initial and route.interval > initial[route]:
                            recovered[route] += 1
                            if recovered[route] == 25:
                                route.interval = initial[route]
                                print(f"{label} photo route recovered; restoring the original request rate.", flush=True)
            if position == 1 or position % 25 == 0 or position == len(ids):
                print(f"Photo places checked: {position:,}/{len(ids):,}; image files added: {total_images:,}", flush=True)
            if alternate is not None and (position % 100 == 0 or position == len(ids)):
                print(f"Google direct requests used: {alternate.requests:,}/{alternate.request_limit:,}", flush=True)
    if last_error and all(paused.get(route) == inf for route in routes):
        raise last_error


def collect_pending_details(db, proxy, limit, *, with_photos, workers=1, alternate=None):
    ids = [pid for (pid,) in db.execute(
        """SELECT places.place_id FROM places LEFT JOIN deferred_details USING(place_id)
           WHERE places.place_id NOT IN (SELECT place_id FROM crawl_places)
           ORDER BY deferred_details.place_id IS NOT NULL, places.place_id LIMIT ?""",
        (limit,),
    )]
    reference = db.execute(
        "SELECT place_id FROM crawl_places WHERE result='saved' ORDER BY checked_at DESC LIMIT 1"
    ).fetchone()
    control_id = reference[0] if reference else None
    paused = {}
    with closing(detail_requests(proxy, ids, workers, alternate, paused)) as requests:
        return store_detail_batch(db, ids, requests, control_id, with_photos,
                                  paused=paused, allow_route_pause=alternate is not None)


def store_detail_batch(db, ids, requests, control_id, media_available, *, paused, allow_route_pause):
    failures = {}
    for position, (pid, proxy, look_up) in enumerate(requests, 1):
        if db.execute("SELECT 1 FROM crawl_places WHERE place_id=?", (pid,)).fetchone():
            continue
        try:
            place = save_place(db, proxy, position, len(ids), pid, look_up=look_up)
        except ProxyError as error:
            try:
                verify_failed_detail(proxy, control_id, error)
            except ProxyError as route_error:
                if not allow_route_pause:
                    raise
                failures[proxy] = failures.get(proxy, 0) + 1
                delay = pause_detail_route(proxy, route_error, failures[proxy])
                paused[proxy] = monotonic() + delay
                if all(delay == inf for delay in paused.values()) and len(paused) == 2:
                    raise
            with db:
                db.execute(
                    """INSERT OR REPLACE INTO deferred_details(place_id,checked_at)
                       SELECT ?, ? WHERE NOT EXISTS
                       (SELECT 1 FROM crawl_places WHERE place_id=?)""",
                    (pid, utc_now(), pid),
                )
            reason = "route paused" if paused.get(proxy, 0) > monotonic() else (
                "missing name or mismatched Place ID" if error.status == 422
                else f"HTTP {error.status}; control request succeeded"
            )
            print(f"Details deferred for {pid} ({reason}).", flush=True)
            continue
        if failures.pop(proxy, None):
            paused.pop(proxy, None)
            print(f"{proxy.route} recovered.", flush=True)
        if media_available and place and photo_refs(place):
            media_available = save_pending_photos(db, proxy, pid, place)
    return media_available


def pause_detail_route(proxy, error, attempts):
    explicit = error.hint in ("quota or balance", "key, endpoint permission or billing")
    transient = error.status in (400, 403, 408, 429, 500, 502, 503, 504)
    delays = (60, 120, 240)
    if transient and not explicit and attempts <= len(delays):
        delay = max(delays[attempts - 1], error.retry_after or 0)
        if delay <= 300:
            print(f"{proxy.route} cooling down for {delay} seconds: {error}", flush=True)
            return delay
    print(f"{proxy.route} paused: {error}", flush=True)
    return inf


def verify_failed_detail(proxy, control_id, error):
    if error.status == 422:
        return
    if error.status not in (400, 403) or error.hint == "quota or balance" or not control_id:
        raise error
    try:
        retry(lambda: proxy.details(control_id))
    except ProxyError as control_error:
        if control_error.status not in (400, 401, 403, 429):
            raise
        reason = f" ({control_error.hint})" if control_error.hint else ""
        raise ProxyError(
            f"Details returned HTTP {control_error.status} on a previously saved place{reason}. "
            "Check the key's balance, limits, and Place Details permission before resuming.",
            status=control_error.status, hint=control_error.hint, retry_after=control_error.retry_after,
        ) from None


def main():
    load_env()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=DATABASE)
    parser.add_argument("--boundaries", type=Path, default=BOUNDARIES)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--sample-only", action="store_true", help="Process existing IDs without querying the city grid")
    mode.add_argument("--photos-only", action="store_true", help="Retry pending photos for previously saved places")
    mode.add_argument("--coordinates-only", action="store_true", help="Backfill only missing coordinates on approved POIs")
    parser.add_argument("--details-only", action="store_true", help="Save details and queue photos for a separate run")
    parser.add_argument("--workers", choices=(1, 2), type=int, default=1, help="Concurrent lookups per photo route")
    parser.add_argument("--direct-limit", type=int, help="Also use Google direct for at most this many requests")
    parser.add_argument("--limit", type=int, help="Maximum number of records to process this run")
    args = parser.parse_args()
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be positive")
    if (args.photos_only or args.coordinates_only) and args.details_only:
        parser.error("--details-only is incompatible with photo-only or coordinate-only work")
    if args.direct_limit is not None and (args.direct_limit < 1 or not (args.details_only or args.photos_only)):
        parser.error("--direct-limit must be positive and needs --details-only or --photos-only")
    direct = None
    try:
        key = os.environ.get(KEY_ENV, "").strip()
        if not key:
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                key = getpass.getpass("Google Maps proxy key (card number): ").strip()
        if not key or key == "DEBUG_KEY_FOR_TESTING":
            parser.error("A production proxy key is required")
        proxy = PacedProxy(key) if args.workers > 1 or args.direct_limit else PlacesProxy(key)
        if args.direct_limit:
            direct_key = os.environ.get(DIRECT_KEY_ENV, "").strip()
            if not direct_key:
                with warnings.catch_warnings():
                    warnings.simplefilter("error", getpass.GetPassWarning)
                    direct_key = getpass.getpass("Google Places API (New) direct key: ").strip()
            if not direct_key:
                parser.error("A Google Places direct key is required")
            direct = PacedProxy(direct_key, interval=0.5 if args.photos_only else 2.5,
                                client_type=DirectPlaces, request_limit=args.direct_limit)
        args.database.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(args.database, timeout=30)) as db:
            initialize(db)
            db.executescript(SCHEMA)
            if args.coordinates_only:
                backfill_coordinates(db,proxy,args.limit or -1)
                return
            if not (args.sample_only or args.photos_only):
                boroughs = read_boroughs(args.boundaries)
                city_count = retry(lambda: proxy.insights(REGION, TYPES))
                print(f"NYC region count: {city_count} (reference: {NYC_COUNT_REFERENCE})", flush=True)
                discover(db, proxy, boroughs)
                candidates = db.execute("SELECT count(*) FROM places").fetchone()[0]
                small = db.execute("SELECT count(*) FROM crawl_areas WHERE state='too_small'").fetchone()[0]
                print(f"Unique candidates: {candidates}; difference from NYC region count: {candidates - city_count:+}", flush=True)
                print(f"Boundary fragments below the API minimum area: {small}", flush=True)
            limit = args.limit if args.limit is not None else -1
            if not args.photos_only:
                media_available = collect_pending_details(
                    db, proxy, limit, with_photos=not args.details_only, workers=args.workers, alternate=direct
                )
                if limit == -1 and db.execute("SELECT 1 FROM deferred_details LIMIT 1").fetchone():
                    print("Retrying deferred details once after the main pass.", flush=True)
                    collect_pending_details(
                        db, proxy, -1, with_photos=media_available, workers=args.workers, alternate=direct
                    )
            else:
                collect_pending_photos(db, proxy, limit, workers=args.workers, alternate=direct)
            totals = dict(db.execute("SELECT result,count(*) FROM crawl_places GROUP BY result"))
            pending = db.execute("SELECT count(*) FROM pending_photos").fetchone()[0]
            deferred = db.execute("SELECT count(*) FROM deferred_details").fetchone()[0]
            print(f"Database: {args.database}\nProcessed totals: {totals}\nPending photos: {pending}"
                  f"\nDeferred details: {deferred}", flush=True)
    except (ProxyError, sqlite3.Error, OSError, KeyError, ValueError, EOFError, getpass.GetPassWarning) as error:
        parser.exit(1, f"{error}\n")
    finally:
        if direct is not None and args.photos_only:
            print(f"Final Google direct request count: {direct.requests:,}/{direct.request_limit:,}", flush=True)


if __name__ == "__main__":
    main()
