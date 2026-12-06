# How Wanderhood builds Recommendation Plans

A group of places can look close on a map even when a river, a highway, or a park entrance makes the walk much longer. Wanderhood first looks for clusters of nearby places, then checks the walking distance between the stops it selects.

The current [Recommendation Plans](../frontend/walk-areas.json) cover all five New York City boroughs. Each plan gives you two to five places to explore in one neighborhood.

| Stage | Result for the published catalog |
| --- | ---: |
| Places on the map | 6,360 |
| Places outside a cluster | 2,705 |
| Candidate clusters | 182 |
| Published plans | 182 |
| Distinct stops in those plans | 812 |

The collection keeps the IDs and stop order of the 12 original handpicked plans and adds 170 more. Each cluster contributed one plan in this release. A large cluster can contain many more places than the plan shows.

## Rebuild the plans

Run the commands from the repository root with Python 3.11 or later. The full workflow expects a prepared catalog at `data/nyc_leisure.sqlite`. The four places in the [local demo](../README.md#run-locally) are enough to try the interface. To inspect the published results without the database, open the [route records](routed.json) and [plan cards](../frontend/walk-areas.json).

### 1. Find candidate clusters

```sh
python -m pip install -r requirements-analysis.txt
python -m analysis.build_walks
```

[The clustering script](build_walks.py) reads the same approved places that appear on the map. It groups them by borough and runs DBSCAN using haversine distance. A place is a core point when at least four places, including itself, fall within 160 meters. Overlapping groups of neighbors can form a cluster wider than 160 meters.

Places without a borough or category stay unassigned, as do isolated places that DBSCAN classifies as noise. The local report at `analysis/local/candidates.json` lists cluster membership, category counts, the greatest straight-line distance between members, and whether the cluster's convex hull fits inside the borough's land boundary.

### 2. Select stops and check walking distances

Set `GOOGLE_ROUTES_API_KEY` in your local `.env` or use a `GOOGLE_MAPS_API_KEY` with routing enabled. [Provider settings](../API.md#configuration-and-startup) are documented in the API guide. New routing requests use quota and may incur charges.

```sh
python -m analysis.expand_recommendations
```

[The selection script](expand_recommendations.py) reads the original plans from [reviewed.json](reviewed.json). For each new plan it starts with a clearly named place, favors nearby stops in different categories, and skips duplicate names. The selected stops must fit within one borough's land boundary and span at most 750 meters in a straight line.

For new plans, the script measures walking distances in both directions between every pair of stops. It compares all possible orders for up to five stops, then requests the full route for the shortest order. If a leg exceeds 1 km, the script keeps the longest connected section that meets the limit and checks it again. A long leg in a handpicked plan requires review.

The script writes distances and any reasons for exclusion to [routed.json](routed.json). It reuses successful checks in `analysis/local/recommendation-checks/`. To request fresh routes, move that local cache aside before rerunning the command. A failed request leaves the published cards in place.

### 3. Review and publish

Edit [card-copy.json](card-copy.json) to customize titles and descriptions, then run the publication check.

```sh
python -m analysis.build_walks --publish
```

The script rebuilds the clusters and checks that every candidate has a route or an exclusion reason. It verifies stop membership, the order of handpicked stops, land boundaries, span, leg counts, walking distances, and unique plan IDs. It then writes [frontend/walk-areas.json](../frontend/walk-areas.json), which the browser reads directly.

To revisit the order of the 12 handpicked plans, start the [local server](../README.md#run-locally) with the full catalog. In a second terminal, run the following command to preview the comparison.

```sh
python -m analysis.check_walk_order --base http://localhost:8000
```

Add `--apply` to save the revised order in [reviewed.json](reviewed.json). Repeat steps 2 and 3 to refresh the route records and published cards.

## Explore a plan on the map

Open [Recommendations](https://wanderhood.chenyan-zhao03.workers.dev/?view=recommendations) to browse one card at a time. The app picks a different starting card on each visit until every card has appeared first. Browsing follows a fixed loop, and closing a place card returns you to the same plan.

Tap a cover to see the route and the ordered list of stops. Tap a number or a row for place details, or tap an empty part of the map to return to the cover. A dashed line shows the stop order when walking directions are unavailable.

Choose **Add to trip** to save the plan and edit its stops. Opening the same plan again returns you to that trip.

- In **Plan**, tap **Add** to choose more places from **Like**. Swipe right on a stop to reveal **Delete**. Press and hold to drag a stop on a phone, or drag it directly on a computer.
- When you start from **Like** or add stops, the planner compares possible orders. For three stops it checks all six orders. For larger groups it also tries a geographically estimated order and its reverse. If routing is unavailable, it keeps the current order.
- Tap **Save** to keep your changes. To edit a saved trip, open **Trip** and tap **Plan** beside **Start**. Older trips may get one order check the first time you edit them. Saving preserves the order you confirm. Going back discards unsaved edits.

Visit times are estimates based on place categories. Walking times come from the route provider when available and exclude travel to the first stop. Two venues may share an entrance, so a leg can measure zero meters. Check admission, hours, and access before heading out.
