"""Compare preset orders using the local server's walking route provider."""
import argparse
import itertools
import json
import os
from api.maps import Maps
from places_proxy.environment import load_env
from pathlib import Path
from urllib.request import urlopen, Request

ROOT = Path(__file__).resolve().parents[1]


def run(base, apply, only=None):
    def request(path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        with urlopen(Request(base + "/api/v1/" + path, data=data,
                             headers={"Content-Type":"application/json"}), timeout=30) as response:
            return json.load(response)
    load_env()
    key=os.getenv("GOOGLE_ROUTES_API_KEY") or os.getenv("GOOGLE_MAPS_API_KEY")
    if not key: raise ValueError("A walking route key is required")
    maps=Maps("",key,ROOT/"data/map-lines.geojson","")
    catalog = {p["id"]: p for p in request("map/markers")}
    source = ROOT/"analysis/reviewed.json"
    reviews = json.loads(source.read_text(encoding="utf8"))
    for area in reviews:
        if only and area["id"] not in only:
            continue
        ids = tuple(area["placeIds"])
        if not 2 <= len(ids) <= 8:
            raise ValueError("Expected 2 to 8 preset stops")
        # An Euler circuit visits each directed pair once. Batch consecutive legs
        # in a single provider request, splitting at the 25-waypoint limit.
        remaining={v:[w for w in ids if w!=v] for v in ids}
        stack=[ids[0]]
        tour=[]
        while stack:
            v=stack[-1]
            if remaining[v]:
                stack.append(remaining[v].pop())
            else:
                tour.append(stack.pop())
        weights={}
        for start in range(0,len(tour)-1,26):
            part=tour[start:start+27]
            legs=maps.route([catalog[i] for i in part],include_legs=True)["legMeters"]
            weights.update(zip(itertools.pairwise(part),legs,strict=True))
        def cost(order):
            return sum(weights[pair] for pair in itertools.pairwise(order))
        best=min(itertools.permutations(ids),key=cost)
        if cost(best)>=cost(ids):
            best=ids
        results={}
        for order in dict.fromkeys([ids,best]):
            route=maps.route([catalog[i] for i in order])
            results[order]=route["distanceMeters"]
        best=min(results,key=results.get)
        print(area["id"],results[ids],"->",results[best],"meters",flush=True)
        area["placeIds"]=list(best)
    if apply:
        source.write_text(json.dumps(reviews,ensure_ascii=False,indent=2)+"\n",encoding="utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--base",default="http://localhost:4837",choices=["http://localhost:4837","http://localhost:8000"])
    p.add_argument("--apply",action="store_true")
    p.add_argument("--only", nargs="+", help="Check only the listed walk IDs")
    args=p.parse_args()
    run(args.base,args.apply,args.only)
