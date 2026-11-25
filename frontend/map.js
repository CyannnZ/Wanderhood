/* Offline atlas: real borough outlines, snapshot points and an SVG interaction layer. */
(function () {
  "use strict";

  const origin = [-73.98, 40.71];
  const project = ([lon, lat]) => [(lon - origin[0]) * 1000, (origin[1] - lat) * 1320];
  const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
  const el = id => document.getElementById(id);
  const ns = "http://www.w3.org/2000/svg";

  function svg(tag, attrs = {}, label) {
    const node = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (label !== undefined) node.textContent = label;
    return node;
  }

  function geometryPath(geometry, point) {
    if (!geometry) return "";
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    return polygons.flat().map(ring => "M" + ring.map(coord =>
      point(coord).map(value => value.toFixed(2)).join(",")
    ).join("L") + "Z").join("");
  }

  function create(atlas, actions, categories) {
    const canvas = el("map-base");
    const context = canvas.getContext("2d");
    const overlay = el("city-map");
    const previewLayer = el("preview-layer");
    const districtLayer = el("district-layer");
    const pinLayer = el("pin-layer");
    const regionPlaceLayer = el("region-place-layer");
    const tripLayer = el("trip-layer");
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
    const [west, north] = project([atlas.cityBounds[0][0], atlas.cityBounds[1][1]]);
    const [east, south] = project([atlas.cityBounds[1][0], atlas.cityBounds[0][1]]);
    const overviewWidth = east - west;
    const overviewHeight = south - north;
    const center = [(west + east) / 2, (north + south) / 2];
    const land = atlas.land.features.map(f => new Path2D(geometryPath(f.geometry, project)));
    const atlasStreets = window.WanderhoodAtlasStreets || {};
    function streetPath(lines = []) {
      const path = new Path2D();
      for (const line of lines) {
        path.moveTo(...project(line));
        for (let i = 2; i < line.length; i += 2) path.lineTo(...project([line[i], line[i + 1]]));
      }
      return path;
    }
    const roadTiles = (atlasStreets.tiles || []).map(tile => ({
      nw: project([tile.bounds[0], tile.bounds[3]]),
      se: project([tile.bounds[2], tile.bounds[1]]),
      local: streetPath(tile.local),
      major: streetPath(tile.major)
    }));
    // Cache the complete network at overview resolution for smooth citywide panning.
    const overviewRoads = document.createElement("canvas");
    const roadScale = 1800 / Math.max(overviewWidth, overviewHeight);
    overviewRoads.width = Math.ceil(overviewWidth * roadScale);
    overviewRoads.height = Math.ceil(overviewHeight * roadScale);
    const roadInk = overviewRoads.getContext("2d");
    roadInk.setTransform(roadScale, 0, 0, roadScale, -west * roadScale, -north * roadScale);
    for (const [layer, color, weight] of [["local", "#535257", .7], ["major", "#727076", 1.5]]) {
      roadInk.strokeStyle = color;
      roadInk.lineWidth = weight / roadScale;
      for (const tile of roadTiles) roadInk.stroke(tile[layer]);
    }
    const sideStreets = streetPath(window.WanderhoodStreets?.local);
    const localArteries = streetPath(window.WanderhoodStreets?.main);
    const palette = getComputedStyle(document.documentElement);
    const colors = Object.fromEntries(Object.entries(categories).map(([key, category]) =>
      [key, palette.getPropertyValue("--c-" + category.css).trim()]
    ));
    const boroughNotes = [
      [-73.970, 40.792, "曼哈顿", "MANHATTAN", -57],
      [-73.878, 40.660, "布鲁克林", "BROOKLYN", 0],
      [-73.783, 40.763, "皇后区", "QUEENS", 0],
      [-73.848, 40.880, "布朗克斯", "THE BRONX", 0],
      [-74.156, 40.561, "斯塔滕岛", "STATEN ISLAND", 0]
    ];
    const waterNotes = [
      [-74.038, 40.803, "Hudson River", -55],
      [-74.087, 40.642, "Upper New York Bay", -47],
      [-73.911, 40.566, "Lower New York Bay", 0],
      [-73.748, 40.885, "Long Island Sound", 0]
    ];
    let width = 0, height = 0, ratio = 1, fitScale = 1, frame = 0, flight = 0;
    let camera = { x: center[0], y: center[1], zoom: 1 };
    let model = null, buckets = [], districtNodes = [], previewNodes = [], pinNodes = [], tripNodes = [];
    let regionPlaces = [];
    const regionPlaceNodes = new Map();
    let outline, line, gesture, pinch, suppressClick = 0, nextLabelId = 0;
    const touches = new Map();

    const scale = () => fitScale * camera.zoom;
    const screen = ([x, y]) => [(x - camera.x) * scale() + width / 2, (y - camera.y) * scale() + height / 2];
    const world = ([x, y]) => [(x - width / 2) / scale() + camera.x, (y - height / 2) / scale() + camera.y];

    function requestDraw() {
      if (!frame) frame = requestAnimationFrame(draw);
    }

    function resize() {
      const rect = overlay.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      width = rect.width;
      height = rect.height;
      ratio = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      overlay.setAttribute("viewBox", "0 0 " + width + " " + height);
      const gutter = width < 440 ? 30 : 84;
      fitScale = Math.min((width - gutter) / overviewWidth, (height - Math.min(112, height * .16)) / overviewHeight);
      if (fitScale <= 0) fitScale = 0.2;
      requestDraw();
    }

    function base() {
      const s = scale();
      const [x, y] = screen([0, 0]);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.fillStyle = "#18191c";
      context.fillRect(0, 0, width, height);

      context.save();
      context.translate(x, y);
      context.scale(s, s);
      context.fillStyle = "#2a2a2d";
      context.strokeStyle = "#37373a";
      context.lineWidth = 1.1 / s;
      for (const path of land) {
        context.fill(path, "evenodd");
        context.stroke(path);
      }
      const close = camera.zoom > 4;
      context.lineCap = "round";
      context.lineJoin = "round";
      if (s <= roadScale) {
        context.drawImage(overviewRoads, west, north, overviewRoads.width / roadScale, overviewRoads.height / roadScale);
      } else {
        const [left, top] = world([0, 0]);
        const [right, bottom] = world([width, height]);
        const visible = roadTiles.filter(t => t.nw[0] <= right && t.se[0] >= left && t.nw[1] <= bottom && t.se[1] >= top);
        context.strokeStyle = "#49484d";
        context.lineWidth = (close ? 1 : .7) / s;
        for (const tile of visible) context.stroke(tile.local);
        if (close) context.stroke(sideStreets);
        context.strokeStyle = "#66656b";
        context.lineWidth = (close ? 2 : 1.2) / s;
        for (const tile of visible) context.stroke(tile.major);
        if (close) context.stroke(localArteries);
      }
      context.restore();
    }

    function drawPoints() {
      const s = scale();
      const [tx, ty] = screen([0, 0]);
      const close = camera.zoom >= 9;
      const detail = markerProgress(1.15, 8);
      for (const { points, color, muted } of buckets) {
        const size = muted ? 1.05 + 1.1 * detail : 1.4 + 2.1 * detail;
        context.fillStyle = color;
        context.globalAlpha = muted ? .19 + .08 * detail : .30 + .32 * detail;
        context.beginPath();
        for (const { xy } of points) {
          const x = xy[0] * s + tx;
          const y = xy[1] * s + ty;
          if (x < 0 || x > width || y < 0 || y > height) continue;
          if (close && !muted) {
            context.moveTo(x + size / 2, y);
            context.arc(x, y, size / 2, 0, 2 * Math.PI);
          } else {
            context.rect(x - size / 2, y - size / 2, size, size);
          }
        }
        context.fill();
      }
      context.globalAlpha = 1;
    }

    function drawLabels() {
      if (camera.zoom > 3.3) return;
      const compact = width < 520;
      const ink = "#e1dddf";
      context.textAlign = "center";
      context.lineJoin = "round";
      for (const [lon, lat, cn, en, angle] of boroughNotes) {
        const [x, y] = screen(project([lon, lat]));
        context.save();
        context.translate(x, y);
        context.rotate(angle * Math.PI / 180);
        context.strokeStyle = "#2a2a2d";
        context.fillStyle = ink;
        context.lineWidth = 3;
        context.font = "600 " + (compact ? 11 : 15) + "px " + palette.getPropertyValue("--font-body");
        context.strokeText(cn, 0, 0);
        context.fillText(cn, 0, 0);
        if (!compact) {
          context.font = "600 9px Georgia, serif";
          context.letterSpacing = "1.25px";
          context.strokeText(en, 0, 15);
          context.fillText(en, 0, 15);
          context.letterSpacing = "0px";
        }
        context.restore();
      }

      context.fillStyle = "#9d999f";
      context.font = (compact ? "italic 9px" : "italic 12px") + " Georgia, serif";
      for (const [lon, lat, name, angle] of waterNotes) {
        if (compact && name === "Long Island Sound") continue;
        const [x, y] = screen(project([lon, lat]));
        context.save();
        context.translate(x, y);
        context.rotate(angle * Math.PI / 180);
        context.fillText(name, 0, 0);
        context.restore();
      }
    }

    function drawStreetLabels() {
      context.save();
      context.font = "500 9px " + palette.getPropertyValue("--font-body");
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillStyle = "#a49fa6";
      context.strokeStyle = "#29282c";
      context.lineWidth = 2.5;
      const placed = [];
      for (const [lon, lat, dx, dy, name] of atlasStreets.labels || []) {
        const [x, y] = screen(project([lon, lat]));
        if (x < 20 || x > width - 20 || y < 35 || y > height - 15 ||
            placed.some(([px, py]) => Math.abs(px - x) < 75 && Math.abs(py - y) < 35)) continue;
        let angle = Math.atan2(-dy * 1.32, dx);
        if (angle > Math.PI / 2) angle -= Math.PI;
        if (angle < -Math.PI / 2) angle += Math.PI;
        context.save();
        context.translate(x, y);
        context.rotate(angle);
        context.strokeText(name, 0, 0);
        context.fillText(name, 0, 0);
        context.restore();
        placed.push([x, y]);
      }
      context.restore();
    }

    function position(node, [x, y], shown = true) {
      const inView = shown && x >= -46 && x <= width + 46 && y >= -46 && y <= height + 46;
      node.style.display = inView ? "" : "none";
      if (inView) node.setAttribute("transform", "translate(" + x.toFixed(2) + " " + y.toFixed(2) + ")");
      return inView;
    }

    function markerProgress(start, end) {
      const t = clamp((camera.zoom - start) / (end - start), 0, 1);
      return t * t * (3 - 2 * t);
    }

    function markerAppearance(marker, appearance) {
      return marker.photo ? appearance : { radius: Math.min(appearance.radius, 7), photo: 0, label: 0 };
    }

    function applyMarkerStyle(marker, appearance) {
      const { radius, photo, label } = appearance;
      marker.dot.setAttribute("r", (radius * (1 - photo * .6)).toFixed(2));
      marker.dot.style.opacity = (1 - photo).toFixed(2);
      marker.hit.setAttribute("r", Math.max(12, radius + 4).toFixed(2));
      marker.node.dataset.markerView = label > 0 ? "sticker" : photo > 0 ? "photo" : "dot";
      if (!marker.photo) return;
      marker.photo.style.display = photo > 0 ? "" : "none";
      if (photo > 0) {
        marker.photo.style.opacity = photo.toFixed(2);
        marker.photo.setAttribute("transform", "scale(" + (radius / 24).toFixed(3) + ")");
      }
      if (marker.caption) {
        marker.caption.style.display = label > 0 ? "" : "none";
        marker.caption.style.opacity = label.toFixed(2);
      }
    }

    function fitsOtherPins([x, y], radius, occupied) {
      return occupied.every(([px, py, pr]) => (px - x) ** 2 + (py - y) ** 2 >= (pr + radius) ** 2);
    }

    function drawRegionPlaces(occupied) {
      const detail = markerProgress(8, 48);
      const spacing = 12 + 11 * (1 - detail);
      const appearance = { radius: 2.8 + 1.2 * detail, photo: 0, label: 0 };
      const visible = new Set();
      const withinViewport = ([x, y]) => x >= 12 && x <= width - 12 && y >= 12 && y <= height - 12;
      if (camera.zoom >= 1.65) {
        for (const place of regionPlaces) {
          const pixel = screen(place.xy);
          if (!withinViewport(pixel)) continue;
          let slot = fitsOtherPins(pixel, spacing, occupied) ? pixel : null;
          // At street level, separate entries imported at the same building point.
          if (!slot && (camera.zoom >= 78 || camera.zoom >= 52 && occupied.some(([x, y]) =>
            Math.abs(x - pixel[0]) < 6 && Math.abs(y - pixel[1]) < 6
          ))) {
            const [x, y] = pixel;
            const offsets = camera.zoom >= 78 ? [26, 52] : [26];
            slot = offsets.flatMap(d => [
              [x + d, y], [x - d, y], [x, y + d], [x, y - d],
              [x + d, y + d], [x - d, y - d], [x + d, y - d], [x - d, y + d]
            ]).find(candidate => withinViewport(candidate) && fitsOtherPins(candidate, spacing, occupied));
          }
          if (!slot) continue;
          let marker = regionPlaceNodes.get(place.id);
          if (!marker) {
            marker = placeNode(place);
            applyMarkerStyle(marker, appearance);
            regionPlaceNodes.set(place.id, marker);
          }
          if (marker.node.parentNode !== regionPlaceLayer) regionPlaceLayer.append(marker.node);
          marker.dot.setAttribute("r", appearance.radius.toFixed(2));
          position(marker.node, slot);
          visible.add(place.id);
          occupied.push([slot[0], slot[1], spacing]);
        }
      }
      for (const node of regionPlaceLayer.children) {
        if (!visible.has(node.dataset.mapPlace)) node.style.display = "none";
      }
    }

    function draw() {
      frame = 0;
      if (!width || !height || !model) return;
      base();
      drawPoints();
      drawStreetLabels();
      drawLabels();
      const selected = model.selected;
      outline.setAttribute("d", selected && camera.zoom >= 1.65 ? geometryPath(selected.geometry, coord => screen(project(coord))) : "");
      const regionStyle = {
        radius: 6 + 15 * markerProgress(1.15, 4.1),
        photo: markerProgress(1.2, 1.9),
        label: markerProgress(2.45, 3.35)
      };
      const placeStyle = {
        radius: 5 + 15 * markerProgress(1.45, 5.2),
        photo: markerProgress(1.5, 2.65),
        label: markerProgress(3.35, 4.9)
      };
      const previewStyle = {
        radius: 3 + 13 * markerProgress(1.6, 5.2),
        photo: markerProgress(1.65, 2.85),
        label: markerProgress(4.65, 6.1)
      };
      const occupied = [];
      const tripScale = .7 + .3 * markerProgress(1, 3.2);
      for (const { node, place } of tripNodes) {
        const pixel = screen(place.xy);
        if (position(node, pixel)) {
          node.setAttribute("transform", node.getAttribute("transform") + " scale(" + tripScale.toFixed(2) + ")");
          occupied.push([pixel[0], pixel[1], 15 * tripScale]);
        }
      }
      for (const marker of districtNodes) {
        const pixel = screen(marker.region.xy);
        const appearance = markerAppearance(marker, regionStyle);
        const spacing = appearance.radius + 7 + 12 * appearance.label;
        const visible = !selected || camera.zoom < 1.65;
        if (position(marker.node, pixel, visible)) {
          applyMarkerStyle(marker, appearance);
          occupied.push([pixel[0], pixel[1], spacing]);
        }
      }
      for (const marker of pinNodes) {
        const pixel = screen(marker.place.xy);
        let appearance = markerAppearance(marker, placeStyle);
        let spacing = appearance.radius + 6 + 5 * appearance.label;
        const isActive = marker.place.id === model.active?.id;
        let slot = isActive || ((!selected || camera.zoom >= 1.65) && fitsOtherPins(pixel, spacing, occupied)) ? pixel : null;
        if (!slot && selected && marker.photo && camera.zoom >= 2.65) {
          // Where venues are close, keep a smaller photo visible until there is room for its label.
          appearance = { ...appearance, radius: Math.min(appearance.radius, 12), label: 0 };
          spacing = appearance.radius + 4;
          if (fitsOtherPins(pixel, spacing, occupied)) slot = pixel;
        }
        if (!slot && camera.zoom >= 3.3) {
          const [x, y] = pixel;
          const gap = spacing * 2;
          slot = [[x + gap, y], [x - gap, y], [x, y + gap], [x, y - gap]].find(candidate =>
            candidate[0] > 24 && candidate[0] < width - 24 && candidate[1] > 28 && candidate[1] < height - 28 &&
            fitsOtherPins(candidate, spacing, occupied));
        }
        if (position(marker.node, slot || pixel, Boolean(slot))) {
          applyMarkerStyle(marker, appearance);
          occupied.push([slot[0], slot[1], spacing]);
        }
      }
      if (selected) drawRegionPlaces(occupied);
      const maxPreviews = Math.min(28, 10 + Math.floor(8 * Math.log2(Math.max(1, camera.zoom))));
      let visiblePreviews = 0;
      for (const marker of previewNodes) {
        const appearance = markerAppearance(marker, previewStyle);
        const previewSpacing = 13 + appearance.radius + 8 * appearance.label;
        const pixel = screen(marker.place.xy);
        const [x, y] = pixel;
        const visible = visiblePreviews < maxPreviews && x >= 18 && x <= width - 18 && y >= 70 && y <= height - 34 &&
          !(x > width - 69 && y > height - 166) && fitsOtherPins(pixel, previewSpacing, occupied);
        if (position(marker.node, pixel, visible)) {
          applyMarkerStyle(marker, appearance);
          visiblePreviews++;
          occupied.push([x, y, previewSpacing]);
        }
      }
      line.setAttribute("points", model.trip.map(place => screen(place.xy).join(",")).join(" "));
      el("zoom-in").disabled = camera.zoom >= 80;
      el("zoom-out").disabled = camera.zoom <= 0.58;
      el("map-canvas").classList.toggle("is-closeup", camera.zoom > 3.3);
    }

    function markerIcon(node, imageUrl, name) {
      const hit = svg("circle", { r: 12, class: "map-hit" });
      const dot = svg("circle", { class: "zoom-marker-dot" });
      node.append(hit, dot);
      if (!imageUrl) return { node, hit, dot };
      const radius = 24;
      const photo = svg("g", { class: "zoom-marker-photo" });
      let caption;
      if (name) {
        caption = svg("g");
        caption.append(svg("path", {
          d: "M" + (-radius / 3) + " " + (radius - 1) + "H" + radius / 3 + "L0 " + (radius + 10) + "Z",
          class: "sticker-tail"
        }));
      }
      photo.append(svg("circle", { r: radius + 2, class: "sticker-rim" }));
      const image = svg("image", {
        href: imageUrl, x: -radius, y: -radius, width: radius * 2, height: radius * 2,
        class: "sticker-photo", preserveAspectRatio: "xMidYMid slice"
      });
      photo.append(image);
      if (caption) {
        const pathId = "pin-arc-" + ++nextLabelId;
        const arc = svg("defs");
        arc.append(svg("path", { id: pathId, d: "M -32 -4 A 32 32 0 0 1 32 -4" }));
        caption.append(arc);
        const labelWidth = Math.max(46, Array.from(name).length * 15 + 12);
        caption.append(svg("rect", {
          x: -labelWidth / 2, y: -radius - 29, width: labelWidth, height: 34, rx: 5, class: "map-hit"
        }));
        const label = svg("text", { class: "sticker-name", "text-anchor": "middle" });
        label.append(svg("textPath", { href: "#" + pathId, startOffset: "50%" }, name));
        caption.append(label);
        photo.append(caption);
      }
      node.append(photo);
      return { node, hit, dot, photo, caption };
    }

    function regionNode(region) {
      const current = model.selected?.id === region.id;
      const hasPhoto = Boolean(region.cover?.photo);
      const node = svg("g", {
        class: "map-district atlas-region" + (current ? " is-selected" : "") + (hasPhoto ? " is-featured" : ""),
        role: "button",
        tabindex: "0",
        "data-map-region": region.id,
        "aria-label": "浏览片区：" + region.name,
        "aria-pressed": String(current)
      });
      node.style.setProperty("--cat-color", colors[region.categories[0]] || "#456858");
      node.append(svg("title", {}, region.name));
      return { region, ...markerIcon(node, region.cover?.photo?.url, region.title) };
    }

    function placeNode(place, subtle = false) {
      const current = model.active?.id === place.id;
      const node = svg("g", {
        class: "map-pin photo-pin" + (current ? " is-active" : "") + (subtle ? " preview-pin" : ""),
        role: "button",
        tabindex: "0",
        "data-map-place": place.id,
        "aria-label": "查看地点：" + place.name
      });
      node.style.setProperty("--cat-color", colors[place.category]);
      node.append(svg("title", {}, place.name));
      return { place, ...markerIcon(node, place.photo?.url, place.label) };
    }

    function render(next) {
      if (model?.selected?.id !== next.selected?.id) {
        regionPlaceNodes.clear();
        regionPlaceLayer.replaceChildren();
      }
      model = next;
      buckets = [];
      for (const [items, muted] of [[model.points, false], [model.context, true]]) {
        const byCategory = Object.fromEntries(Object.keys(categories).map(key => [key, []]));
        for (const place of items) byCategory[place.category].push(place);
        for (const [key, points] of Object.entries(byCategory)) buckets.push({ points, color: colors[key], muted });
      }
      const priorFocus = document.activeElement;
      outline = svg("path", { class: "atlas-envelope" });
      districtNodes = model.regions
        .slice().sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)))
        .map(regionNode);
      districtLayer.replaceChildren(outline, ...districtNodes.map(item => item.node));

      line = svg("polyline", { class: "trip-route" });
      tripNodes = model.trip.map((place, index) => {
        const node = svg("g");
        node.append(svg("circle", { r: 21, class: "map-hit" }));
        node.append(svg("circle", { r: 11, class: "trip-node-bg" }));
        node.append(svg("text", { x: 0, y: 3.7, class: "trip-node-text" }, String(index + 1)));
        return { node, place };
      });
      const selectedIds = new Set(model.trip.map(place => place.id));
      const records = new Map(model.pins.map(place => [place.id, place]));
      if (model.active) records.set(model.active.id, model.active);
      regionPlaces = (model.regionPlaces || []).filter(place => !selectedIds.has(place.id) && !records.has(place.id));
      previewNodes = model.preview.filter(place => !selectedIds.has(place.id) && !records.has(place.id))
        .map(place => placeNode(place, true));
      previewLayer.replaceChildren(...previewNodes.map(item => item.node));
      pinNodes = Array.from(records.values()).filter(place => !selectedIds.has(place.id))
        .sort((a, b) => Number(b.id === model.active?.id) - Number(a.id === model.active?.id) ||
          (model.selected ? Number(Boolean(b.photo)) - Number(Boolean(a.photo)) : 0))
        .map(place => placeNode(place));
      // Numbered stops remain visible even when the optional connecting line is off.
      line.style.display = model.showTripLine ? "" : "none";
      tripLayer.replaceChildren(line);
      pinLayer.replaceChildren(...pinNodes.map(item => item.node), ...tripNodes.map(({ node, place }) => {
        node.classList.add("map-pin", "numbered-pin");
        node.setAttribute("role", "button");
        node.setAttribute("tabindex", "0");
        node.setAttribute("data-map-place", place.id);
        node.setAttribute("aria-label", "查看行程地点：" + place.name);
        return node;
      }));
      if (priorFocus?.matches("[data-map-place], [data-map-region]")) {
        const target = [...pinLayer.children, ...districtLayer.children, ...previewLayer.children, ...regionPlaceLayer.children].find(node =>
          node.dataset.mapPlace && node.dataset.mapPlace === priorFocus.dataset.mapPlace ||
          node.dataset.mapRegion && node.dataset.mapRegion === priorFocus.dataset.mapRegion
        );
        (target || overlay).focus({ preventScroll: true });
      }
      requestDraw();
    }

    function cameraAt(nextX, nextY, zoom) {
      return {
        x: clamp(nextX, west - 85, east + 85),
        y: clamp(nextY, north - 85, south + 85),
        zoom: clamp(zoom, 0.58, 80)
      };
    }

    function move(nextX, nextY, zoom = camera.zoom) {
      cancelAnimationFrame(flight);
      camera = cameraAt(nextX, nextY, zoom);
      requestDraw();
    }

    function flyTo(x, y, zoom) {
      if (reduceMotion.matches) return move(x, y, zoom);
      cancelAnimationFrame(flight);
      const from = camera;
      const to = cameraAt(x, y, zoom);
      const started = performance.now();
      function animate(now) {
        const progress = Math.min(1, Math.max(0, (now - started) / 390));
        const ease = progress * progress * (3 - 2 * progress);
        camera = {
          x: from.x + (to.x - from.x) * ease,
          y: from.y + (to.y - from.y) * ease,
          zoom: from.zoom * (to.zoom / from.zoom) ** ease
        };
        requestDraw();
        if (progress < 1) flight = requestAnimationFrame(animate);
      }
      flight = requestAnimationFrame(animate);
    }

    function zoomBy(factor, pixel = [width / 2, height / 2]) {
      const [x, y] = world(pixel);
      const zoom = clamp(camera.zoom * factor, 0.58, 80);
      const s = fitScale * zoom;
      move(x - (pixel[0] - width / 2) / s, y - (pixel[1] - height / 2) / s, zoom);
    }

    function fit(xys, minimum = 20, maximum = 650) {
      if (!xys.length) return;
      const xs = xys.map(xy => xy[0]), ys = xys.map(xy => xy[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const spanX = clamp(x1 - x0, minimum, maximum);
      const spanY = clamp(y1 - y0, minimum, maximum);
      const focusWidth = width || overlay.parentElement.clientWidth || 350;
      const focusHeight = height || overlay.parentElement.clientHeight || 390;
      const padding = focusWidth < 440 ? 96 : 124;
      const zoom = Math.min((focusWidth - padding) / spanX, (focusHeight - padding) / spanY) / fitScale;
      flyTo((x0 + x1) / 2, (y0 + y1) / 2, Math.max(1, zoom));
    }

    function reset() { flyTo(center[0], center[1], 1); }

    function selectTarget(target) {
      const marker = target.closest("[data-map-place], [data-map-region]");
      if (!marker) return false;
      if (marker.dataset.mapPlace) actions.place(marker.dataset.mapPlace, marker);
      else actions.region(marker.dataset.mapRegion);
      return true;
    }

    function nearby(pixel) {
      const [x, y] = world(pixel);
      let radiusSquared = (10 / scale()) ** 2;
      let match;
      // At a closer zoom, the surrounding context dots can also open details.
      const layers = camera.zoom >= 6 ? [model.points, model.context] : [model.points];
      for (const points of layers) {
        for (const place of points) {
          const distance = (place.xy[0] - x) ** 2 + (place.xy[1] - y) ** 2;
          if (distance < radiusSquared) {
            radiusSquared = distance;
            match = place;
          }
        }
      }
      return match;
    }

    overlay.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      if (event.pointerType === "touch") {
        if (touches.size >= 2) return;
        touches.set(event.pointerId, [event.clientX, event.clientY]);
        if (touches.size === 2) {
          gesture = null;
          pinch = pinchMetrics();
          for (const id of touches.keys()) overlay.setPointerCapture(id);
          return;
        }
      }
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    });

    function pinchMetrics() {
      const [first, second] = touches.values();
      const rect = overlay.getBoundingClientRect();
      return {
        center: [(first[0] + second[0]) / 2 - rect.left, (first[1] + second[1]) / 2 - rect.top],
        distance: Math.max(1, Math.hypot(first[0] - second[0], first[1] - second[1]))
      };
    }

    overlay.addEventListener("pointermove", event => {
      if (touches.has(event.pointerId)) touches.set(event.pointerId, [event.clientX, event.clientY]);
      if (pinch) {
        const next = pinchMetrics();
        const [x, y] = world(pinch.center);
        const zoom = clamp(camera.zoom * next.distance / pinch.distance, 0.58, 80);
        const s = fitScale * zoom;
        move(x - (next.center[0] - width / 2) / s, y - (next.center[1] - height / 2) / s, zoom);
        pinch = next;
        return;
      }
      if (gesture?.id !== event.pointerId) return;
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
      if (!gesture.moved) {
        gesture.moved = true;
        overlay.setPointerCapture(event.pointerId);
        overlay.classList.add("is-dragging");
      }
      move(camera.x - dx / scale(), camera.y - dy / scale());
      gesture.x = event.clientX;
      gesture.y = event.clientY;
    });
    function endGesture(event) {
      const endedTouch = touches.delete(event.pointerId);
      if (pinch && endedTouch) {
        pinch = null;
        suppressClick = performance.now() + 300;
        if (touches.size) {
          const [id, [x, y]] = touches.entries().next().value;
          gesture = { id, x, y, moved: true };
        }
      }
      if (gesture?.id !== event.pointerId) return;
      if (gesture.moved) suppressClick = performance.now() + 300;
      overlay.classList.remove("is-dragging");
      gesture = null;
    }
    overlay.addEventListener("pointerup", endGesture);
    overlay.addEventListener("pointercancel", endGesture);
    overlay.addEventListener("pointerleave", event => {
      if (event.pointerType !== "touch" && !gesture?.moved) endGesture(event);
    });
    overlay.addEventListener("click", event => {
      if (!model || performance.now() < suppressClick || selectTarget(event.target)) return;
      const rect = overlay.getBoundingClientRect();
      const place = nearby([event.clientX - rect.left, event.clientY - rect.top]);
      if (place) actions.place(place.id);
    });
    overlay.addEventListener("wheel", event => {
      if (!model || !event.deltaY) return;
      event.preventDefault();
      const rect = overlay.getBoundingClientRect();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
      const factor = Math.exp(-clamp(event.deltaY * units, -170, 170) / 350);
      zoomBy(factor, [event.clientX - rect.left, event.clientY - rect.top]);
    }, { passive: false });
    overlay.addEventListener("keydown", event => {
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (event.key === "Enter" || event.key === " ") {
        if (event.target !== overlay && selectTarget(event.target)) event.preventDefault();
        return;
      }
      if (delta[event.key]) move(camera.x + delta[event.key][0] * 52 / scale(), camera.y + delta[event.key][1] * 52 / scale());
      else if (event.key === "+" || event.key === "=") zoomBy(1.5);
      else if (event.key === "-") zoomBy(1 / 1.5);
      else if (event.key === "Home") actions.resetView();
      else return;
      event.preventDefault();
    });

    el("zoom-in").addEventListener("click", () => zoomBy(1.5));
    el("zoom-out").addEventListener("click", () => zoomBy(1 / 1.5));
    el("zoom-reset").addEventListener("click", actions.resetView);
    new ResizeObserver(resize).observe(el("map-canvas"));
    resize();
    return { render, fit, reset };
  }

  window.WanderhoodMap = { create, project };
})();
