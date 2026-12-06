// Run against a local explorer using PLACE_SOURCE=sample:
// node tests/map-gestures.cjs [http://127.0.0.1:4821]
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
  const watchdog=setTimeout(()=>browser.kill(),60000);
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
    for(const pass of ["Cold browser / first page","Same browser / fresh page"]){
      console.log(pass);
      await send("Page.navigate",{url:"about:blank"});
      await send("Page.navigate",{url:url.href});
      for(let i=0;i<120;i++){
        if(await evaluate("!!document.querySelector('.sticker .sticker-art')"))break;
        await delay(80);
      }
      const representative=await evaluate("document.querySelector('.sticker').getAttribute('aria-label').split(' · ')[0]");
      await evaluate(`const tracked=document.querySelector('.sticker').dataset.place;window.readPin=()=>{
        const b=document.querySelector('[data-place='+CSS.escape(tracked)+']'),a=b.querySelector('.sticker-art');
        const r=b.getBoundingClientRect(),m=new DOMMatrix(getComputedStyle(a).transform);
        return {x:r.x+r.width/2,y:r.y+r.height/2,size:a.offsetWidth*Math.hypot(m.a,m.b),hit:r.width};
      };
      window.samples=[];window.record=false;
      const brand=document.querySelector('.credit span'),buttons=document.querySelector('.map-buttons');
      const anchor=buttons.getBoundingClientRect(),brandAnchor=brand.getBoundingClientRect();
      requestAnimationFrame(function sample(t){
        if(record){
          const b=buttons.getBoundingClientRect(),w=brand.getBoundingClientRect();
          samples.push({t,...readPin(),branded:w.width>0,buttonsFixed:b.x===anchor.x && b.y===anchor.y,
            brandFixed:!w.width || (w.x===brandAnchor.x && w.y===brandAnchor.y)});
        }
        requestAnimationFrame(sample);
      });`);
      const pin=()=>evaluate("readPin()");
      const start=()=>evaluate("samples=[];record=true");
      const finish=async label=>{
        const samples=await evaluate("record=false;samples");
        assert.ok(samples.length>8,"Not enough frames for "+label);
        assert.ok(samples.every(s=>s.buttonsFixed && s.brandFixed),"Map controls moved during "+label);
        const gaps=samples.slice(1).map((s,i)=>s.t-samples[i].t).sort((a,b)=>a-b);
        const p=q=>+gaps[Math.ceil(gaps.length*q)-1].toFixed(1);
        console.log(label,JSON.stringify({frames:samples.length,p50:p(.5),p95:p(.95),max:p(1),over50ms:gaps.filter(n=>n>50.5).length}));
        assert.ok(p(.95)<34,"Sustained frame stalls during "+label);
        return samples;
      };
      const home=await pin();assert.equal(home.hit,44);
      assert.equal(await evaluate("innerHeight-buttons.getBoundingClientRect().bottom"),24,"Map controls bottom gap");
      await evaluate("document.fonts.ready");
      const credit=await evaluate(`(()=>{
        const rect=s=>document.querySelector(s).getBoundingClientRect();
        return [rect('.credit').left-rect('#phone').left,rect('#phone').bottom-rect('.credit').bottom,
          rect('.credit span').left-rect('.credit').left,rect('.credit').height];
      })()`);
      assert.deepEqual(credit,[0,0,12,84],"Figma credit anchor at 402 × 874");
      const labelOpaque=()=>evaluate(`[...document.querySelectorAll('.sticker-title')].every(el=>{
        for(let n=el;n;n=n.parentElement)if(Number(getComputedStyle(n).opacity)!==1)return false;
        return true;
      })`);
      assert.ok(await labelOpaque(),"All overview marker labels must be solid");
      const spread=r=>[[home.x-r,home.y],[home.x+r,home.y]];
      async function pinch(from,to,label){
        await start();await touch("touchStart",spread(from));
        for(let i=1;i<=32;i++){
          await touch("touchMove",spread(from*Math.pow(to/from,i/32)));
          await delay(9);
        }
        await touch("touchEnd");await delay(65);
        const samples=await finish(label);
        assert.equal(samples.at(-1).branded,to<from,"Show Wanderhood only at city scale");
        assert.ok((samples.at(-1).size-samples[0].size)*Math.sign(to-from)>0,"POI did not resize during "+label);
        const drift=Math.max(...samples.map(s=>Math.hypot(s.x-home.x,s.y-home.y)));
        assert.ok(drift<3,"Pinch anchor drifted "+drift.toFixed(1)+" px");
        return pin();
      }
      const near=await pinch(18,72,"pinch out"),again=await pinch(72,18,"pinch in");
      assert.ok(near.size>home.size*2);
      assert.ok(Math.abs(again.size-home.size)<.15);
      const repeated=await pinch(18,72,"repeat pinch out");
      assert.ok(Math.abs(repeated.size-near.size)<.15);
      async function shift(dx){
        const from=dx>0?65:335;
        await touch("touchStart",[[from,610]]);
        for(let i=1;i<=12;i++){await touch("touchMove",[[from+dx*i/12,610]]);await delay(10);}
        await delay(100);await touch("touchEnd");await delay(60);
      }
      await shift(265);
      assert.ok(await evaluate(`[...document.querySelectorAll('.sticker')].some(b=>{
        const r=b.getBoundingClientRect();return Math.abs(r.x+r.width/2-innerWidth)<1;
      })`),"Nearby places should dock at the right edge");
      assert.ok(await labelOpaque(),"Edge marker labels must stay solid");
      await shift(-265);
      const tap=async ([x,y])=>{await touch("touchStart",[[x,y]]);await touch("touchEnd");await delay(90);};
      await tap([repeated.x,repeated.y]);
      assert.equal(await evaluate("document.querySelector('.postcard').getAttribute('aria-label')"),representative);
      await delay(340);
      const focused=await pin();
      assert.ok(await evaluate(`(()=>{
        const heart=document.querySelector('.front .heart'),r=heart.getBoundingClientRect();
        const label=document.querySelector('.front .type-label'),arc=label.querySelector('path');
        return label.getBoundingClientRect().right<r.left &&
          arc.getPointAtLength(arc.getTotalLength()/2).y>arc.getPointAtLength(0).y &&
          document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===heart;
      })()`),"The downward label should leave the heart visible and tappable");
      const layout=await evaluate(`(()=>{
        const card=document.querySelector('.postcard'),r=card.getBoundingClientRect();
        const tip=card.querySelector('.front .detail-tip').getBoundingClientRect();
        const sizes=[...card.querySelectorAll('.place-name,.tagline,.address,.rating,.story,.more,.type-label text')].map(n=>parseFloat(getComputedStyle(n).fontSize));
        return {width:r.width,height:r.height,center:[r.x+r.width/2,r.y+r.height/2],tip:[tip.x+tip.width/2,tip.bottom],sizes};
      })()`);
      assert.equal(layout.width,354);assert.ok(Math.abs(layout.height/layout.width-1.2)<.001);
      assert.ok(Math.hypot(layout.center[0]-201,layout.center[1]-437)<1 && layout.sizes.every(Number.isInteger));
      assert.ok(Math.hypot(focused.x-layout.tip[0],focused.y-layout.tip[1])<1,"Map should align with the enlarged card tip");
      const face=await evaluate("(()=>{const r=document.querySelector('.postcard').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()");
      await tap(face);assert.equal(await evaluate("document.querySelector('.postcard').classList.contains('flipped')"),true);
      await tap([16,195]);await delay(210);const afterCard=await pin();
      assert.ok(Math.abs(afterCard.size-near.size)<.15 && Math.hypot(afterCard.x-near.x,afterCard.y-near.y)<.5);
      await pinch(72,18,"repeat pinch in");
      async function resetToOverview(){
        const center=await evaluate(`(()=>{const r=document.querySelector('[data-act="reset-view"]').getBoundingClientRect();
          return [r.x+r.width/2,r.y+r.height/2];})()`);
        await tap(center);await delay(300);
        const p=await pin();
        assert.ok(Math.hypot(p.x-home.x,p.y-home.y)<.5,"Reset should restore the original city center");
      }
      async function panAtOverview(hold){
        await resetToOverview();
        const before=await pin();
        await start();
        // Event times describe finger speed independently of the automation round trip.
        const t=Date.now()/1000, steps=11, stepMs=16, holdMs=hold?180:16;
        await touch("touchStart",[[110,625]],t);
        for(let i=1;i<=steps;i++){
          await touch("touchMove",[[110+6*i,625-2*i]],t+i*stepMs/1000);
          await delay(stepMs);
        }
        await send("Runtime.evaluate",{expression:"new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))",awaitPromise:true});
        const release=await pin();
        await delay(holdMs);
        await touch("touchEnd",[],t+(steps*stepMs+holdMs)/1000);
        await delay(420);
        const rest=await pin(),drag=release.x-before.x,coast=rest.x-release.x;
        const label=hold?"drag and hold":"pan and coast";
        assert.ok((await finish(label)).every(s=>s.branded),"Wanderhood disappeared during city pan");
        console.log(label+" displacement (CSS px)",{drag,coast});
        assert.ok(Math.abs(drag-66)<1,`Overview drag moved ${drag} px for 66 px of input`);
        if(hold)assert.ok(Math.abs(coast)<.5,`Map drifted ${coast} px after a held release`);
        else assert.ok(coast>1,`Flick coasted only ${coast} px after release`);
        return rest;
      }
      await panAtOverview(true);
      const rest=await panAtOverview(false);
      assert.equal(await evaluate("document.querySelector('#phone').dataset.view"),"home");
      console.log("POI diameter (CSS px)",[home,near,again].map(p=>+p.size.toFixed(2)));
      await tap([rest.x,rest.y]);assert.equal(await evaluate("document.querySelector('#phone').dataset.view"),"detail");
      assert.equal(await evaluate("document.querySelector('.postcard').getAttribute('aria-label')"),representative);
      await tap([20,200]);assert.equal(await evaluate("document.querySelector('#phone').dataset.view"),"home");
      await delay(210);const returned=await pin();assert.ok(Math.hypot(returned.x-rest.x,returned.y-rest.y)<.5);
      assert.ok(await evaluate("document.querySelector('.local-streets canvas')?.glassBackdrop?.width>0"),
        "The street worker did not provide a rendered frame");
      assert.deepEqual(errors,[]);
      console.log("PASS: growth, shrinkage, anchor, drag, inertia and detail return.");
    }
    await send("Emulation.setDeviceMetricsOverride",{width:430,height:932,deviceScaleFactor:2,mobile:true});
    await delay(100);
    assert.deepEqual(await evaluate("[document.querySelector('#map').clientWidth,document.querySelector('#map').clientHeight]"),
      [430,932],"The map should fill larger mobile viewports");
    // Exercise account and trip controls without changing the server's notebook.
    await evaluate("document.querySelector('[data-act=menu]').click()");
    const policies=await evaluate("Array.from(document.querySelectorAll('.terms a'),a=>a.href)");
    assert.equal(policies.length,2);
    for(const href of policies){
      const policy=new URL(href);
      const response=await fetch(policy);
      assert.equal(response.status,200);
      assert.ok((await response.text()).includes('id="'+policy.hash.slice(1)+'"'));
    }
    await send("Page.addScriptToEvaluateOnNewDocument",{source:`
      const trip={id:"sample-walk",name:"Museum walk",stops:["coffee","chapter","forma"]};
      const original=window.fetch.bind(window);
      window.fetch=(input,options)=>{
        const path=new URL(input,location.href).pathname;
        if(path==="/api/v1/me")return Promise.resolve(Response.json({name:"Test",email:"test@example.org",
          notebook:{likes:[],trips:[trip],memories:[]}}));
        if(path==="/api/v1/me/trips/sample-walk")return Promise.resolve(Response.json(trip));
        if(path==="/api/v1/routes")return Promise.resolve(Response.json({kind:"preview",geometry:null}));
        return original(input,options);
      };`});
    await send("Page.navigate",{url:url.href});
    const clickAction=async action=>{
      for(let i=0;i<100;i++){
        const clicked=await evaluate(`(()=>{const el=document.querySelector('#phone[data-view] [data-act="${action}"]');
          if(!el || el.closest('[inert]'))return false;el.click();return true;})()`);
        if(clicked)return;
        await delay(50);
      }
      throw Error("Missing trip control "+action+" in "+await evaluate("document.querySelector('#phone')?.dataset.view"));
    };
    await clickAction("menu");await clickAction("trip");await clickAction("open-trip");
    await clickAction("start");
    const walkLink=()=>evaluate("document.querySelector('.walking-link').href");
    const fullWalk=new URL(await walkLink());
    assert.equal(fullWalk.origin+fullWalk.pathname,"https://www.google.com/maps/dir/");
    assert.deepEqual(Object.fromEntries(fullWalk.searchParams),{
      api:"1",travelmode:"walking",origin:"40.7323,-73.9973",
      waypoints:"40.7217,-73.9988",destination:"40.7427,-73.9923"
    });
    await clickAction("arrived");
    assert.equal(await evaluate("document.querySelector('.route-sheet h1').textContent"),"Chapter House");
    assert.equal(await walkLink(),fullWalk.href);
    await clickAction("previous-stop");await clickAction("arrived");await clickAction("arrived");
    assert.equal(await walkLink(),fullWalk.href);
    await clickAction("arrived");
    assert.equal(await evaluate("document.querySelector('#phone').dataset.view"),"trip");
    const preview=await send("Runtime.evaluate",{awaitPromise:true,returnByValue:true,expression:`
      (async()=>{
        const account=window.createPreviewAccount(()=>({likes:[],trips:[],memories:[]}));
        const form={email:"preview@example.org",name:"Preview",password:"initial test phrase"};
        try{await account.signup({...form,password:"short"});return false;}catch{}
        await account.signup(form);
        account.logout();
        try{await account.reset({...form,password:"changed test phrase"});return false;}catch{}
        await account.login(form);
        try{await account.reset({...form,password:"short"});return false;}catch{}
        await account.reset({...form,password:"changed test phrase"});
        return (await account.login({...form,password:"changed test phrase"})).email===form.email;
      })()`});
    assert.equal(preview.result.value,true,"Standalone sign-out and password recovery");
    console.log("PASS: policy links, ordered walking directions and standalone password recovery.");
    if(process.env.GESTURE_TRACE){
      await send("Tracing.end");await delay(400);
      console.log("Slow browser tasks",trace.sort((a,b)=>b.dur-a.dur).slice(0,26).map(e=>[e.name,Math.round(e.dur/1000)]));
    }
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
