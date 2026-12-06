(async function startExplorer() {
  "use strict";
  const phone=document.querySelector("#phone"), screen=document.querySelector("#screen");
  // A modal moves focus onto the postcard even when it was opened with a tap.
  phone.addEventListener("pointerdown",e=>phone.toggleAttribute("data-touch-input",e.pointerType==="touch"),{capture:true,passive:true});
  document.addEventListener("keydown",()=>phone.removeAttribute("data-touch-input"),true);
  const config=window.WanderhoodSource || {}, preview=window.WanderhoodPreview;
  const h=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const safeImage=value=>{
    if(!value || typeof value!=="string")return "";
    try{const u=new URL(value,location.href);return ["https:","http:","blob:"].includes(u.protocol)||u.protocol==="file:"&&location.protocol==="file:"?h(u.href):"";}catch{return "";}
  };
  const safeLink=value=>{
    try{const u=new URL(value);return ["https:","http:"].includes(u.protocol)?h(u.href):"";}catch{return "";}
  };
  const backButton='<button class="round" data-act="back" aria-label="Back"><img alt="" src="assets/back.svg"></button>';
  function notify(message){
    const n=document.querySelector("#notice");n.textContent=message;
    clearTimeout(notify.timer);notify.timer=setTimeout(()=>{n.textContent="";},4000);
  }
  const base=document.documentElement.dataset.api;
  const api=base?window.createWanderhoodApi(base):null;
  if(api){
    Object.assign(config,{preview:false,catalogUrl:base+"/places"});
    try{Object.assign(config,await api.config());}
    catch{notify("Map configuration could not be loaded. Showing local streets.");}
  }
  let source=window.WanderhoodPlaces;
  if(config.catalogUrl){
    try{
      const response=await fetch(config.markersUrl || config.catalogUrl);
      if(!response.ok)throw new Error();
      source=await response.json();
    }catch{source=[];notify("Places could not be loaded.");}
  }
  const rows=Array.isArray(source)?source:(source?.rows || []).map(row=>Object.fromEntries(source.fields.map((key,i)=>[key,row[i]])));
  const demo=!config.catalogUrl && !rows.length && config.preview!==false;
  function normalize(row){
    const profile=window.WanderhoodStudy?.profiles?.[row.id] || {};
    const data={...profile,...row};
    const photo=typeof data.photo==="string"?data.photo:data.photo?.url;
    const names={coffee:"Cafe",food:"Food",culture:"Art",shop:"Shop",outdoor:"Park"};
    const credits=(Array.isArray(data.photos)?data.photos:[]).flatMap(p=>{
      if(!p?.author)return [];
      try{const authors=JSON.parse(p.author);if(Array.isArray(authors))return authors.map(a=>a.displayName).filter(Boolean);}catch{}
      return [p.author];
    });
    const licensedPhoto=(Array.isArray(data.photos)?data.photos:[]).find(p=>p?.license?.startsWith("CC BY-SA 4.0") && p.author && safeLink(p.sourceUrl));
    return {...data,credits:[...new Set(credits)],licensedPhoto,id:String(data.id),name:data.title || data.name || "Place",category:names[data.category] || data.category || "Place",
      longitude:Number(data.longitude),latitude:Number(data.latitude),photo:photo || "",tagline:data.tagline || data.label || "",
      photos:(Array.isArray(data.photos)?data.photos:[]).map(p=>typeof p==="string"?p:p?.url).filter(Boolean)};
  }
  const places=(demo?preview.places:rows).filter(p=>p.id!=null && p.longitude!=null && p.latitude!=null).map(row=>{
      const place=normalize(row);
      if(config.markersUrl && !place.markerPhoto)place.markerPhoto=place.photo;
      return place;
    })
    .filter(p=>Number.isFinite(p.longitude)&&Number.isFinite(p.latitude)&&Math.abs(p.latitude)<85.06);
  const byId=new Map(places.map(p=>[p.id,p]));
  const get=id=>byId.get(id);
  async function restoreNotebookPlaces(notebook){
    if(!api)return;
    const ids=new Set([...notebook.likes,...notebook.trips.flatMap(t=>t.stops),...notebook.memories.map(m=>m.place)]);
    await Promise.all([...ids].filter(id=>!byId.has(id)).map(async id=>{
      try{
        const row=await api.place(id);
        if(row.longitude!=null && row.latitude!=null)byId.set(id,normalize(row));
      }catch{/* A saved place can have been removed from the source catalog. */}
    }));
  }
  const account=api?.account || window.WanderhoodAccount || window.createPreviewAccount(demo?preview.personal:()=>({likes:[],trips:[],memories:[]}));
  let viewportRequest;
  async function viewportCredit(zoom,bbox){
    if(!api)return;
    viewportRequest?.abort();const controller=new AbortController();viewportRequest=controller;
    try{
      const result=await api.attribution(zoom,bbox,controller.signal);
      if(controller.signal.aborted)return;
      config.attribution=result.attribution;
      for(const el of document.querySelectorAll(".credit small:not(.city-source),.route-credit,.drawer-credit"))el.textContent=config.attribution;
    }catch(err){if(err.name!=="AbortError")notify("Map attribution is temporarily unavailable.");}
  }
  let detailRequest,inspection;
  if(config.mapImageUrl){
    phone.classList.add("proxy-map");
  }
  let companions=[],choosingPlace=false;
  const map=window.createCityMap({places,stickers:demo?preview.stickers:null,tileUrl:config.tileUrl,mapImageUrl:config.mapImageUrl,
    onViewport:viewportCredit,onTileError:()=>notify("Online map could not be loaded."),onPlace:id=>view==="like-map" ? openRouteCard(id,document.querySelector('#markers [data-place="'+CSS.escape(id)+'"]')) : openPlace(id,"map")});
  const areasButton=document.querySelector('.map-buttons [data-act="areas"]');
  let areasTouch=null;
  function clearAreasPress(){
    areasTouch=null;
    areasButton.classList.remove("is-pressed");
  }
  areasButton.addEventListener("touchstart",e=>{
    clearAreasPress();
    if(e.touches.length!==1)return;
    areasTouch=e.changedTouches[0];
    areasButton.classList.add("is-pressed");
  },{passive:true});
  areasButton.addEventListener("touchmove",e=>{
    const p=e.touches[0];
    if(areasTouch && Math.hypot(p.clientX-areasTouch.clientX,p.clientY-areasTouch.clientY)>8)clearAreasPress();
  },{passive:true});
  areasButton.addEventListener("touchcancel",clearAreasPress);
  areasButton.addEventListener("touchend",e=>{
    const p=e.changedTouches[0],activate=areasTouch?.identifier===p.identifier &&
      document.elementFromPoint(p.clientX,p.clientY)?.closest("button")===areasButton;
    clearAreasPress();
    if(e.cancelable){e.preventDefault();if(activate)areasButton.click();}
  },{passive:false});
  const filterToggle=document.querySelector('[data-act="toggle-filter"]');
  const filters=document.querySelector("#place-filters");
  const categoryList=filters.querySelector(".category-list");
  const selectedTags=filters.querySelector(".selected-categories");
  const availableTags=filters.querySelector(".available-categories");
  const verticalFilters=new URLSearchParams(location.search).get("filters")!=="horizontal";
  filters.classList.toggle("vertical",verticalFilters);
  const activeCategories=new Set();
  const categoryCounts=new Map();
  for(const {category} of places)categoryCounts.set(category,(categoryCounts.get(category)||0)+1);
  const categories=[...categoryCounts.keys()].sort((a,b)=>categoryCounts.get(b)-categoryCounts.get(a)||a.localeCompare(b));
  availableTags.innerHTML=categories.map(category=>
    `<button data-act="filter-category" data-category="${h(category)}" aria-pressed="false">${h(category)}</button>`
  ).join("");
  const tagButtons=[...availableTags.children];
  const allTags=filters.querySelector('[data-act="filter-category"]');
  function showFilters(open){
    if(filters.hidden===!open)return;
    filters.hidden=!open;
    filterToggle.setAttribute("aria-expanded",String(open));
    map.refreshControls();
    if(open){
      categoryList.scrollLeft=0;
      selectedTags.scrollTop=0;
    }
  }
  function toggleCategory(choice){
    const category=choice.dataset.category;
    const keyboardFocus=choice.matches(":focus-visible");
    if(category && !activeCategories.has(category)){
      activeCategories.add(category);
      choice.setAttribute("aria-pressed","true");
      selectedTags.prepend(choice);
    }else{
      // Return deselected tags to their original popularity order.
      if(category)activeCategories.delete(category);
      else activeCategories.clear();
      const available=tagButtons.filter(button=>!activeCategories.has(button.dataset.category));
      for(const button of available)button.setAttribute("aria-pressed","false");
      availableTags.replaceChildren(...available);
    }
    allTags.setAttribute("aria-pressed",String(!activeCategories.size));
    filterToggle.classList.toggle("filtered",activeCategories.size>0);
    categoryList.scrollLeft=0;
    selectedTags.scrollTop=0;
    if(!activeCategories.size)availableTags.scrollTop=0;
    if(keyboardFocus)choice.focus();
    map.filterCategories(activeCategories);
  }
  categoryList.addEventListener("wheel",event=>{
    if(verticalFilters || event.ctrlKey || Math.abs(event.deltaX)>=Math.abs(event.deltaY))return;
    event.preventDefault();
    categoryList.scrollLeft+=event.deltaY*(event.deltaMode===1?16:1);
  },{passive:false});
  function openPlace(id,source){
    choosingPlace=false;
    if(source!=="neighbor"){
      const place=get(id);
      inspection=map.inspect(place,cardTip,source==="like");
      companions=[place,...inspection.companions];
    }
    detail=id;flipped=false;show("detail");
    const card=screen.querySelector(".postcard"),pin=source==="map" && inspection.origin;
    let opening;
    if(pin && !matchMedia("(prefers-reduced-motion: reduce)").matches){
      const dx=pin[0]-card.offsetLeft-card.offsetWidth/2,dy=pin[1]-card.offsetTop-card.offsetHeight/2;
      const timing={duration:310,easing:"cubic-bezier(.22,.75,.25,1)"};
      for(const element of card.querySelectorAll(".face.front,.hero-photo")){
        element.animate([{borderRadius:"50%"},{borderRadius:getComputedStyle(element).borderRadius}],timing);
      }
      opening=card.animate([
        {translate:dx+"px "+dy+"px",scale:String(inspection.size/card.offsetWidth)},
        {translate:"0 0",scale:"1"}
      ],timing);
    }
    if(api){
      detailRequest?.abort();
      const controller=new AbortController();detailRequest=controller;
      Promise.all([api.place(id,controller.signal),opening?.finished.catch(()=>{})]).then(([row])=>{
        if(controller.signal.aborted)return;
        Object.assign(get(id),normalize(row));
        if(view==="detail"&&detail===id&&!choosingPlace)rerender();
      }).catch(err=>{if(err.name!=="AbortError"&&view==="detail"&&detail===id)notify("Full place details are unavailable.");});
    }
  }
  if(config.attribution)document.querySelector(".credit small").textContent=config.attribution;
  let view="home",user=null,book=null,detail=null,flipped=false,reviewId=null,activeTrip=null;
  let selected=[],draft=null,pending=null,formState={},busy=false;
  let likeQuery="",addingLikes=null,likeMapPlace=null,likeScroll=0;
  let areas=null,currentArea=null,planSource="like",areaLoadFailed=false;
  async function openAreas(){
    if(!areas){
      try{
        const res=await fetch("walk-areas.json",{cache:"no-cache"});
        if(!res.ok)throw Error();
        const published=await res.json();
        if(api && ["sqlite","d1"].includes(config.placeSource)){
          // A partial map index must not silently shorten verified routes or drop cards.
          if(!byId.size)throw Error("Place catalog unavailable");
          const missing=[...new Set(published.flatMap(a=>a.placeIds))].filter(id=>!byId.has(id));
          for(let i=0;i<missing.length;i+=8){
            await Promise.all(missing.slice(i,i+8).map(async id=>{
              const place=normalize(await api.place(id));
              if(place.id!==id || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude))throw Error("Missing stop");
              byId.set(id,place);
            }));
          }
          areas=published;
        }else areas=published.filter(a=>a.placeIds.every(id=>byId.has(id)));
        areaLoadFailed=false;
      }catch{areaLoadFailed=true;}
    }
    outing.enterGuide(areas);show("areas");
  }
  function straightDistance(first,second){
    const rad=Math.PI/180;
    const a=Math.sin((second.latitude-first.latitude)*rad/2)**2+
      Math.cos(first.latitude*rad)*Math.cos(second.latitude*rad)*Math.sin((second.longitude-first.longitude)*rad/2)**2;
    return Math.round(12742018*Math.asin(Math.min(1,Math.sqrt(a)))/10)*10;
  }
  const outing=window.createOutingEditor({get,h,safeImage,straightDistance,mapImageUrl:config.mapImageUrl,loadRoute:ids=>api?walking(ids):null});
  let cardReturn=null,cardTrigger=null,cardDialog=null,closingCard=false,editingVersion=0;
  function fillRouteCard(){
    cardDialog.innerHTML=detailCard();
    measureCard();
    cardDialog.querySelector(flipped?".face.back":".face.front").focus({preventScroll:true});
  }
  function openRouteCard(id,trigger){
    if(cardDialog || !get(id))return;
    editingVersion++;cardReturn=view;cardTrigger=trigger;detail=id;flipped=false;choosingPlace=false;companions=[get(id)];
    const rect=trigger?.getBoundingClientRect();
    const dialog=document.createElement("dialog");
    cardDialog=dialog;dialog.className="outing-card-overlay";dialog.setAttribute("aria-label",get(id).name);
    screen.append(dialog);dialog.showModal();fillRouteCard();
    let opening;
    if(!matchMedia("(prefers-reduced-motion: reduce)").matches){
      const card=dialog.querySelector(".postcard"),end=card.getBoundingClientRect();
      const dx=rect?rect.left+rect.width/2-end.left-end.width/2:0;
      const dy=rect?rect.top+rect.height/2-end.top-end.height/2:12;
      opening=card.animate([{translate:dx+"px "+dy+"px",scale:.22,opacity:.25},{translate:"0 0",scale:1,opacity:1}],{duration:270,easing:"cubic-bezier(.2,.75,.25,1)"});
    }
    dialog.addEventListener("cancel",e=>{e.preventDefault();closeRouteCard();});
    detailRequest?.abort();
    if(api){
      const controller=new AbortController();detailRequest=controller;
      Promise.all([api.place(id,controller.signal),opening?.finished.catch(()=>{})]).then(([row])=>{
        if(cardDialog!==dialog || closingCard || controller.signal.aborted)return;
        Object.assign(get(id),normalize(row));fillRouteCard();
      }).catch(err=>{if(err.name!=="AbortError" && cardDialog===dialog)dialog.setAttribute("aria-description","Full details unavailable.");});
    }
  }
  async function closeRouteCard(){
    if(closingCard || !cardDialog)return;
    closingCard=true;detailRequest?.abort();
    const dialog=cardDialog,card=dialog.querySelector(".postcard");
    if(!matchMedia("(prefers-reduced-motion: reduce)").matches){
      for(const animation of card.getAnimations())animation.pause();
      await card.animate([{opacity:getComputedStyle(card).opacity},{opacity:0}],{duration:120,easing:"ease-out",fill:"forwards"}).finished.catch(()=>{});
    }
    dialog.close();dialog.remove();cardDialog=null;cardReturn=null;closingCard=false;
    if(cardTrigger?.isConnected)cardTrigger.focus({preventScroll:true});
    cardTrigger=null;
  }
  function resumeFavoriteCard(){
    if(!cardReturn){show("detail");return;}
    const target=cardReturn,id=detail;show(target);
    openRouteCard(id,phone.querySelector('[data-act="stop-card"][data-id="'+CSS.escape(id)+'"]'));
  }
  const routes=new Map();
  async function walking(ids,signal){
    const key=JSON.stringify(ids);
    if(routes.has(key))return routes.get(key);
    const result=await api.route(ids,signal);
    if(result.kind==="walking"){if(routes.size>=64)routes.delete(routes.keys().next().value);routes.set(key,result);}
    return result;
  }
  let pendingOrder=Promise.resolve();
  function checkOrder(){
    pendingOrder=optimize().catch(()=>{}); // Keep the current draft if routing is unavailable.
  }
  async function optimize(){
    if(!api || config.routing!=="google" || draft.stops.length<3)return;
    const version=editingVersion,ids=draft.stops.slice(),candidate=outing.candidate(ids);
    const trials=[ids,candidate,[...candidate].reverse()];
    if(ids.length===3)for(const first of ids)for(const last of ids)if(first!==last)
      trials.push([first,ids.find(id=>id!==first && id!==last),last]);
    const orders=new Map(trials.map(o=>[JSON.stringify(o),o]));
    let best=ids,shortest=Infinity;
    for(const order of orders.values()){
      if(editingVersion!==version || view!=="planning")return;
      const route=await walking(order,AbortSignal.timeout(6000));
      if(route.kind!=="walking" || !Number.isFinite(route.distanceMeters))return;
      if(route.distanceMeters<shortest){shortest=route.distanceMeters;best=order;}
    }
    if(version===editingVersion && view==="planning" && best.some((id,i)=>id!==ids[i])){
      draft.stops=best.slice();show("planning");
    }
  }
  function makeDraft(ids,name){
    const stops=[...new Set(ids)].filter(get);
    if(!stops.length){notify("Select at least one place to plan a trip.");return;}
    if(api && stops.length>27){notify("Choose up to 27 stops for this route.");return;}
    const id=crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,"0")).join("");
    return {id,name:name || get(stops[0]).name+(stops.length>1?" walk":""),stops};
  }
  function beginPlan(ids,source,name){
    draft=makeDraft(ids,name);if(!draft)return;
    planSource=source;show("planning");if(source==="like")checkOrder();
  }
  let routeRequest,routeTimer,routeState="";
  let walkingStop=null;
  const titles={like:"Like",trip:"Trip",memory:"Memory"};
  const authViews=["login","signup","reset"];
  const footer='<p class="terms">By continuing, you agree to our<br><a href="policies.html#terms" target="_blank" rel="noopener">Terms of Service</a> and <a href="policies.html#privacy" target="_blank" rel="noopener">Privacy Policy</a>.</p>';
  const msg=err=>err?.message || "Something went wrong. Please try again.";
  function renderScreen(){
    screen.innerHTML=render();
    if(view==="areas")outing.mountGuide(screen);
    if(view==="planning")outing.mountStops(screen,moveStop,()=>{editingVersion++;});
    if(view==="like" && likeQuery)filterLikes(likeQuery);
    map.watchRouteSheet(screen.querySelector(".route-sheet"));
    if(view==="detail")measureCard();
  }
  function show(next){
    const leavingAuth=authViews.includes(view) && next!==view;
    if(leavingAuth && document.activeElement?.matches("#auth-form input"))document.activeElement.blur();
    editingVersion++;pendingOrder=Promise.resolve();clearTimeout(routeTimer);routeRequest?.abort();routeState="";
    if(next!=="home")showFilters(false);
    if(!["like","like-map","planning"].includes(next))likeQuery="";
    if(["go","planning"].includes(view)&&!["go","planning"].includes(next))map.leaveRoute();
    if(inspection && next==="home"){map.finishInspection();inspection=null;}
    view=next;phone.dataset.view=view;
    document.querySelector("#map").inert=!["home","like-map","go","planning"].includes(view);
    document.querySelector("#home-controls").inert=view!=="home";
    renderScreen();
    if(leavingAuth && (window.scrollX || window.scrollY))window.scrollTo(0,0);
    if(view==="planning" || view==="go"){
      const t=view==="planning"?draft:activeTrip;
      map.setRoute(t.stops.map(get).filter(Boolean));
      map.setActiveRouteStop(view==="go"?walkingStop:null);
      map.setSketch(t.drawing?.coordinates || []);
      if(api && t.stops.length>1){
        routeState=config.routing==="google"?"Finding walking route…":"Stop connection · preview";
        const status=screen.querySelector(".route-state");if(status)status.textContent=routeState;
        const controller=new AbortController();routeRequest=controller;
        routeTimer=setTimeout(async()=>{
          try{
            const result=await walking(t.stops,controller.signal);
            if(controller.signal.aborted)return;
            map.setRouteGeometry(result.geometry,result.kind);
            routeState=result.kind==="walking"
              ? (result.distanceMeters/1000).toFixed(1)+" km · "+Math.ceil(result.durationSeconds/60)+" min walk"
              : "Stop connection · preview";
          }catch(err){
            if(controller.signal.aborted)return;
            routeState="Walking route unavailable · showing stop connection";
          }
          const status=screen.querySelector(".route-state");if(status)status.textContent=routeState;
        },220);
      }
    }
  }
  function authField(name,label,type="text"){
    const icon={name:"user",email:"mail",password:"key"}[name];
    const value=name==="password"?"":formState[name] || "";
    const required=view==="login"&&name==="name"?"":"required";
    const autocomplete=name==="password"?(view==="login"?"current-password":"new-password"):name;
    return `<label class="field"><i><img src="assets/${icon}.svg" alt=""></i><input type="${type}" name="${name}" value="${h(value)}" placeholder="${label}" aria-label="${label}" autocomplete="${autocomplete}" ${required}>${view==="login"&&name==="password"?'<button type="button" data-act="forgot" class="pill">I forgot</button>':""}</label>`;
  }
  function auth(){
    const hint="Use 15–256 characters for your new password.";
    const [title,subtitle]={login:["Log in","Good to see you again."],signup:["Sign up",hint],reset:["Reset",hint]}[view];
    return `<div class="full auth city-back"><div class="auth-inner"><header class="intro"><p>NEW YORK CITY</p><h1>Find your<br>side of the city.</h1></header>
      <form id="auth-form" class="glass"><div class="form-head"><h2>${title}</h2><p>${subtitle}</p></div>
      <div><div class="fields">${view==="reset"?"":authField("name","Name")}${authField("email","e-mail address","email")}${authField("password",view==="reset"?"New password":"Password","password")}</div>
      ${view==="login"?'<p class="switch">New here? <button type="button" data-act="signup">Sign up</button></p>':""}
      <p class="form-error" role="alert" hidden></p><div class="auth-actions"><button class="pill">Confirm</button><button type="button" class="link" data-act="skip">Skip</button></div></div></form>${footer}</div></div>`;
  }
  function side(){
    return `<div class="full side-wrap" data-act="close-side"><aside class="glass side"><nav>${Object.entries({like:"Places worth a detour",trip:"A little plan to get lost",memory:"Keep the places with you"}).map(([id,sub])=>`<button data-act="${id}">${titles[id]}<small>${sub}</small></button>`).join("")}</nav>
      <button class="profile" data-act="profile" aria-expanded="false"><strong>${h(user.name)}</strong><small>${h(user.email)}</small></button><button class="signout" data-act="change-password" hidden>Change password</button><button class="signout" data-act="logout" hidden>Sign out</button></aside>${config.tileUrl?`<small class="drawer-credit">${h(config.attribution)}</small>`:""}</div>`;
  }
  function rating(p){return p.rating!=null?`<span class="rating"><img src="assets/star.svg" alt="Rating">${Number(p.rating).toFixed(1)}</span>`:"";}
  function cardWidth(width,height){
    return Math.round(Math.min(width*.88,height*2/3));
  }
  function cardTip(width,height){
    return [width/2,height/2+cardWidth(width,height)*129/200];
  }
  function detailCard(){
    const p=get(detail);
    const others=companions.filter(place=>place.id!==detail);
    const samePin=others.every(place=>place.latitude===p.latitude && place.longitude===p.longitude);
    const locationLabel=samePin?"at this pin":"near this pin";
    if(choosingPlace){
      return `<div class="detail" data-act="dismiss"><section class="location-list" aria-label="Places ${locationLabel}">
        <header><button type="button" class="link" data-act="close-places">Back</button><h2>Places ${locationLabel}</h2></header>
        <div>${others.map(place=>`<button type="button" data-act="open-neighbor" data-id="${h(place.id)}"><strong>${h(place.name)}</strong><small>${h(place.category)} · ${h(place.address)}</small></button>`).join("")}</div>
        </section></div>`;
    }
    const otherPlaces=others.length?`<button class="other-places" type="button" data-act="other-places">${others.length} other place${others.length===1?"":"s"} ${locationLabel}</button>`:"";
    const width=cardWidth(phone.clientWidth,phone.clientHeight),scale=width/200;
    const liked=book?.likes.includes(detail);
    const title=side=>{
      const arc="card-category-"+side;
      const fontSize=Math.round(18*scale);
      return `<svg class="type-label" aria-label="${h(p.category)}"><defs><path id="${arc}" d="M 2 12 Q 58 18 114 12" transform="scale(${scale})"/></defs><text font-size="${fontSize}"><textPath href="#${arc}" startOffset="50%" text-anchor="middle">${h(p.category)}</textPath></text></svg><img class="detail-tip" src="assets/detail-tip.svg" alt="">`;
    };
    const placeholder=demo&&p.id==="gentle"?"assets/gallery-placeholder.png":null;
    const photos=p.photos.length?p.photos:placeholder?Array(3).fill(placeholder):p.photo?[p.photo]:[];
    return `<div class="detail" data-act="dismiss"><article class="postcard ${flipped?"flipped":""}" style="--card-width:${width}px" aria-label="${h(p.name)}">
      <div class="face front" data-act="flip" role="group" tabindex="${flipped?-1:0}" aria-label="Show place details" aria-hidden="${flipped}"><div class="hero-photo">${p.photo?`<img src="${safeImage(p.photo)}" alt="">`:""}<div class="hero-copy"><h2 class="place-name">${h(p.name)}</h2><p class="tagline">${h(p.tagline)}</p></div><button class="heart ${liked?"saved":""}" tabindex="${flipped?-1:0}" data-act="favorite" aria-label="${liked?"Remove from":"Add to"} likes" aria-pressed="${!!liked}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.8933 3.07333C13.5528 2.73267 13.1485 2.46243 12.7036 2.27806C12.2586 2.09368 11.7817 1.99878 11.3 1.99878C10.8183 1.99878 10.3414 2.09368 9.89643 2.27806C9.45146 2.46243 9.04717 2.73267 8.70667 3.07333L8 3.78L7.29333 3.07333C6.60554 2.38554 5.67269 1.99914 4.7 1.99914C3.72731 1.99914 2.79446 2.38554 2.10667 3.07333C1.41887 3.76113 1.03247 4.69398 1.03247 5.66667C1.03247 6.63936 1.41887 7.57221 2.10667 8.26L8 14.1533L13.8933 8.26C14.234 7.9195 14.5042 7.51521 14.6886 7.07024C14.873 6.62526 14.9679 6.14832 14.9679 5.66667C14.9679 5.18501 14.873 4.70807 14.6886 4.2631C14.5042 3.81812 14.234 3.41384 13.8933 3.07333Z"/></svg></button></div><div class="card-foot"><p class="address">${h(p.address)}</p>${rating(p)}${otherPlaces}</div>${title("front")}</div>
      <div class="face back" tabindex="${flipped?0:-1}" data-act="flip" role="group" aria-label="Show cover" aria-hidden="${!flipped}"><h2 class="place-name">${h(p.name)}</h2><p class="address">${h(p.address)}</p>${rating(p)}<p class="story">${h(p.description || "Waiting to explore")}${p.credits.length?`<br>Photo · ${h(p.credits.join(", "))}`:""}${p.licensedPhoto?` · <a href="${safeLink(p.licensedPhoto.sourceUrl)}" target="_blank" rel="noopener noreferrer">source</a> · <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>${p.licensedPhoto.license.includes("resized")?" · resized":""}`:""}</p><button class="more" data-act="more" aria-expanded="false" hidden>See more</button>${photos.length?`<div class="gallery" role="region" aria-label="Place photos" tabindex="0">${photos.map((src,i)=>`<img draggable="false" alt="${h(p.name)}, photo ${i+1}" src="${safeImage(src)}">`).join("")}</div>`:""}${title("back")}</div></article></div>`;
  }
  function likedCards(){
    const inTrip=new Set(addingLikes ? draft.stops : []);
    let ids=book.likes;
    if(addingLikes){
      const liked=new Set(ids);
      ids=[...draft.stops.filter(id=>liked.has(id)),...ids.filter(id=>!inTrip.has(id))];
    }
    const checked=new Set(addingLikes ? [...inTrip,...addingLikes] : selected);
    return ids.map(get).filter(Boolean).map(p=>`<div class="like-card" data-id="${h(p.id)}">
      <button type="button" class="panel like-open" data-act="open-like" data-id="${h(p.id)}">
        ${p.photo?`<img class="thumb" alt="" src="${safeImage(p.photo)}">`:'<span class="thumb"></span>'}
        <span class="like-body"><span>${h(p.name)}</span><small>${h(p.address)}</small><span class="note">${h(p.tagline)}</span></span>
      </button>
      <button type="button" class="check" data-act="select" data-id="${h(p.id)}" aria-label="${inTrip.has(p.id)?h(p.name)+" is already in this trip":"Select "+h(p.name)+" for trip"}" ${inTrip.has(p.id)?"disabled":""} aria-pressed="${checked.has(p.id)}"></button>
    </div>`).join("")||'<p class="empty">Tap the heart on a place to save it here.</p>';
  }
  function summary(t){return `${t.stops.length} ${t.stops.length===1?"stop":"stops"} &nbsp;·&nbsp; Walking${t.distance?" &nbsp;·&nbsp; "+h(t.distance):""}`;}
  function tripCards(){return book.trips.map(t=>{
    const names=t.stops.map(id=>get(id)?.name).filter(Boolean);
    return `<button class="panel trip-card" data-act="open-trip" data-id="${h(t.id)}"><div><h2>${h(t.name)}</h2><p class="summary">${summary(t)}</p></div><div class="trip-stops"><span>${h(names[0])}</span><span>${names.length===2?"→ ":""}${h(names.slice(1).join(" → "))}</span></div></button>`;
  }).join("")||'<p class="empty">Plan a trip from your liked places.</p>';}
  function memoryCards(){
    return book.memories.map(m=>{
      const p=get(m.place);if(!p)return "";
      const date=new Date(m.date+"T12:00:00").toLocaleDateString("en-US",{month:"short",day:"2-digit"}).toUpperCase();
      const editing=reviewId===p.id;
      const info=`<h2>${h(p.name)}</h2><p class="memory-meta">${h(date)} &nbsp;·&nbsp; ${h((m.area||p.borough||p.address||"New York").toUpperCase())}</p>`;
      const review=m.text?`<p class="stars" aria-label="${m.rating} out of 5">${"★".repeat(m.rating)+"☆".repeat(5-m.rating)}</p><p class="memory-text">${h(m.text)}</p>`:'<p class="question">What will you remember?</p><span class="add-review">＋ &nbsp; Add a review</span>';
      if(!editing)return `<button class="panel memory-card" data-act="review" data-id="${h(p.id)}">${info}${review}</button>`;
      return `<form class="panel memory-card editor" id="review-form">${info}<select name="rating" aria-label="Rating">${[5,4,3,2,1].map(v=>`<option value="${v}" ${v===(m.rating||5)?"selected":""}>${"★".repeat(v)}</option>`).join("")}</select><textarea name="text" required maxlength="2000" aria-label="Private review" placeholder="What will you remember?">${h(m.text)}</textarea><div class="editor-actions"><button type="button" class="link" data-act="cancel-review">Cancel</button><button class="pill">Save</button></div></form>`;
    }).join("")||'<p class="empty">Places in your saved trips will appear here for your private reviews.</p>';
  }
  function filterLikes(query){
    const terms=query.trim().toLowerCase().split(/\s+/);
    const list=screen.querySelector(".cards");
    const cards=list.querySelectorAll(".like-card");
    let matches=0;
    for(const card of cards){
      const place=get(card.dataset.id);
      const text=[place.name,place.address,place.borough,place.category,place.tagline].join(" ").toLowerCase();
      card.hidden=!terms.every(term=>text.includes(term));
      if(!card.hidden)matches++;
    }
    list.querySelector(".no-matches").hidden=!cards.length || matches>0;
    list.scrollTop=0;
  }
  screen.addEventListener("input",event=>{
    if(!event.target.matches(".like-search input"))return;
    likeQuery=event.target.value;
    filterLikes(likeQuery);
  });
  function collection(){
    const likes=view==="like";
    const search=likes?`<label class="like-search">
      <span><img src="assets/search.svg" alt=""></span>
      <input type="search" placeholder="Search" aria-label="Search liked places" autocomplete="off" value="${h(likeQuery)}">
    </label>`:"";
    return `<div class="full collection ${view}">
      <header class="topbar">${backButton}<h1>${titles[view]}</h1></header>
      ${search}
      <div class="cards">
        ${likes?likedCards():view==="trip"?tripCards():memoryCards()}
        ${likes?'<p class="empty no-matches" role="status" hidden>No matching places.</p>':""}
      </div>
      ${likes?`<button class="pill plan-button" data-act="${addingLikes?"add-liked":"plan"}" ${addingLikes&&!addingLikes.length?"disabled":""}>${addingLikes?"Add":"Plan"}</button>`:""}
    </div>`;
  }
  function walkingMapLink(stops,current){
    const coordinates=p=>p.latitude+","+p.longitude;
    const usePlaceIds=config.placeSource==="sqlite";
    const locationText=p=>usePlaceIds?[p.name,p.address].filter(Boolean).join(", "):coordinates(p);
    const params=new URLSearchParams({api:"1"});
    if(stops.length===1){
      const place=get(stops[0]);
      params.set("query",locationText(place));
      if(usePlaceIds)params.set("query_place_id",place.id);
      return {href:"https://www.google.com/maps/search/?"+params,label:"View place in Google Maps"};
    }
    // Mobile Maps URLs support three waypoints between the endpoints.
    const legsPerLink=4;
    const first=Math.floor(Math.min(current,stops.length-2)/legsPerLink)*legsPerLink;
    const segment=stops.slice(first,first+legsPerLink+1).map(get);
    const origin=segment[0],destination=segment[segment.length-1],waypoints=segment.slice(1,-1);
    params.set("travelmode","walking");
    params.set("origin",locationText(origin));
    params.set("destination",locationText(destination));
    if(waypoints.length)params.set("waypoints",waypoints.map(locationText).join("|"));
    if(usePlaceIds){
      params.set("origin_place_id",origin.id);
      params.set("destination_place_id",destination.id);
      if(waypoints.length)params.set("waypoint_place_ids",waypoints.map(p=>p.id).join("|"));
    }
    const label=segment.length===stops.length?"Open full walk in Google Maps"
      :`Walk stops ${first+1}–${first+segment.length} in Google Maps`;
    return {href:"https://www.google.com/maps/dir/?"+params,label};
  }
  function itinerary(){
    const planning=view==="planning",t=planning?draft:activeTrip;
    if(planning)return outing.editor(t,backButton,routeState)+`<small class="route-credit">${h(config.attribution || "© OpenStreetMap")}</small>`;
    if(!planning && walkingStop!==null){
      const place=get(t.stops[walkingStop]);
      const link=walkingMapLink(t.stops,walkingStop);
      const last=walkingStop===t.stops.length-1;
      return `<div class="route-back">${backButton}</div><small class="route-credit">${h(config.attribution || "© OpenStreetMap")}</small>
        <section class="route-sheet glass"><header aria-live="polite"><p>Stop ${walkingStop+1} of ${t.stops.length}</p><h1>${h(place.name)}</h1><p>${h(place.address)}</p></header>
        <a class="walking-link" href="${h(link.href)}" target="_blank" rel="noopener noreferrer">${h(link.label)} ↗</a>
        <div class="walk-controls">${walkingStop?'<button data-act="previous-stop">Previous stop</button>':""}<button data-act="arrived">${last?"Finish walk":"Arrived · Next stop"}</button></div></section>`;
    }
    return `<div class="route-back">${backButton}</div><small class="route-credit">${h(config.attribution || "© OpenStreetMap")}</small><section class="route-sheet glass"><header><h1>${h(t.name)}</h1><p class="summary">${summary(t)}<span class="route-state" aria-live="polite">${h(routeState)}</span></p></header>${outing.stopList(t.stops)}<div class="route-actions"><button class="link" data-act="edit-trip">Plan</button><button class="pill" data-act="start">Start</button></div></section>`;
  }
  function render(){
    if(view==="like-map")return `<div class="route-back like-map-heading">${backButton}<span>${h(get(likeMapPlace).name)}</span></div><small class="route-credit">${h(config.attribution || "© OpenStreetMap")}</small>`;
    if(view==="areas")return outing.guide(areas,areaLoadFailed,backButton);
    if(authViews.includes(view))return auth();
    if(view==="detail")return detailCard();
    if(view==="side")return side();
    if(titles[view])return collection();
    if(view==="go"||view==="planning")return itinerary();
    return "";
  }
  function measureCard(){
    const card=screen.querySelector(".postcard");
    if(!card)return;
    // Measure unwarped type so the letters keep their natural spacing on the arc.
    const coverText=card.querySelector(".type-label text");
    const label=coverText.closest("svg");
    let size=Math.round(card.offsetWidth*.09);
    const allowed=label.clientWidth*.95;
    const context=cardTextMeasure;
    context.font=size+"px Candal,sans-serif";
    size=Math.max(1,Math.min(size,Math.floor(size*allowed/context.measureText(coverText.textContent).width)));
    for(const text of card.querySelectorAll(".type-label text"))text.setAttribute("font-size",size);
    for(const heading of card.querySelectorAll(".place-name")){
      if(!heading.clientWidth)continue;
      const preferred=Math.round(card.offsetWidth*.055),minimum=Math.round(card.offsetWidth*.043);
      context.font=preferred+"px Gravitas,Georgia,serif";
      const fit=Math.floor(preferred*heading.clientWidth/context.measureText(heading.textContent).width);
      heading.style.fontSize=Math.max(minimum,Math.min(preferred,fit))+"px";
    }
    const back=card.querySelector(".back");
    if(back.classList.contains("expanded"))return;
    const more=back.querySelector(".more"),story=back.querySelector(".story");
    more.hidden=true;
    more.hidden=story.scrollHeight<=story.clientHeight+1;
  }
  const cardTextMeasure=document.createElement("canvas").getContext("2d");
  document.fonts.addEventListener("loadingdone",measureCard);
  function rerender(){
    if(cardDialog){fillRouteCard();return;}
    const scroll=screen.querySelector(".cards")?.scrollTop;
    renderScreen();
    map.setActiveRouteStop(view==="go"?walkingStop:null);
    if(scroll)screen.querySelector(".cards").scrollTop=scroll;
  }
  new ResizeObserver(()=>{
    const card=screen.querySelector(".postcard");
    if(card && card.offsetWidth!==cardWidth(phone.clientWidth,phone.clientHeight))rerender();
  }).observe(phone);
  function gate(action){if(cardDialog){detailRequest?.abort();cardDialog.close();cardDialog.remove();cardDialog=null;}pending=action;formState={};show("login");}
  async function update(change,remote){
    if(api){
      try{book=await remote();}
      catch(err){
        if(err.status===401){
          user=null;book=null;
          gate(cardDialog||view==="detail"?"favorite":view==="planning"?"save-plan":view==="areas"?"save-area":"menu");
        }
        throw err;
      }
      return;
    }
    const next=structuredClone(book);change(next);await account.save(next);book=next;
  }
  function savedArea(a){
    return book?.trips.find(t=>t.id==="walk-"+a.id) || book?.trips.find(t=>
      t.name===a.name && t.stops.length===a.placeIds.length && a.placeIds.every(id=>t.stops.includes(id)));
  }
  function editSavedTrip(trip){
    activeTrip=trip;walkingStop=null;draft=structuredClone(trip);planSource="trip";show("planning");
    if(!draft.orderConfirmed)checkOrder();
  }
  async function storeTrip(trip,replace=false){
        trip={...trip,orderConfirmed:true};
        await update(b=>{
          if(replace){
            const index=b.trips.findIndex(t=>t.id===trip.id);
            if(index<0)throw Error("Trip unavailable.");
            b.trips[index]=structuredClone(trip);
          }else b.trips.unshift(structuredClone(trip));
          const today=new Date(),date=[today.getFullYear(),String(today.getMonth()+1).padStart(2,"0"),String(today.getDate()).padStart(2,"0")].join("-");
          for(const place of trip.stops)if(!b.memories.some(m=>m.place===place))b.memories.push({place,date});
        },()=>replace?account.updateTrip(trip):account.trip(trip));
  }
  async function saveArea(a){
    if(!a)return;
    currentArea=a;
    if(!user){gate("save-area");return;}
    let trip=savedArea(a);
    if(!trip){
      trip=makeDraft(a.placeIds,a.name);if(!trip)return;
      trip.id="walk-"+a.id;
      await storeTrip(trip);trip=savedArea(a);
    }
    editSavedTrip(trip);
  }
  async function favorite(){
    if(!user){gate("favorite");return;}
    await update(b=>{if(b.likes.includes(detail))b.likes=b.likes.filter(id=>id!==detail);else b.likes.push(detail);},()=>account.like(detail,!book.likes.includes(detail)));
    if(cardDialog)fillRouteCard();else show("detail");
  }
  function back(){
    if(cardDialog){void closeRouteCard();return;}
    if(view==="home")return;
    if(view==="like-map"){
      map.clearLikedLocation();show("like");
      screen.querySelector(".cards").scrollTop=likeScroll;
      screen.querySelector('[data-act="open-like"][data-id="'+CSS.escape(likeMapPlace)+'"]')?.focus({preventScroll:true});
      return;
    }
    if(view==="detail"&&choosingPlace){choosingPlace=false;rerender();screen.querySelector(".other-places")?.focus();return;}
    if(view==="like" && addingLikes){addingLikes=null;likeQuery="";show("planning");return;}
    if(view==="planning"){show(planSource==="area"?"areas":planSource==="trip"?"go":"like");}
    else if(view==="area")show("areas");
    else if(view==="go" && walkingStop!==null){walkingStop=null;show("go");}
    else if(view==="go")show("trip");
    else if(titles[view]){reviewId=null;show("side");}
    else if(authViews.includes(view)){const target=user?"side":pending==="favorite"?"detail":["save-plan","pick-liked"].includes(pending)?"planning":pending==="save-area"?"areas":"home";pending=null;formState={};if(target==="detail" && cardReturn)resumeFavoriteCard();else show(target);}
    else show("home");
  }
  function moveStop(from,to){
    if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<0||from>=draft.stops.length||to>=draft.stops.length)return;
    const [id]=draft.stops.splice(from,1);draft.stops.splice(to,0,id);show("planning");
  }
  // Consume a backdrop tap before the map underneath becomes interactive.
  let backdropTouch=null;
  screen.addEventListener("touchstart",e=>{
    backdropTouch=e.touches.length===1 && e.target.matches(".detail[data-act=dismiss]")?e.changedTouches[0]:null;
  },{passive:true});
  screen.addEventListener("touchmove",e=>{
    const p=e.touches[0];
    if(backdropTouch && (!p || Math.hypot(p.clientX-backdropTouch.clientX,p.clientY-backdropTouch.clientY)>8))backdropTouch=null;
  },{passive:true});
  screen.addEventListener("touchcancel",()=>{backdropTouch=null;},{passive:true});
  screen.addEventListener("touchend",e=>{
    const start=backdropTouch,p=e.changedTouches[0];
    backdropTouch=null;
    if(!start || start.identifier!==p.identifier || !e.cancelable ||
       !document.elementFromPoint(p.clientX,p.clientY)?.matches(".detail[data-act=dismiss]"))return;
    e.preventDefault();back();
  },{passive:false});
  let galleryDrag=null;
  screen.addEventListener("pointerdown",e=>{
    const gallery=e.target.closest(".gallery");
    if(!gallery||e.pointerType==="touch"||e.button!==0)return;
    galleryDrag={gallery,pointerId:e.pointerId,startX:e.clientX,startScroll:gallery.scrollLeft};
    gallery.classList.add("dragging");
    gallery.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  screen.addEventListener("pointermove",e=>{
    if(!galleryDrag||e.pointerId!==galleryDrag.pointerId)return;
    galleryDrag.gallery.scrollLeft=galleryDrag.startScroll-(e.clientX-galleryDrag.startX);
    e.preventDefault();
  });
  const finishGalleryDrag=e=>{
    if(!galleryDrag||e.pointerId!==galleryDrag.pointerId)return;
    const {gallery,pointerId}=galleryDrag;galleryDrag=null;
    gallery.classList.remove("dragging");
    if(gallery.hasPointerCapture(pointerId))gallery.releasePointerCapture(pointerId);
  };
  screen.addEventListener("pointerup",finishGalleryDrag);
  screen.addEventListener("pointercancel",finishGalleryDrag);
  function flip(keyboard=false){
    flipped=!flipped;
    const card=screen.querySelector(".postcard");card.classList.toggle("flipped",flipped);
    for(const f of card.querySelectorAll(".face")){
      const visible=f.classList.contains("back")===flipped;
      f.setAttribute("aria-hidden",String(!visible));f.inert=!visible;f.tabIndex=visible?0:-1;
    }
    if(keyboard)card.querySelector(".face:not([inert])").focus({preventScroll:true});
  }
  async function act(button,e){
    const action=button.dataset.act,id=button.dataset.id;
    switch(action){
      case "areas":await openAreas();break;
      case "save-area":await saveArea(areas.find(a=>a.id===id));break;
      case "stop-card":openRouteCard(id,button);break;
      case "pick-stop":
        if(!user){gate("pick-liked");break;}
        addingLikes=[];likeQuery="";show("like");break;
      case "add-liked":{
        if(!addingLikes?.length)break;
        const stops=[...new Set([...draft.stops,...addingLikes])];
        if(stops.length>27){notify("Choose up to 27 stops.");break;}
        draft.stops=stops;addingLikes=null;likeQuery="";show("planning");checkOrder();break;
      }
      case "remove-stop":if(draft.stops.length>1){draft.stops=draft.stops.filter(v=>v!==id);show("planning");}break;
      case "toggle-filter":showFilters(filters.hidden);break;
      case "filter-category":toggleCategory(button);break;
      case "reset-view":map.reset();break;
      case "menu":if(user)show("side");else gate("menu");break;
      case "dismiss":if(!e.target.closest(".postcard,.location-list"))back();break;
      case "other-places":choosingPlace=true;rerender();screen.querySelector('[data-act="close-places"]').focus();break;
      case "close-places":back();break;
      case "open-like":
        likeScroll=screen.querySelector(".cards").scrollTop;likeMapPlace=id;
        show("like-map");map.locateLikedPlace(get(id));
        document.querySelector("#map").focus({preventScroll:true});break;
      case "open-neighbor":openPlace(id,"neighbor");screen.querySelector(".face.front").focus();break;
      case "flip":if(!e.target.closest(".gallery,.back.expanded,a[href]"))flip();break;
      case "more":{const expanded=button.closest(".back").classList.toggle("expanded");button.textContent=expanded?"See less":"See more";button.setAttribute("aria-expanded",String(expanded));if(!expanded)measureCard();break;}
      case "favorite":await favorite();break;
      case "signup":case "forgot":{
        const data=new FormData(screen.querySelector("form"));formState={name:data.get("name"),email:data.get("email")};
        show(action==="signup"?"signup":"reset");break;
      }
      case "skip":case "back":back();break;
      case "close-side":if(!e.target.closest("aside"))show("home");break;
      case "like":case "trip":case "memory":selected=[];reviewId=null;show(action);break;
      case "profile":{const open=button.getAttribute("aria-expanded")!=="true";for(const item of screen.querySelectorAll(".signout"))item.hidden=!open;button.setAttribute("aria-expanded",String(open));break;}
      case "change-password":formState={email:user.email};show("reset");break;
      case "logout":await account.logout();user=null;book=null;selected=[];detail=null;draft=null;activeTrip=null;show("home");break;
      case "select":
        if(addingLikes){
          if(draft.stops.includes(id))break;
          addingLikes=addingLikes.includes(id)?addingLikes.filter(v=>v!==id):[...addingLikes,id];
          button.setAttribute("aria-pressed",String(addingLikes.includes(id)));
          screen.querySelector('[data-act="add-liked"]').disabled=!addingLikes.length;break;
        }
        selected=selected.includes(id)?selected.filter(v=>v!==id):[...selected,id];button.setAttribute("aria-pressed",String(selected.includes(id)));break;
      case "plan":beginPlan(selected,"like");break;
      case "edit-trip":
        editSavedTrip(activeTrip);
        break;
      case "add-trip":{
        const current=draft;
        await pendingOrder;
        if(view!=="planning"||current!==draft)break;
        if(!user){gate("save-plan");break;}
        const replace=planSource==="trip";
        await storeTrip(draft,replace);
        selected=[];
        if(replace){activeTrip=book.trips.find(t=>t.id===draft.id);walkingStop=null;show("go");}
        else show("trip");
        break;
      }
      case "open-trip":activeTrip=api?await account.getTrip(id):book.trips.find(t=>t.id===id);if(activeTrip?.stops.every(get))show("go");else notify("Some stops are unavailable in the current catalog.");break;
      case "start":walkingStop=0;clearTimeout(routeTimer);routeRequest?.abort();rerender();break;
      case "previous-stop":walkingStop--;rerender();break;
      case "arrived":
        if(walkingStop===activeTrip.stops.length-1){walkingStop=null;show("trip");notify("Walk finished.");}
        else{walkingStop++;rerender();}
        break;
      case "review":reviewId=id;rerender();screen.querySelector("textarea")?.focus();break;
      case "cancel-review":reviewId=null;rerender();break;
    }
  }
  phone.addEventListener("click",async e=>{
    const button=e.target.closest("[data-act]");if(!button||busy)return;
    busy=true;try{await act(button,e);}catch(err){notify(msg(err));}finally{busy=false;}
  });
  screen.addEventListener("submit",async e=>{
    e.preventDefault();if(busy)return;busy=true;
    const form=e.target,submit=form.querySelector('button:not([type="button"])');
    if(submit)submit.disabled=true;
    try{
      const data=Object.fromEntries(new FormData(form));
      if(form.id==="review-form"){
        if(!data.text.trim())throw new Error("Write a review before saving.");
        await update(b=>Object.assign(b.memories.find(m=>m.place===reviewId),{rating:Number(data.rating),text:data.text.trim()}),()=>account.review(reviewId,Number(data.rating),data.text.trim()));
        reviewId=null;rerender();return;
      }
      data.email=data.email.trim().toLowerCase();data.name=data.name?.trim();
      if(view==="signup"&&!data.name)throw new Error("Enter your name.");
      if(view==="signup"||view==="reset")window.validateNewPassword(data.password);
      if(view==="reset"){
        await account.reset(data);
        user=null;book=null;notify("Password updated. Log in to continue.");
        formState={email:data.email};show("login");return;
      }
      const result=await account[view](data);
      user={name:result.name,email:result.email};book=result.notebook;
      await restoreNotebookPlaces(book);
      const intent=pending;pending=null;formState={};
      if(intent==="favorite"){
        resumeFavoriteCard();
        if(!book.likes.includes(detail))await favorite();
      }else if(intent==="save-area"){await saveArea(currentArea);
      }else if(intent==="pick-liked"){addingLikes=[];likeQuery="";show("like");
      }else if(intent==="save-plan"){show("planning");await act({dataset:{act:"add-trip"}});}
      else show("side");
    }catch(err){
      const error=form.querySelector(".form-error");
      if(error&&form.isConnected){error.textContent=msg(err);error.hidden=false;}else notify(msg(err));
    }finally{if(submit)submit.disabled=false;busy=false;}
  });
  document.addEventListener("keydown",e=>{
    if(busy)return;
    if(e.key==="Escape" && !filters.hidden){
      e.preventDefault();showFilters(false);filterToggle.focus();return;
    }
    if(e.target.matches?.(".like-search input")){
      if(e.isComposing)return;
      if(e.key==="Escape" && e.target.value){
        e.preventDefault();
        e.target.value="";
        e.target.dispatchEvent(new Event("input",{bubbles:true}));
        return;
      }
      if(e.key==="Enter")e.target.blur();
    }
    if(e.key==="Escape"){e.preventDefault();back();}
    if((e.key==="Enter"||e.key===" ")&&e.target.classList.contains("face")){e.preventDefault();flip(true);}
  });
  if(api){
    api.lines().then(lines=>map.setLines(lines)).catch(()=>notify("The shared map lines could not be loaded."));
    phone.inert=true;
    try{
      const saved=await account.session();
      if(saved){user={name:saved.name,email:saved.email};book=saved.notebook;await restoreNotebookPlaces(book);}
    }catch{notify("Your session could not be restored.");}finally{phone.inert=false;}
  }
  show("home");
  if(["recommendations","walks"].includes(new URLSearchParams(location.search).get("view")))await openAreas();
})();
