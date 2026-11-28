"""Resolve the public borough independently of the crawler's search area."""
from functools import cache, lru_cache
from pathlib import Path

from shapely import intersects_xy, prepare

from places_proxy.nyc_areas import read_boroughs


BOUNDARIES = Path(__file__).resolve().parents[1] / "data" / "nyc_boroughs.geojson"

# The state park's visitor address is in Jersey City. Keep the original record
# available by ID for existing notebooks, but omit it from NYC discovery.
# https://dep.nj.gov/parksandforests/liberty-state-park
OUTSIDE_NYC = "ChIJo8sCS5NQwokRzK_a4MI1YL0"

# Reviewed waterfront destinations: pier pins can sit beyond the land polygon
# or across a boundary from the visitor entrance.
WATERFRONT_BOROUGHS = {
    "ChIJ427zV3pEwokRxkPgxNIvhUo": "Brooklyn",       # Sheepshead Bay Piers
    "ChIJWUHDGQBZwokRWokJxlRfjLI": "Brooklyn",       # 184 Kent Park
    "ChIJA8hAjUL2wokRYKCuYBN__5c": "Manhattan",      # West Harlem Piers
    "ChIJnxlg1U5YwokR8T90UrZiIwI": "Manhattan",      # Intrepid Museum, Pier 86
    "ChIJP1r4IbxNwokRTz5wlebIW44": "Staten Island",  # Richmond Terrace Park
    "ChIJge3JCX-MwokRguzI8OIfbdQ": "Bronx",          # City Island Wetlands
    # https://brooklynbridgepark.org/plan-your-visit/maps-and-directions/
    "ChIJjaFpo0ZawokRBcOFUZ13CaE": "Brooklyn",       # Brooklyn Bridge Park
    "ChIJq6qq7jhawokRXcXDi48GHfs": "Brooklyn",       # Brooklyn Bridge Park Pier 2
}


@cache
def boundaries():
    boroughs = read_boroughs(BOUNDARIES, simplify=False)
    for geometry in boroughs.values():
        prepare(geometry)
    return boroughs


@lru_cache(maxsize=32768)
def borough(place_id, longitude, latitude):
    if place_id in WATERFRONT_BOROUGHS:
        return WATERFRONT_BOROUGHS[place_id]
    if place_id == OUTSIDE_NYC or longitude is None or latitude is None:
        return None
    return next((name for name, polygon in boundaries().items()
                 if intersects_xy(polygon, longitude, latitude)), None)
