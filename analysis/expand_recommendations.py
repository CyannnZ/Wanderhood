"""Build compact recommendations for the remaining DBSCAN groups and verify walking routes.
Run with python -m analysis.expand_recommendations. Route checks use the project's Google Routes key.
Successful checks are checkpointed locally so interrupted batches can be resumed.
"""
import hashlib
import itertools
import json
import math
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from shapely.geometry import MultiPoint

from api.boroughs import boundaries
from api.catalog import Catalog
from api.maps import Maps
from places_proxy.environment import load_env

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "analysis/routed.json"
LOCAL = ROOT / "analysis/local"
GENERIC = {"park", "garden", "playground", "viewpoint", "night club", "sitting area", "art gallery"}
HIGHLIGHT = {"museum", "art museum", "botanical garden", "park", "zoo", "aquarium", "art gallery"}


def distance(a, b):
    return math.hypot((a["longitude"]-b["longitude"])*84300, (a["latitude"]-b["latitude"])*111200)


def land_span(stops, borough):
    hull = MultiPoint([(p["longitude"],p["latitude"]) for p in stops]).convex_hull
    return boundaries()[borough].covers(hull) and max(distance(a,b) for a,b in itertools.combinations(stops,2)) <= 750


def choose(rows, borough):
    def rank(p):
        return (p["name"].lower() in GENERIC, len(p["name"]) > 55,
                p["category"].lower() not in HIGHLIGHT, -(p.get("rating") or 0), p["name"], p["id"])
    ranked = sorted(rows, key=rank)
    for anchor in ranked:
        selected = [anchor]
        nearby = sorted((p for p in rows if p!=anchor and distance(anchor,p)<=750),
                        key=lambda p:(distance(anchor,p),rank(p)))
        while len(selected)<5:
            categories = {p["category"] for p in selected}
            options = sorted(nearby,key=lambda p:(p["name"].lower() in GENERIC,p["category"] in categories,distance(anchor,p)))
            for p in options:
                if p["name"].casefold() in {q["name"].casefold() for q in selected} or not land_span([*selected,p],borough):
                    continue
                selected.append(p); nearby.remove(p); break
            else: break
        if len(selected)>=2:
            return selected
    return []


def ordered_route(stops, maps):
    # One Euler tour measures every directed pair (at most 20 legs for five stops).
    edges = {i:[j for j in range(len(stops)) if j!=i] for i in range(len(stops))}
    stack, tour = [0], []
    while stack:
        i=stack[-1]
        if edges[i]: stack.append(edges[i].pop())
        else: tour.append(stack.pop())
    legs=maps.route([stops[i] for i in tour],include_legs=True)["legMeters"]
    weights=dict(zip(itertools.pairwise(tour),legs,strict=True))
    order=min(itertools.permutations(range(len(stops))),key=lambda o:sum(weights[p] for p in itertools.pairwise(o)))
    return [stops[i] for i in order]


def main():
    load_env()
    maps=Maps("",os.environ.get("GOOGLE_ROUTES_API_KEY") or os.environ["GOOGLE_MAPS_API_KEY"],ROOT/"data/map-lines.geojson")
    groups=json.loads((LOCAL/"candidates.json").read_text(encoding="utf8"))["candidates"]
    curated={x["candidate"]:x for x in json.loads((ROOT/"analysis/reviewed.json").read_text(encoding="utf8"))}
    catalog={p["id"]:p for p in Catalog(ROOT/"data/nyc_leisure.sqlite").markers()}
    cache=LOCAL/"recommendation-checks";cache.mkdir(exist_ok=True)
    def check(item):
        key,g=item
        original=curated.get(key)
        stops=([catalog[i] for i in original["placeIds"]] if original else
               choose([catalog[p["id"]] for p in g["places"]],g["borough"]))
        if len(stops)<2:return key,None,"no compact same-land stops"
        signature=hashlib.sha256(repr([(p["id"],p["longitude"],p["latitude"]) for p in stops]).encode()).hexdigest()[:12]
        path=cache/(key+"-"+signature+".json")
        if path.exists(): return key,json.loads(path.read_text(encoding="utf8")),None
        anchor=stops[0]
        if not original: stops=ordered_route(stops,maps)
        route=maps.route(stops,include_legs=True)
        if route["kind"]!="walking" or len(route["legMeters"])!=len(stops)-1: raise ValueError(key+" incomplete route")
        # An unusually long leg is a poor fit for a compact local outing.
        if max(route["legMeters"])>1000:
            if original: raise ValueError(key+" curated route requires review")
            sections=[[]]
            for i,p in enumerate(stops):
                if i and route["legMeters"][i-1]>1000:sections.append([])
                sections[-1].append(p)
            stops=max(sections,key=len)
            if len(stops)<2:return key,None,"no compact walking connection"
            route=maps.route(stops,include_legs=True)
            if len(route["legMeters"])!=len(stops)-1 or max(route["legMeters"])>1000:
                return key,None,"walking connection could not be confirmed"
            if anchor not in stops:anchor=stops[0]
        names=[p["name"] for p in stops if p!=anchor]
        record=dict(candidate=key,id="area-"+key,name="Around "+anchor["name"],
                    summary=("Nearby stops include "+ " and ".join(names[:2]) + "."),
                    placeIds=[p["id"] for p in stops])
        record.update(original or {})
        record.update(walkMeters=route["distanceMeters"],legMeters=route["legMeters"])
        path.write_text(json.dumps(record,ensure_ascii=False),encoding="utf8")
        return key,record,None
    results={};excluded={}
    with ThreadPoolExecutor(max_workers=3) as pool:
        for key,record,reason in pool.map(check,groups.items()):
            if record:results[key]=record
            else:excluded[key]=reason
            if (len(results)+len(excluded))%20==0:print("Checked",len(results)+len(excluded),flush=True)
    payload=dict(cards=list(results.values()),excluded=excluded)
    OUT.write_text(json.dumps(payload,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
    print(len(groups),"candidates;",len(results),"routed;",excluded,flush=True)


if __name__=="__main__":main()
