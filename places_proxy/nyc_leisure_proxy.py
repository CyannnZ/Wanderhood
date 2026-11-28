"""Recount NYC leisure places and check the vendor's Places proxy."""

import argparse
import getpass
import json
import os
import re
import sys
import warnings
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
if __package__:
    from .environment import load_env
else:
    from environment import load_env


BASE_URL = "https://gmapapi.jsonutil.online"
KEY_ENV = "GMAPS_PROXY_KEY"
DIRECT_KEY_ENV = "GOOGLE_PLACES_API_KEY"
NYC_PLACE = "places/ChIJOwg_06VPwokRYv534QaPC8g"
PREVIOUS_COUNT = 7141
MIN_RATING = 3.5
BASELINE_TYPES = (
    "park", "botanical_garden", "garden", "hiking_area", "beach", "plaza",
    "nature_preserve", "scenic_spot", "museum", "art_gallery",
    "performing_arts_theater", "concert_hall", "comedy_club", "live_music_venue",
    "historical_landmark", "cultural_landmark", "tourist_attraction", "observation_deck",
    "amusement_park", "amusement_center", "aquarium", "zoo", "indoor_playground",
    "bowling_alley", "video_arcade", "movie_theater", "miniature_golf_course",
    "night_club", "karaoke",
)
EXTRA_TYPES = (
    "city_park", "national_park", "state_park", "picnic_ground", "wildlife_park",
    "wildlife_refuge", "art_museum", "history_museum", "historical_place", "monument",
    "cultural_center", "planetarium", "amphitheatre", "opera_house", "philharmonic_hall",
    "water_park", "ferris_wheel", "roller_coaster",
)
REGION = {"region": {"place": NYC_PLACE}}
MIDTOWN = {"circle": {"latLng": {"latitude": 40.7484, "longitude": -73.9857}, "radius": 300}}
DETAIL_FIELDS = (
    "id,displayName,shortFormattedAddress,formattedAddress,rating,primaryType,"
    "primaryTypeDisplayName,businessStatus,editorialSummary,photos,attributions"
)
PLACE_ID = re.compile(r"[A-Za-z0-9_-]+")
PHOTO_NAME = re.compile(r"places/[A-Za-z0-9_-]+/photos/[A-Za-z0-9_-]+")


class ProxyError(Exception):
    def __init__(self, message, *, status=None, hint=None, retry_after=None):
        super().__init__(message)
        self.status = status
        self.hint = hint
        self.retry_after = retry_after


def proxy_error_hint(error):
    """Classify provider errors without repeating response text or credentials."""
    try:
        content = error.read(8192).decode("utf-8", errors="replace").lower()
    except (AttributeError, OSError, ValueError):
        return None
    # The proxy also returns localized rate, balance, quota and credential errors.
    # Unicode escapes preserve recognition of the original upstream messages.
    if re.search(r"rate.limit.exceeded|too many requests|\u8bf7\u6c42\u8fc7\u4e8e\u9891\u7e41|\u8bf7\u6c42\u9891\u7387\u8fc7\u9ad8", content):
        return "rate limit"
    if re.search(r"insufficient (?:balance|credits)|quota (?:exceeded|exhausted)|"
                 r"daily_limit_exceeded|\u4f59\u989d\u4e0d\u8db3|\u914d\u989d(?:\u4e0d\u8db3|\u8017\u5c3d)|\u6b21\u6570(?:\u4e0d\u8db3|\u5df2\u7528\u5b8c)", content):
        return "quota or balance"
    if re.search(r"api_key_(?:invalid|service_blocked|expired)|service_disabled|"
                 r"billing_disabled|(?:invalid|expired) (?:api )?key|\u65e0\u6548(?:\u7684)?\u5bc6\u94a5|\u5361\u53f7\u5df2\u8fc7\u671f|\u672a\u5f00\u901a", content):
        return "key, endpoint permission or billing"
    return None


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # The credential is a query parameter. Keep it on the vendor host.
        return None


class PlacesProxy:
    base_url = BASE_URL
    key_header = None

    def __init__(self, key):
        self.key = key
        self.opener = build_opener(NoRedirects())

    def request(self, path, *, body=None, mask=None, params=None):
        query = dict(params or {})
        headers = {"Accept": "application/json"}
        if self.key_header:
            headers[self.key_header] = self.key
        else:
            query["key"] = self.key
        url = f"{self.base_url}{path}"
        if query:
            url += "?" + urlencode(query)
        if body is not None:
            headers["Content-Type"] = "application/json"
        if mask:
            headers["X-Goog-FieldMask"] = mask
        request = Request(url, json.dumps(body).encode("utf-8") if body is not None else None, headers)
        try:
            with self.opener.open(request, timeout=25) as response:
                payload = json.load(response)
        except HTTPError as error:
            with error:
                hint = proxy_error_hint(error)
                wait = error.headers.get("Retry-After", "").strip()
                retry_after = int(wait) if re.fullmatch(r"\d{1,8}", wait) else None
            endpoint = "Place photo media" if path.endswith("/media") else path
            message = f"{endpoint}: HTTP {error.code}"
            if hint:
                message += f" ({hint})"
            if retry_after is not None:
                message += f"; retry after {retry_after} seconds"
            raise ProxyError(message, status=error.code, hint=hint, retry_after=retry_after) from None
        except (URLError, OSError):
            raise ProxyError(f"{path}: network, DNS, TLS or connection timeout", status=503) from None
        except (UnicodeError, ValueError):
            raise ProxyError(f"{path}: expected a JSON response") from None
        if not isinstance(payload, dict) or "error" in payload:
            raise ProxyError(f"{path}: proxy returned an error or an unexpected response")
        return payload

    def insights(self, location, types=BASELINE_TYPES, *, with_ids=False):
        result = self.request("/v1:computeInsights", body={
            "insights": ["INSIGHT_COUNT", "INSIGHT_PLACES"] if with_ids else ["INSIGHT_COUNT"],
            "filter": {
                "locationFilter": location,
                "typeFilter": {"includedPrimaryTypes": list(types)},
                "ratingFilter": {"minRating": MIN_RATING},
                "operatingStatus": ["OPERATING_STATUS_OPERATIONAL"],
            },
        })
        count = result.get("count")
        if not re.fullmatch(r"[0-9]+", str(count)):
            raise ProxyError("Places Aggregate: missing or invalid count")
        count = int(count)
        if not with_ids:
            return count
        ids = []
        entries = result.get("placeInsights", [])
        if not isinstance(entries, list):
            raise ProxyError("Places Aggregate: invalid placeInsights list")
        for entry in entries:
            resource = entry.get("place") if isinstance(entry, dict) else None
            if not isinstance(resource, str) or not resource.startswith("places/"):
                raise ProxyError("Places Aggregate: invalid Place ID resource")
            place_id = resource.removeprefix("places/")
            if not PLACE_ID.fullmatch(place_id):
                raise ProxyError("Places Aggregate: invalid Place ID resource")
            ids.append(place_id)
        if count > 100 or len(set(ids)) != count or len(ids) != count:
            raise ProxyError("Places Aggregate: returned IDs do not match the reported count")
        return count, ids

    def details(self, place_id, *, extra_fields="", photos_only=False):
        if not PLACE_ID.fullmatch(place_id):
            raise ProxyError("Expected a Place ID without the places/ prefix")
        mask = "id,photos" if photos_only else ",".join(filter(None, (DETAIL_FIELDS, extra_fields)))
        path = f"/v1/places/{place_id}"
        try:
            result = self.request(path, mask=mask, params={"languageCode": "en"})
        except ProxyError as error:
            if photos_only or extra_fields != "location" or error.status != 400 or error.hint:
                raise
            # Some valid records reject optional detail fields. Keep the full
            # eligibility check and exact-ID validation on the reduced response.
            result = self.request(path, mask="id,displayName,location,shortFormattedAddress,primaryType,rating,businessStatus,photos",
                                  params={"languageCode": "en"})
        if result.get("id") != place_id or (not photos_only and not (result.get("displayName") or {}).get("text")):
            raise ProxyError("Place Details: missing name or mismatched Place ID", status=422)
        return result

    def photo(self, name):
        if not isinstance(name, str) or not PHOTO_NAME.fullmatch(name):
            raise ProxyError("Place Photos: invalid photo resource")
        result = self.request(f"/v1/{name}/media", params={
            "maxWidthPx": 1200, "skipHttpRedirect": "true",
        })
        photo_uri = result.get("photoUri", "")
        if not isinstance(photo_uri, str):
            raise ProxyError("Place Photos: invalid photo URL")
        url = urlsplit(photo_uri)
        query_keys = {key.lower() for key, _ in parse_qsl(url.query, keep_blank_values=True)}
        if (url.scheme != "https" or not url.hostname or url.username or "key" in query_keys
                or self.key in unquote(photo_uri)):
            raise ProxyError("Place Photos: expected a key-free HTTPS photo URL")
        return photo_uri

    def nearby_sample(self):
        result = self.request("/v1/places:searchNearby", mask="places.id", body={
            "includedPrimaryTypes": list(BASELINE_TYPES),
            "locationRestriction": {"circle": {
                "center": MIDTOWN["circle"]["latLng"], "radius": MIDTOWN["circle"]["radius"],
            }},
            "maxResultCount": 1,
        })
        places = result.get("places", [])
        if len(places) != 1 or not PLACE_ID.fullmatch(places[0].get("id", "")):
            raise ProxyError("Nearby Search: expected one Place ID in the Midtown sample")
        return {"nearbySearchReturnedPlaceId": True}


class DirectPlaces(PlacesProxy):
    base_url = "https://places.googleapis.com"
    key_header = "X-Goog-Api-Key"


def photo_refs(place):
    refs = {}
    for item in place.get("photos", []):
        name = item.get("name", "")
        if name.startswith(f"places/{place['id']}/photos/") and PHOTO_NAME.fullmatch(name):
            refs.setdefault(name, item)
    return list(refs.values())


def count_city(proxy, *, expanded=False):
    city_count = proxy.insights(REGION)
    report = {
        "region": "New York City", "regionPlaceId": NYC_PLACE, "minRating": MIN_RATING,
        "operatingStatus": "OPERATING_STATUS_OPERATIONAL", "includedPrimaryTypes": BASELINE_TYPES,
        "count": city_count, "previousCount": PREVIOUS_COUNT, "difference": city_count - PREVIOUS_COUNT,
    }
    if expanded:
        extended = proxy.insights(REGION, BASELINE_TYPES + EXTRA_TYPES)
        report.update(expandedCount=extended, addedTypes=EXTRA_TYPES, differenceFromBaseline=extended - city_count)
    return report


def smoke_test(proxy):
    midtown_count, ids = proxy.insights(MIDTOWN, with_ids=True)
    print(json.dumps({"midtownCount": midtown_count, "idsReturned": len(ids)}), flush=True)
    if not ids:
        raise ProxyError("Midtown sample is empty; Details and Photos remain unverified")
    place = proxy.details(ids[0])
    refs = photo_refs(place)
    checks = {
        "detailHasShortAddress": bool(place.get("shortFormattedAddress")),
        "detailHasAddress": bool(place.get("formattedAddress")),
        "detailHasPrimaryType": bool(place.get("primaryType")),
        "detailRatingAtLeast35": isinstance(place.get("rating"), (int, float)) and place["rating"] >= MIN_RATING,
        "detailIsOperational": place.get("businessStatus") == "OPERATIONAL",
        "detailHasEditorialSummary": bool(place.get("editorialSummary", {}).get("text")),
        "photoRefsReturned": len(refs),
    }
    print(json.dumps(checks), flush=True)
    if not checks["detailRatingAtLeast35"] or not checks["detailIsOperational"]:
        raise ProxyError("Sample detail no longer matches the rating or operating-status filter")
    if not refs:
        raise ProxyError("The sample place has no photo; the media endpoint remains unverified")
    proxy.photo(refs[0]["name"])
    print(json.dumps({"photoMediaReturned": True}), flush=True)
    return proxy.nearby_sample()


def lookup_place(proxy, place_id, with_photos):
    place = proxy.details(place_id)
    photos = []
    if with_photos:
        for slot, photo in enumerate(photo_refs(place)[:3], start=1):
            photos.append({
                "slot": slot, "uri": proxy.photo(photo["name"]),
                "authorAttributions": photo.get("authorAttributions", []),
            })
    return {
        "placeId": place_id, "name": place["displayName"]["text"],
        "shortAddress": place.get("shortFormattedAddress") or place.get("formattedAddress"),
        "rating": place.get("rating"), "businessStatus": place.get("businessStatus"),
        "primaryType": place.get("primaryType"),
        "category": place.get("primaryTypeDisplayName", {}).get("text"),
        "editorialSummary": place.get("editorialSummary", {}).get("text"),
        "attributions": place.get("attributions", []), "photos": photos,
    }


def main():
    load_env()
    parser = argparse.ArgumentParser(description=__doc__, epilog="Without arguments, runs smoke --ask-key.")
    parser.add_argument("mode", choices=("count", "smoke", "lookup"))
    parser.add_argument("--expanded", action="store_true", help="Also count the proposed extra primary types")
    parser.add_argument("--place-id", help="Place ID for a single live lookup")
    parser.add_argument("--photos", action="store_true", help="Include up to three photos in a live lookup")
    keys = parser.add_mutually_exclusive_group()
    keys.add_argument("--ask-key", action="store_true", help="Enter the proxy key at a hidden prompt")
    keys.add_argument("--public-test", action="store_true", help="Use the vendor's documented public test key")
    args = parser.parse_args(sys.argv[1:] or ["smoke", "--ask-key"])
    if args.mode == "lookup" and (not args.place_id or args.expanded):
        parser.error("lookup requires --place-id and does not use --expanded")
    if args.mode != "lookup" and (args.place_id or args.photos):
        parser.error("--place-id and --photos are for lookup")
    if args.ask_key:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                key = getpass.getpass("Google Maps proxy key (card number): ").strip()
        except (getpass.GetPassWarning, EOFError):
            parser.error(f"Use --ask-key in an interactive terminal, or set {KEY_ENV}")
    elif args.public_test:
        key = "DEBUG_KEY_FOR_TESTING"
    else:
        key = os.environ.get(KEY_ENV, "").strip()
    if not key:
        parser.error(f"Set {KEY_ENV} or use --ask-key")
    proxy = PlacesProxy(key)
    try:
        if args.mode == "lookup":
            result = lookup_place(proxy, args.place_id, args.photos)
        else:
            result = count_city(proxy, expanded=args.expanded)
            if args.mode == "smoke":
                print(json.dumps(result, indent=2), flush=True)
                result = smoke_test(proxy)
        print(json.dumps(result, indent=2), flush=True)
    except ProxyError as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
