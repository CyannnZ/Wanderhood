# Wanderhood on Cloudflare

This is a separate deployment of the same browser interface. The original `python serve.py`
and local SQLite files remain usable. Cloudflare uses a Worker for `/api/v1`, D1 for places
and private notebooks, R2 for photos, and Worker static assets for the frontend.

## Runtime configuration

The Worker uses the `DB` binding for D1 and `PHOTOS` for R2. Configure the bindings in
[`wrangler.jsonc`](wrangler.jsonc) for your own deployment. Apply the [D1 migrations](migrations/)
in order before serving requests. Keep account exports, local credentials, and database
snapshots out of Git and static assets.

## Photo upload

To repeat the import, create an R2 API token in the Cloudflare dashboard with
**Object Read & Write** permission scoped to your photo bucket. In the ignored
file `.r2-credentials`, put the two S3 credential values on separate lines:

```text
ACCESS_KEY_ID=the-access-key-id
SECRET_ACCESS_KEY=the-secret-access-key
```

Run from the project directory:

```powershell
.\cloudflare\upload-photos-from-file.ps1
```

The upload helper removes the temporary credential file before uploading and clears
its process environment when finished. The script writes photo metadata and a progress
log under the ignored `export/` directory. Check the target bucket, source counts, and
storage limits in the upload and import scripts before using a different catalog.

After upload, import the photo metadata from the `cloudflare` directory:

```powershell
.\import-photos.ps1
```

The import script checks the expected upload count and verifies the remote D1 count.

## Accounts and deployment

Local and hosted accounts are separate. Keep private exports outside version control.

For a local Cloudflare simulation, use `npm run dev` in this directory. To publish code
updates manually, run `npm run deploy`. Both commands rebuild `public/` from `../frontend/`.
The generated folder is ignored by Git; `static-extra/` contains the QR code and API
schema that are added to each build. The build adds `data-api="/api/v1"` to the copied
HTML entry point. Store map and route credentials as Worker
secrets (`GMAPS_PROXY_KEY` and `GOOGLE_ROUTES_API_KEY`). The optional
[`set-map-secrets.ps1`](set-map-secrets.ps1) helper reads them from the ignored local
`.env` file. Without keys the interface uses bundled streets and route previews.

## Deployment from GitHub

The [deployment workflow](../.github/workflows/deploy-cloudflare.yml) runs on pushes
to `main` that touch the frontend, Worker, or workflow. You can also run it manually.
Configure `CLOUDFLARE_ACCOUNT_ID` and a narrowly scoped `CLOUDFLARE_API_TOKEN` in
GitHub Actions secrets. A code deployment rebuilds the frontend and Worker while
preserving D1 data and R2 objects.

The account API checks recovery credentials against an active session and revokes
both on sign-out. The [Worker tests](../tests/worker-auth.mjs) run locally with an
in-memory database and synthetic accounts.
