/* Camera coordinates use the 402 × 874 design frame at the citywide scale.
   XYZ providers and POIs share the same Web Mercator projection. */
window.createCityMap = function createCityMap({places, stickers, tileUrl, mapImageUrl, onPlace, onViewport, onTileError}) {
  const surface = document.querySelector("#map");
  const geography = document.querySelector("#geography");
  const markers = document.querySelector("#markers");
  const controls=document.querySelectorAll("#home-controls :is(.menu, .credit, .map-buttons, #place-filters)");
  let controlBounds=[];
  function measureControls(){
    const origin=surface.getBoundingClientRect();
    controlBounds=[];
    for(const control of controls){
      const rect=control.getBoundingClientRect();
      if(rect.width && rect.height)controlBounds.push({
        left:rect.left-origin.left,right:rect.right-origin.left,
        top:rect.top-origin.top,bottom:rect.bottom-origin.top
      });
    }
  }
  function refreshControls(){
    measureControls();
    schedule();
  }
  let routeFooter=0;
  const sheetObserver=new ResizeObserver(([entry])=>measureRouteSheet(entry.target));
  function measureRouteSheet(sheet){
    // End the provider image just above the panel so its printed credits stay visible.
    routeFooter=sheet.classList.contains("plan-editor")?0:surface.clientHeight-sheet.offsetTop+6;
    schedule();
  }
  function watchRouteSheet(sheet){
    sheetObserver.disconnect();
    routeFooter=0;
    if(!sheet || (!mapImageUrl && !sheet.classList.contains("walk-sheet")))return;
    measureRouteSheet(sheet);
    sheetObserver.observe(sheet);
  }
  const width = 402, height = 874, pixelsPerWorld = 244800;
  const mercatorY = lat => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
  const originX = (-74.259 + 180) / 360 - 15 / pixelsPerWorld;
  const originY = mercatorY(40.916) - 251 / pixelsPerWorld;
  const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
  const project = p => [((p.longitude + 180) / 360 - originX) * pixelsPerWorld,
    (mercatorY(p.latitude) - originY) * pixelsPerWorld];
  const [[west,south],[east,north]]=window.WanderhoodStudy.cityBounds;
  const [left,top]=project({longitude:west,latitude:north});
  const [right,bottom]=project({longitude:east,latitude:south});
  const city = () => ({x:(left+right)/2,y:(top+bottom)/2,z:1});
  let camera = city(), saved = null, route = null, request = 0;
  let routeOverviewZoom = 1;
  let activeRouteStop = null;
  const buttonCache = new Map(), tiles = new Map(), pointers = new Map();
  const projected=new WeakMap();
  const pinAppearances=new WeakMap();
  function pinAppearance(place){
    let appearance=pinAppearances.get(place);
    if(!appearance){
      appearance={size:.85+Math.random()*.4,tilt:-50+Math.random()*100};
      pinAppearances.set(place,appearance);
    }
    return appearance;
  }
  function placePoint(p){
    let entry=projected.get(p);
    if(!entry||entry.lon!==p.longitude||entry.lat!==p.latitude){
      entry={lon:p.longitude,lat:p.latitude,xy:project(p)};projected.set(p,entry);
    }
    return entry.xy;
  }
  let labelId=0;
  function categoryLabel(category){
    const ns="http://www.w3.org/2000/svg", id="label-arc-"+(++labelId);
    const svg=document.createElementNS(ns,"svg");
    svg.setAttribute("viewBox","0 0 100 100");svg.setAttribute("class","sticker-title");svg.setAttribute("aria-hidden","true");
    const arc=document.createElementNS(ns,"path");
    // The photo rim and this baseline share the (50, 50) centre at every zoom.
    arc.id=id;arc.setAttribute("d","M 18.82 68 A 36 36 0 1 1 81.18 68");arc.setAttribute("fill","none");
    const text=document.createElementNS(ns,"text"),label=document.createElementNS(ns,"textPath");
    label.setAttribute("href","#"+id);label.setAttribute("startOffset","50%");label.setAttribute("text-anchor","middle");label.textContent=category;
    if(category.length>10){
      text.setAttribute("font-size",String(Math.min(16,230/category.length)));
      label.setAttribute("textLength",String(Math.min(141,category.length*8)));
      label.setAttribute("lengthAdjust","spacingAndGlyphs");
    }
    text.append(label);svg.append(arc,text);return svg;
  }
  let dragged = false, lastTap = null, tapPlace=null;
  const hitPositions=new Map();
  const nearbyHidden=new Map();
  let viewportWidth=surface.clientWidth,viewportHeight=surface.clientHeight;
  const fit = () => Math.min(viewportWidth/(right-left),viewportHeight/(bottom-top));
  const markerFit = () => Math.min(viewportWidth/width,viewportHeight/height);
  const scale = () => fit() * camera.z;
  const allPlacesGrid=createStickerGrid(places,placePoint);
  let stickerGrid=allPlacesGrid;
  let preferredCategory=null,likedFocus=null;
  function filterCategories(categories){
    likedFocus=null;
    // Choose representatives from matching places even in crowded cells.
    stickerGrid=categories.size
      ? createStickerGrid(places.filter(place=>categories.has(place.category)),placePoint)
      : allPlacesGrid;
    preferredCategory=categories.size>1?[...categories].at(-1):null;
    schedule();
  }
  function nearbyCells(depth){
    const dx=viewportWidth/2/scale(),dy=viewportHeight/2/scale();
    return stickerGrid.visible(depth,camera.x-dx,camera.y-dy,camera.x+dx,camera.y+dy);
  }
  function point(x,y) {
    return [(x-camera.x)*scale()+viewportWidth/2,(y-camera.y)*scale()+viewportHeight/2];
  }
  let gestureBounds;
  function local(event) {
    const rect = pointers.size && gestureBounds ? gestureBounds : surface.getBoundingClientRect();
    return [event.clientX-rect.left,event.clientY-rect.top];
  }
  function schedule() { if (!request) request = requestAnimationFrame(draw); }
  const reducedMotion=matchMedia("(prefers-reduced-motion: reduce)");
  let motion=null;
  function zoomTarget(start,factor,from,to=from){
    const z=clamp(start.z*factor,1,128),cx=viewportWidth/2,cy=viewportHeight/2;
    // Recenter once when zooming back to the overview. Pinch ratios can
    // accumulate a small rounding error on a round trip to zoom level 1.
    if(start.z>1 && factor<1 && z<=1+1e-12 && !route && !inspectedId)return city();
    return {z,x:start.x+(from[0]-cx)/(fit()*start.z)-(to[0]-cx)/(fit()*z),
              y:start.y+(from[1]-cy)/(fit()*start.z)-(to[1]-cy)/(fit()*z)};
  }
  function glide(target,duration,kind){
    target.x=clamp(target.x,left,right);target.y=clamp(target.y,top,bottom);
    if(reducedMotion.matches){camera=target;motion=null;}
    else motion={start:{...camera},target,time:performance.now(),duration,kind};
    schedule();
  }
  function smoothZoom(factor,pivot){
    const start=motion?.kind==="zoom"?motion.target:camera;
    glide(zoomTarget(start,factor,pivot),145,"zoom");
  }
  function advance(time){
    if(!motion)return;
    if(surface.inert && motion.kind!=="inspect"){motion=null;return;}
    const {start,target,duration}=motion;
    const t=clamp((time-motion.time)/duration,0,1);
    if(t===1){camera=target;motion=null;return;}
    const weight=1-(1-t)**3;
    // Interpolate inverse scale so the point under the zoom gesture stays anchored.
    camera={x:start.x+(target.x-start.x)*weight,y:start.y+(target.y-start.y)*weight,
            z:1/((1-weight)/start.z+weight/target.z)};
    schedule();
  }
  function paintTiles() {
    const z = clamp(Math.round(Math.log2(pixelsPerWorld*scale()/256)),0,19);
    const count = 2**z, unit = pixelsPerWorld/count, used = new Set();
    const left = camera.x-surface.clientWidth/2/scale(), top = camera.y-surface.clientHeight/2/scale();
    const startX = Math.floor((originX+left/pixelsPerWorld)*count);
    const startY = Math.floor((originY+top/pixelsPerWorld)*count);
    for(let y=startY;y<=startY+Math.ceil(surface.clientHeight/scale()/unit)+1;y++) {
      for(let x=startX;x<=startX+Math.ceil(surface.clientWidth/scale()/unit)+1;x++) {
        const key = [z,x,y].join("/"); used.add(key);
        let img = tiles.get(key);
        if(!img) {
          img = document.createElement("img"); img.alt="";
          img.addEventListener("error",()=>{if(!tileFailure){tileFailure=true;onTileError?.();}});
          img.src = tileUrl.replace("{z}",z).replace("{x}",x).replace("{y}",y);
          geography.append(img); tiles.set(key,img);
        }
        const [sx,sy] = point(x*unit-originX*pixelsPerWorld,y*unit-originY*pixelsPerWorld);
        Object.assign(img.style,{left:sx+"px",top:sy+"px",width:unit*scale()+0.5+"px",height:unit*scale()+0.5+"px"});
      }
    }
    for(const [key,img] of tiles) if(!used.has(key)){img.remove();tiles.delete(key);}
  }
  const photoMap = geography.querySelector(".city-overview");
  Object.assign(photoMap.style,{inset:"auto",left:"0",top:"0",width:width+"px",height:height+"px",transformOrigin:"0 0"});
  const paintOffline = window.createOfflineStreets(geography, schedule,{originX,originY,pixelsPerWorld});
  // Reuse only images visited in this open map. The map still uses the provider's
  // complete, labelled image at each settled camera position.
  const recentViews=new Map(),inFlight=new Map();
  let snapshot,snapshotTimer,requestedView="";
  function showSnapshot(img,frame,animate){
    if(snapshot?.img!==img){
      snapshot?.img.remove();
      geography.insertBefore(img,routeInk);
    }
    const {w,h,cameraScale,worldScale}=frame;
    Object.assign(img.style,{width:w+"px",height:h+"px",left:"0",top:"0",transformOrigin:"0 0"});
    const view={...frame,img,arriving:animate && !reducedMotion.matches,noticeHeight:Math.ceil(25*cameraScale/worldScale)};
    snapshot=view;
    surface.parentElement.style.setProperty("--provider-band",view.noticeHeight+"px");
    surface.style.setProperty("--provider-footer",frame.footer+"px");
    if(view.arriving)img.animate([{opacity:0},{opacity:1}],{duration:150}).onfinish=()=>{
      if(snapshot===view){view.arriving=false;schedule();}
    };
    schedule();
  }
  function paintSnapshot(){
    // The home controls clear the printed credits. Only the route sheet needs a footer.
    const footer=route?Math.min(routeFooter,viewportHeight-1):0;
    const sw=viewportWidth,sh=viewportHeight-footer;
    if(!sw||!sh)return "hidden";
    let streetMode="base";
    if(snapshot){
      const [x,y]=point(snapshot.x,snapshot.y),ratio=scale()/snapshot.worldScale;
      const w=snapshot.w*ratio,h=snapshot.h*ratio;
      const left=x-w/2,top=y-h/2;
      const zoomChange=Math.abs(Math.log2(scale()/snapshot.cameraScale));
      // During camera movement the local streets follow the fingers. Show the
      // provider image only at its requested viewport so its footer never drifts.
      // Rounding the requested image to whole pixels is magnified on wide screens.
      const tolerance=Math.max(1.5,ratio/4+.05);
      const aligned=zoomChange<.015 && Math.abs(left)<tolerance && Math.abs(top)<tolerance
        && Math.abs(left+w-sw)<tolerance && Math.abs(top+h-sh)<tolerance;
      snapshot.img.hidden=!aligned;
      surface.classList.toggle("has-provider-image",aligned);
      if(aligned){
        snapshot.img.style.transform="translate3d("+left+"px,"+top+"px,0) scale("+ratio+")";
        if(!footer && !snapshot.arriving){
          streetMode="hidden";
        }
      }
    }
    // One complete provider image covers the viewport at an integer Mercator zoom.
    const z=clamp(Math.floor(Math.log2(pixelsPerWorld*scale()/256*Math.min(640/sw,640/sh))),0,19);
    const worldScale=256*2**z/pixelsPerWorld;
    const w=clamp(Math.round(sw*worldScale/scale()),1,640),h=clamp(Math.round(sh*worldScale/scale()),1,640);
    const [lon,lat]=coordinatesAt([sw/2,sh/2]);
    const query=new URLSearchParams({lon:lon.toFixed(6),lat:lat.toFixed(6),zoom:z,width:w,height:h}).toString();
    if(pointers.size || motion){
      clearTimeout(snapshotTimer);requestedView="";
      return streetMode;
    }
    if(query===requestedView)return streetMode;
    clearTimeout(snapshotTimer);requestedView=query;
    const frame={query,x:camera.x,y:camera.y-footer/(2*scale()),w,h,worldScale,cameraScale:scale(),footer};
    const visited=recentViews.get(query);
    if(visited){
      recentViews.delete(query);recentViews.set(query,visited);
      showSnapshot(visited,frame,false);
      return streetMode;
    }
    function loadView(){
      let request=inFlight.get(query);
      if(!request){
        request=new Promise((resolve,reject)=>{
          const img=new Image();img.alt="";img.decoding="async";
          img.onload=()=>resolve(img);img.onerror=reject;
          img.src=mapImageUrl+"?"+query;
        }).then(img=>{
          recentViews.set(query,img);
          if(recentViews.size>6)recentViews.delete(recentViews.keys().next().value);
          return img;
        }).finally(()=>inFlight.delete(query));
        inFlight.set(query,request);
      }
      request.then(img=>{
        if(requestedView===query)showSnapshot(img,frame,true);
      }).catch(()=>{if(requestedView===query)onTileError?.();});
    }
    snapshotTimer=setTimeout(loadView,300);
    return streetMode;
  }
  // Register the design fixture's line and stops in the same 402 × 874 frame.
  const westFramePoint = (x,y) => [250.4+(x-width/2)/2.5,398.8+(y-height/2)/2.5];
  const westRoute = {square:westFramePoint(205,435),island:westFramePoint(122,393),highline:westFramePoint(155,296)};
  let sampleRoute = false;
  const routeInk = document.createElement("div");
  routeInk.className="sample-route";routeInk.hidden=true;
  routeInk.innerHTML='<img src="assets/west-walk.svg" alt="">';
  geography.append(routeInk);
  // Paths live in projected map coordinates. Updating a single transform keeps
  // overlays and numbered pins aligned throughout a pan or pinch.
  const ns="http://www.w3.org/2000/svg";
  const overlay=document.createElementNS(ns,"svg"),world=document.createElementNS(ns,"g");
  const sharedLines=document.createElementNS(ns,"g"),itineraryLine=document.createElementNS(ns,"path");
  const routeConnectors=document.createElementNS(ns,"path");
  routeConnectors.classList.add("route-connectors");
  overlay.classList.add("map-lines");overlay.setAttribute("aria-hidden","true");
  const sketch=document.createElementNS(ns,"path");
  sketch.classList.add("sketch-line");
  world.append(sharedLines,routeConnectors,itineraryLine,sketch);overlay.append(world);surface.insertBefore(overlay,markers);
  // Older saved trips can still include a hand-drawn path.
  function setSketch(coords=[]){
    sketch.setAttribute("d",linePath({type:"LineString",coordinates:coords}));
  }
  function coordinatesAt(pos){
    const x=camera.x+(pos[0]-viewportWidth/2)/scale(),y=camera.y+(pos[1]-viewportHeight/2)/scale();
    return [(originX+x/pixelsPerWorld)*360-180,Math.atan(Math.sinh(Math.PI*(1-2*(originY+y/pixelsPerWorld))))*180/Math.PI];
  }
  function linePath(geometry){
    if(!geometry)return "";
    const lines=geometry.type==="LineString"?[geometry.coordinates]:geometry.coordinates;
    return lines.map(line=>line.map(([longitude,latitude],i)=>
      (i?"L":"M")+project({longitude,latitude}).join(",")).join(" ")).join(" ");
  }
  function setLines(collection){
    const fragment=document.createDocumentFragment();
    for(const feature of collection.features){
      const path=document.createElementNS(ns,"path");
      path.setAttribute("d",linePath(feature.geometry));fragment.append(path);
    }
    sharedLines.replaceChildren(fragment);
  }
  function setRouteGeometry(geometry,kind){
    itineraryLine.setAttribute("d",linePath(geometry));
    itineraryLine.setAttribute("class",kind==="walking"?"walking-line":"preview-line");
    const connectors=[];
    if(kind==="walking" && geometry?.type==="LineString" && geometry.coordinates.length>1 && route?.length){
      const points=geometry.coordinates.map(([longitude,latitude])=>project({longitude,latitude}));
      let previousPosition=0;
      route.forEach((place,index)=>{
        let anchor=points[0];
        if(index===route.length-1)anchor=points[points.length-1];
        else if(index>0){
          const [px,py]=placePoint(place);
          let nearestDistance=Infinity;
          let nearestPosition=previousPosition;
          for(let segment=Math.floor(previousPosition);segment<points.length-1;segment++){
            const [ax,ay]=points[segment], [bx,by]=points[segment+1];
            const dx=bx-ax,dy=by-ay,lengthSquared=dx*dx+dy*dy;
            const minimum=Math.max(0,previousPosition-segment);
            const fraction=clamp(lengthSquared?((px-ax)*dx+(py-ay)*dy)/lengthSquared:0,minimum,1);
            const candidate=[ax+fraction*dx,ay+fraction*dy];
            const distance=(px-candidate[0])**2+(py-candidate[1])**2;
            if(distance<nearestDistance){
              nearestDistance=distance;anchor=candidate;
              // Preserve stop order when the route doubles back on itself.
              nearestPosition=segment+fraction;
            }
          }
          previousPosition=nearestPosition;
        }
        const original=placePoint(place);
        if(Math.hypot(original[0]-anchor[0],original[1]-anchor[1])>1e-8){
          connectors.push("M"+original.join(",")+" L"+anchor.join(","));
        }
      });
    }
    routeConnectors.setAttribute("d",connectors.join(" "));
    schedule();
  }
  let viewportKey="",viewportTimer, tileFailure=false;
  function updateViewport(){
    if(!tileUrl || !onViewport)return;
    const z=clamp(Math.round(Math.log2(pixelsPerWorld*scale()/256)),0,19);
    const dx=surface.clientWidth/2/scale(),dy=surface.clientHeight/2/scale();
    const lon=x=>(originX+x/pixelsPerWorld)*360-180;
    const lat=y=>Math.atan(Math.sinh(Math.PI*(1-2*(originY+y/pixelsPerWorld))))*180/Math.PI;
    const bbox=[lon(camera.x-dx),lat(camera.y+dy),lon(camera.x+dx),lat(camera.y-dy)];
    const key=z+":"+bbox.map(v=>v.toFixed(5)).join(",");
    if(key===viewportKey)return;
    viewportKey=key;clearTimeout(viewportTimer);viewportTimer=setTimeout(()=>onViewport(z,bbox),250);
  }
  function draw(time) {
    request = 0;
    advance(time);
    surface.classList.toggle("moving",!!motion || pointers.size>0);
    camera.x = clamp(camera.x,left,right); camera.y = clamp(camera.y,top,bottom);
    const [originLeft,originTop]=point(0,0);
    world.setAttribute("transform",`translate(${originLeft} ${originTop}) scale(${scale()})`);
    const routeWidth = clamp(2 * Math.sqrt(camera.z / routeOverviewZoom), 1, 6);
    itineraryLine.style.setProperty("--route-width", routeWidth + "px");
    routeConnectors.style.setProperty("--connector-width",clamp(routeWidth*.55,.8,2.5)+"px");
    const overview=!route && camera.z<=1.7,zoomed=camera.z>1+1e-12;
    const classes=surface.parentElement.classList;
    if(classes.contains("citywide")!==overview || classes.contains("zoomed")!==zoomed){
      classes.toggle("citywide",overview);
      classes.toggle("zoomed",zoomed);
      measureControls();
    }
    if(!overview)updateViewport();
    if(tileUrl && !overview){
      photoMap.hidden=true;
      paintOffline(camera,scale(),viewportWidth,viewportHeight,false,"hidden",false);
      paintTiles();
    }
    else {
      const [x,y]=point(0,0);
      photoMap.hidden=false;
      photoMap.style.transform="translate3d("+x+"px,"+y+"px,0) scale("+scale()+")";
      if(overview){
        clearTimeout(snapshotTimer);requestedView="";
        if(snapshot)snapshot.img.hidden=true;
        surface.classList.remove("has-provider-image");
      }
      const mode=overview?"overview":mapImageUrl?paintSnapshot():"base";
      paintOffline(sampleRoute && camera.z===2.5?{...camera,z:1}:camera,scale(),viewportWidth,viewportHeight,!overview && !!stickers,mode,!!motion||pointers.size>0);
    }
    routeInk.hidden=!sampleRoute;
    if(sampleRoute){
      const [x,y]=point(...westFramePoint(121,295));
      routeInk.style.transform="translate("+x+"px,"+y+"px) scale("+scale()/2.5+")";
    }
    const needed = new Set();
    const routeIds = route && new Map(route.map((p,i)=>[p.id,i+1]));
    const level=Math.log2(camera.z);
    const baseDiameter=46+12*level;
    const visible=[];
    const depth=Math.floor(level);
    const maxDiameter=Math.min(viewportWidth,viewportHeight)<=600?68:84;
    const placed=[];
    nearbyHidden.clear();
    const cells=route ? route.map(place=>({place})) : nearbyCells(depth);
    // Keep the requested pin accessible even for shared coordinates or a filtered category.
    if(!route && likedFocus){
      if(!inspectedId && !motion && camera.z<likedFocus.z)likedFocus=null;
      else if(camera.z>=likedFocus.z){
        const place=likedFocus.place;
        const index=cells.findIndex(cell=>cell.members.some(member=>member.place===place));
        if(index<0)cells.push({place});
        else cells[index]={...cells[index],place};
      }
    }
    for(const cell of cells){
      const p=cell.place;
      let [x,y]=placePoint(p);
      if(sampleRoute)[x,y]=westRoute[p.id];
      const [sx,sy]=point(x,y);
      const margin=route?30:0;
      if(sx < -margin || sy < -margin || sx>viewportWidth+margin || sy>viewportHeight+margin)continue;
      visible.push({p,sticker:stickers?.[p.id],sx,sy,x,y,count:cell.members?.length || 1});
    }
    // Keep existing pins first so a new grid level doesn't reshuffle the whole screen.
    const priorityId=inspectedId ?? likedFocus?.place.id;
    if(!route)visible.sort((a,b)=>Number(b.p.id===priorityId)-Number(a.p.id===priorityId)
      || Number(buttonCache.has(b.p.id))-Number(buttonCache.has(a.p.id)));
    // Give the most recently selected category a spot before existing pins fill the screen.
    if(!route && preferredCategory){
      const index=visible.findIndex(entry=>entry.p.category===preferredCategory);
      if(index>0)visible.unshift(...visible.splice(index,1));
    }
    preferredCategory=null;
    for(const entry of visible){
      const {p,sticker,x,y,sx,sy,count}=entry;
      const distance=Math.hypot((sx-viewportWidth/2)/viewportWidth,(sy-viewportHeight/2)/viewportHeight);
      const focus=Math.exp(-10*distance*distance);
      const appearance=pinAppearance(p);
      const naturalSize=markerFit()*(baseDiameter+(6+14*(1-Math.exp(-level)))*focus)*stickerDensityScale(count)*appearance.size;
      const size=Math.min(naturalSize,maxDiameter);
      if(snapshot && !snapshot.img.hidden){
        const band=snapshot.noticeHeight,r=route?18:size*.58;
        const imageBottom=viewportHeight-snapshot.footer;
        const crossesLogo=sy+r>imageBottom-.85*band && sx-r<2.8*band;
        const crossesNotice=sy+r>imageBottom-.55*band && sx+r>viewportWidth-5.6*band;
        if(sy-r<imageBottom && (crossesLogo || crossesNotice))continue;
      }
      if(!route){
        // Include the curved label, touch target and breathing room around each photo.
        const extent=Math.max(22,size*.58);
        if(p.id!==inspectedId && controlBounds.some(box=>sx+extent>box.left && sx-extent<box.right
          && sy+extent>box.top && sy-extent<box.bottom))continue;
        const radius=Math.max(44,extent+14);
        const neighbor=placed.find(pin=>(pin.sx-sx)**2+(pin.sy-sy)**2<(pin.radius+radius)**2);
        if(neighbor){
          if(depth===7){
            const group=nearbyHidden.get(neighbor.id) || [];
            group.push(p,...stickerGrid.companions(p,depth));
            nearbyHidden.set(neighbor.id,group);
          }
          continue;
        }
        placed.push({sx,sy,radius,id:p.id});
      }
      needed.add(p.id);
      let button = buttonCache.get(p.id);
      if(!button) {
        button=document.createElement("button");
        if(route){button.type="button";button.dataset.act="stop-card";button.dataset.id=p.id;}
        button.className=route?"route-dot":"sticker";
        if(!route){
          if(p.id===inspectedId)button.classList.add("inspected");
          if(depth>0 && !reducedMotion.matches)button.animate([{opacity:0},{opacity:1}],{duration:180});
          button.type="button";button.dataset.place=p.id;button.setAttribute("aria-label",p.name+" · "+p.category);
          const frame=document.createElement("span");frame.className="sticker-photo";
          const src=p.markerPhoto || p.photo;
          if(src){
            const img=document.createElement("img");
            img.decoding="async";img.alt="";img.draggable=false;
            img.src=src.replace(/^(\/?assets\/(?:amber-table|sunday-coffee|forma-gallery|chapter-house|marker-shop))\.png$/,"$1-pin.webp");
            frame.append(img);
          }
          else frame.textContent=p.category.slice(0,1);
          const title=categoryLabel(p.category);
          const tip=document.createElement("img");tip.className="sticker-tip";tip.alt="";tip.src="assets/pin-"+(p.pin||1)+".svg";
          const art=document.createElement("span");art.className="sticker-art";
          art.style.setProperty("--pin-tilt",(sticker?.[3] ?? appearance.tilt)+"deg");
          art.append(frame,tip,title);button.append(art);
          button.addEventListener("click",e=>{if(e.detail===0)onPlace(p.id);});
        }
        buttonCache.set(p.id,button);markers.append(button);
      }
      if(route){
        // Separate nearby labels, keeping a short leader anchored to the actual coordinate.
        let dx=0,dy=0;
        for(let k=1;k<=120 && placed.some(v=>Math.hypot(v.sx-sx-dx,v.sy-sy-dy)<37);k++){
          const angle=k*2.39996,r=8*Math.sqrt(k);
          dx=Math.cos(angle)*r;dy=Math.sin(angle)*r;
        }
        placed.push({sx:sx+dx,sy:sy+dy});
        button.style.left=(sx+dx)+"px";button.style.top=(sy+dy)+"px";
        button.style.setProperty("--leader",Math.hypot(dx,dy)+"px");
        button.style.setProperty("--angle",Math.atan2(-dy,-dx)+"rad");
        button.textContent=routeIds.get(p.id);
        const active=routeIds.get(p.id)===activeRouteStop+1 && activeRouteStop!==null;
        button.classList.toggle("active",active);
        button.setAttribute("aria-label",p.name);
        if(active)button.setAttribute("aria-current","step");
        else button.removeAttribute("aria-current");
      }
      else {
        button.classList.toggle("located",likedFocus?.location===true && likedFocus.place.id===p.id);
        hitPositions.set(p.id,{x:sx,y:sy,worldX:x,worldY:y,size,radius:Math.max(22,size/2)});
        button.style.transform="translate3d("+sx+"px,"+sy+"px,0)";
        const art=button.firstElementChild;
        art.style.transform="translate(-50%,-50%) rotate(var(--pin-tilt)) scale("+size/96+")";
        button.style.zIndex=String(Math.round(size));
      }
    }
    for(const [id,node] of buttonCache) if(!needed.has(id)){node.remove();buttonCache.delete(id);hitPositions.delete(id);}
    surface.dispatchEvent(new Event("wanderhood:mapdraw",{bubbles:true}));
  }
  function clearPins(){markers.replaceChildren();buttonCache.clear();hitPositions.clear();}
  function setActiveRouteStop(index){
    activeRouteStop=Number.isInteger(index) && index>=0 && index<route?.length?index:null;
    schedule();
  }
  function setRoute(stops, {areaPreview=false}={}) {
    viewportWidth=surface.clientWidth;viewportHeight=surface.clientHeight;
    motion=null;
    if(!saved) saved={...camera};
    route=stops;activeRouteStop=null;clearPins();
    sampleRoute=!!stickers && stops.map(p=>p.id).join(",")==="square,island,highline";
    setRouteGeometry(stops.length>1 && !sampleRoute && !areaPreview?{type:"LineString",coordinates:stops.map(p=>[p.longitude,p.latitude])}:null,"preview");
    if(!stops.length){schedule();return;}
    if(sampleRoute){camera={x:250.4,y:398.8,z:2.5};routeOverviewZoom=camera.z;schedule();return;}
    const coords=stops.map(project);
    const xs=coords.map(p=>p[0]),ys=coords.map(p=>p[1]);
    const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
    const availableHeight=viewportHeight-routeFooter;
    const span=Math.min(viewportHeight*.35,availableHeight*.5);
    camera.z=clamp(Math.min(viewportWidth*.51/Math.max(1,right-left),span/Math.max(1,bottom-top))/fit(),1,128);
    camera.x=(left+right)/2;
    camera.y=(top+bottom)/2+Math.max(routeFooter/2,viewportHeight*.075)/scale();
    routeOverviewZoom = camera.z;
    schedule();
  }
  function reset(){likedFocus=null;glide(city(),260,"reset");}
  let pressedPin=null;
  function setPressedPin(pin){
    pressedPin?.classList.remove("is-pressed");
    pressedPin=pin;
    pressedPin?.classList.add("is-pressed");
  }
  surface.addEventListener("pointerdown",e=>{
    if(e.target.closest(".route-dot") || e.button!==0 || pointers.size>=2)return;
    setPressedPin(pointers.size===0?e.target.closest(".sticker"):null);
    motion=null;tapPlace=null;
    if(!pointers.size){dragged=false;gestureBounds=surface.getBoundingClientRect();}
    const xy=local(e);pointers.set(e.pointerId,{xy,origin:xy,target:e.target,time:e.timeStamp,vx:0,vy:0});
    surface.setPointerCapture(e.pointerId);
    if(pointers.size>1){dragged=true;lastTap=null;}
  });
  surface.addEventListener("pointermove",e=>{
    const input=pointers.get(e.pointerId);if(!input)return;
    const prev=input.xy,next=local(e);
    const other=[...pointers.entries()].find(([id])=>id!==e.pointerId)?.[1];
    if(other){
      const [ox,oy]=other.xy;
      const distance=a=>Math.hypot(a[0]-ox,a[1]-oy);
      const midpoint=a=>[(a[0]+ox)/2,(a[1]+oy)/2];
      camera=zoomTarget(camera,distance(next)/Math.max(1,distance(prev)),midpoint(prev),midpoint(next));
      input.vx=input.vy=other.vx=other.vy=0;
    }else{
      if(!dragged && Math.hypot(next[0]-input.origin[0],next[1]-input.origin[1])<4)return;
      if(!dragged)setPressedPin(null);
      const dx=next[0]-prev[0],dy=next[1]-prev[1];
      const dt=Math.max(1,e.timeStamp-input.time),weight=1-Math.exp(-dt/35);
      input.vx+=(clamp(dx/dt,-2,2)-input.vx)*weight;
      input.vy+=(clamp(dy/dt,-2,2)-input.vy)*weight;
      dragged=true;camera.x-=dx/scale();camera.y-=dy/scale();
    }
    input.xy=next;input.time=e.timeStamp;schedule();
  });
  surface.addEventListener("pointerup",e=>{
    const input=pointers.get(e.pointerId);pointers.delete(e.pointerId);
    if(!input)return;
    setPressedPin(null);schedule();
    if(dragged){
      lastTap=null;
      const speed=Math.hypot(input.vx,input.vy);
      if(!pointers.size && speed>.12 && e.timeStamp-input.time<70 && !reducedMotion.matches){
        const duration=clamp(speed*185,150,380),travel=duration/3/scale();
        glide({...camera,x:camera.x-input.vx*travel,y:camera.y-input.vy*travel},duration,"pan");
      }else schedule();
      return;
    }
    const sticker=input.target.closest(".sticker");
    if(sticker){
      lastTap=null;tapPlace=sticker.dataset.place;
      return;
    }
    const now=performance.now(),pos=local(e);
    if(lastTap && now-lastTap.time<320 && Math.hypot(pos[0]-lastTap.pos[0],pos[1]-lastTap.pos[1])<24){
      smoothZoom(2,pos);lastTap=null;
    } else lastTap={time:now,pos};
  });
  // Open after the native click has landed, so that click cannot reach the new card backdrop.
  surface.addEventListener("click",e=>{
    if(e.detail && tapPlace){const id=tapPlace;tapPlace=null;onPlace(id);}
  });
  function cancelPointer(e){
    if(!pointers.delete(e.pointerId))return;
    setPressedPin(null);tapPlace=null;dragged=true;schedule();
  }
  surface.addEventListener("pointercancel",cancelPointer);
  surface.addEventListener("lostpointercapture",cancelPointer);
  surface.addEventListener("wheel",e=>{
    e.preventDefault();
    const pixels=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?viewportHeight:1);
    smoothZoom(Math.exp(-clamp(pixels,-500,500)*.003),local(e));
  },{passive:false});
  surface.addEventListener("keydown",e=>{
    const center=[surface.clientWidth/2,surface.clientHeight/2];
    if(e.key==="+"||e.key==="=")smoothZoom(1.6,center);
    else if(e.key==="-")smoothZoom(1/1.6,center);
    else if(e.key==="Home")reset();
    else return;
    e.preventDefault();
  });
  const controlObserver=new ResizeObserver(refreshControls);
  for(const control of controls)controlObserver.observe(control);
  new ResizeObserver(()=>{
    viewportWidth=surface.clientWidth;viewportHeight=surface.clientHeight;
    measureControls();
    gestureBounds=surface.getBoundingClientRect();schedule();
    if(inspectedPin)focusInspection();
  }).observe(surface);
  let inspectionZoom=null,inspectedId=null,inspectedPin=null,inspectionTip=null;
  function focusInspection(){
    const [tipX,tipY]=inspectionTip(viewportWidth,viewportHeight);
    const z=inspectionZoom,targetScale=fit()*z;
    const target={z,x:inspectedPin.worldX-(tipX-viewportWidth/2)/targetScale,
      y:inspectedPin.worldY-(tipY-viewportHeight/2)/targetScale};
    glide(target,310,"inspect");
  }
  function inspect(place,tip,fromLikes){
    const id=place.id,pin=hitPositions.get(id);
    // A liked place may be outside the viewport or hidden in a cluster.
    inspectedPin=pin;
    if(!pin){
      const [worldX,worldY]=placePoint(place);
      inspectedPin={worldX,worldY};
    }
    inspectedId=id;buttonCache.get(id)?.classList.add("inspected");
    if(fromLikes){
      const z=allPlacesGrid.revealZoom(place);
      likedFocus={place,z};
      inspectionZoom=z;
    }else inspectionZoom=camera.z;
    inspectionTip=tip;focusInspection();
    const grid=fromLikes?allPlacesGrid:stickerGrid;
    const companions=grid.companions(place,Math.floor(Math.log2(inspectionZoom)));
    if(!fromLikes)companions.push(...(nearbyHidden.get(id) || []));
    return {origin:pin?[pin.x,pin.y]:null,size:pin?.size,companions};
  }
  function locateLikedPlace(place){
    const [x,y]=placePoint(place),z=Math.max(16,allPlacesGrid.revealZoom(place));
    likedFocus={place,z,location:true};glide({x,y,z},310,"locate");
  }
  function clearLikedLocation(){likedFocus=null;schedule();}
  function finishInspection(){
    if(inspectionZoom===null)return;
    buttonCache.get(inspectedId)?.classList.remove("inspected");inspectedId=null;inspectedPin=null;inspectionTip=null;
    if(motion?.kind==="inspect")motion=null;
    inspectionZoom=null;schedule();
  }
  return {
    reset,filterCategories,refreshControls,inspect,finishInspection,locateLikedPlace,clearLikedLocation,setRoute,setActiveRouteStop,setLines,setRouteGeometry,setSketch,watchRouteSheet,leaveRoute(){
    motion=null;
    activeRouteStop=null;
    setRouteGeometry(null,"preview");
    setSketch();
    if(saved){camera=saved;saved=null;route=null;sampleRoute=false;clearPins();schedule();}
  }, anchor(id){
    const el=buttonCache.get(id);if(!el)return null;
    const pin=el.getBoundingClientRect(),mapBox=surface.getBoundingClientRect();
    return [pin.left+pin.width/2-mapBox.left,pin.top+pin.height/2-mapBox.top];
  },
  get zoomLevel(){return camera.z;},refresh(){clearPins();schedule();}};
};
