import math
import re


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def string(value, label, limit=256):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ApiError(400, f"Invalid {label}.")
    return value.strip()


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,256}", value):
        raise ApiError(400, "Invalid ID.")
    return value


def coord(pair):
    if not isinstance(pair, (list, tuple)) or len(pair) < 2:
        raise ApiError(400, "Expected a longitude/latitude pair.")
    x, y = pair[:2]
    if any(type(v) not in (int, float) or not math.isfinite(v) for v in (x, y)):
        raise ApiError(400, "Coordinates must be finite numbers.")
    if not -180 <= x <= 180 or not -85.05 <= y <= 85.05:
        raise ApiError(400, "Coordinates outside the map bounds.")
    return [x, y]
