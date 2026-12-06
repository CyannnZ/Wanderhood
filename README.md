# Wanderhood

Wanderhood is a mobile-first map for planning short walks across New York City's five boroughs. Start with a place you want to visit, find nearby stops, and put them in walking order. Or pick one of **182 recommended walks** and make it your own.

[Explore the live map](https://wanderhood.chenyan-zhao03.workers.dev/) · [Browse recommendations](https://wanderhood.chenyan-zhao03.workers.dev/?view=recommendations) · [Run locally](#run-locally) · [How the walks are built](#how-the-walks-are-built)

The live app has the full place catalog. A fresh clone runs without API keys and includes four sample places. Those samples let you try the map and trip planner, but they do not include the stops needed for the published walks.

## Plan a walk

1. **Explore the map.** Pan and zoom, then open a place card to see photos and details. Sign in to save places to **Like**.
2. **Choose a starting point.** Open **Recommendations** and flip a card to see the route and numbered stops. Try *Harlem around 125th Street* for galleries and a monument, or *Alice Austen waterfront* for a walk on Staten Island.
3. **Make it yours.** Choose **Add to trip** on a recommendation, or select saved places in **Like** and tap **Plan**. Add stops, drag them into order, or swipe right to remove one. Tap **Save** to keep your route.
4. **Follow the route.** Open a saved walk in **Trip** and tap **Start**. Open walking directions in Google Maps, mark each arrival, and keep private notes about places in **Memory**.

## How the walks are built

The [published collection](frontend/walk-areas.json) covers **812 distinct stops**. Each walk has two to five stops. The table shows the number of walks in each borough.

| Manhattan | Brooklyn | Queens | Bronx | Staten Island | Total |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 75 | 59 | 27 | 17 | 4 | 182 |

**From places to neighborhoods.** The [collection scripts](places_proxy/) gather Google Places records and use [NYC borough boundaries](data/nyc_boroughs.geojson) to organize the search. A separate [NYC Parks join](docs/parks-properties-join.md) matches park names and locations to official property records. The [park publication notes](docs/parks-photo-backed-publication.md) document two additional playgrounds and their Wikimedia Commons photo credits.

**From neighborhoods to walks.** The [clustering script](analysis/build_walks.py) runs DBSCAN separately in each borough. A core point needs at least four places, including itself, within 160 meters. The analysis used 6,360 places and found 182 clusters. A cluster can extend well beyond that radius, so the planner selects a compact set of stops from each one.

**From straight lines to walking routes.** The selected stops must lie within one borough's land boundary and span at most 750 meters as the crow flies. The [route checks](analysis/expand_recommendations.py) use Google Routes to verify that each walking leg is at most 1 km. A route can still pass through a venue with limited hours or paid admission. Check access before setting out.

See the [analysis guide in Chinese](analysis/README.md) for the steps to regenerate candidates, review routes, and publish the cards. The [recorded walking distances](analysis/routed.json) and card order are available in Git. Rebuilding the clusters requires the full local catalog, and new routing requests can incur charges.

## Run locally

Use Python 3.11 or later. From PowerShell, clone the default branch and start the Python server.

```powershell
git clone https://github.com/CyannnZ/Wanderhood.git
cd Wanderhood
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements-server.txt
python serve.py
```

On macOS or Linux, use `python3 -m venv .venv` and `source .venv/bin/activate` for the environment setup.

Open [localhost on port 8000](http://127.0.0.1:8000/). The server uses bundled street data when map keys are absent. Dashed lines show the order of stops without turn-by-turn directions. Create a local account to save a trip. Local accounts and the hosted app have separate notebooks.

### Use a full catalog or online routes

Copy [`env.sample`](env.sample) to `.env` in a fresh checkout, change the settings you need, and restart the server.

| Setting | What it controls |
| --- | --- |
| `PLACE_SOURCE` | The default `auto` loads the SQLite catalog when present and falls back to the sample otherwise. Set `sample` or `sqlite` to choose explicitly. |
| `CATALOG_DB` | Path to a prepared catalog, defaulting to `data/nyc_leisure.sqlite`. The full set of recommendations requires all referenced place IDs. |
| `PERSONAL_DB` | Separate local database for accounts, likes, trips, and memories. Defaults to `data/personal.sqlite`. |
| `GOOGLE_MAPS_API_KEY` and `GOOGLE_ROUTES_API_KEY` | Server-side credentials for online maps and walking directions. See the [API guide](API.md) for provider options and key configuration. |

The full SQLite catalog, private notebooks, and credentials are excluded from Git. Keep secrets out of frontend files and commits.

### Collect places and run the analysis

This optional workflow requires provider credentials and may incur API charges. The collector saves progress to SQLite. Run it again to resume an interrupted collection.

```powershell
python -m pip install -r requirements-crawl.txt -r requirements-analysis.txt
python places_proxy/crawl.py
python -m analysis.build_walks
```

The last command writes a local candidate report to `analysis/local/candidates.json`. It leaves the published walks unchanged.

## Architecture

| Component | Role |
| --- | --- |
| [Frontend](frontend/) | The local and hosted apps share the same HTML, CSS, and JavaScript for the map, recommendations, and trip editor. |
| [Python server](serve.py) and [API](api/) | Serve the frontend and `/api/v1` locally, with a read-only place catalog and a separate writable notebook. See the [OpenAPI schema](api/openapi.json). |
| [Cloudflare deployment](cloudflare/README.md) | A Worker serves the API and static files. D1 stores place and account data, and R2 stores photos. |
| [GitHub Actions](.github/workflows/deploy-cloudflare.yml) | Deploys changes to `frontend/`, `cloudflare/`, or the deployment workflow on pushes to `main`. |

## Tests

From the repository root, run the Python suite with the server dependencies installed. Use Node.js 24 for the JavaScript checks. The Worker authentication tests use an in-memory SQLite database.

```powershell
python -m unittest discover -s tests -v
node tests/recommendation-starts.cjs
node tests/sticker-grid.cjs
node --test tests/worker-auth.mjs
```
