import json
import math
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, build_opener, urlopen

from .common import ApiError, coord
from places_proxy.nyc_leisure_proxy import BASE_URL as PLACES_PROXY_URL, NoRedirects


ROADMAP_COLORS = {
    "all": "#2c2c2c", "poi.park": "#353535", "water": "#191919",
    "road": "#494949", "road.arterial": "#606060", "road.highway": "#707070",
}

# Leave the provider's zoom-dependent street and locality labels enabled.
ROADMAP_STYLES = [
    *((feature, "geometry", "color", color) for feature, color in ROADMAP_COLORS.items()),
    ("all", "labels.icon", "visibility", "off"),
    ("all", "labels.text.fill", "color", "#c8c8c8"),
    ("all", "labels.text.stroke", "color", "#252525"),
    ("road.local", "labels.text.fill", "color", "#a6a6a6"),
    ("poi", "labels", "visibility", "off"),
    ("transit", "labels", "visibility", "off"),
]


def upstream(url, body=None, headers=None, image=False, opener=urlopen):
    request = Request(url, data=json.dumps(body).encode() if body is not None else None,
                      headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with opener(request, timeout=12) as response:
            mime = response.headers.get_content_type()
            data = response.read(4_194_305)
            if len(data) > 4_194_304:
                raise ValueError()
            if image:
                if mime not in ("image/png", "image/jpeg", "image/webp"):
                    raise ValueError()
                return mime, data
            return json.loads(data)
    except HTTPError as exc:
        message = {403:"Check the map API key and enabled APIs.", 429:"Map provider quota reached."}
        raise ApiError(502, message.get(exc.code, "The map provider rejected the request.")) from None
    except (URLError, TimeoutError, OSError, ValueError):
        raise ApiError(502, "The map provider is unavailable.") from None


class Maps:
    def __init__(self, key, routes_key, lines_file, proxy_key=""):
        self.key = key
        self.routes_key = routes_key
        self.proxy_key = proxy_key
        self.lines_file = lines_file
        self.session = None
        self.expiry = 0
        self.lock = threading.Lock()

    def viewport_image(self, longitude, latitude, zoom, width, height):
        coord([longitude,latitude])
        if not self.proxy_key:
            raise ApiError(503,"Proxy map images are not configured.")
        if not (0 <= zoom <= 19 and 1 <= width <= 640 and 1 <= height <= 640):
            raise ApiError(400,"Invalid map image size or zoom.")
        styles = [f"feature:{feature}|element:{element}|{rule}:{value.replace('#','0x')}"
                  for feature, element, rule, value in ROADMAP_STYLES]
        query = urlencode({"center":f"{latitude},{longitude}", "zoom":zoom, "size":f"{width}x{height}",
                           "scale":2,"style":styles,"key":self.proxy_key},doseq=True)
        return upstream(PLACES_PROXY_URL+"/maps/api/staticmap?"+query,image=True,
                        opener=build_opener(NoRedirects()).open)

    def tile_params(self):
        if not self.key:
            raise ApiError(503, "Online map tiles are not configured.")
        with self.lock:
            if self.expiry < time.time() + 60:
                styles = [{"featureType":feature,"elementType":element,"stylers":[{rule:value}]}
                          for feature, element, rule, value in ROADMAP_STYLES]
                session = upstream("https://tile.googleapis.com/v1/createSession?" + urlencode({"key": self.key}),
                                   {"mapType":"roadmap", "language":"en-US", "region":"US", "styles":styles})
                self.session, self.expiry = session["session"], float(session["expiry"])
            return {"key":self.key, "session":self.session}

    def tile(self, z, x, y):
        if not 0 <= z <= 19 or not 0 <= x < 2**z or not 0 <= y < 2**z:
            raise ApiError(400, "Invalid tile coordinates.")
        params = urlencode(self.tile_params())
        return upstream(f"https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?{params}", image=True)

    def attribution(self, zoom, bounds):
        if not 0 <= zoom <= 19:
            raise ApiError(400, "Invalid zoom.")
        west, south, east, north = bounds
        data = upstream("https://tile.googleapis.com/tile/v1/viewport?" + urlencode({
            **self.tile_params(), "zoom":zoom, "north":north,"south":south,"east":east,"west":west}))
        return {"attribution": "Google Maps · " + data["copyright"]}

    def lines(self):
        if not self.lines_file.is_file():
            return {"type":"FeatureCollection","features":[]}
        try:
            data = json.loads(self.lines_file.read_text(encoding="utf-8-sig"))
            if data["type"] != "FeatureCollection" or not isinstance(data["features"], list):
                raise ValueError()
            for feature in data["features"]:
                g = feature["geometry"]
                if feature["type"] != "Feature" or g["type"] not in ("LineString","MultiLineString"):
                    raise ValueError()
                for line in (g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]):
                    if len(line) < 2:
                        raise ValueError()
                    for pair in line:
                        coord(pair)
            return data
        except (OSError, TypeError, KeyError, ValueError, ApiError):
            raise ApiError(500, "The configured map line file is invalid.") from None

    def route(self, places, *, include_legs=False):
        pairs = [coord([p["longitude"],p["latitude"]]) for p in places]
        if len(pairs) == 1 or not self.routes_key:
            return {"kind":"single" if len(pairs)==1 else "preview",
                    "geometry":{"type":"LineString","coordinates":pairs} if len(pairs)>1 else None,
                    "distanceMeters":None, "durationSeconds":None}
        points = [{"location":{"latLng":{"longitude":x,"latitude":y}}} for x,y in pairs]
        data = upstream("https://routes.googleapis.com/directions/v2:computeRoutes",
                        {"origin":points[0], "destination":points[-1], "intermediates":points[1:-1],
                         "travelMode":"WALK","polylineEncoding":"GEO_JSON_LINESTRING",
                         "polylineQuality":"HIGH_QUALITY"},
                        {"X-Goog-Api-Key":self.routes_key,
                         "X-Goog-FieldMask":"routes.distanceMeters,routes.duration,routes.polyline.geoJsonLinestring" +
                         (",routes.legs.distanceMeters" if include_legs else "")})
        if not data.get("routes"):
            raise ApiError(422,"No walking route was found for these stops.")
        route = data["routes"][0]
        geometry = route.get("polyline",{}).get("geoJsonLinestring")
        if not geometry or geometry.get("type")!="LineString" or len(geometry.get("coordinates",[]))<2:
            raise ApiError(502,"The map provider did not return a route line.")
        seconds = float(route["duration"].removesuffix("s"))
        return {"kind":"walking","geometry":geometry,"distanceMeters":route.get("distanceMeters",0),
                "durationSeconds":math.ceil(seconds),
                **({"legMeters":[leg.get("distanceMeters",0) for leg in route["legs"]]} if include_legs else {})}
