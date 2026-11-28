"""Write catalog copy and move approved places without a cover into the backup table."""

import argparse
from collections import Counter
from contextlib import closing
from datetime import datetime, timezone
import re
import sqlite3

from catalog import DATABASE, initialize


TITLE_FEATURES = (
    (r"\bcommunity garden\b", "community garden"),
    (r"\bmemorial garden\b", "memorial garden"),
    (r"\brose garden\b", "rose garden"),
    (r"\bsculpture garden\b", "sculpture garden"),
    (r"\bpublic plaza\b", "public plaza"),
    (r"\bdog (?:run|park)\b", "dog park"),
    (r"\bskate ?park\b", "skate park"),
    (r"\bsplash pad\b", "splash pad"),
    (r"\bbasketball court\b", "basketball court"),
    (r"\btennis court\b", "tennis court"),
    (r"\bhandball court\b", "handball court"),
    (r"\bplayground\b", "playground"),
    (r"\bgreenway\b", "greenway"),
    (r"\btrailhead\b", "trail access point"),
    (r"\btrail\b", "trail"),
    (r"\bboardwalk\b", "boardwalk"),
    (r"\bfield house\b", "recreation field house"),
    (r"\bmural\b", "mural"),
    (r"\bgravesite\b", "gravesite"),
    (r"\bmausoleum\b", "mausoleum"),
    (r"\bburial (?:site|ground)\b", "burial site"),
    (r"\bmonument\b", "monument"),
    (r"\bmemorial\b", "memorial site"),
    (r"\b(?:fountain|statue|boulder|sculpture)\b", None),
    (r"\bhistoric(?:al)? district\b", "historic district"),
    (r"\b(?:footbridge|pedestrian bridge)\b", "pedestrian bridge"),
    (r"\bpedestrian (?:entry|entrance|access)\b", "pedestrian entrance"),
    (r"\b(?:hard hat|walking|guided) tour\b", "tour listing"),
    (r"\bopen[- ]air (?:theater|theatre)\b", "open-air theater"),
    (r"\bperforming company\b", "performing arts company"),
    (r"\b(?:photo|photography) gallery\b", "photography gallery"),
    (r"\b(?:theater|theatre) company\b", "theater company"),
    (r"\bcomedy (?:club|theater|theatre)\b", "comedy venue"),
    (r"\b(?:video )?arcade\b", "arcade"),
)
FEATURE_TYPES = {
    "amusement_center": "recreation venue",
    "amphitheatre": "amphitheater",
    "hiking_area": "hiking area",
    "indoor_playground": "indoor play space",
    "live_music_venue": "live music venue",
    "miniature_golf_course": "mini golf course",
    "nature_preserve": "nature preserve",
    "night_club": "nightclub",
    "performing_arts_theater": "performing arts venue",
    "philharmonic_hall": "concert venue",
    "scenic_spot": "scenic spot",
    "tourist_attraction": "attraction",
    "video_arcade": "arcade",
    "wildlife_refuge": "wildlife refuge",
    "zoo": "zoo",
}
STREET_ENDING = re.compile(
    r"(?:\b(?:avenue|ave|street|st|road|rd|drive|dr|boulevard|blvd|lane|ln|place|pl|"
    r"square|sq|way|parkway|pkwy|court|ct|terrace|ter|highway|hwy|walk|path|esplanade)\b|\bBroadway)$",
    re.IGNORECASE,
)
ADDRESS_NUMBER = re.compile(r"^\d+(?:[-–]\d+)?[A-Za-z]?\s+")
PLUS_CODE = re.compile(r"\b[23456789CFGHJMPQRVWX]{2,}\+[23456789CFGHJMPQRVWX]{2,}\b", re.IGNORECASE)
BOROUGHS = {"Bronx": "the Bronx", "Brooklyn": "Brooklyn", "Manhattan": "Manhattan",
            "Queens": "Queens", "Staten Island": "Staten Island"}


def clean(value):
    return " ".join((value or "").split())


def catalog_copy(row):
    """Describe the recorded place, using only its type, title and location."""
    name = clean(row["name"])
    address = clean(row["short_address"])
    area = clean(row["matched_area"])
    borough = BOROUGHS.get(area, "New York City")
    primary_type = row["primary_type"]
    feature = FEATURE_TYPES.get(primary_type, clean(row["category"]).lower())
    match = None
    for pattern, label in TITLE_FEATURES:
        match = re.search(pattern, name, re.IGNORECASE)
        if match:
            feature = label or match.group().lower()
            break
    if feature == "zoo" and (not re.search(r"\bzoo\b", name, re.IGNORECASE) or " at " in name.casefold()):
        feature = "zoo feature"
    article = "an" if feature[0] in "aeiou" else "a"

    address_parts = [part.strip() for part in address.split(",") if part.strip()]
    street = ADDRESS_NUMBER.sub("", address_parts[0]).rstrip(".") if address_parts else ""
    if PLUS_CODE.search(street):
        address_parts = address_parts[1:]
        street = ""
    if address_parts and ADDRESS_NUMBER.fullmatch(address_parts[0] + " "):
        address_parts = address_parts[1:]
        street = ADDRESS_NUMBER.sub("", address_parts[0]).rstrip(".") if address_parts else ""
    local_place = address_parts[-1] if address_parts else borough
    if local_place[0].isdigit() or local_place.casefold() in {"ny", "new york", "new york city", "usa", "united states"}:
        local_place = borough
    full_address = ", ".join(address_parts)
    has_site = bool(full_address and full_address.casefold() not in
                    {"ny", "new york", "new york city", "usa", "united states", area.casefold(), borough.casefold()})

    subject = ""
    if match and feature in {"gravesite", "mausoleum", "mural", "pedestrian entrance"} and match.end() == len(name):
        subject = re.sub(r"['’]s?$", "", name[:match.start()].strip())
    if has_site:
        location = full_address
        if borough.casefold() not in location.casefold() and area.casefold() not in location.casefold():
            location += f" ({borough})"
        description = f"{name} is {article} {feature} at {location}."
    else:
        description = f"{name} is {article} {feature} in {borough}."

    if subject and feature in {"gravesite", "mausoleum"}:
        tagline = f"{feature.capitalize()} of {subject}"
    elif subject and feature in {"mural", "pedestrian entrance"}:
        tagline = f"{subject} mural" if feature == "mural" else f"Pedestrian access to {subject}"
    elif street and STREET_ENDING.search(street):
        street_address = address_parts[0].rstrip(".")
        if primary_type in {"art_gallery", "cultural_landmark", "historical_landmark"} and ADDRESS_NUMBER.match(street_address):
            tagline = f"{feature.capitalize()} at {street_address}"
        else:
            tagline = f"{feature.capitalize()} on {street}"
    elif has_site and street and re.search(r"\b(?:park|garden|plaza|square|island)\b$", street, re.IGNORECASE):
        tagline = f"{feature.capitalize()} in {street}"
    else:
        nearby = f"{feature.capitalize()} in {local_place}"
        named = f"{name} in {local_place}" if re.search(rf"\b{re.escape(feature)}\b", name, re.IGNORECASE) else (
            f"{feature.capitalize()} at {name}"
        )
        tagline = named if name.casefold() != feature and len(named) <= 70 else nearby
    if len(tagline) > 70:
        tagline = f"{feature.capitalize()} in {borough}"
    return description, tagline


EDITORIAL_TAGLINES = dict(line.split("|", 1) for line in """\
Pier 25 Mini Golf & Volleyball (@PIER25NYC)|Hudson River mini golf with skyline views
Verdi Square|Pocket square with benches and monuments
Under St Marks Theater|Underground theater for original plays and improv
George Washington Bridge Park|Volunteer-run playground with animal sculptures
Baruch Performing Arts Center|College stages for theater, music and dance
St. Nicholas Park|Dog-friendly park with playgrounds and ball courts
Irish Hunger Memorial|Irish Famine memorial built with county stones
Kiss Entertainment|Cocktail lounge with DJs and hookah
Grant Gore|Landscaped triangle with an equestrian Grant statue
The Hayes Theater|Intimate Broadway stage for musicals and comedies
SL Lounge|Latin nightclub with DJs and dancing
Strawberry Fields|John Lennon memorial mosaic in Central Park
The Bitter End|Long-running music club with nightly shows
Carl Schurz Park|River views, dog runs and playgrounds
McKenzie Fine Art|Avant-garde and abstract art by emerging artists
Nublu|Live music venue with an in-the-round stage
The Channel Gardens|Seasonal gardens around a water feature
Harlem Art Park|Shaded garden square with sculpture installations
James Earl Jones Theatre|Historic four-columned theater for plays and musicals
Sherman Square|Fenced greenspace honoring General Sherman
3 Dollar Bill|Late-night LGBTQ+ bar and performance venue
Cloud City|Intimate stage for offbeat theater, comedy and film
Tribeca Comedy Club|Stand-up comedy with an Italian menu
Longacre Theatre|French neoclassical Broadway theater from 1913
Ladies Pavilion|Ornate cast-iron pavilion overlooking the lake
Van Cortlandt House Museum|18th-century house museum with historic heirlooms
Japanese Hill-and-Pond Garden|Japanese garden with cherry blossoms and maples
Peretz Square|Landscaped triangle honoring playwright I. L. Peretz
Minskoff Theatre|Large Broadway stage for musicals and dance
Agora Gallery|International paintings and sculpture
Theatre for a New Audience at Polonsky Shakespeare Center|Intimate theater for classic and contemporary plays
Wave Hill Public Garden & Cultural Center|Public gardens and woodland paths overlooking the Hudson
Gay Liberation Monument|Bronze figures commemorating gay liberation
Signature Theatre Company|Frank Gehry-designed three-theater performing arts venue
Bethesda Terrace|Lakeside terrace with a fountain and carved stonework
Flood Triangle|Tree-lined pocket park with benches
Tribeca Park|Historic triangular plaza with benches and trees
Sternberg Park|Neighborhood park with handball, basketball and play equipment
Greenacre Park|Shaded pocket park with a 25-foot waterfall
Ocean Breeze Park|Coastal dunes and wetlands with a track complex
Stuyvesant Square|Historic greenspace with statues, paths and a fountain
Gene Frankel Theatre|Intimate performance and rehearsal space since 1949
Discovery Times Square|Multiroom venue for changing museum-style exhibits
Father Jerzy Popieluszko Square|Paved square with monuments to Father Popieluszko
Arlene's Grocery|Long-running live rock club
The Riverside Theatre|Church theater for live plays and original dance
Puppet Works|Classic tales performed as puppet shows
The Bowery Ballroom|Three-level concert venue for established bands
QED Astoria|Neighborhood stage for comedy, arts and classes
Lucky Cheng's Drag Queen Show Place|Drag cabaret with American food
Lehman Center for the Performing Arts|2,310-seat venue for concerts and performances
Evergreen Park|Accessible playgrounds and courts for three sports
wild project|Intimate stage for innovative theater, film and art
Franklin D. Roosevelt Four Freedoms State Park|Louis Kahn-designed park with Manhattan views
9/11 Memorial & Museum|Memorial pools and exhibits honoring World Trade Center victims
The Ravine|Adirondack-inspired woodland and stream in Central Park
Roxy Cinema New York|Intimate cinema for new, independent and foreign films
O'Neill Triangle|Triangular pocket park with athletic courts
Theater For the New City|Nonprofit stage for contemporary American plays
Clove Lakes Park|Lakeside park with playgrounds and outdoor skating
Betty Carter Park|Shaded triangular garden with paved walkways
Hammerstein Ballroom|Ornate music hall and recording studio
D'Auria-Murphy Triangle|Shaded triangle with a gazebo and Columbus statue
Good Room|Nightclub for DJ sets and live concerts
Gershwin Theatre|Large theater with a performance memorabilia hall
Udall's Cove Park Preserve|Quiet marsh preserve for wildlife viewing
The Studio Museum in Harlem|Art and programs featuring artists of African descent
Nuyorican Poets Cafe|Poetry slams, jazz and live performance
Mehanata Bulgarian Bar|Bulgarian bar with live music and a subzero vodka room
Frederick Loewe Theatre at NYU|Proscenium theater for musicals and orchestral concerts
Paley Park|Ivy-walled pocket park with a waterfall
Hostos Center for the Arts & Culture|Campus arts center with a gallery and performance halls
MUSEUM OF ICE CREAM|Interactive ice cream exhibits and a sprinkles pool
Chain Theatre|65-seat black box theater with a gallery
Horseshoe Playground|U-shaped playground with spray showers
Harlem River Park|Riverfront walking and cycling path with pavement murals
Peter Jay Sharp Theatre at Lincoln Center|Juilliard stage for music, dance and drama
Tompkins Square Park|Leafy park with a market and live music
Herbert Von King Park|Historic neighborhood park with an amphitheater and playgrounds
Conservatory Garden|Three formal gardens inside Central Park
Webster Hall|Historic multilevel nightclub and concert venue
Majestic Theatre|Broadway theater with a long Phantom of the Opera run
Webster Playground|Fenced playground with two full basketball courts
Sutton Place Park South|Shaded benches overlooking the East River
Museum of the City of New York|Maps, photos and artifacts tracing New York City history
Bow Bridge|Decorative pedestrian bridge dating to 1862
Minetta Triangle|Shaded pocket garden with bluestone paths
Jane Kahan Gallery|Paintings, tapestries and ceramics by modern masters
IFC Center|Cinema for indie, foreign and classic films
Chinatown Fair Family Fun Center|Colorful indoor arcade with video games
St. James Theatre|Historic large Broadway stage for plays and musicals
Nublu Classic|Intimate club for live jazz and world music
Gagosian|Light-filled gallery for modern and contemporary art
usagi|Japanese-inspired café, bookstore and exhibition space
O'Brien Oval|Small triangular greenspace with lawn and benches
Martin E. Segal Theatre Center|70-seat stage for readings, lectures and seminars
Coffey Park|Neighborhood park with ball sports and animal-themed art
Rose Center for Earth and Space|Interactive space exhibits and the Hayden Planetarium
Father Demo Square|Triangular plaza with a fountain honoring a local pastor
Jefferson Market Garden|Flower garden and koi pond beside a Victorian courthouse
Club Cumming|Bar and stage for drag and cabaret
Baisley Pond Park|Pondside park with trails, fields and playgrounds
Septuagesimo Uno|Tiny planted pocket park between buildings
Avenue R Malls|Landscaped median with grass and trees
East Coast Greenway|Urban walking and cycling segment of an interstate route
Sears-Peyton Gallery|Gallery for painting, photography and sculpture
Voelker Orth Museum|Victorian house museum, garden and bird sanctuary
Print Center New York|Fine art print exhibitions and learning space
Stephen Sondheim Theatre|Environmentally sustainable Broadway theater
Fort Greene Park|Rolling park with tennis courts and a weekly market
Montefiore Square|Shaded triangular square honoring a Jewish philanthropist
""".splitlines())


def plan_copy(db):
    rows = db.execute("""SELECT p.* FROM places p JOIN crawl_places c USING(place_id)
                         WHERE c.result='saved' ORDER BY p.place_id""")
    updates = []
    has_source = any(column[0] == "description_source" for column in rows.description)
    for row in rows:
        description = clean(row["description"])
        if not description:
            description, tagline = catalog_copy(row)
            updates.append((description, tagline, "catalog_fields", row["place_id"]))
        elif clean(row["tagline"]).casefold() in ("", clean(row["category"]).casefold()):
            tagline = EDITORIAL_TAGLINES.get(row["name"])
            if not tagline:
                raise ValueError(f"Review the editorial description for {row['name']} ({row['place_id']})")
            source = row["description_source"] if has_source else None
            updates.append((row["description"], tagline, source, row["place_id"]))
    return updates


def archive_without_cover(db, archived_at):
    columns = [row[1] for row in db.execute("PRAGMA table_info(places)")]
    db.execute("""CREATE TEMP TABLE archive_ids AS
                  SELECT p.place_id FROM places p JOIN crawl_places c USING(place_id)
                  WHERE c.result='saved' AND NOT EXISTS (
                      SELECT 1 FROM photos f WHERE f.place_id=p.place_id AND f.slot=1
                  )""")
    if db.execute("""SELECT 1 FROM photos f JOIN archive_ids USING(place_id) LIMIT 1""").fetchone():
        raise ValueError("A place without a cover still has supporting photos")
    db.execute(
        f"""INSERT INTO backup ({', '.join(columns)}, checked_at, business_status, archived_at)
            SELECT {', '.join(f'p.{column}' for column in columns)}, c.checked_at, 'OPERATIONAL', ?
            FROM archive_ids a JOIN places p USING(place_id) JOIN crawl_places c USING(place_id)""",
        (archived_at,),
    )
    for table in ("pending_photos", "deferred_details", "crawl_places", "places"):
        db.execute(f"DELETE FROM {table} WHERE place_id IN (SELECT place_id FROM archive_ids)")
    db.execute("DROP TABLE archive_ids")
    db.execute("DROP VIEW ready_places")
    db.execute("""CREATE VIEW ready_places AS
                  SELECT p.*, c.checked_at, 'OPERATIONAL' AS business_status
                  FROM places p JOIN crawl_places c USING(place_id)
                  WHERE c.result='saved' AND EXISTS (
                      SELECT 1 FROM photos f WHERE f.place_id=p.place_id AND f.slot=1
                  )""")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Commit copy and archive changes")
    args = parser.parse_args()
    path = DATABASE.resolve().as_uri()
    with closing(sqlite3.connect(path + ("?mode=rw" if args.apply else "?mode=ro"), uri=True, timeout=30)) as db:
        if args.apply:
            initialize(db)
        db.row_factory = sqlite3.Row
        with db:
            db.execute("BEGIN IMMEDIATE" if args.apply else "BEGIN")
            updates = plan_copy(db)
            generated = [row for row in updates if row[2] == "catalog_fields"]
            archive_count = db.execute("""SELECT count(*) FROM places p JOIN crawl_places c USING(place_id)
                                          WHERE c.result='saved' AND NOT EXISTS (
                                              SELECT 1 FROM photos f WHERE f.place_id=p.place_id AND f.slot=1
                                          )""").fetchone()[0]
            print(f"{len(generated):,} descriptions and taglines from catalog fields, "
                  f"{len(updates) - len(generated):,} taglines from existing descriptions, "
                  f"{archive_count:,} places to archive.")
            if args.apply:
                db.executemany("""UPDATE places SET description=?, tagline=?, description_source=?
                                  WHERE place_id=?""", updates)
                archive_without_cover(db, datetime.now(timezone.utc).isoformat(timespec="seconds"))
            else:
                frequencies = Counter(tagline for _, tagline, _, _ in generated)
                for description, tagline, _, _ in generated[:15]:
                    print(f"{description} | {tagline}")
                print(f"Most frequent generated taglines: {frequencies.most_common(6)}")


if __name__ == "__main__":
    main()
