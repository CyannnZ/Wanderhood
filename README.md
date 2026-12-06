# Wanderhood

<a href="https://wanderhood.chenyan-zhao03.workers.dev/"><img align="right" width="220" src="cloudflare/static-extra/assets/wanderhood-qr.png" alt="Scan to open the Wanderhood map on your phone"></a>

**You want to go somewhere in New York City. But where?**

Maybe you have an hour to spare before meeting a friend. Maybe it's Sunday afternoon and you feel like exploring a neighborhood you've never been to. Wanderhood is a mobile map that helps you find somewhere to go, even when you have no particular destination in mind.

[Open the map](https://wanderhood.chenyan-zhao03.workers.dev/) and see what catches your eye, or [browse 182 short walks](https://wanderhood.chenyan-zhao03.workers.dev/?view=recommendations) across all five boroughs. On a computer? Scan the QR code to take the map with you.

<br clear="right">

## Find a place to start

Say you're in **Hunters Point, Queens**, with some time before dinner. You spot a community garden on the map. That might be enough for today. If you feel like walking a little farther, the *Hunters Point gardens* recommendation takes you along Vernon Boulevard toward a gallery.

- **Already in the neighborhood?** Zoom in to see what's nearby, filter by category, and tap a photo to learn more about a place. You can browse the map without signing in.
- **Open to ideas anywhere in the city?** Flip a card in **Recommendations** to see the stops and how they fit together. You might end up exploring the courtyards of Industry City in Brooklyn or the Alice Austen waterfront on Staten Island.
- **Want to make your own walk?** Sign in to save places to **Like**, then select a few and tap **Plan**. You can also start from a recommendation with **Add to trip**, rearrange the stops, and save your changes.

When you're ready to head out, open a saved walk in **Trip** and tap **Start**. From there you can open walking directions in Google Maps. Afterward, you can keep private notes about places you visited in **Memory**.

## How the walks are built

Each recommendation brings together **two to five nearby stops** so you can explore one pocket of the city on foot. The [published collection](frontend/walk-areas.json) includes **812 distinct stops** across 182 walks.

| Manhattan | Brooklyn | Queens | Bronx | Staten Island | Total |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 75 | 59 | 27 | 17 | 4 | 182 |

**From places to neighborhoods.** The [collection scripts](places_proxy/) gather Google Places records and use [NYC borough boundaries](data/nyc_boroughs.geojson) to organize the search. A separate [NYC Parks join](docs/parks-properties-join.md) matches park names and locations to official property records. The [park publication notes](docs/parks-photo-backed-publication.md) document two additional playgrounds and their Wikimedia Commons photo credits.

**From neighborhoods to walks.** The [clustering script](analysis/build_walks.py) runs DBSCAN separately in each borough. A core point needs at least four places, including itself, within 160 meters. The analysis used 6,360 places and found 182 clusters. A cluster can extend well beyond that radius, so the planner selects a compact set of stops from each one.

**From straight lines to walking routes.** The selected stops must lie within one borough's land boundary and span at most 750 meters as the crow flies. The [route checks](analysis/expand_recommendations.py) use Google Routes to verify that each walking leg is at most 1 km. A route can still pass through a venue with limited hours or paid admission. Check access before setting out.

See the [analysis guide in Chinese](analysis/README.md) for the steps to regenerate candidates, review routes, and publish the cards. The [recorded walking distances](analysis/routed.json) and card order are available in Git. Rebuilding the clusters requires the full local catalog, and new routing requests can incur charges.

## Run locally

A fresh clone runs without API keys and includes four sample places. You can try the map and trip planner with those samples. To explore the full catalog and all 182 walks, use the [live map](https://wanderhood.chenyan-zhao03.workers.dev/).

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
