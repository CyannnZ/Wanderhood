"""Export the local reviewed catalog into D1 SQL and upload photo objects to R2.

This script does not modify either local SQLite database. R2 credentials are read from
the process environment; SQL files containing account hashes stay under ignored export/.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from io import BytesIO
import os
from pathlib import Path
import re
import sqlite3
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from api.boroughs import borough, OUTSIDE_NYC  # noqa: E402


def sql(value):
    if value is None:
        return "NULL"
    if isinstance(value, (int, float)):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def insert(table, fields, values):
    return f"INSERT OR REPLACE INTO {table}({','.join(fields)}) VALUES({','.join(map(sql, values))});\n"


class Statements:
    def __init__(self, directory, prefix, max_bytes=1_000_000):
        self.directory, self.prefix, self.max_bytes = directory, prefix, max_bytes
        self.index, self.size, self.file = 0, 0, None
        directory.mkdir(parents=True, exist_ok=True)

    def write(self, statement):
        size = len(statement.encode("utf-8"))
        if self.file is None or self.size + size > self.max_bytes:
            if self.file:
                self.file.close()
            self.index += 1
            self.file = (self.directory / f"{self.prefix}-{self.index:03d}.sql").open("w", encoding="utf-8")
            self.size = 0
        self.file.write(statement)
        self.size += size

    def close(self):
        if self.file:
            self.file.close()


def upload_image(client, bucket, pid, slot, mime, raw, thumbnail):
    from PIL import Image, ImageOps
    key = f"places/{pid}/{slot}"
    client.put_object(Bucket=bucket, Key=key, Body=raw, ContentType=mime)
    marker_key = None
    if slot == 1:
        marker_key = f"places/{pid}/marker.jpg"
        with Image.open(BytesIO(raw)) as image:
            image.draft("RGB", (256, 256))
            marker = ImageOps.fit(ImageOps.exif_transpose(image).convert("RGB"), (128, 128))
            output = BytesIO()
            marker.save(output, format="JPEG", quality=80)
            marker_bytes = output.getvalue()
            if len(marker_bytes) > 131_072:
                raise RuntimeError(f"Marker exceeds 128 KB limit: {pid}")
            client.put_object(Bucket=bucket, Key=marker_key, Body=marker_bytes, ContentType="image/jpeg")
    return key, marker_key


def catalog(args, output, export_places=True, upload_photos=True):
    client = None
    status_path = output / "upload-status.log"
    if upload_photos:
        output.mkdir(parents=True, exist_ok=True)
        status_path.write_text("Starting R2 upload.\n", encoding="utf-8")

    def report(message):
        print(message, flush=True)
        if upload_photos:
            with status_path.open("a", encoding="utf-8") as status_file:
                status_file.write(message + "\n")

    if upload_photos:
        import boto3
        from botocore.config import Config
        account = os.environ.get("CLOUDFLARE_ACCOUNT_ID")
        access = os.environ.get("R2_ACCESS_KEY_ID")
        secret = os.environ.get("R2_SECRET_ACCESS_KEY")
        if not all((account, access, secret)):
            raise SystemExit("Set CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY in the process environment.")
        if len(access) != 32:
            report(f"R2 Access Key ID must have 32 characters; received {len(access)}. "
                   "Use the Access Key ID field, not the API token.")
            raise SystemExit(1)
        client = boto3.client("s3", endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
                              aws_access_key_id=access, aws_secret_access_key=secret,
                              region_name="auto",
                              config=Config(request_checksum_calculation="when_required",
                                            response_checksum_validation="when_required"))
        def strip_expect(request, **_):
            request.headers.pop("Expect", None)

        def show_r2_error(http_response, **_):
            if http_response.status_code < 400:
                return
            headers = {key.lower(): value for key, value in http_response.headers.items()}
            body = re.sub(r"<[^>]*>", " ", http_response.content[:1000].decode("utf-8", "replace"))
            body = " ".join(body.split())[:240]
            for credential in (access, secret):
                body = body.replace(credential, "[redacted]")
            report(f"R2 HTTP {http_response.status_code}; server={headers.get('server', '?')}; "
                   f"content-type={headers.get('content-type', '?')}; "
                   f"cf-ray={headers.get('cf-ray', '?')}; response={body!r}")

        client.meta.events.register("before-send.s3.PutObject", strip_expect)
        client.meta.events.register("after-call.s3", show_r2_error)
    db = sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    place_sql = Statements(output,"catalog")
    photo_sql = Statements(output,"photos")
    try:
        if upload_photos:
            original_bytes, covers = db.execute("""SELECT COALESCE(SUM(length(f.image)),0),
                COALESCE(SUM(CASE WHEN f.slot=1 THEN 1 ELSE 0 END),0)
                FROM photos f JOIN ready_places r USING(place_id)
                WHERE f.mime_type IN ('image/jpeg','image/png','image/webp','image/gif')""").fetchone()
            upper_bound = original_bytes + covers * 131_072
            report(f"R2 storage preflight: {original_bytes:,} source bytes; at most {upper_bound:,} bytes including markers.")
            if upper_bound > args.max_r2_bytes:
                raise SystemExit(f"Upload stopped: estimated upper bound exceeds {args.max_r2_bytes:,} byte cap.")
        if export_places:
            for row in db.execute("SELECT * FROM ready_places WHERE name IS NOT NULL ORDER BY place_id"):
                pid = row["place_id"]
                approved = int(pid != OUTSIDE_NYC)
                located = row["longitude"] is not None and row["latitude"] is not None
                region = borough(pid,row["longitude"],row["latitude"]) if located else None
                description = None if row["description_source"] == "catalog_fields" else row["description"]
                place_sql.write(insert("places",["id","name","address","borough","category","longitude","latitude","rating","description","tagline","approved"],
                    [pid,row["name"],row["short_address"],region,row["category"] or row["primary_type"],
                     row["longitude"],row["latitude"],row["rating"],description,row["tagline"],approved]))
            print(f"Exported {place_sql.index} place SQL batches.",flush=True)
        if not upload_photos:
            return
        pending = {}
        total = 0
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            cursor = db.execute("SELECT f.place_id,f.slot,f.source_url,f.author,f.license,f.mime_type,f.image FROM photos f JOIN ready_places r USING(place_id) ORDER BY f.place_id,f.slot")
            first = cursor.fetchone()
            if first is not None:
                client.list_objects_v2(Bucket=args.bucket, MaxKeys=1)
                report("R2 token and bucket access verified.")
                if first["mime_type"] not in ("image/jpeg", "image/png", "image/webp", "image/gif"):
                    raise RuntimeError("First photo has an unsupported image type.")
                key, marker_key = upload_image(client, args.bucket, first["place_id"], first["slot"],
                                               first["mime_type"], first["image"], first["slot"] == 1)
                photo_sql.write(insert("photos",["place_id","slot","object_key","mime_type","author","source_url","license","marker_key"],
                                       [first["place_id"], first["slot"], key, first["mime_type"],
                                        first["author"], first["source_url"], first["license"], marker_key]))
                total = 1
                report("First R2 photo uploaded; continuing with the full set.")
            for row in cursor:
                pid,slot,mime = row["place_id"],row["slot"],row["mime_type"]
                raw = row["image"]
                if mime not in ("image/jpeg","image/png","image/webp","image/gif"):
                    continue
                future = pool.submit(upload_image,client,args.bucket,pid,slot,mime,raw,slot==1)
                pending[future] = (pid,slot,mime,row["author"],row["source_url"],row["license"])
                if len(pending) >= args.workers * 2:
                    done = next(as_completed(pending))
                    details = pending.pop(done)
                    key,marker_key = done.result()
                    photo_sql.write(insert("photos",["place_id","slot","object_key","mime_type","author","source_url","license","marker_key"],
                                           [details[0],details[1],key,details[2],details[3],details[4],details[5],marker_key]))
                    total += 1
                    if total % 500 == 0:
                        report(f"Uploaded {total} photos.")
            for future in as_completed(pending):
                details = pending[future]
                key,marker_key = future.result()
                photo_sql.write(insert("photos",["place_id","slot","object_key","mime_type","author","source_url","license","marker_key"],
                                       [details[0],details[1],key,details[2],details[3],details[4],details[5],marker_key]))
                total += 1
        report(f"Uploaded {total} photos; exported {photo_sql.index} photo SQL batches.")
    except Exception as error:
        report(f"Upload failed: {type(error).__name__}: {error}")
        raise
    finally:
        place_sql.close()
        photo_sql.close()
        db.close()


def personal(args, output):
    db = sqlite3.connect(args.personal.resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    out = Statements(output,"personal")
    try:
        for row in db.execute("SELECT id,email,name,salt,password_hash FROM users"):
            out.write(insert("users",["id","email","name","salt","password_hash","hash_type"],
                             [row["id"],row["email"],row["name"],row["salt"].hex(),row["password_hash"].hex(),"scrypt"]))
        for table,fields in [("likes",["owner","place"]),("trips",["owner","id","name","stops","drawing"]),
                             ("memories",["owner","place","date","rating","text"])]:
            for row in db.execute(f"SELECT {','.join(fields)} FROM {table}"):
                out.write(insert(table,fields,[row[f] for f in fields]))
        print(f"Exported {out.index} private SQL batches. Do not publish export/.",flush=True)
    finally:
        out.close()
        db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database",type=Path,default=ROOT/"data/nyc_leisure.sqlite")
    parser.add_argument("--personal",type=Path,default=ROOT/"data/personal.sqlite")
    parser.add_argument("--output",type=Path,default=Path(__file__).resolve().parent/"export")
    parser.add_argument("--bucket",default="wanderhood-photos")
    parser.add_argument("--workers",type=int,default=6)
    parser.add_argument("--max-r2-bytes",type=int,default=9_500_000_000,
                        help="Stop before upload unless originals plus bounded thumbnails fit this byte budget")
    parser.add_argument("--only",choices=("places","photos","catalog","personal"),default=None)
    args = parser.parse_args()
    if args.workers < 1 or args.workers > 16:
        parser.error("--workers must be between 1 and 16")
    if args.only != "personal":
        catalog(args,args.output,export_places=args.only != "photos",upload_photos=args.only != "places")
    if args.only in (None,"personal"):
        personal(args,args.output)


if __name__ == "__main__":
    main()
