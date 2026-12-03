"""Serve the Wanderhood mobile frontend and its same-origin JSON API."""
import json
import gzip
import mimetypes
import os
import re
import sqlite3
import threading
import time
from collections import deque
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

from api.catalog import Catalog
from api.common import ApiError, coord, identifier
from api.maps import Maps
from api.personal import Personal, SESSION_TTL, digest, stops_from
from places_proxy.environment import ROOT, load_env

PREFIX = "/api/v1"
FRONTEND = ROOT / "frontend"


def bounds(query):
    try:
        w, s, e, n = map(float, query["bbox"][0].split(","))
        coord((w,s))
        coord((e,n))
        if w >= e or s >= n:
            raise ValueError()
        return w,s,e,n
    except (KeyError, IndexError, ValueError):
        raise ApiError(400, "Expected bbox=west,south,east,north.") from None


class Application:
    def __init__(self, port):
        self.url = os.environ.get("PUBLIC_BASE_URL",f"http://127.0.0.1:{port}").rstrip("/")
        public = urlsplit(self.url)
        if public.scheme not in ("http","https") or not public.netloc or public.path or public.query or public.fragment:
            raise ValueError("PUBLIC_BASE_URL must be a full origin.")
        self.hosts = {public.netloc.lower(), f"127.0.0.1:{port}",f"localhost:{port}"}
        catalog_path = (ROOT/os.getenv("CATALOG_DB","data/nyc_leisure.sqlite")).resolve()
        self.source = os.environ.get("PLACE_SOURCE","auto")
        if self.source == "auto":
            self.source = "sqlite" if catalog_path.is_file() else "sample"
        self.drawing = os.getenv("MAP_DRAWING_ENABLED","true").strip().lower() in ("true","1","yes")
        if self.source not in ("sample","sqlite"):
            raise ValueError("PLACE_SOURCE must be auto, sample or sqlite.")
        sample = ROOT/"api/places.sample.json" if self.source=="sample" else None
        self.catalog = Catalog(catalog_path, sample)
        key = os.getenv("GOOGLE_MAPS_API_KEY","").strip()
        provider = os.getenv("MAP_PROVIDER","google_tiles")
        if provider not in ("google_tiles","proxy_static"):
            raise ValueError("MAP_PROVIDER must be google_tiles or proxy_static.")
        direct_key = key if provider=="google_tiles" else ""
        self.maps = Maps(direct_key,os.getenv("GOOGLE_ROUTES_API_KEY") or direct_key,
                         ROOT/os.getenv("MAP_LINES_FILE","data/map-lines.geojson"),
                         os.getenv("GMAPS_PROXY_KEY","") if provider=="proxy_static" else "")
        personal_path = (ROOT/os.getenv("PERSONAL_DB","data/personal.sqlite")).resolve()
        if personal_path==self.catalog.path or personal_path.is_relative_to(FRONTEND):
            raise ValueError("PERSONAL_DB must be separate from the catalog and outside frontend/.")
        self.personal = Personal(personal_path)
        self.attempts = {}
        self.lock = threading.Lock()

    def limit(self, address, action):
        now = time.monotonic()
        with self.lock:
            if len(self.attempts)>500:
                self.attempts={k:v for k,v in self.attempts.items() if v and now-v[-1]<60}
            queue = self.attempts.setdefault((address,action),deque())
            while queue and now-queue[0]>=60:
                queue.popleft()
            if len(queue)>= (4 if action=="reset" else 40):
                raise ApiError(429,"Please wait before trying again.")
            queue.append(now)

    def place(self, pid):
        rows = self.catalog.places(identifier(pid))
        if not rows:
            raise ApiError(404,"Place unavailable in the current catalog.")
        return rows[0]


class Handler(BaseHTTPRequestHandler):
    server_version = "Wanderhood"
    @property
    def app(self):
        return self.server.application

    def log_message(self, fmt, *args):
        # Intentionally omit query strings, credentials and response bodies.
        pass

    def send_bytes(self, status, mime, data, headers=None):
        self.send_response(status)
        self.send_header("Content-Type",mime)
        self.send_header("Content-Length",str(len(data)))
        if "Cache-Control" not in (headers or {}):
            self.send_header("Cache-Control","no-store")
        self.send_header("Referrer-Policy","same-origin")
        self.send_header("X-Content-Type-Options","nosniff")
        for key,value in (headers or {}).items():
            for item in value if isinstance(value, list) else [value]:
                self.send_header(key,item)
        self.end_headers()
        if self.command!="HEAD":
            self.wfile.write(data)

    def reply(self, data, status=200, headers=None):
        self.send_bytes(status,"application/json; charset=utf-8",
                        json.dumps(data,ensure_ascii=False,allow_nan=False).encode(),headers)

    def body(self):
        if self.headers.get_content_type()!="application/json":
            raise ApiError(415,"Send application/json.")
        try:
            length=int(self.headers.get("Content-Length","0"))
            if not 0<length<=65536:
                raise ApiError(413,"JSON body is missing or too large.")
            value=json.loads(self.rfile.read(length))
            if not isinstance(value,dict):
                raise ValueError()
            return value
        except (ValueError,RecursionError):
            raise ApiError(400,"Invalid JSON object.") from None

    def cookie(self, token):
        flags = "; Secure" if self.app.url.startswith("https://") else ""
        age = SESSION_TTL if token else 0
        return {"Set-Cookie":f"wanderhood_session={token}; Path=/; Max-Age={age}; HttpOnly; SameSite=Lax{flags}"}

    def session(self, name="wanderhood_session"):
        jar=SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie",""))
        except CookieError:
            return ""
        return jar[name].value if name in jar else ""

    def signed_out_cookies(self):
        headers = self.cookie("")
        secure = "; Secure" if self.app.url.startswith("https://") else ""
        headers["Set-Cookie"] = [headers["Set-Cookie"],
            f"wanderhood_recovery=; Path={PREFIX}/auth/reset; Max-Age=0; HttpOnly; SameSite=Strict{secure}"]
        return headers

    def static(self,path):
        if self.command not in ("GET","HEAD"):
            raise ApiError(405,"Method unavailable.")
        relative=unquote(path).lstrip("/") or "index.html"
        file=(FRONTEND/relative).resolve()
        if not file.is_relative_to(FRONTEND) or not file.is_file() or any(p.startswith(".") for p in file.relative_to(FRONTEND).parts):
            raise ApiError(404,"File unavailable.")
        data=file.read_bytes()
        if file==FRONTEND/"index.html":
            data=data.replace(b'<html lang="en">',b'<html lang="en" data-api="/api/v1">',1)
        self.send_bytes(200,mimetypes.guess_type(file.name)[0] or "application/octet-stream",data)

    def dispatch(self):
        if self.headers.get("Host","").lower() not in self.app.hosts:
            raise ApiError(403,"Unknown host.")
        url=urlsplit(self.path)
        if not url.path.startswith(PREFIX+"/"):
            return self.static(url.path)
        method=self.command
        if method not in ("GET","HEAD"):
            origin=self.headers.get("Origin")
            if origin and origin not in (self.app.url, "http://"+self.headers["Host"],"https://"+self.headers["Host"]):
                raise ApiError(403,"Cross-origin update declined.")
        parts=[unquote(p) for p in url.path[len(PREFIX)+1:].strip("/").split("/")]
        query=parse_qs(url.query)
        app=self.app
        if method=="GET":
            if parts==["openapi.json"]:
                return self.send_bytes(200,"application/json",(ROOT/"api/openapi.json").read_bytes())
            if parts==["config"]:
                return self.reply({"catalogUrl":PREFIX+"/places","markersUrl":PREFIX+"/map/markers","placeSource":app.source,
                    "tileUrl":PREFIX+"/map/tiles/{z}/{x}/{y}" if app.maps.key else None,
                    "mapImageUrl":PREFIX+"/map/image" if app.maps.proxy_key else None,
                    "attribution":"Google Maps" if app.maps.key or app.maps.proxy_key else "© OpenStreetMap",
                    "routesUrl":PREFIX+"/routes","linesUrl":PREFIX+"/map/lines","drawingEnabled":app.drawing,
                    "routing":"google" if app.maps.routes_key else "preview"})
            if parts==["map","image"]:
                try:
                    lon,lat=(float(query[k][0]) for k in ("lon","lat"))
                    z,w,h=(int(query[k][0]) for k in ("zoom","width","height"))
                except (KeyError,ValueError):
                    raise ApiError(400,"Expected lon, lat, zoom, width and height.") from None
                mime,data=app.maps.viewport_image(lon,lat,z,w,h)
                return self.send_bytes(200,mime,data)
            if parts==["map","lines"]:
                return self.reply(app.maps.lines())
            if parts==["map","attribution"]:
                zoom=query.get("zoom",[""])[0]
                if not re.fullmatch(r"[0-9]{1,2}",zoom):
                    raise ApiError(400,"Invalid zoom.")
                return self.reply(app.maps.attribution(int(zoom),bounds(query)))
            if parts[:2]==["map","tiles"] and len(parts)==5 and all(re.fullmatch(r"[0-9]{1,6}",p) for p in parts[2:]):
                mime,data=app.maps.tile(*map(int,parts[2:]))
                return self.send_bytes(200,mime,data)
            if parts==["map","markers"]:
                payload=json.dumps(app.catalog.markers(),ensure_ascii=False,separators=(",",":")).encode()
                headers={"Vary":"Accept-Encoding"}
                if "gzip" in self.headers.get("Accept-Encoding",""):
                    payload=gzip.compress(payload,compresslevel=2)
                    headers["Content-Encoding"]="gzip"
                return self.send_bytes(200,"application/json; charset=utf-8",payload,headers)
            if parts==["places"]:
                return self.reply(app.catalog.places(bbox=bounds(query) if "bbox" in query else None))
            if parts[0]=="places" and len(parts)==2:
                return self.reply(app.place(parts[1]))
            if len(parts)==4 and parts[0]=="places" and parts[2]=="photos":
                mime,data=app.catalog.photo(parts[1],parts[3],marker=query.get("size")==["marker"])
                return self.send_bytes(200,mime,data,{"Cache-Control":"public, max-age=300"})
        if parts[0] in ("auth","me"):
            return self.personal(parts,method)
        if parts==["routes"] and method=="POST":
            body=self.body()
            if body.get("mode","WALK")!="WALK":
                raise ApiError(400,"Only walking routes are supported.")
            ids=stops_from(body)
            app.limit(self.client_address[0],"route")
            route=app.maps.route([app.place(pid) for pid in ids])
            return self.reply({**route,"stops":ids})
        raise ApiError(404,"Unknown API endpoint or method.")

    def personal(self,parts,method):
        service=self.app.personal
        token=self.session()
        headers=None
        status=200
        with service.connect() as db:
            if parts in (["auth","signup"],["auth","login"]) and method=="POST":
                self.app.limit(self.client_address[0],"login")
                data,new_token,recovery=service.login(db,self.body(),parts[-1]=="signup")
                headers=self.cookie(new_token)
                secure = "; Secure" if self.app.url.startswith("https://") else ""
                headers["Set-Cookie"]=[headers["Set-Cookie"],
                    f"wanderhood_recovery={recovery}; Path={PREFIX}/auth/reset; HttpOnly; SameSite=Strict{secure}"]
                status=201 if parts[-1]=="signup" else 200
            elif parts==["auth","logout"] and method=="POST":
                db.execute("DELETE FROM sessions WHERE digest=?",(digest(token),))
                data,headers={"ok":True},self.signed_out_cookies()
            elif parts==["auth","reset"] and method=="POST":
                self.app.limit(self.client_address[0],"reset")
                service.reset_password(db,self.body(),self.session("wanderhood_recovery"),token)
                data,headers={"ok":True},self.signed_out_cookies()
            else:
                user=service.authenticate(db,token)
                owner=user["id"]
                if parts==["me"] and method=="GET":
                    data=service.profile(db,user)
                elif len(parts)==3 and parts[:2]==["me","trips"] and method=="GET":
                    row=db.execute("SELECT * FROM trips WHERE owner=? AND id=?",(owner,identifier(parts[2]))).fetchone()
                    if not row:
                        raise ApiError(404,"Trip unavailable.")
                    data=service.trip_record(row)
                elif len(parts)==2 and parts[0]=="me" and parts[1] in ("likes","trips","memories") and method=="GET":
                    data=service.notebook(db,owner)[parts[1]]
                else:
                    if parts[:2]==["me","likes"] and len(parts)==3 and method in ("PUT","DELETE"):
                        pid=identifier(parts[2])
                        if method=="PUT":
                            self.app.place(pid)
                            db.execute("INSERT OR IGNORE INTO likes VALUES(?,?)",(owner,pid))
                        else:
                            db.execute("DELETE FROM likes WHERE owner=? AND place=?",(owner,pid))
                    elif (parts==["me","trips"] and method=="POST") or (len(parts)==3 and parts[:2]==["me","trips"] and method=="PUT"):
                        body=self.body()
                        if body.get("drawing") is not None and not self.app.drawing:
                            raise ApiError(400,"Trip sketches are disabled.")
                        stops=stops_from(body)
                        for pid in stops:
                            self.app.place(pid)
                        if method=="PUT":
                            body["id"]=identifier(parts[2])
                        service.save_trip(db,owner,body,stops,replace=method=="PUT")
                    elif parts[:2]==["me","memories"] and len(parts)==3 and method=="PUT":
                        service.review(db,owner,identifier(parts[2]),self.body())
                    else:
                        raise ApiError(404,"Unknown private endpoint or method.")
                    data=service.notebook(db,owner)
        self.reply(data,status,headers)

    def handle_request(self):
        try:
            self.dispatch()
        except ApiError as exc:
            self.reply({"error":{"status":exc.status,"message":str(exc)}},exc.status)
        except (BrokenPipeError,ConnectionResetError):
            pass
        except (sqlite3.Error,OSError,KeyError,ValueError,TypeError):
            self.reply({"error":{"status":500,"message":"The requested data is temporarily unavailable."}},500)

    do_GET = do_HEAD = do_POST = do_PUT = do_DELETE = handle_request


if __name__=="__main__":
    load_env()
    host,port=os.getenv("APP_HOST","127.0.0.1"),int(os.getenv("APP_PORT","8000"))
    application=Application(port)
    with ThreadingHTTPServer((host,port),Handler) as server:
        server.application=application
        print("Wanderhood:",application.url,flush=True)
        server.serve_forever()
