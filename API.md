# Wanderhood mobile API

The Python server serves both the mobile explorer and its JSON API. The map can load independently of the place feed. Four bundled sample places are available for development. The full catalog uses geographic coordinates to position places and stable place IDs to identify itinerary stops.

## Configuration and startup

1. In the repository root, copy `env.sample` to `.env` with `Copy-Item env.sample .env` on a new checkout. Edit an existing file in place to preserve its settings.
2. For Google-hosted maps and walking routes, enable the Map Tiles API and Routes API in a billing-enabled Google Cloud project. Configure a server key for the APIs you use in `GOOGLE_MAPS_API_KEY`. Set `GOOGLE_ROUTES_API_KEY` if Routes uses a separate key. The explorer displays Google walking routes with a Google basemap. [Map Tiles sessions](https://developers.google.com/maps/documentation/tile/session_tokens) · [Compute Routes](https://developers.google.com/maps/documentation/routes/compute_route_directions)
3. The default `PLACE_SOURCE=auto` reads the SQLite catalog when the file exists and the four sample places otherwise. You can select either source explicitly. With the map and route keys blank, the app uses bundled NYC streets and dashed connections between stops.
4. Run `python -m pip install -r requirements-server.txt` and then `python serve.py`. Open the address printed by the server. Restart after editing the environment. Only `frontend/` is served as static content. The browser uses same-origin endpoints for maps, places and the private notebook. The Python server handles provider requests. [Default local explorer](http://127.0.0.1:8000/) · [Local explorer on port 4821](http://127.0.0.1:4821/)

| Setting | Purpose |
| --- | --- |
| `MAP_PROVIDER` | `proxy_static` uses the vendor's Static Maps service. The overview and reset use local borough boundaries and streets. Zooming in shows a grayscale map with street labels. The app requests the final viewport after 300 ms of inactivity and reuses up to six recent images until the page reloads. `google_tiles` uses the official Google Map Tiles API. |
| `GOOGLE_MAPS_API_KEY` | Server key for official Google tiles. |
| `GOOGLE_ROUTES_API_KEY` | Optional separate Routes key in tile mode. Required for online walking routes in proxy mode. |
| `GMAPS_PROXY_KEY` | Vendor credential for proxy map images and Places collection. |
| `PLACE_SOURCE` | `auto`, `sample` for the bundled JSON, or `sqlite` for the full catalog. |
| `CATALOG_DB` | Read-only API catalog, default `data/nyc_leisure.sqlite`. When collecting to a custom path, also pass it to the crawler with `--database`. |
| `PERSONAL_DB` | Private notebook database, default `data/personal.sqlite`. Created on first start. Each account has its own reviews. |
| `MAP_DRAWING_ENABLED` | `true` enables drawing in Planning. Existing drawings remain visible when set to `false`. |
| `MAP_LINES_FILE` | Public GeoJSON file. Relative paths resolve from the project root. Reload the page to read updates. |
| `APP_HOST`, `APP_PORT`, `PUBLIC_BASE_URL` | Defaults to loopback on port 8000. For a phone on the same LAN, set these to `0.0.0.0`, `8000` and `http://<computer-LAN-IP>:8000`, then open the last address on the phone. |

Process environment variables take precedence over the Git-ignored `.env` file. Server accounts and standalone browser accounts use separate stores. Create a server account the first time you use the integrated app.

## Map lines

| Line | Interaction | Display and storage |
| --- | --- | --- |
| Itinerary | Select places in Like and tap **Plan**. Reordering stops requests a new walking route. | Planning and Home Go calculate routes for their ordered stops. Solid lines show provider routes. Dashed lines connect stop coordinates. Distance and duration appear when the provider returns them. |
| Private sketch | Tap **Draw line** in Planning and tap the map to add vertices. Drag to pan, pinch to zoom, tap **Undo** to remove the last vertex, then **Done**. A line has 2 to 512 vertices. Undo all vertices and tap **Done** to clear it. | **Add to trip** saves the sketch with the itinerary. Home Go displays it in coral when you reopen the trip. |
| Public reference | Edit `data/map-lines.geojson` or point `MAP_LINES_FILE` to another file. | The map reads a FeatureCollection of LineString or MultiLineString geometries stored independently of private notebooks. |

Coordinates use WGS84 in **[longitude, latitude]** order. This public line connects two example places.

```json
{
  "type": "FeatureCollection",
  "features": [{
    "type": "Feature",
    "properties": {"name": "Village preview"},
    "geometry": {
      "type": "LineString",
      "coordinates": [[-73.9973, 40.7323], [-73.9988, 40.7217]]
    }
  }]
}
```

## Account security

New passwords must contain 15–256 Unicode characters and include a non-space character. Existing accounts can still sign in with a shorter password. Use **Change password** to update it.

Each recovery cookie is tied to one active login. Signing out invalidates both credentials for that login. A password change revokes every session and recovery cookie for the account. The server checks the original login even for cookies issued before this update.

## JSON endpoints

Paths below are relative to `/api/v1`. The server exposes the contract at `GET /api/v1/openapi.json`. Map images, tiles and place photos return image bytes. Other endpoints return JSON, with errors shaped as `{"error":{"status":400,"message":"..."}}`. [OpenAPI contract](api/openapi.json)

| Feature | Method and path | Behavior |
| --- | --- | --- |
| Configuration | GET `/config` | Active catalog and map modes, drawing settings and same-origin URLs. |
| Basemap | GET `/map/tiles/{z}/{x}/{y}`, GET `/map/attribution?zoom=…&bbox=…`, GET `/map/image` | The backend manages tile sessions and viewport attribution, or requests a static viewport image in proxy mode. |
| Public lines | GET `/map/lines` | GeoJSON FeatureCollection. |
| Markers | GET `/map/markers` | Gzip-capable summaries of mapped places. Markers use 128 × 128 thumbnails at different zoom levels. Opening a card loads details and original images. |
| Places | GET `/places`, GET `/places/{id}` | Filter the list with `bbox=west,south,east,north`. The detail response includes the gallery and photo credits. |
| Place images | GET `/places/{id}/photos/{slot}` | Full catalog image bytes for slots 1 through 3. Append `?size=marker` for a thumbnail. Sample places use static assets. |
| Route | POST `/routes` | Accepts an ordered array of stop IDs and optional `mode` of `WALK`. Returns geometry, meters and seconds as available. Route kinds are `single`, `preview` and `walking`. |
| Account | POST `/auth/signup`, `/auth/login`, `/auth/logout`, GET `/me` | Sign-up and login issue an HttpOnly session cookie. Reloading the page restores the session. Sign-out revokes that login and its recovery access. |
| Password change | POST `/auth/reset` | Send `email` and the new `password` with an active session or its recovery cookie. Success invalidates all existing sessions and recovery tokens for the account. |
| Likes | GET `/me/likes`, PUT or DELETE `/me/likes/{id}` | Place IDs saved by the current account. |
| Trips | GET or POST `/me/trips`, GET or PUT `/me/trips/{id}` | Saves ordered stops and an optional sketch. PUT updates an existing trip owned by the signed-in user. Saving a reviewed or manually ordered walk sets `orderConfirmed` so reopening Plan preserves its order. Retrying the same creation request reuses its trip ID. |
| Private memories | GET `/me/memories`, PUT `/me/memories/{id}` | Saving a trip creates entries for its places. A review can include a rating from 1 to 5 and text. |

A two-stop route request:

```json
{"mode":"WALK","stops":["coffee","chapter"]}
```

The corresponding response with route keys blank:

```json
{
  "kind":"preview",
  "geometry":{"type":"LineString","coordinates":[[-73.9973,40.7323],[-73.9988,40.7217]]},
  "distanceMeters":null, "durationSeconds":null, "stops":["coffee","chapter"]
}
```

## Partially collected catalogs

The SQLite map feed lists approved places from `ready_places` that have valid coordinates, excluding known out-of-city places. Public boroughs use borough polygons and reviewed waterfront entrances. The crawler retains the original search area as provenance. Missing optional photos, ratings and descriptions can be empty. An approved place with no coordinates remains available by ID. Explicit SQLite mode serves an empty list if the database is missing or contains no mappable places.

New detail requests save coordinates. To backfill older records, configure `GMAPS_PROXY_KEY` and run the command below. It requests provider data, commits each record individually and can resume after interruption.

```powershell
python places_proxy/crawl.py --coordinates-only --limit 100
```

## Possible extensions

- Load map markers by viewport as the catalog grows.
- Filter by category, neighborhood or operating status using existing place IDs and viewport queries.
- Offer an optional shorter walking order alongside manual sorting.
- Add in-app location and navigation updates to the existing stop-by-stop walk.
