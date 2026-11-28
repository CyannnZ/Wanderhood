"""Build Places Aggregate polygons from NYC Open Data borough boundaries."""

from hashlib import sha256
import json
from math import cos, radians

from shapely import make_valid, normalize
from shapely.geometry import box, shape
from shapely.geometry.polygon import orient
from shapely.ops import unary_union


def read_boroughs(path, *, simplify=True):
    features = json.loads(path.read_text(encoding="utf-8"))["features"]
    boroughs = {}
    for feature in features:
        properties = feature["properties"]
        name = properties.get("boroname") or properties["boro_name"]
        if name in boroughs:
            raise ValueError(f"Duplicate borough boundary: {name}")
        geometry = make_valid(shape(feature["geometry"]))
        boroughs[name] = geometry.simplify(0.000008, preserve_topology=True) if simplify else geometry
    expected = {"Bronx", "Brooklyn", "Manhattan", "Queens", "Staten Island"}
    if set(boroughs) != expected or any(g.is_empty or not g.is_valid for g in boroughs.values()):
        raise ValueError("Expected five valid NYC borough boundaries")
    return boroughs


def polygons(geometry):
    if geometry.geom_type == "Polygon":
        if not geometry.is_empty:
            yield geometry
    elif geometry.geom_type in {"MultiPolygon", "GeometryCollection"}:
        for member in geometry.geoms:
            yield from polygons(member)


def square_meters(geometry):
    return geometry.area * 111_000 ** 2 * cos(radians(geometry.centroid.y))


def split(geometry):
    west, south, east, north = geometry.bounds
    middle_lon, middle_lat = (west + east) / 2, (south + north) / 2
    if (east - west) * cos(radians(middle_lat)) >= north - south:
        boxes = (box(west, south, middle_lon, north), box(middle_lon, south, east, north))
    else:
        boxes = (box(west, south, east, middle_lat), box(west, middle_lat, east, north))
    for bounds in boxes:
        yield from polygons(geometry.intersection(bounds))


def subdivisions(geometry):
    """Return valid API polygons and surface tiny excluded fragments to callers."""
    for polygon in polygons(geometry):
        if square_meters(polygon) < 1_580:
            yield polygon, None
        elif polygon.interiors or len(polygon.exterior.coords) > 7_000:
            for part in split(polygon):
                yield from subdivisions(part)
        else:
            ring = orient(normalize(polygon), sign=1).exterior.coords
            coordinates = [{"latitude": lat, "longitude": lon} for lon, lat in ring]
            yield polygon, {"customArea": {"polygon": {"coordinates": coordinates}}}


def borough_identity(boroughs):
    geography = unary_union(list(boroughs.values()))
    return sha256(normalize(geography).wkb).hexdigest()
