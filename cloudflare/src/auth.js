import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const SESSION_TTL = 7 * 86400;

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function identifier(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(value))
    throw new ApiError(400, "Invalid identifier.");
  return value;
}

export function field(value, name, limit = 256) {
  if (typeof value !== "string" || !value.trim() || value.length > limit)
    throw new ApiError(400, `Enter a valid ${name}.`);
  return value.trim();
}

export function emailAddress(body) {
  const email = field(body?.email, "email", 254).toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email))
    throw new ApiError(400, "Enter a valid email address.");
  return email;
}

export function stopsFrom(body) {
  if (!Array.isArray(body?.stops) || body.stops.length < 1 || body.stops.length > 27)
    throw new ApiError(400, "Choose between 1 and 27 stops.");
  const stops = body.stops.map(identifier);
  if (new Set(stops).size !== stops.length)
    throw new ApiError(400, "Each stop must appear once.");
  return stops;
}

export function coord(pair) {
  if (!Array.isArray(pair) || pair.length !== 2 || pair.some(x => typeof x !== "number" || !Number.isFinite(x)) ||
      pair[0] < -180 || pair[0] > 180 || pair[1] < -90 || pair[1] > 90)
    throw new ApiError(400, "Invalid coordinates.");
  return pair;
}

const digest = token => createHash("sha256").update(token).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

async function limit(request, db, action) {
  const address = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "local";
  const key = digest(`${action}:${address}`), time = now();
  await db.prepare("INSERT INTO auth_attempts(key,window_start,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET window_start=CASE WHEN window_start<=? THEN ? ELSE window_start END, count=CASE WHEN window_start<=? THEN 1 ELSE count+1 END")
    .bind(key,time,time-60,time,time-60).run();
  const row = await db.prepare("SELECT count FROM auth_attempts WHERE key=?").bind(key).first();
  if (row.count > (action === "reset" ? 4 : 40))
    throw new ApiError(429,"Please wait before trying again.");
}

async function passwordHash(password, salt) {
  if (typeof password !== "string" || password.length < 1 || password.length > 256)
    throw new ApiError(400, "Enter a password of up to 256 characters.");
  return Buffer.from(await scrypt(password, Buffer.from(salt, "hex"), 64,
    { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })).toString("hex");
}

export function cookies(request) {
  const parsed = {};
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) parsed[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return parsed;
}

function sessionCookies(request, session = "", recovery = "") {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return [
    `wanderhood_session=${session}; Path=/; Max-Age=${session ? SESSION_TTL : 0}; HttpOnly; SameSite=Lax${secure}`,
    `wanderhood_recovery=${recovery}; Path=/api/v1/auth/reset; Max-Age=${recovery ? SESSION_TTL : 0}; HttpOnly; SameSite=Strict${secure}`
  ];
}

export async function userFor(request, db) {
  const session = cookies(request).wanderhood_session || "";
  const user = await db.prepare("SELECT users.id, users.email, users.name FROM sessions JOIN users ON users.id=sessions.owner WHERE sessions.digest=? AND sessions.expires>?")
    .bind(digest(session), now()).first();
  if (!user) throw new ApiError(401, "Sign in to continue.");
  return user;
}

async function notebook(db, owner) {
  const [likes, trips, memories] = await Promise.all([
    db.prepare("SELECT place FROM likes WHERE owner=? ORDER BY rowid").bind(owner).all(),
    db.prepare("SELECT id,name,stops,drawing,order_confirmed AS orderConfirmed FROM trips WHERE owner=? ORDER BY rowid DESC").bind(owner).all(),
    db.prepare("SELECT place,date,rating,text FROM memories WHERE owner=? ORDER BY rowid DESC").bind(owner).all()
  ]);
  return {
    likes: likes.results.map(r => r.place),
    trips: trips.results.map(r => ({ ...r, orderConfirmed: !!r.orderConfirmed, stops: JSON.parse(r.stops), drawing: r.drawing ? JSON.parse(r.drawing) : null })),
    memories: memories.results
  };
}

export async function profile(db, user) {
  return { name: user.name, email: user.email, notebook: await notebook(db, user.id) };
}

export async function handlePersonal(request, env, parts, json, placeExists) {
  const db = env.DB, method = request.method;
  if (parts[0] === "auth" && ["login", "signup"].includes(parts[1]) && parts.length === 2 && method === "POST") {
    await limit(request, db, "login");
    const signup = parts[1] === "signup", email = emailAddress(json);
    let user = await db.prepare("SELECT * FROM users WHERE email=?").bind(email).first();
    if (signup) {
      if (user) throw new ApiError(409, "An account already uses this email.");
      const name = field(json.name, "name", 120), salt = randomBytes(16).toString("hex");
      const hash = await passwordHash(json.password, salt);
      try {
        await db.prepare("INSERT INTO users(email,name,salt,password_hash,hash_type) VALUES(?,?,?,?,?)")
          .bind(email, name, salt, hash, "scrypt").run();
      } catch (e) {
        if (String(e).includes("UNIQUE")) throw new ApiError(409, "An account already uses this email.");
        throw e;
      }
      user = await db.prepare("SELECT * FROM users WHERE email=?").bind(email).first();
    } else {
      const candidate = await passwordHash(json.password, user?.salt || "00".repeat(16));
      if (!user || user.hash_type !== "scrypt" ||
          !timingSafeEqual(Buffer.from(candidate, "hex"), Buffer.from(user.password_hash, "hex")))
        throw new ApiError(401, "Check your email and password.");
    }
    const session = token(), recovery = token(), expiry = now() + SESSION_TTL;
    await db.batch([
      db.prepare("DELETE FROM sessions WHERE expires<=?").bind(now()),
      db.prepare("DELETE FROM resets WHERE expires<=?").bind(now()),
      db.prepare("INSERT INTO sessions(digest,owner,expires) VALUES(?,?,?)").bind(digest(session), user.id, expiry),
      db.prepare("INSERT INTO resets(digest,owner,expires,session_digest) VALUES(?,?,?,?)")
        .bind(digest(recovery), user.id, expiry, digest(session))
    ]);
    return { data: await profile(db, user), status: signup ? 201 : 200, cookies: sessionCookies(request, session, recovery) };
  }
  if (parts.join("/") === "auth/logout" && method === "POST") {
    await db.prepare("DELETE FROM sessions WHERE digest=?").bind(digest(cookies(request).wanderhood_session || "")).run();
    return { data: { ok: true }, cookies: sessionCookies(request) };
  }
  if (parts.join("/") === "auth/reset" && method === "POST") {
    await limit(request, db, "reset");
    const email = emailAddress(json), c = cookies(request);
    const owner = await db.prepare("SELECT users.id FROM users LEFT JOIN sessions ON sessions.owner=users.id AND sessions.digest=? AND sessions.expires>? LEFT JOIN resets ON resets.owner=users.id AND resets.digest=? AND resets.expires>? WHERE users.email=? AND (sessions.owner IS NOT NULL OR resets.owner IS NOT NULL)")
      .bind(digest(c.wanderhood_session || ""), now(), digest(c.wanderhood_recovery || ""), now(), email).first();
    if (!owner) throw new ApiError(403, "Use a browser where you are still signed in to this account.");
    const salt = randomBytes(16).toString("hex"), hash = await passwordHash(json.password, salt);
    await db.batch([
      db.prepare("UPDATE users SET salt=?,password_hash=?,hash_type='scrypt' WHERE id=?").bind(salt, hash, owner.id),
      db.prepare("DELETE FROM resets WHERE owner=?").bind(owner.id),
      db.prepare("DELETE FROM sessions WHERE owner=?").bind(owner.id)
    ]);
    return { data: { ok: true }, cookies: sessionCookies(request) };
  }
  const user = await userFor(request, db), owner = user.id;
  if (parts.join("/") === "me" && method === "GET") return { data: await profile(db, user) };
  if (parts[0] !== "me") throw new ApiError(404, "Unknown private endpoint or method.");
  if (parts.length === 2 && ["likes", "trips", "memories"].includes(parts[1]) && method === "GET")
    return { data: (await notebook(db, owner))[parts[1]] };
  if (parts.length === 3 && parts[1] === "trips" && method === "GET") {
    const row = await db.prepare("SELECT id,name,stops,drawing,order_confirmed AS orderConfirmed FROM trips WHERE owner=? AND id=?")
      .bind(owner, identifier(parts[2])).first();
    if (!row) throw new ApiError(404, "Trip unavailable.");
    return { data: { ...row, orderConfirmed: !!row.orderConfirmed, stops: JSON.parse(row.stops), drawing: row.drawing ? JSON.parse(row.drawing) : null } };
  }
  if (parts.length === 3 && parts[1] === "likes" && ["PUT", "DELETE"].includes(method)) {
    const id = identifier(parts[2]);
    if (method === "PUT") {
      if (!await placeExists(id)) throw new ApiError(404, "Place unavailable in the current catalog.");
      await db.prepare("INSERT OR IGNORE INTO likes(owner,place) VALUES(?,?)").bind(owner, id).run();
    } else await db.prepare("DELETE FROM likes WHERE owner=? AND place=?").bind(owner, id).run();
  } else if ((parts.join("/") === "me/trips" && method === "POST") || (parts.length === 3 && parts[1] === "trips" && method === "PUT")) {
    const stops = stopsFrom(json), id = identifier(method === "PUT" ? parts[2] : json.id), name = field(json.name, "trip name", 200);
    for (const place of stops) if (!await placeExists(place)) throw new ApiError(404, "Place unavailable in the current catalog.");
    let drawing = null;
    if (json.drawing !== null && json.drawing !== undefined) {
      if (json.drawing?.type !== "LineString" || !Array.isArray(json.drawing.coordinates) ||
          json.drawing.coordinates.length < 2 || json.drawing.coordinates.length > 512)
        throw new ApiError(400, "A sketch needs between 2 and 512 vertices.");
      drawing = JSON.stringify({ type: "LineString", coordinates: json.drawing.coordinates.map(coord) });
    }
    const encoded = JSON.stringify(stops), confirmed = json.orderConfirmed === true ? 1 : 0;
    const existing = await db.prepare("SELECT name,stops,drawing,order_confirmed FROM trips WHERE owner=? AND id=?").bind(owner,id).first();
    if (method === "PUT" && !existing) throw new ApiError(404, "Trip unavailable.");
    if (method === "POST" && existing && (existing.name !== name || existing.stops !== encoded || existing.drawing !== drawing || existing.order_confirmed !== confirmed))
      throw new ApiError(409, "A different trip already uses this ID.");
    await db.batch([
      method === "PUT" ? db.prepare("UPDATE trips SET name=?,stops=?,drawing=?,order_confirmed=? WHERE owner=? AND id=?").bind(name,encoded,drawing,confirmed,owner,id) :
      db.prepare("INSERT OR IGNORE INTO trips(owner,id,name,stops,drawing,order_confirmed) VALUES(?,?,?,?,?,?)").bind(owner,id,name,encoded,drawing,confirmed),
      ...stops.map(place => db.prepare("INSERT OR IGNORE INTO memories(owner,place,date) VALUES(?,?,?)")
        .bind(owner,place,new Date().toISOString().slice(0,10)))
    ]);
  } else if (parts.length === 3 && parts[1] === "memories" && method === "PUT") {
    const place = identifier(parts[2]);
    if (!Number.isInteger(json.rating) || json.rating < 1 || json.rating > 5)
      throw new ApiError(400, "Choose a rating from 1 to 5.");
    const note = field(json.text, "review", 2000);
    const result = await db.prepare("UPDATE memories SET rating=?,text=? WHERE owner=? AND place=?")
      .bind(json.rating,note,owner,place).run();
    if (!result.meta.changes) throw new ApiError(404, "This memory is not in your notebook.");
  } else throw new ApiError(404, "Unknown private endpoint or method.");
  return { data: await notebook(db, owner) };
}
