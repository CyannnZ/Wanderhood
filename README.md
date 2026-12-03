# Wanderhood

A New York City place explorer for discovering neighborhoods and planning short itineraries. The `dev-2` branch pairs the redesigned browser interface with a Python command-line client for live Google Places queries through a vendor proxy.

## Highlights

- The mobile explorer opens directly on the NYC map. Guests can pan, pinch to zoom, and turn over a place card. Opening the sidebar or saving a place prompts sign-in.
- The CLI counts operational places across the five boroughs with a minimum rating of 3.5. Its baseline uses 29 primary types, with an optional comparison across 47 types.
- A single-place lookup returns available details and up to three photo links with author attribution. The CLI prompts for the proxy key with hidden input.

## Architecture

| Component | Input | Output |
| --- | --- | --- |
| Mobile explorer | POIs from `frontend/catalog.js` or a configured JSON endpoint, optional XYZ map tiles | Interactive map, two-sided place cards, Like, Trip, Memory, and itinerary planning |
| Places CLI | NYC region or sample area, type filters, proxy key | Aggregate counts and live API checks printed to the terminal |

The integrated mobile app uses a same-origin Python API, a read-only POI catalog and a separate private SQLite notebook. The standalone static preview also remains available with its browser-local account adapter.

## Quickstart

### 1. Set up

Use Python 3.11 or later. From PowerShell:

```powershell
git clone --branch dev-2 --single-branch https://github.com/CyannnZ/Wanderhood.git
cd Wanderhood
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

### 2. Open the explorer

```powershell
python -m pip install -r requirements-server.txt
python serve.py
```

With the default `PLACE_SOURCE=auto`, a fresh checkout opens four bundled sample places. To use the full catalog, supply a prepared `data/nyc_leisure.sqlite` or set `CATALOG_DB` to its path and restart. Set `PLACE_SOURCE=sqlite` to require that source even when it is empty. The private notebook and full catalog are local SQLite files and are excluded from Git.

Open [the local explorer](http://127.0.0.1:8000/). The interface uses the 402 × 874 mobile design and its original English labels. Drag or pinch the map, or use the mouse wheel. The bottom-right control restores the city view. In Like, select places and tap Plan. Tap a numbered stop and use Move up or Move down, or tap another stop to move it there. Add to trip saves it for Home Go. Memory reviews stay in the signed-in user's notebook.

### Frontend integration

Use the [configuration and API guide](API.md) to fill in `.env`, select the SQLite catalog or the optional sample feed, configure Google map tiles and walking routes, and draw private trip lines. The complete contract is available as [OpenAPI JSON](api/openapi.json). `env.sample` is the tracked template. On a fresh checkout copy it to `.env` before adding credentials. The server runs without keys using local streets and stop-to-stop previews.

For the standalone static preview only, the following hooks remain available.

Set `WanderhoodSource.catalogUrl` in `frontend/catalog.js` to a JSON URL, or populate `WanderhoodPlaces.fields` and `rows` directly. POIs use `id`, `name`, `category`, `longitude`, and `latitude`. Optional fields include `address`, `borough`, `tagline`, `description`, `rating`, `photo` (cover URL), and `photos` (gallery URLs). Set `preview: false` to display an empty feed without the design fixtures. An optional `tileUrl` accepts standard Web Mercator XYZ placeholders `{z}/{x}/{y}`. Set `attribution` to the provider's required credit. With no tile provider, the preview uses the city overview artwork and bundled NYC street centerlines at higher zoom levels.

A backend adapter can supply `window.WanderhoodAccount` before `app.js` loads. Its asynchronous `login` and `signup` methods accept form credentials and return `{name, email, notebook}`, where the notebook contains `likes`, `trips`, and `memories`. Implement `save(notebook)` for the authenticated user, `logout()`, and `reset(form)` to initiate verified password recovery. The preview never sends reviews to the public POI catalog. The CLI and crawler run independently.

### 3. Configure and run the live checks

In a second terminal at the repository root, run the following command and enter the vendor-issued proxy key at the prompt.

```powershell
python places_proxy/nyc_leisure_proxy.py smoke --ask-key
```

The smoke test checks the city count, Midtown sample IDs, one place's details, a photo link, and Nearby Search. For unattended use, supply `GMAPS_PROXY_KEY` in the process environment and omit `--ask-key`. The included VS Code task runs the interactive check on Windows.

| Command arguments | Purpose |
| --- | --- |
| `count --ask-key` | Recount the 29 baseline types |
| `count --expanded --ask-key` | Compare baseline and expanded counts |
| `lookup --place-id PLACE_ID --photos --ask-key` | Inspect one place and its available photos |

## Repository layout

### Local catalog

The SQLite catalog lives at `data/nyc_leisure.sqlite`. The selection uses the NYC region, all 47 selected primary types, a minimum rating of 3.5, and operational status. The reference query returned 7,293 citywide. The sample command checks that city count and saves matching Place IDs from a 300 m Midtown circle. Repeat runs update the sample's verification times and preserve authored cards and photos.

```powershell
python places_proxy/catalog.py init
python places_proxy/catalog.py sample
python places_proxy/catalog.py status
```

The `places` table holds available names, short addresses, ratings, primary categories, descriptions and taglines. The `photos` table stores image bytes, credits and source links. Slot 1 is the cover and slots 2 and 3 are optional. Ratings, descriptions and photos can be checked live with the CLI's `lookup` command. SQLite files are excluded from Git.

### Collect or resume the NYC catalog

In VS Code, run **Wanderhood: Collect NYC Places** from **Terminal → Run Task** and enter the production proxy key at the hidden prompt. The repository includes the [NYC Open Data borough boundaries](https://data.cityofnewyork.us/d/gthc-hcne) used for collection and for resolving public borough labels. To run the collector from a terminal:

```powershell
python -m pip install -r requirements-crawl.txt
python places_proxy/crawl.py
```

The crawler checks the citywide count, splits the official borough polygons into API-sized queries, and deduplicates candidates by Place ID. Coverage can differ from the citywide count because the two queries use different boundary definitions. The crawler checks the rating, operating status and exact primary type before saving each card. Google can return additional matches in aggregate results. The `ready_places` view contains the reviewed records.

Run the same command after an interruption to resume from saved search areas and detail records. The crawler saves place details before requesting photos. When the photo service refuses requests or reaches a quota limit, affected photos stay in `pending_photos` while detail collection continues. Use `python places_proxy/crawl.py --photos-only` to retry the queue. Use `--sample-only --limit 3` for a bounded run over already collected IDs.

Photo retries request only the Place ID and fresh photo references before fetching image files.

Once area collection is complete, **Wanderhood: Resume NYC Place Details** in VS Code continues from the existing IDs and queues photos. An individual HTTP 400 or 403 is deferred when a control lookup with the same key succeeds. The full run retries deferred places once after the main pass. If the control lookup is also refused, the run pauses with the previous details saved.

You can use a separate Google Places API (New) key in parallel. Enter it at the hidden prompt or set the server-side `GOOGLE_PLACES_API_KEY` environment variable. The two routes share the selected Place IDs and one SQLite writer. Each route can recover from a temporary refusal while the other continues. Use `--direct-limit` to set the maximum number of direct requests in the current run, including retries and checks. Google Cloud bills direct requests under its Places API pricing.

```powershell
python places_proxy/crawl.py --sample-only --details-only --direct-limit 10000
```

To fill a small batch of pending records from Nearby Search, run `python places_proxy/batch_nearby.py` with the proxy card configured. It writes only exact candidate ID matches that pass the rating, status and primary-type checks.

### Reproducible third-source join

The product catalog combines Google Places records with NYC Open Data borough boundaries. A separate [NYC Parks Properties collection and join](docs/parks-properties-join.md) fetches a third public source through its API and links official park property names and areas to matching catalog parks. It preserves the original place records and writes each accepted match with its source URL. The default merge is a review preview; applying it requires `--apply`.

```text
frontend/
  index.html                 Mobile explorer entry point
  styles.css, explore.css    UI styles and layout
  app.js                     Mobile screens, place cards, planning, and personal collections
  map.js, offline-map.js     Map camera, gestures, POI markers, XYZ tiles and street rendering
  catalog.js, preview.js     Source configuration and design fixtures
  account.js                 Local encrypted notebook adapter
  assets/                    Design imagery, fonts, icons, and offline geography
places_proxy/
  nyc_leisure_proxy.py       Live queries and CLI entry point
  catalog.py                 SQLite schema and sample commands
  crawl.py                   Resumable search and detail collection
  nyc_areas.py               Borough polygon splitting
tests/
  test_nyc_leisure.py        Offline proxy regression tests
.vscode/tasks.json           Windows smoke-test task
```

## Status and roadmap

The most recent verified baseline count was **7,141 places**. Future counts reflect provider updates. Open a saved trip and tap **Start** to follow its stops in order. **Open full walk in Google Maps** gives walking directions from the first saved stop through the last. Walks with more than five stops open in consecutive sections, with the stop numbers shown on each link. A single-stop trip opens the place in Google Maps. Return to Wanderhood and tap **Arrived · Next stop** or **Finish walk**. In the profile menu, **Change password** works in a signed-in browser. Signing out revokes that login’s password recovery access.

Run the offline tests from the repository root:

```powershell
python -m unittest discover -s tests -v
```
