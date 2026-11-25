/* Wanderhood exploration and itinerary. */
(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const study = window.WanderhoodStudy;
  const catalog = window.WanderhoodPlaces;
  const content = $("browser-content");
  const categories = {
    coffee: { name: "咖啡甜点", icon: "cup", css: "coffee", dwell: 30 },
    food: { name: "餐饮", icon: "utensils", css: "food", dwell: 60 },
    culture: { name: "文化艺术", icon: "frame", css: "culture", dwell: 60 },
    shop: { name: "特色逛店", icon: "bag", css: "shops", dwell: 30 },
    outdoor: { name: "户外休闲", icon: "leaf", css: "outdoors", dwell: 45 }
  };
  const boroughs = new Map([
    ["曼哈顿", "曼哈顿"], ["布鲁克林", "布鲁克林"], ["皇后区", "皇后区"],
    ["布朗克斯", "布朗克斯"], ["史泰登岛", "斯塔滕岛"]
  ]);
  const boroughTerms = {
    "曼哈顿": "Manhattan", "布鲁克林": "Brooklyn", "皇后区": "Queens",
    "布朗克斯": "Bronx", "史泰登岛": "Staten Island 史泰登岛"
  };
  const icon = (name, extra = "") =>
    '<svg class="od-icon icon ' + extra + '" aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
  const escape = value => String(value ?? "").replace(/[&<>"']/g, character =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]
  );
  const keyText = value => String(value ?? "").normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const number = new Intl.NumberFormat("zh-CN");
  const count = value => number.format(value);
  const listBatch = 24;
  const maxStops = 6;
  const betweenStops = 15;
  const dwellValues = [15, 30, 45, 60, 75, 90, 120, 150, 180];
  const tripKey = "wanderhood-dev2-trip";
  const savedKey = "wanderhood-dev2-saved";
  const tripDialog = $("trip-dialog");
  const placeDialog = $("place-dialog");
  const placeSheetContent = $("place-sheet-content");
  const stickerLabel = { coffee: "Cafe", food: "Food", culture: "Art", shop: "Shop", outdoor: "Park" };

  if (!study?.profiles || !study?.regions || !catalog || !window.WanderhoodMap) {
    content.innerHTML = '<div class="empty-state"><h4>本地快照未载入</h4><p>请确认页面及其脚本在同一文件夹，再重新打开页面。</p></div>';
    $("map-context-label").textContent = "地点快照未载入";
    return;
  }

  function dateInNewYork() {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return [values.year, values.month, values.day].join("-");
  }

  let storageAvailable = true;
  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      try { return JSON.parse(raw); } catch { return fallback; }
    } catch {
      storageAvailable = false;
      return fallback;
    }
  }

  const { project } = window.WanderhoodMap;
  const allPlaces = catalog.rows.map(row => {
    const [id, name, category, longitude, latitude, borough, address] = row;
    const profile = study.profiles[id];
    const activities = profile?.activities || [];
    const title = profile?.title || name;
    return {
      id, name, title, category, borough, address, activities, profile,
      photo: profile?.photo, label: profile?.label || stickerLabel[category], replacementId: study.retired[id],
      xy: project([longitude, latitude]), nameKey: keyText(title + " " + name),
      search: keyText([name, title, address, boroughs.get(borough), boroughTerms[borough], categories[category].name, ...activities].join(" "))
    };
  });
  const placeById = new Map(allPlaces.map(place => [place.id, place]));
  const places = allPlaces.filter(place => !place.replacementId);
  const mapPreviewPlaces = study.previewIds.map(id => placeById.get(id)).filter(Boolean);
  const regions = study.regions.map(raw => {
    const title = raw.name;
    const aliases = raw.aliases || [];
    const members = raw.placeIds.map(id => placeById.get(id)).filter(Boolean);
    const featuredIds = new Set(raw.featuredPlaceIds || raw.placeIds);
    members.sort((a, b) => Number(b.name.toLowerCase() === raw.featured.toLowerCase()) -
      Number(a.name.toLowerCase() === raw.featured.toLowerCase()));
    return {
      ...raw, title, alias: aliases[0], members, featuredIds, cover: members.find(place => place.photo) || members[0],
      extent: raw.geometry?.type === "Polygon" ? raw.geometry.coordinates[0].map(project) : members.map(place => place.xy),
      xy: project(raw.center), categories: [...new Set(members.map(place => place.category))],
      search: keyText([raw.name, ...aliases, boroughs.get(raw.borough), boroughTerms[raw.borough], raw.description].join(" "))
    };
  });
  const regionById = new Map(regions.map(region => [region.id, region]));
  const playOptions = [...new Set(Object.values(study.profiles).flatMap(profile => profile.activities || []))]
    .sort((a, b) => a.localeCompare(b, "zh-CN"));
  const saved = load(savedKey, []);
  const previous = load(tripKey, {}) || {};
  const storedStops = Array.isArray(previous.stops) ? previous.stops : [];
  const seenStops = new Set();
  const stops = [];
  for (const record of storedStops) {
    if (!record || !placeById.has(record.id) || seenStops.has(record.id) || stops.length === maxStops) continue;
    seenStops.add(record.id);
    stops.push({ id: record.id, dwell: dwellValues.includes(record.dwell) ? record.dwell : categories[placeById.get(record.id).category].dwell });
  }
  const validHours = value => Number.isFinite(value) && value >= 1 && value <= 12 && Number.isInteger(value * 2);
  const state = {
    query: "", borough: "", interests: new Set(), play: "",
    tab: "featured", region: null, detail: null, favorites: false, limit: listBatch,
    favoritesIds: new Set(Array.isArray(saved) ? saved.filter(id => typeof id === "string") : []),
    stops, tripLine: true,
    date: /^\d{4}-\d{2}-\d{2}$/.test(previous.date) ? previous.date : dateInNewYork(),
    time: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(previous.time) ? previous.time : "10:00",
    duration: ["half", "full", "custom"].includes(previous.duration) ? previous.duration : "half",
    hours: validHours(previous.hours) ? previous.hours : 4
  };

  let matches = [], dots = places, regionResults = [], queryTokens = [];
  let resultsScroll = 0, placeReturn;
  let searchTimer, dialogTrigger, jumpToMap = false;

  function save(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      storageAvailable = false;
      renderStorageStatus();
    }
  }

  function saveTrip() {
    const { stops, date, time, duration, hours } = state;
    save(tripKey, { stops, date, time, duration, hours });
  }

  const map = window.WanderhoodMap.create(study, {
    place: (id, marker) => openPlace(id, marker),
    region: id => openRegion(id),
    resetView: () => state.region ? closeRegion(true) : fitBorough()
  }, categories);

  function textMatches(value) {
    return queryTokens.every(token => value.includes(token));
  }

  function primaryFilters(place) {
    return (!state.borough || place.borough === state.borough) &&
      (!state.interests.size || state.interests.has(place.category));
  }

  function playMatches(place) {
    return !state.play || place.activities.includes(state.play);
  }

  function filterResults() {
    const normalized = keyText(state.query);
    queryTokens = normalized.split(" ").filter(Boolean);
    dots = state.borough || state.interests.size ? places.filter(primaryFilters) : places;
    const namedMembers = new Set();
    if (queryTokens.length) {
      for (const region of regions) {
        if (textMatches(region.search)) region.placeIds.forEach(id => namedMembers.add(id));
      }
    }
    const passes = place => playMatches(place) && (!state.favorites || state.favoritesIds.has(place.id)) &&
      (!queryTokens.length || namedMembers.has(place.id) || textMatches(place.search));
    matches = state.play || state.favorites || queryTokens.length ? dots.filter(passes) : dots;
    if (normalized) {
      const rank = place => place.nameKey.startsWith(normalized) ? 0 : place.nameKey.includes(normalized) ? 1 : 2;
      matches.sort((a, b) => rank(a) - rank(b));
    }
    regionResults = regions.filter(region => region.members.some(place =>
      primaryFilters(place) && playMatches(place) &&
      (!queryTokens.length || textMatches(region.search) || textMatches(place.search))
    ));
  }

  function filteredMembers(region) {
    return region.members.filter(place => primaryFilters(place) && playMatches(place) &&
      (!queryTokens.length || textMatches(place.search) || textMatches(region.search)));
  }

  function filteredAction() {
    state.limit = listBatch;
    filterResults();
    renderExplore({ top: true });
  }

  const categoryTag = key => '<span class="tag cat-' + categories[key].css + '">' + categories[key].name + "</span>";
  function backButton(label) {
    return '<button class="back-button" type="button" data-action="back">' + icon("arrow-left") + escape(label) + "</button>";
  }

  function empty(title, message, action, label) {
    return '<div class="empty-state"><span class="empty-mark">' + icon("compass") +
      '</span><h4>' + escape(title) + '</h4><p>' + escape(message) + '</p><button type="button" class="secondary-button" data-action="' + action + '">' +
      escape(label) + "</button></div>";
  }

  function clusterCard(region) {
    return '<button type="button" class="district-card' + (region.featured ? ' featured-card' : '') + '" data-action="region" data-id="' + region.id + '">' +
      '<span class="district-card-top"><span class="district-borough">' + icon("pin") + escape(boroughs.get(region.borough)) + '</span>' +
      '<span class="od-nowrap">' + region.members.length + ' 个地点 ' + icon("chevron-right") + '</span></span>' +
      '<span class="district-name">' + escape(region.title) + '</span>' +
      '<span class="district-description od-clamp-2">' + escape(region.description) + '</span>' +
      '<span class="card-tags">' + region.categories.slice(0, 3).map(categoryTag).join("") + '</span></button>';
  }

  function placeRow(place) {
    const category = categories[place.category];
    const index = state.stops.findIndex(stop => stop.id === place.id);
    return '<li><button type="button" class="place-row cat-' + category.css + '" data-action="place" data-id="' + place.id + '">' +
      '<span class="place-cat-icon">' + icon(category.icon) + '</span><span class="place-row-main od-field">' +
      '<span class="place-row-title od-truncate">' + escape(place.title) + '</span>' +
      '<span class="place-en od-truncate">' + escape(place.address || boroughs.get(place.borough)) + '</span></span>' +
      '<span class="place-row-side">' + (index >= 0 ? '<span class="place-trip-count" aria-label="已加入第 ' + (index + 1) + ' 站">' + (index + 1) + '</span>' : '') +
      (state.favoritesIds.has(place.id) ? icon("heart", "heart-mark is-filled") + '<span class="sr-only">已收藏</span>' : '') +
      icon("chevron-right", "chevron") + '</span></button></li>';
  }

  function placeList(items, global = false) {
    return '<ul class="place-list">' + items.slice(0, state.limit).map(placeRow).join("") + '</ul>' +
      (global && items.length > state.limit
        ? '<button type="button" class="secondary-button more-places" data-action="more">再看 ' + Math.min(listBatch, items.length - state.limit) +
          ' 个地点</button><p class="browse-note more-count">已显示 ' + count(state.limit) + ' / ' + count(items.length) + ' 个</p>' : "");
  }


  function overview() {
    if (!places.length && !regions.length) {
      return '<div class="empty-state"><h4>地点目录为空</h4><p>载入地点后，即可搜索、收藏和安排行程。</p></div>';
    }
    if (state.favorites) {
      return '<div class="section-heading"><h3>收藏地点</h3><span class="count-badge">' + count(matches.length) + ' 个</span></div>' +
        (matches.length ? placeList(matches, true) :
          empty("暂无符合条件的收藏", state.favoritesIds.size ? "试试调整搜索与筛选。" : "打开地点详情，点收藏即可在这里找到。", "leave-favorites", "返回探索"));
    }
    const viewingPlaces = state.tab === "places";
    const tab = (key, label) => '<button type="button" data-action="tab" data-id="' + key + '" aria-pressed="' + (state.tab === key) + '">' +
      label + "</button>";
    return '<div class="browse-heading"><div class="segmented browse-tabs" role="group" aria-label="浏览类型">' +
      tab("featured", "精选片区") + tab("places", "全部地点") + "</div></div>" +
      (!viewingPlaces ? (regionResults.length ? '<div class="district-list">' + regionResults.map(clusterCard).join("") + '</div>' :
          empty("没有符合条件的片区", "可查看符合当前筛选的地点，或放宽筛选。", "tab", "查看地点"))
        : matches.length ? placeList(matches, true) :
          empty("没有找到地点", "试试原文名称、路名或更少的筛选条件。", "reset", "重置筛选"));
  }

  function regionView(region) {
    const members = filteredMembers(region);
    return '<header class="view-head">' + backButton("返回片区") +
      '<h3 tabindex="-1">' + escape(region.name) + "</h3>" +
      (region.alias ? '<p class="view-title-en" lang="en">' + escape(region.alias) + '</p>' : '') +
      '<p class="view-description">' + escape(region.description) + '</p></header>' +
      '<div class="section-heading"><h3>片区地点</h3></div>' +
      (members.length ? placeList(members, true) : '<p class="browse-note">当前筛选下没有匹配的片区地点。</p>') +
      '<button class="secondary-button more-places" type="button" data-action="around">浏览地图上的其他地点</button>';
  }

  function placeDetail(place) {
    const category = categories[place.category];
    const favorite = state.favoritesIds.has(place.id);
    const stopIndex = state.stops.findIndex(stop => stop.id === place.id);
    const full = stopIndex < 0 && state.stops.length >= maxStops;
    const { photo, profile } = place;
    const image = photo
      ? '<img class="place-cover-image" src="' + escape(photo.url) + '" alt=""' +
        (photo.position ? ' style="object-position:' + escape(photo.position) + '"' : '') + '>'
      : "";
    const summary = profile?.summary ? '<p class="place-cover-subtitle">' + escape(profile.summary) + '</p>' : "";
    const address = place.address ? '<p class="place-sheet-address">' + icon("pin") + escape(place.address) + '</p>' : "";
    const website = profile?.website ? '<a class="secondary-button place-website" href="' + escape(profile.website) +
      '" target="_blank" rel="noopener noreferrer">官网</a>' : "";
    const photoCredit = photo ? '<p class="place-image-credit"><a href="' + escape(photo.source) +
      '" target="_blank" rel="noopener noreferrer">照片：' + escape(photo.credit) + '</a> · ' +
      (photo.licenseUrl === photo.source ? escape(photo.license) : '<a href="' +
        escape(photo.licenseUrl) + '" target="_blank" rel="noopener noreferrer">' + escape(photo.license) + '</a>') +
      ' · 裁切显示' + (photo.note ? " · " + escape(photo.note) : "") + '</p>' : "";
    return '<header class="place-sheet-header cat-' + category.css + '">' +
      '<div class="place-cover' + (photo ? '' : ' place-cover--text') + '">' + image +
      '<div class="place-cover-copy"><span class="place-cover-tag">' + icon(category.icon) + place.label + '</span>' +
      '<h2 id="place-dialog-title">' + escape(place.title) + '</h2>' + summary + '</div></div>' +
      address + (profile?.visitNote ? '<p class="place-visit-note">' + escape(profile.visitNote) + '</p>' : '') + '</header>' +
      '<div class="detail-actions"><button class="' + (stopIndex < 0 ? 'primary-button' : 'secondary-button place-stop-added') +
      '" type="button" data-action="toggle-stop"' + (full ? " disabled" : "") + '>' +
      icon(stopIndex < 0 ? "plus" : "check") + (stopIndex < 0 ? "加入行程" : "移出行程") + '</button>' +
      website + '<button class="secondary-button place-favorite" type="button" data-action="favorite" aria-label="收藏" aria-pressed="' +
      favorite + '">' + icon("heart") + '</button>' +
      (full ? '<button class="text-button place-see-trip" type="button" data-action="open-trip">查看行程</button>' : '') +
      '</div>' + (full ? '<p class="detail-helper">已选满 6 站。</p>' : '') + photoCredit;
  }

  function renderBrowser({ top = false, focus = "", id = "", heading = false } = {}) {
    const scrolled = content.scrollTop;
    content.innerHTML = state.region ? regionView(state.region) : overview();
    content.scrollTop = top ? 0 : scrolled;
    if (heading) (content.querySelector('h3[tabindex="-1"]') || content).focus({ preventScroll: true });
    if (focus) focusAction(focus, id);
  }

  function renderPlaceSheet({ focus = "" } = {}) {
    if (!state.detail) return;
    const samePlace = placeSheetContent.dataset.placeId === state.detail.id;
    const scrolled = samePlace ? placeSheetContent.scrollTop : 0;
    placeSheetContent.dataset.placeId = state.detail.id;
    placeSheetContent.innerHTML = placeDetail(state.detail);
    placeSheetContent.scrollTop = scrolled;
    if (focus) placeSheetContent.querySelector('[data-action="' + focus + '"]')?.focus({ preventScroll: true });
  }

  function focusAction(action, id) {
    const target = [...content.querySelectorAll("[data-action]")].find(button =>
      button.dataset.action === action && (!id || button.dataset.id === id)
    );
    (target || content).focus({ preventScroll: true });
  }

  function renderControls() {
    $("search-input").placeholder = state.region ? "搜索当前片区的地点或玩法" : "搜索地点、街区或体验";
    $("search-clear").hidden = !$("search-input").value;
    $("favorites-btn").setAttribute("aria-pressed", String(state.favorites));
    $("favorites-count").textContent = count([...state.favoritesIds].filter(id => placeById.has(id) && !study.retired[id]).length);
    $("map-discovery-back").hidden = !state.region;
    $("map-discovery-back").setAttribute("aria-label", state.borough ? "返回行政区" : "回到纽约总览");
    for (const chip of $("interest-filters").children) {
      const key = chip.dataset.interest;
      chip.setAttribute("aria-pressed", String(key ? state.interests.has(key) : !state.interests.size));
    }
  }

  function renderMap() {
    const region = state.region;
    const active = region ? filteredMembers(region) : matches;
    const visibleRegions = region ? [region] : state.favorites ? [] : regionResults;
    const quietOverview = !region && state.tab === "featured" && active === places && !state.favorites;
    const activeIds = !region && active !== dots ? new Set(active.map(place => place.id)) : null;
    const context = region || quietOverview ? dots : activeIds ? dots.filter(place => !activeIds.has(place.id)) : [];
    const preview = !region && active.length > 24
      ? mapPreviewPlaces.filter(place => activeIds ? activeIds.has(place.id) : primaryFilters(place))
      : [];
    const pins = region ? active.filter(place => place.photo || region.featuredIds.has(place.id)) :
      active.length <= 24 ? active : [];
    const trip = itinerary().segments.map(segment => segment.place);
    const canShowLine = trip.length > 1;
    const showTripLine = canShowLine && state.tripLine;
    $("trip-layer-toggle").disabled = !canShowLine;
    $("trip-layer-toggle").setAttribute("aria-pressed", String(showTripLine));
    $("map-context-label").textContent = region ? region.title + " · " + count(active.length) + " 个地点" :
      (state.borough ? boroughs.get(state.borough) : "全市") + " · " + count(matches.length) + " 个匹配地点";
    $("map-floating-note").textContent = showTripLine ? "虚线为行程顺序示意" :
      region ? "放大查看更多地点 · 点击地点查看详情" : "点片区放大 · 拖动地图浏览";
    $("map-floating-note").classList.toggle("has-trip", showTripLine);
    map.render({
      points: quietOverview ? [] : active, context, pins, active: state.detail,
      preview, regionPlaces: region ? active : [],
      selected: region, regions: visibleRegions, trip, showTripLine
    });
  }

  function renderExplore(options) {
    renderBrowser(options);
    renderControls();
    renderMap();
  }

  function setMobileView(view) {
    document.body.classList.toggle("mobile-view-map", view === "map");
    document.body.classList.toggle("mobile-view-list", view === "list");
    for (const button of document.querySelectorAll("[data-mobile-view]")) {
      button.setAttribute("aria-pressed", String(button.dataset.mobileView === view));
    }
  }

  function openRegion(id) {
    const region = regionById.get(id);
    if (!region) return;
    if (!state.region) resultsScroll = content.scrollTop;
    const wasList = document.body.classList.contains("mobile-view-list");
    state.region = region;
    state.favorites = false;
    state.limit = listBatch;
    filterResults();
    setMobileView("map");
    if (wasList) $("explore").scrollIntoView({ block: "start" });
    renderExplore({ top: true });
    map.fit(region.extent, 6);
    $("map-discovery-back").focus({ preventScroll: true });
  }

  function openPlace(id, from) {
    const place = placeById.get(id);
    if (!place || place.replacementId) return;
    placeReturn = from || $("city-map");
    state.detail = place;
    renderMap();
    if (!state.region && from?.closest("#browser-content")) map.fit([place.xy], 13);
    renderPlaceSheet();
    placeDialog.showModal();
    $("place-close").focus({ preventScroll: true });
  }

  function closeRegion(fromMap = false) {
    const regionId = state.region?.id;
    state.region = null;
    renderExplore();
    content.scrollTop = resultsScroll;
    if (fromMap) $("city-map").focus({ preventScroll: true });
    else focusAction("region", regionId);
    fitBorough();
  }

  function fitBorough() {
    if (!state.borough) {
      map.reset();
      return;
    }
    const inBorough = places.filter(place => place.borough === state.borough);
    if (!inBorough.length) return;
    const west = inBorough.reduce((a, b) => a.xy[0] < b.xy[0] ? a : b);
    const east = inBorough.reduce((a, b) => a.xy[0] > b.xy[0] ? a : b);
    const north = inBorough.reduce((a, b) => a.xy[1] < b.xy[1] ? a : b);
    const south = inBorough.reduce((a, b) => a.xy[1] > b.xy[1] ? a : b);
    map.fit([west.xy, east.xy, north.xy, south.xy], 80);
  }

  function resetFilters() {
    clearTimeout(searchTimer);
    state.query = "";
    state.borough = "";
    state.play = "";
    state.interests.clear();
    $("search-input").value = "";
    $("borough-select").value = "";
    $("play-select").value = "";
    filteredAction();
    if (!state.region) map.reset();
  }

  function browserAction(button) {
    const { action, id } = button.dataset;
    switch (action) {
      case "tab":
        state.tab = id || "places";
        state.limit = listBatch;
        renderExplore({ top: true, focus: "tab", id: state.tab });
        break;
      case "region": openRegion(id); break;
      case "place": openPlace(id, button); break;
      case "back": closeRegion(); break;
      case "around":
        state.region = null;
        state.tab = "places";
        renderExplore({ top: true, focus: "tab", id: "places" });
        break;
      case "favorite": {
        const place = state.detail;
        const remove = state.favoritesIds.delete(place.id);
        if (!remove) state.favoritesIds.add(place.id);
        save(savedKey, [...state.favoritesIds]);
        filterResults();
        renderExplore();
        renderPlaceSheet({ focus: action });
        $("place-feedback").textContent = remove ? "已取消收藏" : "已收藏地点";
        break;
      }
      case "toggle-stop": toggleStop(state.detail); break;
      case "open-trip": openTrip(button); break;
      case "leave-favorites":
        state.favorites = false;
        filterResults();
        renderExplore({ top: true });
        $("favorites-btn").focus({ preventScroll: true });
        break;
      case "more": {
        const firstNew = (state.region ? filteredMembers(state.region) : matches)[state.limit];
        state.limit += listBatch;
        renderBrowser({ focus: "place", id: firstNew?.id });
        content.querySelector('[data-id="' + firstNew?.id + '"]')?.scrollIntoView({ block: "nearest" });
        break;
      }
      case "reset":
        resetFilters();
        $("search-input").focus();
        break;
      default: break;
    }
  }


  function toggleStop(place) {
    const index = state.stops.findIndex(stop => stop.id === place.id);
    if (index >= 0) state.stops.splice(index, 1);
    else {
      if (state.stops.length >= maxStops) return;
      state.stops.push({ id: place.id, dwell: categories[place.category].dwell });
    }
    saveTrip();
    renderExplore();
    renderPlaceSheet({ focus: "toggle-stop" });
    renderTrip();
    $("place-feedback").textContent = index >= 0 ? "已移出行程" : "已加入行程第 " + state.stops.length + " 站";
  }

  function renderStorageStatus() {
    $("storage-note").innerHTML = storageAvailable ? icon("check") + " 选择保存在当前浏览器" :
      icon("info") + " 当前窗口无法保存数据，选择仅在本次打开期间保留";
  }

  function minutesLabel(minutes) {
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return [hours ? hours + " 小时" : "", remainder || !hours ? remainder + " 分钟" : ""].filter(Boolean).join(" ");
  }

  function timeLabel(minutes) {
    const day = Math.floor(minutes / 1440);
    const dateTag = day === 1 ? "次日 " : day > 1 ? "第 " + (day + 1) + " 天 " : "";
    const time = Math.floor(minutes % 1440 / 60).toString().padStart(2, "0") + ":" + (minutes % 60).toString().padStart(2, "0");
    return dateTag + time;
  }

  function itinerary() {
    const [hours, minutes] = state.time.split(":").map(Number);
    let start = hours * 60 + minutes;
    const active = state.stops.filter(stop => !study.retired[stop.id]);
    const segments = active.map((stop, index) => {
      if (index) start += betweenStops;
      const end = start + stop.dwell;
      const segment = { ...stop, index, start, end, place: placeById.get(stop.id) };
      start = end;
      return segment;
    });
    return {
      segments,
      total: start - (hours * 60 + minutes),
      available: state.duration === "custom" ? state.hours * 60 : state.duration === "full" ? 480 : 240
    };
  }

  function tripRow(segment, count) {
    const { id, place, index, dwell } = segment;
    const category = categories[place.category];
    return '<li class="trip-item cat-' + category.css + '"><span class="trip-index">' + (index + 1) + '</span>' +
      '<div class="trip-item-main"><h4 class="trip-name">' + escape(place.title) + '</h4><p class="trip-meta">' + escape(boroughs.get(place.borough)) + ' · ' + category.name +
      '</p><div class="trip-controls"><label class="dwell-field"><span>停留</span><select data-trip-dwell="' + id + '" aria-label="第 ' + (index + 1) + ' 站的停留时间">' +
      dwellValues.map(value => '<option value="' + value + '"' + (value === dwell ? " selected" : "") + ">" + value + " 分钟</option>").join("") + '</select></label>' +
      '<button class="trip-control-button" type="button" aria-label="上移第 ' + (index + 1) + ' 站" data-trip-action="up" data-id="' + id + '"' +
      (index === 0 ? " disabled" : "") + '>' + icon("arrow-up") + '</button>' +
      '<button class="trip-control-button" type="button" aria-label="下移第 ' + (index + 1) + ' 站" data-trip-action="down" data-id="' + id + '"' +
      (index === count - 1 ? " disabled" : "") + '>' + icon("arrow-down") + '</button>' +
      '<button class="trip-remove text-button" type="button" aria-label="移除第 ' + (index + 1) + ' 站" data-trip-action="remove" data-id="' + id + '">移除</button></div></div></li>';
  }

  function renderSchedule(route = itinerary()) {
    const { segments, total, available } = route;
    const remaining = available - total;
    $("total-duration").textContent = minutesLabel(total);
    $("available-duration").textContent = minutesLabel(available);
    $("trip-time-status").textContent = remaining < 0 ? "超出可用时长 " + minutesLabel(-remaining) + "。请缩短停留、移除地点或延长可用时间。" :
      remaining === 0 ? "已用完可用时长。" : "演示时间内还剩 " + minutesLabel(remaining) + "。";
    $("trip-time-status").classList.toggle("is-over", remaining < 0);
    $("trip-timeline").innerHTML = segments.map(({ index, start, end, place, dwell }) =>
      '<li class="timeline-item cat-' + categories[place.category].css + '"><span class="timeline-time od-nowrap">' + timeLabel(start) +
      '<small>至 ' + timeLabel(end) + '</small></span><span class="timeline-dot-wrap"><span class="timeline-dot">' + (index + 1) +
      '</span></span><span class="timeline-body od-field"><strong>' + escape(place.title) + '</strong><span>停留 ' +
      minutesLabel(dwell) + (index ? " · 上段缓冲 15 分钟" : "") + '</span></span></li>'
    ).join("");
    $("trip-card").innerHTML = '<div class="card-top"><div class="od-field"><span class="card-brand">Wanderhood</span><span class="card-brand-cn">漫游纽约</span></div>' +
      '<span class="card-stamp">行程演示</span></div><h4>我的纽约行程</h4><p class="card-date">' +
      escape(state.date) + ' · ' + escape(state.time) + ' 纽约本地时间</p>' +
      '<ol class="card-route">' + segments.map(({ index, start, place, dwell }) =>
        '<li class="card-stop cat-' + categories[place.category].css + '"><span class="card-stop-index">' + (index + 1) +
        '</span><span class="od-field"><strong class="card-stop-name">' + escape(place.title) + '</strong><span class="card-stop-meta">' +
        escape(boroughs.get(place.borough)) + ' · ' + escape(place.address || categories[place.category].name) + '</span></span>' +
        '<span class="card-stop-meta od-field"><span class="od-nowrap">' + timeLabel(start) + '</span><span class="od-nowrap">' + dwell + ' 分钟</span></span></li>'
      ).join("") + '</ol><div class="card-footer"><span>' + segments.length + ' 站 · ' + minutesLabel(total) + '</span><span>时间待确认</span></div>' +
      '<p class="card-note">站间缓冲为 15 分钟示意。到访前请核实交通、入口和开放时间。' +
      (remaining < 0 ? ' 当前超出可用时长 ' + minutesLabel(-remaining) + '。' : '') + '</p>';
  }

  function renderTrip() {
    const route = itinerary();
    $("explore-trip-count").textContent = state.stops.length;
    $("explore-trip-count").hidden = !state.stops.length;
    $("trip-count-label").textContent = state.stops.length + " / " + maxStops + " 站";
    $("trip-empty").hidden = Boolean(state.stops.length);
    $("trip-content").hidden = !state.stops.length;
    const retired = state.stops.filter(stop => study.retired[stop.id]);
    $("trip-list").innerHTML = route.segments.map(segment => tripRow(segment, route.segments.length)).join("") +
      retired.map(({ id }) => {
        const place = placeById.get(id);
        const successor = placeById.get(study.sameAddressSuccessors?.[id]);
        const notice = successor ? '原店已停业，该地址现为 ' + escape(successor.title) + '。' : '旧址已迁出，不计入路线。';
        return '<li class="trip-item trip-item-moved"><span class="trip-index">' + icon("pin") +
          '</span><div class="trip-item-main"><h4 class="trip-name">' + escape(place.title) +
          '</h4><p class="trip-meta">' + notice + '</p>' +
          '<button class="secondary-button small" type="button" data-trip-action="replace" data-id="' + id + '">' +
          (successor ? '换成现店' : '换成新址') + '</button>' +
          '<button class="trip-remove text-button" type="button" data-trip-action="remove" data-id="' + id + '">移除</button></div></li>';
      }).join("");
    $("show-trip-map").disabled = !route.segments.length;
    renderStorageStatus();
    renderSchedule(route);
    if (!state.stops.length) $("clear-confirm").hidden = true;
  }

  function syncSettings() {
    $("trip-date").value = state.date;
    $("trip-time").value = state.time;
    $("custom-hours").value = state.hours;
    $("custom-hours-wrap").hidden = state.duration !== "custom";
    for (const button of $("duration-modes").children) {
      button.setAttribute("aria-pressed", String(button.dataset.duration === state.duration));
    }
  }

  function openTrip(trigger) {
    dialogTrigger = trigger;
    $("clear-confirm").hidden = true;
    $("hours-error").hidden = true;
    $("custom-hours").removeAttribute("aria-invalid");
    syncSettings();
    renderTrip();
    if (!tripDialog.open) tripDialog.showModal();
    tripDialog.querySelector(".trip-scroll").scrollTop = 0;
    $("trip-close").focus();
  }

  function focusStop(id, preferred) {
    const buttons = [...$("trip-list").querySelectorAll("[data-trip-action]")];
    const target = buttons.find(b => b.dataset.id === id && b.dataset.tripAction === preferred && !b.disabled) ||
      buttons.find(b => b.dataset.id === id && !b.disabled) ||
      buttons.find(b => !b.disabled) || $("empty-explore-btn");
    target.focus({ preventScroll: true });
  }

  function editTrip(button) {
    const { id, tripAction } = button.dataset;
    const index = state.stops.findIndex(stop => stop.id === id);
    if (index === -1) return;
    let focusId = id;
    if (tripAction === "remove") {
      state.stops.splice(index, 1);
      focusId = state.stops[Math.min(index, state.stops.length - 1)]?.id;
    } else if (tripAction === "replace") {
      const replacement = study.retired[id];
      if (!replacement || !placeById.has(replacement)) return;
      if (state.stops.some(stop => stop.id === replacement)) state.stops.splice(index, 1);
      else state.stops[index] = { ...state.stops[index], id: replacement };
      focusId = replacement;
    } else {
      const ordered = state.stops.filter(stop => !study.retired[stop.id]);
      const position = ordered.indexOf(state.stops[index]);
      const neighbor = ordered[position + (tripAction === "up" ? -1 : 1)];
      if (position < 0 || !neighbor) return;
      const next = state.stops.indexOf(neighbor);
      [state.stops[index], state.stops[next]] = [state.stops[next], state.stops[index]];
    }
    saveTrip();
    renderExplore();
    renderTrip();
    focusStop(focusId, tripAction);
  }

  function showExploreOnMap(fitTrip) {
    jumpToMap = true;
    tripDialog.close();
    if (placeDialog.open) {
      placeReturn = null;
      placeDialog.close();
    }
    setMobileView("map");
    if (fitTrip && state.region) {
      state.region = null;
      renderExplore({ top: true });
    }
    if (fitTrip) map.fit(itinerary().segments.map(({ place }) => place.xy), 22);
    $("explore").scrollIntoView({ block: "start" });
    $("city-map").focus({ preventScroll: true });
  }


  // Stable containers handle actions for both initial and subsequently rendered controls.
  for (const container of [content, placeSheetContent]) {
    container.addEventListener("click", event => {
      const button = event.target.closest("button[data-action]");
      if (button) browserAction(button);
    });
  }
  $("map-discovery-back").addEventListener("click", () => closeRegion(true));
  $("place-close").addEventListener("click", () => placeDialog.close());
  placeDialog.addEventListener("click", event => {
    if (event.target === placeDialog) placeDialog.close();
  });
  placeDialog.addEventListener("close", () => {
    const id = state.detail?.id;
    state.detail = null;
    $("place-feedback").textContent = "";
    renderMap();
    if (!placeReturn) return;
    const origin = placeReturn;
    placeReturn = null;
    requestAnimationFrame(() => {
      if (placeDialog.open || tripDialog.open) return;
      const target = origin.isConnected ? origin : origin.dataset.mapPlace
        ? $("city-map").querySelector('[data-map-place="' + id + '"]')
        : content.querySelector('[data-action="place"][data-id="' + id + '"]');
      (target?.getClientRects().length ? target : $("city-map")).focus({ preventScroll: true });
    });
  });
  function updateSearch() {
    state.query = $("search-input").value;
    if (!state.region && !state.favorites && state.query.trim()) state.tab = "places";
    filteredAction();
  }
  $("search-input").addEventListener("input", () => {
    clearTimeout(searchTimer);
    $("search-clear").hidden = !$("search-input").value;
    searchTimer = setTimeout(updateSearch, 110);
  });
  $("search-input").addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return;
    clearTimeout(searchTimer);
    updateSearch();
  });
  $("search-clear").addEventListener("click", () => {
    clearTimeout(searchTimer);
    $("search-input").value = "";
    updateSearch();
    $("search-input").focus();
  });
  $("borough-select").addEventListener("change", event => {
    state.borough = event.target.value;
    state.region = null;
    filteredAction();
    fitBorough();
  });
  $("play-select").addEventListener("change", event => {
    state.play = event.target.value;
    filteredAction();
  });
  $("interest-filters").addEventListener("click", event => {
    const target = event.target.closest("[data-interest]");
    if (!target) return;
    const key = target.dataset.interest;
    if (!key) state.interests.clear();
    else if (!state.interests.delete(key)) state.interests.add(key);
    filteredAction();
  });
  $("reset-filters").addEventListener("click", resetFilters);
  $("favorites-btn").addEventListener("click", () => {
    state.favorites = !state.favorites;
    state.region = null;
    state.limit = listBatch;
    filterResults();
    renderExplore({ top: true });
  });
  for (const button of document.querySelectorAll("[data-mobile-view]")) {
    button.addEventListener("click", () => {
      setMobileView(button.dataset.mobileView);
      document.querySelector('[data-mobile-view][aria-pressed="false"]')?.focus({ preventScroll: true });
    });
  }
  $("trip-layer-toggle").addEventListener("click", () => {
    state.tripLine = !state.tripLine;
    renderMap();
  });

  $("explore-trip-btn").addEventListener("click", event => openTrip(event.currentTarget));
  $("trip-close").addEventListener("click", () => tripDialog.close());
  tripDialog.addEventListener("click", event => {
    if (event.target === tripDialog) tripDialog.close();
  });
  tripDialog.addEventListener("close", () => {
    if (jumpToMap) {
      jumpToMap = false;
      return;
    }
    if (placeDialog.open) {
      renderPlaceSheet();
      const action = placeSheetContent.querySelector('[data-action="open-trip"]') ||
        placeSheetContent.querySelector('[data-action="toggle-stop"]:not(:disabled)');
      (action || $("place-close")).focus({ preventScroll: true });
      return;
    }
    const fallback = $("explore-trip-btn");
    const target = dialogTrigger?.getClientRects().length ? dialogTrigger : fallback;
    target.focus({ preventScroll: true });
  });
  $("empty-explore-btn").addEventListener("click", () => showExploreOnMap(false));
  $("show-trip-map").addEventListener("click", () => showExploreOnMap(true));
  $("trip-list").addEventListener("click", event => {
    const button = event.target.closest("[data-trip-action]");
    if (button) editTrip(button);
  });
  $("trip-list").addEventListener("change", event => {
    const id = event.target.dataset.tripDwell;
    if (!id) return;
    const stop = state.stops.find(record => record.id === id);
    const minutes = Number(event.target.value);
    if (!stop || !dwellValues.includes(minutes)) return;
    stop.dwell = minutes;
    saveTrip();
    renderSchedule();
  });
  $("duration-modes").addEventListener("click", event => {
    const target = event.target.closest("button[data-duration]");
    if (!target) return;
    state.duration = target.dataset.duration;
    $("hours-error").hidden = true;
    $("custom-hours").removeAttribute("aria-invalid");
    syncSettings();
    saveTrip();
    renderSchedule();
    if (state.duration === "custom") $("custom-hours").focus({ preventScroll: true });
  });
  for (const key of ["date", "time"]) {
    $("trip-" + key).addEventListener("change", event => {
      if (!event.target.value) {
        event.target.value = state[key];
        return;
      }
      state[key] = event.target.value;
      saveTrip();
      renderSchedule();
    });
  }
  function updateHours() {
    const field = $("custom-hours");
    const valid = validHours(field.valueAsNumber);
    $("hours-error").hidden = valid;
    if (!valid) {
      field.setAttribute("aria-invalid", "true");
      $("hours-error").textContent = "请输入 1–12 小时，可按半小时调整。暂用 " + state.hours + " 小时。";
      return;
    }
    field.removeAttribute("aria-invalid");
    state.hours = field.valueAsNumber;
    saveTrip();
    renderSchedule();
  }
  $("custom-hours").addEventListener("change", updateHours);
  $("custom-hours").addEventListener("keydown", event => {
    if (event.key === "Enter") updateHours();
  });
  $("clear-trip").addEventListener("click", () => {
    $("clear-confirm").hidden = false;
    $("cancel-clear").focus();
  });
  $("cancel-clear").addEventListener("click", () => {
    $("clear-confirm").hidden = true;
    $("clear-trip").focus();
  });
  $("confirm-clear").addEventListener("click", () => {
    state.stops.length = 0;
    saveTrip();
    renderExplore();
    renderTrip();
    $("empty-explore-btn").focus();
  });
  $("print-trip").addEventListener("click", () => window.print());

  $("borough-select").add(new Option("全部行政区", ""));
  for (const [id, name] of boroughs) $("borough-select").add(new Option(name, id));
  $("play-select").add(new Option("全部玩法", ""));
  for (const label of playOptions) $("play-select").add(new Option(label, label));
  $("interest-filters").innerHTML = '<button type="button" class="interest-chip" data-interest="" aria-pressed="true">全部</button>' +
    Object.entries(categories).map(([key, category]) =>
      '<button type="button" class="interest-chip cat-' + category.css + '" data-interest="' + key + '" aria-pressed="false">' +
      icon(category.icon) + '<span>' + category.name + '</span></button>'
    ).join("");
  filterResults();
  renderExplore();
  syncSettings();
  renderTrip();
})();

