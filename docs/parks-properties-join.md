# NYC Parks Properties join

This pipeline adds an independently collected third source to the place catalog:

| Source | Collection | Role in the product data |
| --- | --- | --- |
| Google Places API (New) | `places_proxy/crawl.py` | Candidate places, coordinates, names, categories, ratings, photos. |
| NYC Open Data Borough Boundaries | Bundled `data/nyc_boroughs.geojson`, used by `places_proxy/nyc_areas.py` and `api/boroughs.py` | API search areas and public borough assignment. |
| [NYC Parks Properties](https://data.cityofnewyork.us/Recreation/Parks-Properties/enfh-gkve) | Public Socrata JSON API, fetched by `places_proxy/parks_properties.py` | Official park property ID, name, area and type category for matched park places. |

The Parks source is updated independently by NYC Parks. Its property area is an administrative record, not a measured walkable area or a statement that every part is open to visitors. The source itself says site conditions should be field-verified. The join does not infer entrances, opening hours, or walking paths.

## Reproduce

From the repository root with `requirements-crawl.txt` installed and an existing `data/nyc_leisure.sqlite` catalog:

```powershell
python places_proxy/parks_properties.py fetch
python places_proxy/parks_properties.py merge
```

`fetch` pages through the public `enfh-gkve` API by ascending `objectid` and saves a dated snapshot at `data/parks-properties-snapshot.json`. `merge` reads that snapshot without network access, checks approved catalog places, and writes a review CSV at `data/parks-match-review.csv`. Both files are ignored by Git because the snapshot is large and the review contains catalog IDs. Inspect the CSV before applying:

```powershell
python places_proxy/parks_properties.py merge --apply
```

The merge is deliberately conservative. A match requires (1) a park-like Google primary type, (2) the same normalized name as the Parks `signname` or `name311`, and (3) a Google point intersecting the Parks property polygon. Conflicting property IDs are skipped. The script writes accepted matches to `park_matches` and source URLs to `poi_sources` with role `supporting`. Re-running the same snapshot produces the same match set. Existing descriptions, ratings, photos, and Google search-area records are not rewritten.

The preview reports the number of candidate places, usable Parks polygons, accepted matches and ambiguous cases. A low match rate is expected: a point can represent an entrance or feature outside its named property polygon, and the two providers can use different names. Review unmatched places separately instead of silently lowering the match standard. The `--snapshot`, `--database` and `--review` options allow fixed-input reruns on another machine.

## Verified local run · 2026-12-03

The public API returned 2,061 property rows. The local `ready_places` catalog contained 6,361 reviewed places. The conservative join accepted 790 park matches and skipped no ambiguous property IDs. After applying, `park_matches` and the `NYC Parks Properties` supporting-source records each contained 790 rows. The place count (6,679), populated-description count (6,347), and photo count (17,663) were unchanged; SQLite `PRAGMA integrity_check` returned `ok`.

The ignored snapshot was retrieved at `2026-12-03T09:04:05+00:00`. Its SHA-256 is `0240682c01a17f3f569bf4f36907d2c7763c6918e8125f241beb423c638c1cb1`. A later fetch can differ because NYC Parks updates the dataset. The join is in the local catalog; publishing it to Cloudflare D1 would require a separate migration and deployment.
