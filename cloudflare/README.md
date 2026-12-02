# Wanderhood on Cloudflare

This is a separate deployment of the same browser interface. The original `python serve.py`
and local SQLite files remain usable. Cloudflare uses a Worker for `/api/v1`, D1 for places
and private notebooks, R2 for photos, and Worker static assets for the frontend.

## Current resources

- Worker: `wanderhood`, live at <https://wanderhood.chenyan-zhao03.workers.dev>
- D1 stores the public catalog and private notebooks.
- R2 Standard bucket: `wanderhood-photos`, with all 17,663 original photos and
  6,361 cover thumbnails uploaded
- No purchased domain is required; the public `workers.dev` URL is ready to share.

The shareable QR code is available as
[PNG](https://wanderhood.chenyan-zhao03.workers.dev/assets/wanderhood-qr.png) or
[SVG](https://wanderhood.chenyan-zhao03.workers.dev/assets/wanderhood-qr.svg).

The account already has the D1 schema from `migrations/`. Wrangler uses
the database binding in `wrangler.jsonc`.

## Photo upload

To repeat the import, create an R2 API token in the Cloudflare dashboard with
**Object Read & Write** permission scoped to `wanderhood-photos`. In the ignored
file `.r2-credentials`, put the two S3 credential values on separate lines:

```text
ACCESS_KEY_ID=the-access-key-id
SECRET_ACCESS_KEY=the-secret-access-key
```

Run from the project directory:

```powershell
.\cloudflare\upload-photos-from-file.ps1
```

The script checks credential lengths, deletes the temporary file before the network upload,
and clears its process environment variables when finished. It uploads 17,663 original
photos and 6,361 small cover thumbnails. The source is read only. The upload stops before
starting unless originals plus a 128 KB bound per
thumbnail fit under 9.5 billion bytes. For the current source the upper bound is
8,499,970,729 bytes, leaving over 1.5 GB below R2's 10 GB monthly free storage allowance.
The script writes ignored `export/photos-*.sql` files containing R2 photo metadata and
`export/upload-status.log` with progress and errors, never credentials.
If interrupted, rerun it; object keys are stable and overwritten rather than duplicated.

After upload, import the photo metadata from the `cloudflare` directory:

```powershell
.\import-photos.ps1
```

The import script requires a completed 17,663-photo upload and verifies the remote D1 count.

## Accounts and deployment

Local and hosted accounts are separate. Keep private exports outside version control.

For a local Cloudflare simulation, use `npm run dev` in this directory. To publish code
updates manually, run `npm run deploy`. Both commands rebuild `public/` from `../frontend/`.
The generated folder is ignored by Git; `static-extra/` contains the QR code and API
schema that are added to each build. The build adds `data-api="/api/v1"` to the copied
HTML entry point. The map proxy and route keys from the original local `.env`
are stored as Worker secrets (`GMAPS_PROXY_KEY` and `GOOGLE_ROUTES_API_KEY`). The keys are
not in the public assets or `wrangler.jsonc`. To reapply them after explicit authorization:

```powershell
.\set-map-secrets.ps1
```

The Worker limits upstream map images to 1,200 per day and 300 per address per hour,
and Google walking routes to 200 per day and 50 per address per hour. These limits cover
requests through this Worker; the same keys used elsewhere are outside its counters.
If keys are absent, the frontend uses its bundled streets and route previews. Never put
secrets in `wrangler.jsonc`, Git, or the browser frontend.

## Publish from GitHub main

The Git remote is `CyannnZ/Wanderhood`. To enable automatic production deployments,
connect the existing `wanderhood` Worker to this repository in Cloudflare **Workers &
Pages → wanderhood → Settings → Builds → Connect**. Configure:

- Production branch: `main`
- Root directory: `cloudflare`
- Build command: `npm ci`
- Deploy command: `npm run deploy`
- Preview builds: disabled unless separate preview resources are set up

The deploy script regenerates `public/` from the same `frontend/` used by the local
Python app. A commit on `main` updates the live Worker only after it is pushed to
GitHub and the Cloudflare build succeeds; local uncommitted changes do not publish.
The D1 database and R2 photos are persistent bindings and are not reimported on each
code deployment. Do not commit `.env`, `.dev.vars`, exports, or credentials.
