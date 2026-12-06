import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from datetime import date

from .common import ApiError, coord, identifier, string


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    salt BLOB NOT NULL, password_hash BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
    digest TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS resets (
    digest TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS likes (
    owner INTEGER NOT NULL REFERENCES users, place TEXT NOT NULL, PRIMARY KEY(owner, place));
CREATE TABLE IF NOT EXISTS trips (
    owner INTEGER NOT NULL REFERENCES users, id TEXT NOT NULL, name TEXT NOT NULL,
    stops TEXT NOT NULL, drawing TEXT, PRIMARY KEY(owner,id));
CREATE TABLE IF NOT EXISTS memories (
    owner INTEGER NOT NULL REFERENCES users, place TEXT NOT NULL, date TEXT NOT NULL,
    rating INTEGER, text TEXT, PRIMARY KEY(owner,place));
"""
SESSION_TTL = 7 * 86400


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def password_hash(password, salt, *, creating=False):
    if creating and (not isinstance(password, str) or not 15 <= len(password) <= 256 or not password.strip()):
        raise ApiError(400, "Use 15–256 characters, including at least one non-space character.")
    if not isinstance(password, str) or not 1 <= len(password) <= 256:
        raise ApiError(400, "Enter a password of up to 256 characters.")
    return hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=1, maxmem=64*1024*1024)


def email_address(body):
    email = string(body.get("email"), "email", 254).lower()
    if not re.fullmatch(r"[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+", email):
        raise ApiError(400, "Enter a valid email address.")
    return email


def stops_from(body):
    stops = body.get("stops")
    if not isinstance(stops,list) or not 1 <= len(stops) <= 27:
        raise ApiError(400,"Choose between 1 and 27 stops.")
    stops = [identifier(pid) for pid in stops]
    if len(set(stops)) != len(stops):
        raise ApiError(400, "Each stop must appear once.")
    return stops


class Personal:
    def __init__(self, path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript(SCHEMA)
            db.execute("BEGIN IMMEDIATE")
            if "session_digest" not in {r["name"] for r in db.execute("PRAGMA table_info(resets)")}:
                db.execute("ALTER TABLE resets ADD COLUMN session_digest TEXT REFERENCES sessions(digest) ON DELETE CASCADE")
                # Earlier recovery tokens cannot be associated with a particular login.
                db.execute("DELETE FROM resets WHERE session_digest IS NULL")
            if "order_confirmed" not in {r["name"] for r in db.execute("PRAGMA table_info(trips)")}:
                db.execute("ALTER TABLE trips ADD COLUMN order_confirmed INTEGER NOT NULL DEFAULT 0")
            if "drawing" not in {r["name"] for r in db.execute("PRAGMA table_info(trips)")}:
                db.execute("ALTER TABLE trips ADD COLUMN drawing TEXT")

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=8)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            with db:
                yield db
        finally:
            db.close()

    def authenticate(self, db, token):
        user = db.execute("""SELECT users.* FROM sessions JOIN users ON users.id=sessions.owner
                            WHERE digest=? AND expires>?""", (digest(token), time.time())).fetchone()
        if not user:
            raise ApiError(401,"Sign in to continue.")
        return user

    def notebook(self, db, owner):
        return {
            "likes":[r[0] for r in db.execute("SELECT place FROM likes WHERE owner=? ORDER BY rowid",(owner,))],
            "trips":[self.trip_record(r) for r in
                     db.execute("SELECT * FROM trips WHERE owner=? ORDER BY rowid DESC",(owner,))],
            "memories":[dict(r) for r in db.execute("SELECT place,date,rating,text FROM memories WHERE owner=? ORDER BY rowid DESC",(owner,))]
        }

    def profile(self, db, user):
        return {"name":user["name"], "email":user["email"], "notebook":self.notebook(db,user["id"])}

    @staticmethod
    def trip_record(row):
        return {"id":row["id"],"orderConfirmed":bool(row["order_confirmed"]),"name":row["name"],"stops":json.loads(row["stops"]),
                "drawing":json.loads(row["drawing"]) if row["drawing"] else None}

    def login(self, db, body, signup):
        email = email_address(body)
        db.execute("BEGIN IMMEDIATE")
        if signup:
            name = string(body.get("name"),"name",120)
            salt = secrets.token_bytes(16)
            encoded = password_hash(body.get("password"), salt, creating=True)
            try:
                db.execute("INSERT INTO users(name,email,salt,password_hash) VALUES(?,?,?,?)",(name,email,salt,encoded))
            except sqlite3.IntegrityError:
                raise ApiError(409,"An account already uses this email.") from None
        user = db.execute("SELECT * FROM users WHERE email=?",(email,)).fetchone()
        if not signup:
            candidate = password_hash(body.get("password"), user["salt"] if user else bytes(16))
            if not user or not hmac.compare_digest(candidate,user["password_hash"]):
                raise ApiError(401,"Check your email and password.")
        token = secrets.token_urlsafe(32)
        db.execute("DELETE FROM sessions WHERE expires<=?",(time.time(),))
        db.execute("INSERT INTO sessions VALUES(?,?,?)",(digest(token),user["id"],int(time.time())+SESSION_TTL))
        recovery = secrets.token_urlsafe(32)
        db.execute("DELETE FROM resets WHERE expires<=?", (time.time(),))
        db.execute("INSERT INTO resets(digest,owner,expires,session_digest) VALUES(?,?,?,?)",
                   (digest(recovery),user["id"],int(time.time())+SESSION_TTL,digest(token)))
        return self.profile(db,user), token, recovery

    def reset_password(self, db, body, recovery, session=""):
        email = email_address(body)
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("""SELECT r.owner FROM resets r JOIN users u ON u.id=r.owner
                            JOIN sessions s ON s.digest=r.session_digest AND s.owner=r.owner
                            WHERE r.digest=? AND r.expires>? AND s.expires>? AND u.email=?""",
                         (digest(recovery),time.time(),time.time(),email)).fetchone()
        if not row:
            row = db.execute("""SELECT owner FROM sessions JOIN users ON users.id=sessions.owner
                                WHERE digest=? AND expires>? AND email=?""",
                             (digest(session),time.time(),email)).fetchone()
        if not row:
            raise ApiError(403,"Use a browser where you are still signed in to this account.")
        salt = secrets.token_bytes(16)
        encoded = password_hash(body.get("password"), salt, creating=True)
        owner = row["owner"]
        db.execute("UPDATE users SET salt=?,password_hash=? WHERE id=?",(salt,encoded,owner))
        db.execute("DELETE FROM resets WHERE owner=?",(owner,))
        db.execute("DELETE FROM sessions WHERE owner=?",(owner,))

    def save_trip(self, db, owner, body, stops, *, replace=False):
        tid, name = identifier(body.get("id")), string(body.get("name"),"trip name",200)
        drawing = body.get("drawing")
        if drawing is not None:
            if not isinstance(drawing,dict) or drawing.get("type")!="LineString":
                raise ApiError(400,"Expected a GeoJSON LineString for the trip sketch.")
            pairs = drawing.get("coordinates")
            if not isinstance(pairs,list) or not 2 <= len(pairs) <= 512:
                raise ApiError(400,"A sketch needs between 2 and 512 vertices.")
            drawing = json.dumps({"type":"LineString","coordinates":[coord(pair) for pair in pairs]})
        values = (owner,tid,name,json.dumps(stops),drawing,int(body.get("orderConfirmed") is True))
        if replace:
            changed=db.execute("UPDATE trips SET name=?,stops=?,drawing=?,order_confirmed=? WHERE owner=? AND id=?",
                               values[2:]+values[:2])
            if not changed.rowcount:
                raise ApiError(404,"Trip unavailable.")
        else:
            db.execute("INSERT OR IGNORE INTO trips(owner,id,name,stops,drawing,order_confirmed) VALUES(?,?,?,?,?,?)",values)
            existing = db.execute("SELECT name,stops,drawing,order_confirmed FROM trips WHERE owner=? AND id=?",values[:2]).fetchone()
            if tuple(existing) != values[2:]:
                raise ApiError(409,"A different trip already uses this ID.")
        db.executemany("INSERT OR IGNORE INTO memories(owner,place,date) VALUES(?,?,?)",
                       [(owner,pid,date.today().isoformat()) for pid in stops])

    def review(self, db, owner, pid, body):
        rating = body.get("rating")
        if type(rating) is not int or not 1 <= rating <= 5:
            raise ApiError(400,"Choose a rating from 1 to 5.")
        note = string(body.get("text"),"review",2000)
        changed = db.execute("UPDATE memories SET text=?,rating=? WHERE owner=? AND place=?",
                             (note,rating,owner,pid))
        if not changed.rowcount:
            raise ApiError(404,"This memory is not in your notebook.")
