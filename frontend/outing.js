/* Outing discovery and plan editor share the explorer's live catalog. */
window.createOutingEditor=function({get,h,safeImage,straightDistance,mapImageUrl,loadRoute}){
  const minutes=p=>(/museum|theat|cinema/i.test(p.category)?75:/park|gallery|garden|cafe|art/i.test(p.category)?40:25);
  const fmt=m=>m>=60?Math.floor(m/60)+"h"+(m%60?" "+m%60+"m":""):m+"m";
  const photo=(p,large=false)=>p?.photo?`<img alt="" loading="lazy" src="${safeImage(large?p.photo.replace(/\?size=marker$/,""):p.photo)}">`:"";
  let guideIndex=0;
  let firstCard=0,seenStarts=[];
  function enterGuide(areas){
    guideIndex=0;firstCard=0;
    if(!areas?.length)return;
    try{
      const saved=JSON.parse(localStorage.getItem("recommendation-starts"));
      if(Array.isArray(saved))seenStarts=saved.filter(id=>typeof id==="string");
    }catch{/* Keep using in-memory history if storage is unavailable. */}
    let options=areas.filter(a=>!seenStarts.includes(a.id));
    if(!options.length){
      const previous=seenStarts.at(-1);seenStarts=[];
      options=areas.length===1?areas:areas.filter(a=>a.id!==previous);
    }
    const pick=options[Math.floor(Math.random()*options.length)];
    firstCard=areas.indexOf(pick);seenStarts.push(pick.id);
    try{localStorage.setItem("recommendation-starts",JSON.stringify(seenStarts));}catch{}
  }
  function guide(areas,error,back){
    const cards=(areas?[...areas.slice(firstCard),...areas.slice(0,firstCard)]:[]).map(a=>{
      const stops=a.placeIds.map(get),time=stops.reduce((s,p)=>s+minutes(p),0);
      return `<article class="guide-card" data-walk="${h(a.id)}">
        <div class="guide-leaf">
          <button type="button" class="guide-front guide-photo" aria-label="Show route and stops for ${h(a.name)}" aria-expanded="false">${photo(stops.find(p=>p.photo),true)}</button>
          <template><section class="guide-back" aria-label="${h(a.name)} route and stops" inert>
            <div class="guide-scroll"><div class="guide-map">
              <button type="button" class="guide-map-cover" aria-label="Show cover for ${h(a.name)}"></button>
              ${stops.map((p,i)=>`<button type="button" class="guide-pin" data-act="stop-card" data-id="${h(p.id)}" aria-label="Stop ${i+1}, ${h(p.name)}"><span>${i+1}</span></button>`).join("")}
            </div>
            <ol class="guide-stops">${stops.map(p=>`<li data-place="${h(p.id)}"><button type="button" data-act="stop-card" data-id="${h(p.id)}"><span class="guide-thumb">${photo(p)}</span><span><strong>${h(p.name)}</strong><small>${h(p.category)}</small></span></button></li>`).join("")}</ol></div>
          </section></template>
        </div><div class="guide-copy"><strong class="guide-name">${h(a.name)}</strong><span>${h(a.summary)}</span><small>${h(a.borough)} · ${stops.length} stops · ~${fmt(time)} visiting</small></div><footer><button class="pill" data-act="save-area" data-id="${h(a.id)}">Add to trip</button></footer></article>`;
    });
    return `<section class="full collection like outing-guide"><header class="topbar">${back}<h1>Recommendations</h1></header>${cards.length?`<div class="guide-stage"><div class="guide-track" aria-label="Recommendations">${cards.join("")}</div><nav class="guide-pager" aria-label="Browse recommendations"><button class="round" data-page="-1" aria-label="Previous recommendation">‹</button><button class="round" data-page="1" aria-label="Next recommendation">›</button></nav><footer class="guide-mobile-actions"><button class="pill" data-act="save-area" disabled>Add to trip</button></footer></div>`:`<p class="empty">${error?"Recommendations could not load. Try again.":"No recommendations in this catalog yet."}</p>`}</section>`;
  }
  // Draw the stop sequence immediately, then replace it with the walking geometry.
  function routePreview(stops,route){
    const world=([lon,lat])=>[(lon+180)/360,(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2];
    const markers=stops.map(p=>world([p.longitude,p.latitude]));
    const measured=route?.kind==="walking" && route.geometry?.coordinates?.length>1;
    const line=measured?route.geometry.coordinates.map(world):markers;
    const w=320,height=180;
    function frame(points){
      const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
      const left=Math.min(...xs),top=Math.min(...ys),right=Math.max(...xs),bottom=Math.max(...ys);
      const scale=Math.min((w-54)/Math.max(right-left,1e-8),(height-60)/Math.max(bottom-top,1e-8));
      const zoom=Math.max(0,Math.min(19,Math.floor(Math.log2(scale/256))));
      return {cx:(left+right)/2,cy:(top+bottom)/2,zoom,unit:mapImageUrl?256*2**zoom:scale};
    }
    // Keep the first map when the walking path fits its viewport.
    let {cx,cy,zoom,unit}=frame(markers);
    if(measured && line.some(([x,y])=>Math.abs(x-cx)*unit>w/2-10 || Math.abs(y-cy)*unit>height/2-16))
      ({cx,cy,zoom,unit}=frame([...markers,...line]));
    const pixel=([x,y])=>[(w/2+(x-cx)*unit).toFixed(2),(height/2+(y-cy)*unit).toFixed(2)];
    const params=new URLSearchParams({lon:cx*360-180,lat:Math.atan(Math.sinh(Math.PI*(1-2*cy)))*180/Math.PI,zoom,width:w,height});
    const used=[];
    const leaders=markers.map(p=>{
      const [x,y]=pixel(p).map(Number);let mx=x,my=y;
      for(let n=1;n<=120 && used.some(([a,b])=>Math.hypot(a-mx,b-my)<32);n++){
        mx=Math.min(w-10,Math.max(10,x+5*Math.sqrt(n)*Math.cos(n*2.4)));
        my=Math.min(height-20,Math.max(12,y+5*Math.sqrt(n)*Math.sin(n*2.4)));
      }
      used.push([mx,my]);
      return `<path d="M${x} ${y} L${mx} ${my}" stroke="#ede2d4"/>`;
    });
    const artwork=`<svg viewBox="0 0 320 180" aria-hidden="true"><polyline points="${line.map(p=>pixel(p).join(",")).join(" ")}" fill="none" stroke="#ede2d4" stroke-width="2.5" stroke-linejoin="round" ${measured?"":'stroke-dasharray="4 4"'}/>${leaders.join("")}</svg>`;
    return {artwork,measured,imageUrl:mapImageUrl?mapImageUrl+"?"+params:null,positions:used.map(([x,y])=>[x/w*100,y/height*100])};
  }
  function mountGuide(root){
    const track=root.querySelector(".guide-track");if(!track)return;
    const cards=[...track.children],nav=root.querySelector(".guide-pager"),buttons=nav.querySelectorAll("button");
    const mobileAdd=root.querySelector(".guide-mobile-actions button");
    const prepareCard=new Map();
    function mountCard(card){
      const template=card.querySelector("template");template.replaceWith(template.content);
      const front=card.querySelector(".guide-front"),back=card.querySelector(".guide-back"),cover=card.querySelector(".guide-map-cover");
      const stops=[...card.querySelectorAll("[data-place]")].map(el=>get(el.dataset.place));
      const pins=card.querySelectorAll(".guide-pin"),scroll=card.querySelector(".guide-scroll");
      let loading=false,loaded=false,prepared=false,imageUrl=null,latest;
      function drawOverlay(){
        cover.querySelector("svg")?.remove();cover.querySelector("small")?.remove();
        cover.insertAdjacentHTML("beforeend",latest.artwork);
        if(!cover.querySelector("img"))cover.insertAdjacentHTML("beforeend",latest.measured?"<small>Google Maps</small>":"<small>Stop order</small>");
        latest.positions.forEach(([x,y],i)=>{pins[i].style.left=x+"%";pins[i].style.top=y+"%";});
      }
      function paint(route){
        latest=routePreview(stops,route);
        if(latest.imageUrl===imageUrl){drawOverlay();return;}
        const previous=cover.querySelector("img"),img=new Image(),url=latest.imageUrl;
        imageUrl=url;img.alt="";img.decoding="async";
        img.onload=()=>{
          if(imageUrl===url && previous){previous.replaceWith(img);drawOverlay();}
        };
        img.onerror=()=>{
          if(imageUrl!==url)return;
          img.remove();previous?.remove();imageUrl=null;drawOverlay();
        };
        if(!previous){cover.prepend(img);drawOverlay();}
        img.src=url;
      }
      async function prepare(){
        if(!track.isConnected || card.inert || loaded || loading)return;
        // Start the basemap and route together before the user turns the cover.
        if(!prepared){paint(null);prepared=true;}
        loading=true;
        try{
          const result=await loadRoute(stops.map(p=>p.id));
          if(track.isConnected && result?.kind==="walking" && result.geometry?.coordinates?.length>1){paint(result);loaded=true;}
        }catch{/* A failed route leaves the stop sequence available. */}
        finally{loading=false;}
      }
      prepareCard.set(card,prepare);
      front.addEventListener("click",()=>{
        if(card.inert)return;
        void prepare();
        scroll.scrollTop=0;card.classList.add("is-flipped");front.setAttribute("aria-expanded","true");front.inert=true;back.inert=false;cover.focus({preventScroll:true});
      });
      cover.addEventListener("click",()=>{
        card.classList.remove("is-flipped");front.inert=false;back.inert=true;front.setAttribute("aria-expanded","false");front.focus({preventScroll:true});
      });
    }
    // Duplicate only the two edge covers. Route data and actions belong to the real cards.
    const count=cards.length,loop=count>1,offset=loop?1:0;
    function edge(card){
      const el=document.createElement("article");
      el.className="guide-edge";el.inert=true;el.setAttribute("aria-hidden","true");
      const photo=card.querySelector(".guide-photo").cloneNode(true);
      photo.className="guide-photo";el.append(photo);
      return el;
    }
    if(loop){track.prepend(edge(cards[count-1]));track.append(edge(cards[0]));}
    const slotWidth=()=>loop?cards[1].getBoundingClientRect().left-cards[0].getBoundingClientRect().left:track.clientWidth;
    const wrap=i=>(i%count+count)%count;
    const jump=i=>track.scrollTo({left:(i+offset)*slotWidth(),behavior:"instant"});
    let active=null,warmTimer;
    function sync(){
      const width=slotWidth();if(!width)return;
      const slot=Math.max(0,Math.min(count+offset,Math.round(track.scrollLeft/width)));
      guideIndex=wrap(slot-offset);
      // Once snapped to an edge cover, move to its identical real card without animation.
      if(loop && (slot===0 || slot===count+1) && Math.abs(track.scrollLeft-slot*width)<1.5)jump(guideIndex);
      const current=cards[guideIndex];
      if(current!==active){
        if(active)active.inert=true;
        current.inert=false;
        if(!prepareCard.has(current))mountCard(current);
        mobileAdd.dataset.id=current.dataset.walk;mobileAdd.disabled=false;
        clearTimeout(warmTimer);
        if(active)warmTimer=setTimeout(prepareCard.get(current),120);
        else void prepareCard.get(current)();
        active=current;
      }
    }
    function step(n){
      if(!loop)return;
      track.scrollTo({left:(guideIndex+offset+n)*slotWidth(),behavior:matchMedia("(prefers-reduced-motion:reduce)").matches?"instant":"smooth"});
    }
    cards.forEach(card=>{card.inert=true;});
    nav.hidden=!loop;
    jump(Math.min(guideIndex,count-1));
    sync();track.addEventListener("scroll",sync,{passive:true});
    buttons.forEach(button=>button.addEventListener("click",()=>step(Number(button.dataset.page))));
    root.querySelector(".outing-guide").addEventListener("keydown",e=>{
      if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();step(e.key==="ArrowLeft"?-1:1);}
    });
  }
  function stopList(stops,editable=false){
    const rows=stops.map((id,i)=>{
      const p=get(id),name=h(p.name);
      const tile=`<button type="button" class="stop itinerary-stop" data-act="stop-card" data-id="${h(id)}" ${editable?'aria-keyshortcuts="ArrowUp ArrowDown Delete"':""}>
        <span class="stop-photo">${photo(p)}<span class="stop-number">${i+1}</span></span>
        <span class="stop-copy"><strong>${name}</strong><small>${h(p.category)}</small></span></button>`;
      if(!editable)return tile;
      return `<div class="stop-sleeve" data-index="${i}"><button class="stop-delete" data-act="remove-stop" data-id="${h(id)}" aria-label="Delete ${name}" inert ${stops.length===1?"disabled":""}>Delete</button><div class="plan-row">${tile}</div></div>`;
    });
    return `<div class="stop-list itinerary-stops">${rows.join("")}</div>`;
  }
  function editor(t,back,state){
    return `<div class="route-back">${back}</div><section class="route-sheet glass compact-plan"><header><h1>${h(t.name)}</h1><p class="summary">${t.stops.length} stops · Walking<span class="route-state" aria-live="polite">${h(state)}</span></p></header>${stopList(t.stops,true)}<div class="route-actions"><button class="link" data-act="pick-stop">Add</button><button class="pill" data-act="add-trip">Save</button></div></section>`;
  }
  function mountStops(root,move,invalidate){
    const list=root.querySelector(".compact-plan .stop-list");
    if(!list)return;
    const sleeves=[...list.children];
    let gesture=null,opened=null,blockClick=false;
    function reveal(row){
      if(opened){opened.classList.remove("revealed");opened.firstElementChild.inert=true;}
      opened=row;
      if(row){row.classList.add("revealed");row.firstElementChild.inert=false;}
    }
    function highlight(g){
      const r=list.getBoundingClientRect(),y=g.currentY;
      if(y<r.top+18)list.scrollTop-=6;
      if(y>r.bottom-18)list.scrollTop+=6;
      const center=row=>r.top+row.offsetTop+row.offsetHeight/2-list.scrollTop;
      const target=sleeves.reduce((best,row)=>Math.abs(center(row)-y)<Math.abs(center(best)-y)?row:best);
      if(g.target!==target){g.target?.classList.remove("drop-target");g.target=target;target.classList.add("drop-target");}
      g.sleeve.style.transform="translateY("+(y-g.y+list.scrollTop-g.scroll)+"px)";
      g.frame=requestAnimationFrame(()=>{if(gesture===g&&list.isConnected)highlight(g);});
    }
    function startDrag(g){
      if(gesture!==g||!list.isConnected)return;
      invalidate();g.axis="y";reveal(null);g.sleeve.classList.add("moving");highlight(g);
    }
    list.addEventListener("pointerdown",e=>{
      const row=e.target.closest(".plan-row");
      if(!row||e.button!==0||!e.isPrimary)return;
      blockClick=false;
      const sleeve=row.parentElement;
      const g=gesture={row,sleeve,id:e.pointerId,x:e.clientX,y:e.clientY,currentY:e.clientY,scroll:list.scrollTop,
        offset:sleeve===opened?72:0,mouse:e.pointerType==="mouse"};
      if(opened!==sleeve)reveal(null);
      if(!g.mouse && sleeves.length>1)g.hold=setTimeout(()=>startDrag(g),350);
      e.target.closest("button").setPointerCapture(e.pointerId);
    });
    // Keep quick swipes native. After a long press, the row owns vertical movement.
    list.addEventListener("touchmove",e=>{if(gesture?.axis==="y" && e.cancelable)e.preventDefault();},{passive:false});
    list.addEventListener("contextmenu",e=>{if(e.target.closest(".plan-row"))e.preventDefault();});
    list.addEventListener("pointermove",e=>{
      const g=gesture;if(!g||e.pointerId!==g.id)return;
      const dx=e.clientX-g.x,dy=e.clientY-g.y;g.currentY=e.clientY;
      if(!g.axis){
        if(Math.max(Math.abs(dx),Math.abs(dy))<7)return;
        clearTimeout(g.hold);
        g.axis=Math.abs(dx)>Math.abs(dy)?"x":g.mouse?"y":"scroll";
        if(g.axis==="scroll")return;
        if(g.axis==="y"){startDrag(g);return;}
        invalidate();
      }
      if(g.axis==="x"&&sleeves.length>1){
        g.sleeve.classList.add("sliding");
        g.row.style.transform="translateX("+Math.max(0,Math.min(72,g.offset+dx))+"px)";
      }
    });
    function finish(e){
      const g=gesture;if(!g||e.pointerId!==g.id)return;
      clearTimeout(g.hold);cancelAnimationFrame(g.frame);
      gesture=null;g.sleeve.style.transform="";g.row.style.transform="";g.sleeve.classList.remove("sliding","moving");g.target?.classList.remove("drop-target");
      blockClick=!!g.axis;
      if(e.type==="pointercancel")return;
      if(g.axis==="x")reveal(sleeves.length>1 && g.offset+e.clientX-g.x>32?g.sleeve:null);
      if(g.axis==="y" && g.target && g.target!==g.sleeve){
        const top=list.scrollTop;move(+g.sleeve.dataset.index,+g.target.dataset.index);
        root.querySelector(".itinerary-stops").scrollTop=top;
      }
    }
    list.addEventListener("pointerup",finish);
    list.addEventListener("pointercancel",finish);
    list.addEventListener("click",e=>{if(blockClick && e.target.closest(".plan-row") && e.detail){blockClick=false;e.stopPropagation();}},true);
    list.addEventListener("keydown",e=>{
      const sleeve=e.target.closest(".stop-sleeve");if(!sleeve)return;
      const i=+sleeve.dataset.index;
      if(e.key==="Delete"&&sleeves.length>1){e.preventDefault();reveal(sleeve);sleeve.firstElementChild.focus();return;}
      if(e.key==="Escape"&&opened){e.preventDefault();e.stopPropagation();reveal(null);sleeve.querySelector(".stop").focus();return;}
      if(!e.target.closest(".plan-row .stop")||!["ArrowUp","ArrowDown"].includes(e.key))return;
      e.preventDefault();const to=i+(e.key==="ArrowUp"?-1:1);
      if(to<0||to>=sleeves.length)return;
      move(i,to);root.querySelectorAll(".plan-row .stop")[to]?.focus();
    });
  }
  // Try every start with nearest-neighbor ordering, then improve the path by reversing segments.
  function candidate(ids){
    const dist=(a,b)=>straightDistance(get(a),get(b));
    const length=s=>s.reduce((n,id,i)=>n+(i?dist(id,s[i-1]):0),0);
    let best=ids.slice(),score=length(best);
    for(const first of ids){
      const path=[first],rest=ids.filter(id=>id!==first);
      while(rest.length){rest.sort((a,b)=>dist(path.at(-1),a)-dist(path.at(-1),b));path.push(rest.shift());}
      let changed=true,cost=length(path);
      while(changed){changed=false;for(let i=0;i<path.length-1;i++)for(let j=i+1;j<path.length;j++){
        const segment=path.slice(i,j+1).reverse(),trial=[...path.slice(0,i),...segment,...path.slice(j+1)],next=length(trial);
        if(next<cost-.1){path.splice(i,segment.length,...segment);cost=next;changed=true;}
      }}
      if(cost<score){score=cost;best=path;}
    }
    return best;
  }
  return {enterGuide,guide,mountGuide,editor,stopList,mountStops,candidate};
};
