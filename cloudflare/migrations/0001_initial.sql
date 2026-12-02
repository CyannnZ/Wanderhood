CREATE TABLE IF NOT EXISTS places (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT, borough TEXT,
  category TEXT, longitude REAL, latitude REAL, rating REAL,
  description TEXT, tagline TEXT, approved INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS places_location ON places(longitude, latitude);
CREATE TABLE IF NOT EXISTS photos (
  place_id TEXT NOT NULL, slot INTEGER NOT NULL, object_key TEXT NOT NULL,
  mime_type TEXT NOT NULL, author TEXT, source_url TEXT, license TEXT,
  marker_key TEXT, PRIMARY KEY(place_id,slot)
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  salt TEXT NOT NULL, password_hash TEXT NOT NULL, hash_type TEXT NOT NULL DEFAULT 'scrypt'
);
CREATE TABLE IF NOT EXISTS sessions (
  digest TEXT PRIMARY KEY, owner INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS resets (
  digest TEXT PRIMARY KEY, owner INTEGER NOT NULL, expires INTEGER NOT NULL,
  session_digest TEXT
);
CREATE TABLE IF NOT EXISTS likes (
  owner INTEGER NOT NULL, place TEXT NOT NULL, PRIMARY KEY(owner,place)
);
CREATE TABLE IF NOT EXISTS trips (
  owner INTEGER NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
  stops TEXT NOT NULL, drawing TEXT, PRIMARY KEY(owner,id)
);
CREATE TABLE IF NOT EXISTS memories (
  owner INTEGER NOT NULL, place TEXT NOT NULL, date TEXT NOT NULL,
  rating INTEGER, text TEXT, PRIMARY KEY(owner,place)
);
