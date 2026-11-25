# Wanderhood

A New York City place explorer for discovering neighborhoods and planning short itineraries. The `dev-2` branch pairs the redesigned browser interface with a Python command-line client for live Google Places queries through a vendor proxy.

## Highlights

- The browser opens with an empty catalog. Search, borough filters, the map viewport, favorites, and the itinerary panel are available from the same interface.
- The CLI counts operational places across the five boroughs with a minimum rating of 3.5. Its baseline uses 29 primary types, with an optional comparison across 47 types.
- A single-place lookup returns available details and up to three photo links with author attribution. The CLI prompts for the proxy key with hidden input.

## Architecture

| Component | Input | Output |
| --- | --- | --- |
| Browser explorer | Place rows, profiles, and regions from `frontend/catalog.js` | Map, search results, favorites, and itinerary |
| Places CLI | NYC region or sample area, type filters, proxy key | Aggregate counts and live API checks printed to the terminal |

The browser reads its catalog at page load and keeps favorites and itinerary settings in browser storage. The CLI sends HTTPS requests to the proxy. Connecting a new catalog source to the interface is a future integration step.

## Quickstart

### 1. Set up

Use Python 3.11 or later. The client and tests use the standard library. From PowerShell:

```powershell
git clone --branch dev-2 --single-branch https://github.com/CyannnZ/Wanderhood.git
cd Wanderhood
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

### 2. Open the explorer

```powershell
python -m http.server 8000 --bind 127.0.0.1 --directory frontend
```

Open [the local explorer](http://127.0.0.1:8000/). On first launch, the catalog shows zero places and the map uses a NYC viewport. The interface is in Chinese.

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

```text
frontend/
  index.html                 Explorer and itinerary panels
  styles.css, explore.css    UI styles and layout
  app.js                     Search, filters, favorites, and itinerary state
  map.js                     Canvas and SVG map rendering
  catalog.js                 Empty catalog and initial NYC viewport
places_proxy/
  nyc_leisure_proxy.py       Live queries and CLI entry point
tests/
  test_nyc_leisure.py        Offline proxy regression tests
.vscode/tasks.json           Windows smoke-test task
```

## Status and roadmap

The most recent verified baseline count was **7,141 places**. Future counts reflect provider updates. The next integration step is to supply a new catalog and connect place details to the interface. The itinerary currently uses illustrative travel times.

Run the offline tests from the repository root:

```powershell
python -m unittest discover -s tests -v
```
