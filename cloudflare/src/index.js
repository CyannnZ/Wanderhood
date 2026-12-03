import { ApiError, coord, handlePersonal, identifier, stopsFrom } from "./auth.js";

const PREFIX = "/api/v1";
const OUTSIDE_NYC = "ChIJo8sCS5NQwokRzK_a4MI1YL0";
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }
});
const error = (status, message) => json({ error: { status, message } }, status);
const all = async stmt => (await stmt.all()).results;
const photoUrl = (id, slot) => `${PREFIX}/places/${encodeURIComponent(id)}/photos/${slot}`;

const providerLimits = {
  map: {daily:1200, hourlyPerAddress:300},
  route: {daily:200, hourlyPerAddress:50}
};

async function chargeProviderBudget(env, request, kind) {
  const limits = providerLimits[kind], now = Math.floor(Date.now()/1000);
  const address = request.headers.get("CF-Connecting-IP") || "local";
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(address))))
    .map(byte => byte.toString(16).padStart(2,"0")).join("");
  for (const [key, window, maximum] of [
    [`${kind}:global`,86400,limits.daily],
    [`${kind}:address:${hash}`,3600,limits.hourlyPerAddress]
  ]) {
    const start = now - now % window;
    const row = await env.DB.prepare("INSERT INTO api_usage(key,window_start,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET window_start=excluded.window_start, count=CASE WHEN api_usage.window_start=excluded.window_start THEN api_usage.count+1 ELSE 1 END RETURNING count")
      .bind(key,start).first();
    if (row.count > maximum) throw new ApiError(429,"Map service daily or hourly limit reached. Please try again later.");
  }
}

async function body(request) {
  if (!request.headers.get("Content-Type")?.startsWith("application/json")) throw new ApiError(415, "Send application/json.");
  const raw = await request.text();
  if (!raw || raw.length > 65536) throw new ApiError(413, "JSON body is missing or too large.");
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch { throw new ApiError(400, "Invalid JSON object."); }
}

function bbox(url) {
  if (!url.searchParams.has("bbox")) return null;
  const values = url.searchParams.get("bbox").split(",").map(Number);
  if (values.length !== 4 || values.some(v => !Number.isFinite(v))) throw new ApiError(400, "Expected bbox=west,south,east,north.");
  const [w,s,e,n] = values;
  coord([w,s]); coord([e,n]);
  if (w >= e || s >= n) throw new ApiError(400, "Expected bbox=west,south,east,north.");
  return values;
}

function placeRecord(row, photos = []) {
  const gallery = photos.map(p => ({ url: photoUrl(row.id,p.slot), author:p.author, sourceUrl:p.source_url, license:p.license }));
  return { id:row.id, name:row.name, address:row.address, borough:row.borough, category:row.category,
    longitude:row.longitude, latitude:row.latitude, rating:row.rating, description:row.description,
    tagline:row.tagline, photo:gallery.find(p => p.url.endsWith("/1"))?.url || null, photos:gallery };
}

async function places(db, id = null, bounds = null) {
  if (id) {
    const row = await db.prepare("SELECT * FROM places WHERE id=? AND approved=1").bind(identifier(id)).first();
    if (!row) return [];
    return [placeRecord(row, await all(db.prepare("SELECT slot,author,source_url,license FROM photos WHERE place_id=? ORDER BY slot").bind(id)))];
  }
  const where = ["approved=1", "longitude BETWEEN -180 AND 180", "latitude BETWEEN -85.05 AND 85.05", "id<>?"];
  const args = [OUTSIDE_NYC];
  if (bounds) {
    where.push("longitude BETWEEN ? AND ?", "latitude BETWEEN ? AND ?");
    args.push(bounds[0],bounds[2],bounds[1],bounds[3]);
  }
  const rows = await all(db.prepare(`SELECT * FROM places WHERE ${where.join(" AND ")} ORDER BY id`).bind(...args));
  const covers = await all(db.prepare("SELECT place_id,slot,author,source_url,license FROM photos WHERE slot=1"));
  const byId = new Map(covers.map(p => [p.place_id,p]));
  return rows.map(row => placeRecord(row,byId.has(row.id) ? [byId.get(row.id)] : []));
}

async function markers(db) {
  const rows = await all(db.prepare("SELECT id,name,address,borough,category,longitude,latitude,rating,tagline FROM places WHERE approved=1 AND longitude BETWEEN -180 AND 180 AND latitude BETWEEN -85.05 AND 85.05 AND id<>? ORDER BY id").bind(OUTSIDE_NYC));
  return rows.map(row => ({...row, photo:photoUrl(row.id,1)+"?size=marker"}));
}

async function photo(env, id, slot, marker) {
  identifier(id);
  if (!/^[123]$/.test(slot)) throw new ApiError(404, "Photo unavailable.");
  const row = await env.DB.prepare("SELECT photos.* FROM photos JOIN places ON places.id=photos.place_id WHERE photos.place_id=? AND photos.slot=? AND places.approved=1").bind(id,Number(slot)).first();
  if (!row) throw new ApiError(404, "Photo unavailable.");
  const object = await env.PHOTOS.get(marker && row.marker_key ? row.marker_key : row.object_key);
  if (!object) throw new ApiError(404, "Photo unavailable.");
  return new Response(object.body, { headers: { "Content-Type":marker && row.marker_key ? "image/jpeg" : row.mime_type,
    "Cache-Control":"public, max-age=300", "X-Content-Type-Options":"nosniff" } });
}

const styles = [
  ["all","geometry","color","#2c2c2c"],["poi.park","geometry","color","#353535"],
  ["water","geometry","color","#191919"],["road","geometry","color","#494949"],
  ["road.arterial","geometry","color","#606060"],["road.highway","geometry","color","#707070"],
  ["all","labels.icon","visibility","off"],["all","labels.text.fill","color","#c8c8c8"],
  ["all","labels.text.stroke","color","#252525"],["road.local","labels.text.fill","color","#a6a6a6"],
  ["poi","labels","visibility","off"],["transit","labels","visibility","off"]
];
let tileSession = null;
async function upstream(url, options = {}, image = false) {
  let response;
  try { response = await fetch(url, options); }
  catch { throw new ApiError(502, "The map provider is unavailable."); }
  if (!response.ok) throw new ApiError(502,response.status === 429 ? "Map provider quota reached." : "The map provider rejected the request.");
  if (image) {
    const mime = response.headers.get("Content-Type")?.split(";")[0];
    if (!["image/png","image/jpeg","image/webp"].includes(mime)) throw new ApiError(502,"The map provider returned an unexpected image.");
    return new Response(response.body,{headers:{"Content-Type":mime,"Cache-Control":"public, max-age=300"}});
  }
  try { return await response.json(); }
  catch { throw new ApiError(502,"The map provider returned invalid data."); }
}

async function tileParams(env) {
  const key = env.GOOGLE_MAPS_API_KEY;
  if (!key) throw new ApiError(503,"Online map tiles are not configured.");
  if (!tileSession || tileSession.expiry < Date.now()/1000 + 60) {
    const mapStyles = styles.map(([featureType,elementType,rule,value]) => ({featureType,elementType,stylers:[{[rule]:value}]}));
    tileSession = await upstream(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(key)}`,
      {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({mapType:"roadmap",language:"en-US",region:"US",styles:mapStyles})});
  }
  return new URLSearchParams({key,session:tileSession.session});
}

async function mapRequest(env, request, parts, url) {
  if (parts[1] === "lines" && parts.length === 2)
    return json({type:"FeatureCollection",features:[]});
  if (parts[1] === "tiles" && parts.length === 5) {
    const nums = parts.slice(2).map(Number), [z,x,y] = nums;
    if (nums.some(n => !Number.isInteger(n)) || z<0 || z>19 || x<0 || y<0 || x>=2**z || y>=2**z)
      throw new ApiError(400,"Invalid tile coordinates.");
    return upstream(`https://tile.googleapis.com/v1/2dtiles/${z}/${x}/${y}?${await tileParams(env)}`,{},true);
  }
  if (parts[1] === "attribution" && parts.length === 2) {
    const z = Number(url.searchParams.get("zoom"));
    if (!Number.isInteger(z) || z < 0 || z > 19) throw new ApiError(400,"Invalid zoom.");
    const b = bbox(url);
    if (!b) throw new ApiError(400,"Expected bbox=west,south,east,north.");
    const params = await tileParams(env);
    for (const [key,value] of Object.entries({zoom:z,north:b[3],south:b[1],east:b[2],west:b[0]})) params.set(key,value);
    const data = await upstream(`https://tile.googleapis.com/tile/v1/viewport?${params}`);
    return json({attribution:"Google Maps · "+data.copyright});
  }
  if (parts[1] === "image" && parts.length === 2) {
    if (!env.GMAPS_PROXY_KEY || !env.GMAPS_PROXY_URL) throw new ApiError(503,"Proxy map images are not configured.");
    const lon = Number(url.searchParams.get("lon")), lat = Number(url.searchParams.get("lat"));
    coord([lon,lat]);
    const z = Number(url.searchParams.get("zoom")), w = Number(url.searchParams.get("width")), h = Number(url.searchParams.get("height"));
    if (![z,w,h].every(Number.isInteger) || z<0 || z>19 || w<1 || w>640 || h<1 || h>640)
      throw new ApiError(400,"Invalid map image size or zoom.");
    await chargeProviderBudget(env,request,"map");
    const params = new URLSearchParams({center:`${lat},${lon}`,zoom:z,size:`${w}x${h}`,scale:2,key:env.GMAPS_PROXY_KEY});
    for (const [feature,element,rule,value] of styles) params.append("style",`feature:${feature}|element:${element}|${rule}:${value.replace("#","0x")}`);
    return upstream(`${env.GMAPS_PROXY_URL}/maps/api/staticmap?${params}`,{},true);
  }
  throw new ApiError(404,"Unknown API endpoint or method.");
}

async function route(env, request, payload) {
  if (payload.mode && payload.mode !== "WALK") throw new ApiError(400,"Only walking routes are supported.");
  const stops = stopsFrom(payload), records = [];
  for (const id of stops) {
    const rows = await places(env.DB,id);
    if (!rows.length) throw new ApiError(404,"Place unavailable in the current catalog.");
    records.push(rows[0]);
  }
  const pairs = records.map(p => coord([p.longitude,p.latitude]));
  const key = env.GOOGLE_ROUTES_API_KEY || (env.MAP_PROVIDER === "proxy_static" ? null : env.GOOGLE_MAPS_API_KEY);
  if (pairs.length === 1 || !key) return json({kind:pairs.length===1 ? "single":"preview",
    geometry:pairs.length===1 ? null : {type:"LineString",coordinates:pairs},distanceMeters:null,durationSeconds:null,stops});
  await chargeProviderBudget(env,request,"route");
  const points = pairs.map(([longitude,latitude]) => ({location:{latLng:{longitude,latitude}}}));
  const data = await upstream("https://routes.googleapis.com/directions/v2:computeRoutes",{
    method:"POST",headers:{"Content-Type":"application/json","X-Goog-Api-Key":key,
      "X-Goog-FieldMask":"routes.distanceMeters,routes.duration,routes.polyline.geoJsonLinestring"},
    body:JSON.stringify({origin:points[0],destination:points.at(-1),intermediates:points.slice(1,-1),
      travelMode:"WALK",polylineEncoding:"GEO_JSON_LINESTRING",polylineQuality:"HIGH_QUALITY"})
  });
  const result = data.routes?.[0], geometry = result?.polyline?.geoJsonLinestring;
  if (!result) throw new ApiError(422,"No walking route was found for these stops.");
  if (geometry?.type !== "LineString" || geometry.coordinates?.length < 2)
    throw new ApiError(502,"The map provider did not return a route line.");
  return json({kind:"walking",geometry,distanceMeters:result.distanceMeters || 0,
    durationSeconds:Math.ceil(Number(result.duration?.replace(/s$/,""))),stops});
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), pathname = url.pathname;
    if (!pathname.startsWith(PREFIX+"/")) return env.ASSETS.fetch(request);
    try {
      if (!["GET","HEAD","POST","PUT","DELETE"].includes(request.method)) throw new ApiError(405,"Method unavailable.");
      if (!["GET","HEAD"].includes(request.method)) {
        const origin = request.headers.get("Origin");
        if (origin && origin !== url.origin) throw new ApiError(403,"Cross-origin update declined.");
      }
      const parts = pathname.slice(PREFIX.length+1).split("/").map(decodeURIComponent);
      const method = request.method;
      if (method === "GET") {
        if (parts.join("/") === "config") {
          const direct = env.MAP_PROVIDER !== "proxy_static" && !!env.GOOGLE_MAPS_API_KEY;
          return json({catalogUrl:PREFIX+"/places",markersUrl:PREFIX+"/map/markers",placeSource:"d1",
            tileUrl:direct ? PREFIX+"/map/tiles/{z}/{x}/{y}" : null,
            mapImageUrl:env.MAP_PROVIDER === "proxy_static" && env.GMAPS_PROXY_KEY ? PREFIX+"/map/image" : null,
            attribution:direct || env.GMAPS_PROXY_KEY ? "Google Maps" : "© OpenStreetMap",
            routesUrl:PREFIX+"/routes",linesUrl:PREFIX+"/map/lines",drawingEnabled:true,
            routing:env.GOOGLE_ROUTES_API_KEY || direct ? "google":"preview"});
        }
        if (parts.join("/") === "openapi.json") return env.ASSETS.fetch(new Request(new URL("/openapi.json",url),request));
        if (parts.join("/") === "map/markers") return json(await markers(env.DB));
        if (parts[0] === "map") return await mapRequest(env,request,parts,url);
        if (parts.join("/") === "places") return json(await places(env.DB,null,bbox(url)));
        if (parts[0] === "places" && parts.length === 2) {
          const rows = await places(env.DB,parts[1]);
          if (!rows.length) throw new ApiError(404,"Place unavailable in the current catalog.");
          return json(rows[0]);
        }
        if (parts[0] === "places" && parts[2] === "photos" && parts.length === 4)
          return await photo(env,parts[1],parts[3],url.searchParams.get("size") === "marker");
      }
      if (parts[0] === "auth" || parts[0] === "me") {
        const needsBody = (method === "POST" && ["auth/login","auth/signup","auth/reset","me/trips"].includes(parts.join("/"))) ||
          (method === "PUT" && parts[0] === "me" && ["trips","memories"].includes(parts[1]) && parts.length === 3);
        const result = await handlePersonal(request,env,parts,needsBody ? await body(request) : null,
          async id => !!(await env.DB.prepare("SELECT 1 FROM places WHERE id=? AND approved=1").bind(id).first()));
        const headers = new Headers({"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"});
        for (const value of result.cookies || []) headers.append("Set-Cookie",value);
        return new Response(JSON.stringify(result.data),{status:result.status || 200,headers});
      }
      if (parts.join("/") === "routes" && method === "POST") return await route(env,request,await body(request));
      throw new ApiError(404,"Unknown API endpoint or method.");
    } catch (e) {
      if (e instanceof ApiError) return error(e.status,e.message);
      console.error("Wanderhood API error",e);
      return error(500,"The requested data is temporarily unavailable.");
    }
  }
};
