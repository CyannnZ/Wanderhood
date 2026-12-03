# Photo-backed NYC Parks additions

Two NYC Parks properties missing from the live place catalog were reviewed for this publication. Both have a verified, location-specific Wikimedia Commons photo. Other unmatched properties remain unpublished until a suitable photo and identity check are available. The import uses the existing D1 `places` and `photos` columns; it adds no fields and leaves existing places unchanged.

| NYC Parks ID | New place | Location and source | Cover and license |
| --- | --- | --- | --- |
| B130 | Greenwood Playground | [NYC Parks](https://nycgovparks.org/parks/greenwood-playground); [Properties API](https://data.cityofnewyork.us/resource/enfh-gkve.json?gispropnum=B130) | [Photo by Tdorante10](https://commons.wikimedia.org/wiki/File%3AFt_Hamilton_Pkwy_Prospect_Expy_td_%282018-04-18%29_08_-_Greenwood_Playground.jpg), CC BY-SA 4.0 |
| Q336 | Judge Moses Weinstein Playground | [NYC Parks Properties API](https://data.cityofnewyork.us/resource/enfh-gkve.json?gispropnum=Q336); [Parks maintenance report](https://static.nycgovparks.org/images/pagefiles/204/Admin-Code-18-144-FY24Report-vf__67d83e05078a0.pdf) | [Photo by Tdorante10](https://commons.wikimedia.org/wiki/File%3AVleigh_Place_Playground_td_%282019-05-05%29_25.jpg), CC BY-SA 4.0 |

The source photos show the named playgrounds. The Q336 photo description uses the former name, Vleigh Place Playground, and explicitly identifies the current park name. We checked exact names, the former name, and nearby coordinates against the existing 6,361 live places before import. The map positions are points inside the official Parks polygons. They indicate the property, not a verified entrance. Ratings remain empty because NYC Parks and Commons do not provide a comparable Google Places rating.

## Reproduce and publish

From the repository root, first regenerate the ignored NYC Parks API snapshot using `python places_proxy/parks_properties.py fetch`. Keep the existing local catalog at `data/nyc_leisure.sqlite` or pass its location. With `shapely` and `Pillow` installed, run:

```powershell
python cloudflare/scripts/prepare-curated-parks.py
```

This reads the official polygon for each property, checks that neither park name nor reviewed alias exists in the local ready catalog, checks the Commons photo author and license through its API, downloads a roughly 1,200-pixel JPEG, and makes a small map marker image. It writes ignored files under `cloudflare/.wrangler/park-staging/`: four JPEGs and `parks.sql`. The reviewed output from the 2026-12-03 snapshot is committed as [`sql/parks-photo-backed-2026-12-03.sql`](sql/parks-photo-backed-2026-12-03.sql). Review photos and SQL before publishing.

From `cloudflare`, upload the four files using the existing Wrangler login:

```powershell
npx wrangler r2 object put wanderhood-photos/parks/B130/cover.jpg --remote --file .wrangler/park-staging/B130-cover.jpg --content-type image/jpeg
npx wrangler r2 object put wanderhood-photos/parks/B130/marker.jpg --remote --file .wrangler/park-staging/B130-marker.jpg --content-type image/jpeg
npx wrangler r2 object put wanderhood-photos/parks/Q336/cover.jpg --remote --file .wrangler/park-staging/Q336-cover.jpg --content-type image/jpeg
npx wrangler r2 object put wanderhood-photos/parks/Q336/marker.jpg --remote --file .wrangler/park-staging/Q336-marker.jpg --content-type image/jpeg
npx wrangler d1 execute wanderhood --remote --file .wrangler/park-staging/parks.sql
```

Photo rows are inserted before approved place rows, so a partial SQL execution cannot publish a place without its cover. The site shows the photographer, original source link, CC BY-SA 4.0 license link, and the fact that images were resized. Do not re-run the SQL against an already populated D1 database; its inserts deliberately fail on duplicate IDs.

The broader product uses Google Places API data, NYC Open Data borough boundaries, and the NYC Parks Properties Socrata API. These are three independent data sources joined in the data pipeline. This publication also uses Wikimedia Commons photo metadata and image files through an API, so there are four documented sources in the product. The third-source join for existing parks remains in the local catalog and is documented in [`parks-properties-join.md`](parks-properties-join.md); its 790 supporting-source records have not been copied to D1.

## Verified publication · 2026-12-03

The live Worker serves [Greenwood Playground](https://wanderhood.chenyan-zhao03.workers.dev/api/v1/places/parks-B130) and [Judge Moses Weinstein Playground](https://wanderhood.chenyan-zhao03.workers.dev/api/v1/places/parks-Q336). Each place returned HTTP 200, one photo with the author, source URL and license, and a null rating. Both cover and marker image endpoints returned HTTP 200 and JPEG content. The map marker endpoint returned one marker for each ID. D1 confirmed one photo row for each new place.
