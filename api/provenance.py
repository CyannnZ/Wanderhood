"""Private source records for the public POI catalog."""

SCHEMA = """
CREATE TABLE IF NOT EXISTS poi_sources (
    place_id TEXT NOT NULL REFERENCES places(place_id) ON DELETE CASCADE,
    source_url TEXT NOT NULL,
    source_role TEXT NOT NULL CHECK (source_role IN ('description', 'supporting', 'catalog_reference')),
    provider TEXT,
    source_title TEXT,
    source_license TEXT,
    PRIMARY KEY (place_id, source_url, source_role)
)
"""


def migrate_sources(db):
    db.execute(SCHEMA)
    db.execute("""
        INSERT INTO poi_sources (place_id, source_url, source_role, provider, source_license)
        SELECT place_id, trim(content_source_url),
               CASE WHEN description_source = 'catalog_fields' THEN 'catalog_reference' ELSE 'description' END,
               description_source, content_license
        FROM places
        WHERE trim(content_source_url) LIKE 'https://%' OR trim(content_source_url) LIKE 'http://%'
        ON CONFLICT (place_id, source_url, source_role) DO NOTHING
    """)


def add_source(db, place_id, url, role, provider=None, title=None):
    db.execute("""
        INSERT INTO poi_sources (place_id, source_url, source_role, provider, source_title)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (place_id, source_url, source_role) DO UPDATE SET
            provider = coalesce(excluded.provider, poi_sources.provider),
            source_title = coalesce(excluded.source_title, poi_sources.source_title)
    """, (place_id, url, role, provider, title))
