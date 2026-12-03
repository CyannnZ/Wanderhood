"""Run from the repo root: python -m analysis.build_walks"""
import argparse
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from shapely.geometry import MultiPoint
from sklearn.cluster import DBSCAN
from sklearn.metrics.pairwise import haversine_distances

from api.boroughs import boundaries
from api.catalog import Catalog

ROOT = Path(__file__).resolve().parents[1]
EARTH = 6371009


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def build(db, reviews, report, publish):
    places = Catalog(db.resolve()).markers()
    if not places:
        raise ValueError("No approved catalog markers found")
    buckets = defaultdict(list)
    membership = {p["id"]: None for p in places}
    groups = {}
    for p in places:
        if p["borough"] and p["category"]:
            buckets[p["borough"]].append(p)
    for borough, rows in sorted(buckets.items()):
        coords = np.radians([[p["latitude"], p["longitude"]] for p in rows])
        labels = DBSCAN(eps=160 / EARTH, min_samples=4, metric="haversine", algorithm="ball_tree").fit_predict(coords)
        for label in set(labels) - {-1}:
            indexes = np.flatnonzero(labels == label)
            members = [rows[i] for i in indexes]
            key = hashlib.sha256("\n".join(sorted(p["id"] for p in members)).encode()).hexdigest()[:12]
            for p in members:
                membership[p["id"]] = key
            span = round(float(haversine_distances(coords[indexes]).max()) * EARTH)
            hull = MultiPoint([(p["longitude"], p["latitude"]) for p in members]).convex_hull
            groups[key] = dict(borough=borough, spanMeters=span, onLand=boundaries()[borough].covers(hull),
                               categories=dict(Counter(p["category"] for p in members)),
                               places=[{k:p[k] for k in ("id","name","address","category")} for p in members])
    write(report, dict(candidates=groups, membership=membership))
    if publish:
        areas = []
        reviewed = {a["candidate"]:a for a in json.loads(reviews.read_text(encoding="utf-8"))}
        audit = json.loads((ROOT/"analysis/routed.json").read_text(encoding="utf8"))
        routed = {a["candidate"]:a for a in audit["cards"]}
        if (len(routed)!=len(audit["cards"]) or set(routed) & set(audit["excluded"])
                or set(routed) | set(audit["excluded"]) != set(groups)):
            raise ValueError("Route audit is stale or incomplete. Recheck candidates before publishing.")
        copy = json.loads((ROOT/"analysis/card-copy.json").read_text(encoding="utf8"))
        lookup = {p["id"]:p for p in places}
        for key in dict.fromkeys([*reviewed,*routed]):
            item=routed[key]
            if key in reviewed and (item["id"],item["placeIds"]) != (reviewed[key]["id"],reviewed[key]["placeIds"]):
                raise ValueError("Curated order changed; recheck "+key)
            item = item | reviewed.get(key,{}) | copy.get(key,{})
            g = groups[item["candidate"]]
            ids = item["placeIds"]
            xy=[(lookup[i]["longitude"],lookup[i]["latitude"]) for i in ids]
            hull=MultiPoint(xy).convex_hull
            span=haversine_distances(np.radians([(y,x) for x,y in xy])).max()*EARTH
            if not (boundaries()[g["borough"]].covers(hull) and span <= 750
                    and len(item["legMeters"])==len(ids)-1 and max(item["legMeters"])<=1000
                    and 2 <= len(set(ids)) == len(ids) <= 27
                    and all(membership.get(i) == item["candidate"] for i in ids)):
                raise ValueError(f"Review required before publishing {item['name']}")
            areas.append({k:item[k] for k in ("id","name","summary","placeIds")} | {"borough":g["borough"]})
        if len({a["id"] for a in areas})!=len(areas):raise ValueError("Duplicate card IDs")
        write(ROOT / "frontend/walk-areas.json", areas)
    print(f"{len(places)} map places, {len(groups)} candidates, {sum(v is None for v in membership.values())} unassigned")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=ROOT/"data/nyc_leisure.sqlite")
    parser.add_argument("--report", type=Path, default=ROOT/"analysis/local/candidates.json")
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    build(args.db, ROOT/"analysis/reviewed.json", args.report, args.publish)
