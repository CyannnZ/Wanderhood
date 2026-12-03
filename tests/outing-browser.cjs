// Run against the local full catalog: node tests/outing-browser.cjs http://localhost:4837
const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {once} = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {setTimeout: delay} = require("node:timers/promises");

const url = new URL(process.argv[2] || "http://127.0.0.1:4821");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Use a local explorer");
const chrome = process.env.CHROME_PATH || [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium"
].find(p => fs.existsSync(p));
assert.ok(chrome, "Set CHROME_PATH to your Chromium executable");

async function run(){
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),"wanderhood-gestures-"));
  const browser=spawn(chrome,["--headless=new","--no-first-run","--disable-extensions",
    "--disable-background-timer-throttling","--remote-debugging-pipe","--user-data-dir="+profile,"about:blank"],
    {windowsHide:true,stdio:["ignore","ignore","ignore","pipe","pipe"]});
  const closed=once(browser,"exit");
  const pending=new Map(),errors=[],trace=[];
  let sequence=0,buffer="",sessionId;
  browser.stdio[4].setEncoding("utf8");
  browser.stdio[4].on("data",chunk=>{
    buffer+=chunk;
    let end;
    while((end=buffer.indexOf("\0"))>=0){
      const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);
      if(message.method==="Runtime.exceptionThrown")errors.push(message.params.exceptionDetails.text);
      if(message.method==="Tracing.dataCollected")trace.push(...message.params.value.filter(e=>e.dur>50000));
      if(process.env.GESTURE_TRACE && message.method==="Runtime.consoleAPICalled")console.log(...message.params.args.map(a=>a.value));
      const callback=pending.get(message.id);
      if(callback){
        pending.delete(message.id);
        if(message.error)callback.reject(Error(message.error.message));
        else callback.resolve(message.result);
      }
    }
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++sequence;pending.set(id,{resolve,reject});
    browser.stdio[3].write(JSON.stringify({id,method,params,sessionId})+"\0");
  });
  browser.once("exit",()=>{
    for(const callback of pending.values())callback.reject(Error("Browser closed"));
    pending.clear();
  });
  const evaluate=async expression=>{
    const result=await send("Runtime.evaluate",{expression,returnByValue:true});
    if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const touch=(type,points=[],timestamp)=>send("Input.dispatchTouchEvent",{
    type,timestamp,touchPoints:points.map(([x,y],i)=>({x,y,id:i+1}))
  });
  const watchdog=setTimeout(()=>browser.kill(),120000);
  try{
    const {targetInfos}=await send("Target.getTargets");
    const {targetId}=targetInfos.find(t=>t.type==="page" && t.url==="about:blank")
      || await send("Target.createTarget",{url:"about:blank"});
    ({sessionId}=await send("Target.attachToTarget",{targetId,flatten:true}));
    await send("Runtime.enable");await send("Page.enable");
    if(process.env.GESTURE_TRACE)await send("Tracing.start",{categories:"devtools.timeline,gpu,cc,blink",transferMode:"ReportEvents"});
    if(process.env.GESTURE_TRACE)await send("Page.addScriptToEvaluateOnNewDocument",{source:`
      new PerformanceObserver(list=>{for(const e of list.getEntries())console.log('long frame',Math.round(e.startTime),Math.round(e.duration),
        e.scripts.map(s=>s.sourceFunctionName+':'+Math.round(s.duration)).join(','))}).observe({type:'long-animation-frame',buffered:true});
    `});
    await send("Emulation.setDeviceMetricsOverride",{width:402,height:874,deviceScaleFactor:2,mobile:true});
    await send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});

    const manifest=require("../frontend/walk-areas.json");
    const [harlem,industry,hunters]=manifest.map(a=>a.placeIds);
    const likedFixture=[hunters[1],industry[3],harlem[3],hunters[2],industry[1],harlem[1]];
    // Keep browser verification out of the user's private notebook.
    await send("Page.addScriptToEvaluateOnNewDocument",{source:`
      document.addEventListener("click",e=>{window.lastInteraction=[e.clientX,e.clientY,e.target.outerHTML.slice(0,180)];},true);
      const original=window.fetch;
      const notebook={likes:${JSON.stringify(likedFixture)},trips:[],memories:[]};
      window.makeLegacy=()=>{
        const trip=notebook.trips[0];
        trip.orderConfirmed=false;trip.stops=trip.stops.slice(0,3);
        window.targetOrder=[trip.stops[1],trip.stops[0],trip.stops[2]];
      };
      window.fetch=(url,opt={})=>{
        const path=new URL(url,location.href).pathname;
        if(path.endsWith("/map/markers"))return original(url,opt).then(async response=>{
          const markers=await response.json();
          return Response.json(markers.filter(p=>p.id!==${JSON.stringify(manifest.at(-1).placeIds[0])}));
        });
        if(path.endsWith("/auth/login"))return Promise.resolve(Response.json({name:"Test",email:"test@example.org",notebook}));
        if(path.endsWith("/me/trips") && opt.method==="POST"){notebook.trips.unshift(JSON.parse(opt.body));window.savedArea=notebook.trips[0];return Promise.resolve(Response.json(notebook));}
        if(path.includes("/me/trips/")){
          const id=decodeURIComponent(path.split("/").pop()),i=notebook.trips.findIndex(t=>t.id===id);
          if(i<0)return Promise.resolve(Response.json({}, {status:404}));
          if(opt.method==="PUT"){notebook.trips[i]=JSON.parse(opt.body);window.editedTrip=notebook.trips[i];return Promise.resolve(Response.json(notebook));}
          return Promise.resolve(Response.json(notebook.trips[i]));
        }
        if(path.endsWith("/routes") && ${process.env.TEST_LIVE_GUIDE==="1"} && document.querySelector(".outing-guide") &&
          JSON.parse(opt.body).stops[0]===${JSON.stringify(industry[0])} && !window.testedLiveGuide){
          window.testedLiveGuide=true;
          const gate=new Promise(resolve=>window.releaseGuideRoute=resolve);
          return original(url,opt).then(async response=>{await gate;return response;});
        }
        if(path.endsWith("/routes"))return Promise.resolve(Response.json({kind:"walking",distanceMeters:JSON.stringify(JSON.parse(opt.body).stops)===JSON.stringify(window.targetOrder)?150:300,durationSeconds:240,geometry:null}));
        return original(url,opt);
      };`});
    await send("Page.navigate",{url:url.href});
    const until=async exp=>{for(let i=0;i<160;i++){if(await evaluate(exp))return;await delay(125);}throw Error("Timeout "+exp+" "+JSON.stringify(await evaluate('({view:document.querySelector("#phone")?.dataset.view,notice:document.querySelector("#notice")?.textContent,active:document.activeElement?.outerHTML?.slice(0,180),last:window.lastInteraction})'))+" "+errors.join(" "))};
    const view=v=>until('document.querySelector("#phone")?.dataset.view==='+JSON.stringify(v));
    const click=async a=>{await evaluate('document.querySelector(\'[data-act="'+a+'"]\').click()');await delay(70)};
    const cardOpen=()=>until('!!document.querySelector("dialog[open] .postcard")');
    await view("home");
    for(const [width,height] of [[402,874],[1440,900]]){
      await send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:width<500});
      await send("Emulation.setTouchEmulationEnabled",{enabled:width===402});
      const tap=async(x,y)=>{
        if(width===402){await touch("touchStart",[[x,y]]);await touch("touchEnd",[]);}
        else{
          await send("Input.dispatchMouseEvent",{type:"mousePressed",x,y,button:"left",clickCount:1});
          await send("Input.dispatchMouseEvent",{type:"mouseReleased",x,y,button:"left",clickCount:1});
        }
      };
      const outside=async()=>{
        assert.equal(await evaluate('document.querySelector("dialog[open] [data-act=back]")'),null);
        assert.ok(await evaluate('["none","1"].includes(getComputedStyle(document.querySelector("#phone")).scale)'));
        await until('document.elementFromPoint(8,80)?.matches("dialog[open] .detail") && !document.querySelector("dialog .postcard").getAnimations().length');
        await tap(8,80);
        await until('!document.querySelector("dialog[open]")');
      };
      const visiblePin='(()=>{for(const el of document.querySelectorAll("#markers .sticker")){const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;if(document.elementFromPoint(x,y)?.closest(".sticker")===el)return [x,y]}return null})()';
      await until(visiblePin);
      await evaluate('window.zoomFrames=[];window.recordRings=()=>zoomFrames.push(document.querySelectorAll("#markers .sticker.located").length);document.addEventListener("wanderhood:mapdraw",recordRings)');
      if(width===402){
        const pair=d=>[[width/2-d,height/2],[width/2+d,height/2]];
        await touch("touchStart",pair(40));
        for(const d of [48,60,72,84,96]){await touch("touchMove",pair(d));await delay(25);}
        await touch("touchEnd",[]);
      }else{
        await send("Input.dispatchMouseEvent",{type:"mouseWheel",x:width/2,y:height/2,deltaX:0,deltaY:-280});
      }
      await until('zoomFrames.length>=3');await delay(200);
      const rings=await evaluate('document.removeEventListener("wanderhood:mapdraw",recordRings);zoomFrames');
      assert.ok(rings.every(n=>n===0),"Unselected map pins showed a location ring while zooming: "+rings);
      await click("reset-view");await delay(350);
      const down=([x,y])=>width===402?touch("touchStart",[[x,y]]):send("Input.dispatchMouseEvent",{type:"mousePressed",x,y,button:"left",clickCount:1});
      const up=([x,y])=>width===402?touch("touchEnd",[]):send("Input.dispatchMouseEvent",{type:"mouseReleased",x,y,button:"left",clickCount:1});
      const pressFill="rgba(90, 90, 90, 0.5)";
      const markerPressed=()=>evaluate('document.querySelector(".sticker.is-pressed") && getComputedStyle(document.querySelector(".sticker.is-pressed .sticker-photo"),"::after").backgroundColor');
      await until(visiblePin);
      const pointOnPin=await evaluate(visiblePin);
      await down(pointOnPin);assert.equal(await markerPressed(),pressFill);
      const draggedTo=[pointOnPin[0]+12,pointOnPin[1]];
      if(width===402)await touch("touchMove",[draggedTo]);
      else await send("Input.dispatchMouseEvent",{type:"mouseMoved",x:draggedTo[0],y:draggedTo[1],buttons:1});
      assert.equal(await markerPressed(),null);
      await up(draggedTo);await view("home");
      await until(visiblePin);const pinToOpen=await evaluate(visiblePin);
      await down(pinToOpen);assert.equal(await markerPressed(),pressFill);await up(pinToOpen);await view("detail");
      await delay(400);
      const mapPosition=()=>evaluate('document.querySelector(".city-overview").style.transform');
      const position=await mapPosition();assert.ok(position);
      await tap(8,80);await view("home");
      for(let i=0;i<5;i++){await delay(50);assert.equal(await mapPosition(),position,"Dismissing a card must keep the map in place");}
      // A subsequent deliberate drag still moves the map.
      if(width===402){
        await touch("touchStart",[[width/2,height/2]]);await touch("touchMove",[[width/2+58,height/2]]);await touch("touchEnd",[]);
      }else{
        await send("Input.dispatchMouseEvent",{type:"mousePressed",x:width/2,y:height/2,button:"left",clickCount:1});
        await send("Input.dispatchMouseEvent",{type:"mouseMoved",x:width/2+58,y:height/2,buttons:1});
        await send("Input.dispatchMouseEvent",{type:"mouseReleased",x:width/2+58,y:height/2,button:"left",clickCount:1});
      }
      await until('document.querySelector(".city-overview").style.transform!=='+JSON.stringify(position));
      const areaControl=()=>evaluate('(()=>{const b=document.querySelector(".map-buttons [data-act=areas]"),r=b.getBoundingClientRect(),g=b.firstElementChild.getBoundingClientRect();return {at:[r.x+r.width/2,r.y+r.height/2],size:[r.width,r.height],icon:[g.width,g.height],fill:getComputedStyle(b).backgroundColor}})()');
      await until('!document.querySelector("#map").classList.contains("moving")');await delay(200);
      const idle=await areaControl();assert.deepEqual(idle.size,[44,44]);
      assert.ok(idle.icon.every(v=>Math.abs(v-21.84)<.02));assert.equal(idle.fill,"rgba(0, 0, 0, 0)");
      await down(idle.at);assert.equal((await areaControl()).fill,pressFill);
      await up(idle.at);await view("areas");
      assert.equal(await evaluate('document.querySelector(".topbar h1").textContent'),"Recommendations");
      const cardIds=()=>evaluate('[...document.querySelectorAll(".guide-card")].map(c=>c.dataset.walk)');
      const opening=(await cardIds())[0];
      assert.deepEqual((await cardIds()).sort(),manifest.map(a=>a.id).sort());
      assert.equal(await evaluate('document.querySelector(".guide-card:not([inert])").dataset.walk'),opening);
      assert.equal(await evaluate('new Set([...document.querySelectorAll(".guide-photo")].map(p=>p.clientWidth+"x"+p.clientHeight)).size'),1);
      assert.equal(await evaluate('new Set([...document.querySelectorAll(".guide-card")].map(p=>p.clientHeight)).size'),1);
      assert.equal(await evaluate('!!document.querySelector(".guide-pager output")'),false);
      assert.equal(await evaluate('getComputedStyle(document.querySelector(".guide-pager")).display==="none"'),width===402);
      if(width===402){
        assert.equal(await evaluate('document.querySelectorAll(".guide-map svg").length'),1);
        assert.ok(await evaluate('!!document.querySelector(".guide-card:not([inert]) .guide-map img[src]")'));
      }
      const pageBy=async n=>evaluate(`document.querySelector('[data-page="${n}"]').click()`);
      const realStart=()=>until('(()=>{const t=document.querySelector(".guide-track"),c=document.querySelector(".guide-card:not([inert])");return !!c && Math.abs((c.getBoundingClientRect().left+c.getBoundingClientRect().right-t.getBoundingClientRect().left-t.getBoundingClientRect().right)/2)<1.5})()');
      const mobileCTA=()=>evaluate('(()=>{const b=document.querySelector(".guide-mobile-actions button"),r=b.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()');
      const fixedPosition=await mobileCTA();
      assert.equal(fixedPosition[2]>0,width===402);
      const wrapStep=async n=>{
        if(width!==402){await pageBy(n);return;}
        const [x,y]=await evaluate('(()=>{const r=document.querySelector(".guide-card:not([inert]) .guide-photo").getBoundingClientRect();return [r.left+r.width/2,r.top+45]})()');
        await touch("touchStart",[[x,y]]);
        for(let i=1;i<=8;i++){await touch("touchMove",[[x-n*20*i,y]]);await delay(16);if(i===4)assert.deepEqual(await mobileCTA(),fixedPosition);}
        await touch("touchEnd",[]);
      };
      await wrapStep(-1);await until('document.querySelector(".guide-card:not([inert])")===Array.from(document.querySelectorAll(".guide-card")).at(-1)');await realStart();
      await wrapStep(1);await until('document.querySelector(".guide-card:not([inert])")===document.querySelector(".guide-card")');await realStart();
      // Drive the same next button through every slot, including the wraparound.
      await send("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"reduce"}]});
      const circuit=await send("Runtime.evaluate",{awaitPromise:true,returnByValue:true,expression:`(async()=>{
        const current=()=>document.querySelector(".guide-card:not([inert])").dataset.walk;
        const result=[current()],next=document.querySelector("[data-page='1']");
        for(let i=0;i<${manifest.length};i++){
          next.click();
          for(let n=0;n<20 && current()===result.at(-1);n++)await new Promise(requestAnimationFrame);
          result.push(current());
        }
        return result;
      })()`});
      assert.deepEqual(circuit.result.value,[...await cardIds(),opening]);
      await send("Emulation.setEmulatedMedia",{features:[]});
      const selectCard=async id=>{
        await evaluate(`(()=>{const t=document.querySelector(".guide-track"),c=[...t.querySelectorAll(".guide-card")],i=c.findIndex(el=>el.dataset.walk===${JSON.stringify(id)});t.scrollTo({left:(i+1)*(c[1].getBoundingClientRect().left-c[0].getBoundingClientRect().left),behavior:"instant"})})()`);
        await until('document.querySelector(".guide-card:not([inert])").dataset.walk==='+JSON.stringify(id));await realStart();
      };
      const fixtureId=manifest[width===402?1:0].id;
      await selectCard(fixtureId);
      const activeSel=".guide-card:not([inert])";
      const activeClick=async child=>evaluate('document.querySelector('+JSON.stringify(activeSel+' '+child)+').click()');
      const addActiveWalk=async()=>{
        const activeId=await evaluate('document.querySelector(".guide-card:not([inert])").dataset.walk');
        const sel=width===402?".guide-mobile-actions button":activeSel+" [data-act=save-area]";
        assert.equal(await evaluate('document.querySelector('+JSON.stringify(sel)+').dataset.id'),activeId);
        await evaluate('document.querySelector('+JSON.stringify(sel)+').click()');
      };
      const activeName=await evaluate('document.querySelector(".guide-card:not([inert]) .guide-name").textContent');
      assert.equal(await evaluate('document.querySelectorAll(".guide-card [data-act=area]").length'),0);
      const captionY=()=>evaluate('document.querySelector(".guide-card:not([inert]) .guide-copy").getBoundingClientRect().top');
      const beforeFlip=await captionY();
      assert.equal(await evaluate('document.querySelector(".guide-return")'),null);
      if(width===402 && process.env.TEST_LIVE_GUIDE==="1"){
        await until('window.testedLiveGuide && document.querySelector(".guide-card:not([inert]) .guide-map img")?.naturalWidth>0');
        assert.ok(await evaluate('document.querySelector(".guide-card:not([inert]) .guide-map polyline").hasAttribute("stroke-dasharray")'));
      }
      await activeClick(".guide-front");
      await until('!!document.querySelector(".is-flipped .guide-map svg")');
      if(width===402 && process.env.TEST_LIVE_GUIDE==="1")await evaluate('window.releaseGuideRoute()');
      if(width===402 && process.env.TEST_LIVE_GUIDE==="1")await until('document.querySelector(".is-flipped .guide-map img")?.naturalWidth>0 && !document.querySelector(".is-flipped .guide-map polyline").hasAttribute("stroke-dasharray")');
      assert.equal(await evaluate('document.querySelectorAll(".is-flipped .guide-stops li").length'),5);
      assert.equal(await evaluate('document.querySelectorAll(".is-flipped .guide-stops li:has(img):has(strong):has(small)").length'),5);
      await until('!document.querySelector(".is-flipped .guide-back").getAnimations().length');
      assert.equal(await captionY(),beforeFlip);
      const guidePoint=async(selector,corner=false)=>evaluate(`(()=>{const b=document.querySelector(".is-flipped "+${JSON.stringify(selector)}),r=b.getBoundingClientRect(),x=r.left+(${corner}?12:r.width/2),y=r.top+(${corner}?12:r.height/2);return [x,y,document.elementFromPoint(x,y)?.closest("button")===b]})()`);
      async function checkDetails(selector){
        const [x,y,hit]=await guidePoint(selector);
        assert.ok(hit,selector+" must be hittable");
        const name=await evaluate(`(()=>{const id=document.querySelector(".is-flipped "+${JSON.stringify(selector)}).dataset.id;return document.querySelector(".is-flipped [data-place='"+id+"'] strong").textContent})()`);
        const scroll=await evaluate('document.querySelector(".is-flipped .guide-scroll").scrollTop');
        await tap(x,y);await cardOpen();
        assert.equal(await evaluate('document.querySelector("dialog[open]").ariaLabel'),name);
        if(width===402){
          assert.ok(await evaluate('document.querySelector("#phone").hasAttribute("data-touch-input")'));
          assert.equal(await evaluate('getComputedStyle(document.querySelector("dialog .face.front")).outlineStyle'),"none");
          if(selector===".guide-pin"){
            await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Tab",windowsVirtualKeyCode:9});
            await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Tab",windowsVirtualKeyCode:9});
            assert.ok(await evaluate('!document.querySelector("#phone").hasAttribute("data-touch-input") && document.activeElement.matches(":focus-visible") && getComputedStyle(document.activeElement).outlineStyle!=="none"'));
          }
        }
        await outside();
        assert.equal(await evaluate('document.querySelector(".is-flipped .guide-scroll").scrollTop'),scroll);
        await until('!document.querySelector("#phone").getAnimations().some(a=>a.playState==="running")');
      }
      await checkDetails(".guide-pin");
      await evaluate('document.querySelector(".is-flipped .guide-scroll").scrollTop=999');
      assert.ok(await evaluate('(()=>{const s=document.querySelector(".is-flipped .guide-scroll");return s.scrollTop+s.clientHeight>=s.scrollHeight-1})()'));
      await checkDetails(".guide-stops li:last-child button");
      await evaluate('document.querySelector(".is-flipped .guide-scroll").scrollTop=0');
      const [mapX,mapY,blank]=await guidePoint(".guide-map-cover",true);
      assert.ok(blank);await tap(mapX,mapY);
      await until('!document.querySelector(".is-flipped")');
      assert.equal(await captionY(),beforeFlip);await activeClick(".guide-front");
      await addActiveWalk();
      if(width===402){
        await view("login");
        await evaluate(`document.querySelector('input[name=email]').value='test@example.org';document.querySelector('input[name=password]').value='example-password';document.querySelector('#auth-form').requestSubmit()`);
      }
      await view("planning");assert.equal(await evaluate('document.querySelector(".compact-plan h1").textContent'),activeName);
      await until('document.querySelectorAll("button.route-dot").length===5');
      for(const n of [1,2,3]){
        await until('!document.querySelector("#phone").getAnimations().some(a=>a.playState==="running")');
        await until('!document.querySelector(".route-state")?.textContent.includes("Finding")');
        await delay(250);
        const pin=await evaluate(`(()=>{const b=[...document.querySelectorAll("button.route-dot")].find(b=>+b.textContent===${n}),r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return {name:b.ariaLabel,x,y,hit:document.elementFromPoint(x,y)?.closest("button")===b}})()`);
        assert.ok(pin.hit,"visible and hittable pin "+n+" "+JSON.stringify(pin));
        await send("Input.dispatchMouseEvent",{type:"mousePressed",x:pin.x,y:pin.y,button:"left",clickCount:1});
        await send("Input.dispatchMouseEvent",{type:"mouseReleased",x:pin.x,y:pin.y,button:"left",clickCount:1});
        await cardOpen();await view("planning");assert.equal(await evaluate('document.querySelector(".postcard").ariaLabel'),pin.name);
        await outside();await view("planning");await until('document.querySelectorAll("button.route-dot").length===5');
      }
      const order=()=>evaluate('[...document.querySelectorAll(".plan-row .stop")].map(b=>b.dataset.id)');
      const point=(selector,i=0)=>evaluate(`(()=>{const el=document.querySelectorAll(${JSON.stringify(selector)})[${i}],r=el.getBoundingClientRect();return [r.left+Math.min(30,r.width/2),r.top+r.height/2]})()`);
      const gesture=async(a,b,hold=false)=>{
        if(width===402)await touch("touchStart",[a]);
        else await send("Input.dispatchMouseEvent",{type:"mousePressed",x:a[0],y:a[1],button:"left",clickCount:1});
        if(hold)await delay(450);
        for(let i=1;i<=6;i++){
          const x=a[0]+(b[0]-a[0])*i/6,y=a[1]+(b[1]-a[1])*i/6;
          if(width===402)await touch("touchMove",[[x,y]]);
          else await send("Input.dispatchMouseEvent",{type:"mouseMoved",x,y,buttons:1});
        }
        if(width===402)await touch("touchEnd",[]);
        else await send("Input.dispatchMouseEvent",{type:"mouseReleased",x:b[0],y:b[1],button:"left",clickCount:1});
        await delay(100);
      };
      async function removeFirst(){
        const pos=await point(".plan-row .stop");
        await gesture(pos,[pos[0]+84,pos[1]]);
        await until('!!document.querySelector(".revealed .stop-delete:not([inert])")');
        assert.equal(await evaluate('!!document.querySelector("dialog[open]")'),false);
        await evaluate('document.querySelector(".revealed .stop-delete").click()');
      }
      const stopListHeight=()=>evaluate('document.querySelector(".itinerary-stops").clientHeight');
      const listHeight=await stopListHeight();
      const initial=await order();
      assert.equal(await evaluate('document.querySelectorAll(".plan-row .stop:has(img):has(strong):has(small)").length'),initial.length);
      assert.equal(await evaluate('!!document.querySelector(".stop-grip")'),false);
      assert.ok(await evaluate('document.querySelector("[data-act=add-trip]").getBoundingClientRect().left-document.querySelector("[data-act=pick-stop]").getBoundingClientRect().right<20'));
      if(width===402){
        const xy=await point(".plan-row .stop",2);await gesture(xy,[xy[0],xy[1]-65]);
        await until('document.querySelector(".itinerary-stops").scrollTop>0');
        assert.deepEqual(await order(),initial);await delay(350);
        await evaluate('document.querySelector(".itinerary-stops").scrollTop=0');
      }
      await removeFirst();assert.equal((await order()).length,4);assert.equal(await stopListHeight(),listHeight);
      assert.equal(await evaluate('document.querySelector("[data-act=pick-stop]").textContent'),"Add");
      await click("pick-stop");await view("like");
      assert.equal(await evaluate('document.querySelector(".topbar h1").textContent'),"Like");
      const likeIds=()=>evaluate('[...document.querySelectorAll(".like-card")].map(card=>card.dataset.id)');
      const preselected=initial.slice(1).filter(id=>likedFixture.includes(id));
      assert.equal(preselected.length,2);
      assert.deepEqual(await likeIds(),[...preselected,...likedFixture.filter(id=>!preselected.includes(id))]);
      assert.deepEqual(await evaluate('[...document.querySelectorAll(".check[aria-pressed=true]:disabled")].map(b=>b.dataset.id)'),preselected);
      assert.ok(await evaluate('document.querySelector("[data-act=add-liked]").disabled'));
      const selectNew=()=>evaluate('document.querySelector(".check:not(:disabled)").click()');
      await selectNew();await click("back");await view("planning");assert.equal((await order()).length,4);
      async function checkLikedLocation(){
        const id=await evaluate('document.querySelector(".like-open").dataset.id');
        await click("open-like");await view("like-map");
        assert.equal(await evaluate('!!document.querySelector(".collection.like, dialog[open], .postcard")'),false);
        const pin='#markers .located[data-place="'+id+'"]';
        await until(`(()=>{const el=document.querySelector(${JSON.stringify(pin)});if(!el || !el.checkVisibility())return false;const r=el.getBoundingClientRect();return Math.abs(r.left+r.width/2-innerWidth/2)<4 && Math.abs(r.top+r.height/2-innerHeight/2)<4})()`);
        await evaluate('document.querySelector('+JSON.stringify(pin)+').click()');await cardOpen();await outside();
        await click("back");await view("like");
      }
      await click("pick-stop");await view("like");await selectNew();
      await checkLikedLocation();
      assert.equal(await evaluate('document.querySelector("[data-act=add-liked]").disabled'),false);
      await click("add-liked");await view("planning");
      const before=await order();assert.equal(before.length,5);
      await gesture(await point(".plan-row .stop"),await point(".plan-row .stop",1),width===402);
      assert.deepEqual(await order(),[before[1],before[0],...before.slice(2)]);
      assert.equal(await evaluate('!!document.querySelector("dialog[open],.compact-plan details,.compact-plan [data-act=start]")'),false);
      await click("add-trip");await view("go");
      assert.equal(await stopListHeight(),listHeight);
      assert.equal(await evaluate('document.querySelectorAll(".itinerary-stops .stop:has(img):has(strong):has(small)").length'),5);
      await evaluate('document.querySelector(".itinerary-stops .stop").click()');await cardOpen();await outside();
      await click("back");await view("trip");
      const count=await evaluate('document.querySelectorAll(".trip-card").length');
      const tripId=await evaluate('document.querySelector(".trip-card").dataset.id');
      await click("open-trip");await view("go");await click("edit-trip");await view("planning");
      const original=await order();
      await removeFirst();await click("back");await view("go");await click("edit-trip");await view("planning");
      assert.deepEqual(await order(),original);
      await removeFirst();await click("add-trip");await view("go");
      assert.equal(await evaluate('window.editedTrip.id'),tripId);
      assert.deepEqual(await evaluate('window.editedTrip.stops'),original.slice(1));
      await click("back");await view("trip");assert.equal(await evaluate('document.querySelectorAll(".trip-card").length'),count);
      if(width===402){
        await evaluate('window.makeLegacy()');await click("open-trip");await click("edit-trip");await view("planning");
        await until('JSON.stringify([...document.querySelectorAll(".plan-row .stop")].map(b=>b.dataset.id))===JSON.stringify(window.targetOrder)');
        await click("add-trip");await view("go");await click("edit-trip");await view("planning");
        assert.deepEqual(await order(),await evaluate('window.targetOrder'));
        await click("back");await view("go");await click("back");await view("trip");
      }
      await click("back");await view("side");
      await evaluate('document.querySelector(".side-wrap").click()');await view("home");
      await click("areas");await view("areas");
      assert.notEqual((await cardIds())[0],opening);
      await selectCard(fixtureId);await addActiveWalk();await view("planning");
      await click("back");await view("go");await click("back");await view("trip");
      assert.equal(await evaluate('document.querySelectorAll(".trip-card").length'),count);
      await click("back");await view("side");await evaluate('document.querySelector(".side-wrap").click()');await view("home");
      await click("menu");await view("side");await click("like");await view("like");
      await checkLikedLocation();
      assert.deepEqual(await likeIds(),likedFixture);
      assert.equal(await evaluate('document.querySelectorAll(".check[aria-pressed=true],.check:disabled").length'),0);
      await click("back");await view("side");await evaluate('document.querySelector(".side-wrap").click()');await view("home");
      console.log("PASS at "+width+" x "+height);
    }
    assert.deepEqual(errors,[]);
  }finally{
    clearTimeout(watchdog);
    if(browser.exitCode===null){
      browser.stdio[3].write(JSON.stringify({id:++sequence,method:"Browser.close"})+"\0");
      const timer=setTimeout(()=>browser.kill(),3000);await closed;clearTimeout(timer);
    }
    const tmp=path.resolve(os.tmpdir());
    if(path.dirname(path.resolve(profile))===tmp && path.basename(profile).startsWith("wanderhood-gestures-"))
      fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});
