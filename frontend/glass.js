/* Figma Glass on the mobile atlas. CSS frosts the live backdrop. Only the
   curved rim needs a second, displaced sample; foreground controls stay sharp. */
(() => {
  "use strict";
  const phone = document.querySelector("#phone");
  const screen = document.querySelector("#screen");
  const materials = {
    panel: { radius: 8, depth: 14, refraction: .55, dispersion: .08, light: .65, tint: .09 },
    control: { radius: 4, depth: 20, refraction: .8, dispersion: .5, light: .8, tint: .05 }
  };
  const sampleScale = .5;
  const backdrop = document.createElement("canvas");
  const ctx = backdrop.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;

  const lenses = new Map();
  let frame = 0, mapTimer, idleTask;
  function schedule() {
    clearTimeout(mapTimer);
    if(idleTask){cancelIdleCallback(idleTask);idleTask=0;}
    const queue=()=>{if (!frame) frame=requestAnimationFrame(paint);};
    if(["home","go","planning"].includes(phone.dataset.view)){
      mapTimer=setTimeout(()=>{
        if(window.requestIdleCallback)idleTask=requestIdleCallback(()=>{idleTask=0;queue();});
        else queue();
      },150);
    }
    else queue();
  }
  const atlas = new Image();
  atlas.onload = schedule;

  // Signed distance to the rounded boundary and its outward normal. The
  // sidebar is square on its left edge; the circular buttons use half-width.
  function buildRim(width, height, corners, material) {
    const rim = [];
    for (let y = 0; y < height; y++) {
      const py = y + .5 - height / 2;
      for (let x = 0; x < width; x++) {
        const px = x + .5 - width / 2;
        const r = corners[py < 0 ? (px < 0 ? 0 : 1) : (px < 0 ? 3 : 2)];
        const qx = Math.abs(px) - width / 2 + r;
        const qy = Math.abs(py) - height / 2 + r;
        const ax = Math.max(qx, 0), ay = Math.max(qy, 0);
        const len = ax || ay ? Math.hypot(ax, ay) : 0;
        const distance = r - len - Math.min(Math.max(qx, qy), 0);
        if (distance < 0 || distance >= material.depth) continue;
        const nx = Math.sign(px) * (len ? ax / len : Number(qx >= qy));
        const ny = Math.sign(py) * (len ? ay / len : Number(qy > qx));
        const slope = (1 - distance / material.depth) ** 2;
        const bend = material.depth * material.refraction * slope;
        // Screen-space light enters from the upper left (Figma angle −45°).
        const facing = -(nx + ny) * Math.SQRT1_2;
        const glint = material.light * Math.max(0, facing) ** 3 * Math.exp(-distance / (material.radius * .21));
        rim.push({ x, y, dx: nx * bend, dy: ny * bend, alpha: slope * .92, glint });
      }
    }
    return rim;
  }

  // The sampling buffer is shared by all visible glass, including the two
  // home buttons. It uses already-rendered tile images and the offline canvas.
  function capture(frameRect, view) {
    const w = Math.ceil(frameRect.width * sampleScale), h = Math.ceil(frameRect.height * sampleScale);
    if (!w || !h) return null;
    if (backdrop.width !== w || backdrop.height !== h) {
      backdrop.width = w; backdrop.height = h;
    }
    ctx.setTransform(sampleScale, 0, 0, sampleScale, 0, 0);
    ctx.fillStyle = "#18191b";
    ctx.fillRect(0, 0, frameRect.width, frameRect.height);
    const auth = ["login", "signup", "reset"].includes(view);
    const collection = ["like", "trip", "memory"].includes(view);
    if (auth || collection) {
      if (!atlas.hasAttribute("src")) atlas.src = "assets/nyc.png";
      if (atlas.naturalWidth) {
        const fit = Math.min(frameRect.width / atlas.naturalWidth, frameRect.height / atlas.naturalHeight);
        const aw = atlas.naturalWidth * fit, ah = atlas.naturalHeight * fit;
        ctx.globalAlpha = collection ? .28 : 1;
        ctx.drawImage(atlas, (frameRect.width-aw)/2, (frameRect.height-ah)/2, aw, ah);
        ctx.globalAlpha = 1;
      }
    } else {
      for (const layer of phone.querySelectorAll("#geography img, #geography canvas")) {
        if (layer instanceof HTMLImageElement && (!layer.complete || !layer.naturalWidth)) continue;
        const box = layer.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        ctx.globalAlpha = Number(getComputedStyle(layer).opacity);
        ctx.drawImage(layer.glassBackdrop || layer, box.left-frameRect.left, box.top-frameRect.top, box.width, box.height);
      }
      ctx.globalAlpha = 1;
      // Route polylines share the camera transform with the actual street map.
      const world = phone.querySelector(".map-lines > g");
      const matrix = world?.getScreenCTM();
      if (matrix) {
        ctx.save();
        ctx.transform(matrix.a,matrix.b,matrix.c,matrix.d,matrix.e-frameRect.left,matrix.f-frameRect.top);
        for (const line of world.querySelectorAll("path[d]")) {
          const d = line.getAttribute("d");
          if (!d) continue;
          const style = getComputedStyle(line);
          ctx.strokeStyle = style.stroke;
          ctx.lineWidth = parseFloat(style.strokeWidth) / matrix.a;
          ctx.lineCap = "round"; ctx.lineJoin = "round";
          const dash = style.strokeDasharray;
          ctx.setLineDash(dash === "none" ? [] : dash.split(/[ ,]+/).map(n => parseFloat(n) / matrix.a));
          ctx.stroke(new Path2D(d));
        }
        ctx.restore();
      }
      if (view === "side") {
        ctx.fillStyle = "rgba(0,0,0,.26)";
        ctx.fillRect(0,0,frameRect.width,frameRect.height);
      }
    }
    return ctx.getImageData(0, 0, w, h);
  }

  function sample(image, x, y, channel) {
    const sx = Math.max(0, Math.min(image.width-1, x * sampleScale));
    const sy = Math.max(0, Math.min(image.height-1, y * sampleScale));
    const ix = Math.floor(sx), iy = Math.floor(sy);
    const a = (iy * image.width + ix) * 4 + channel;
    const b = ix+1 < image.width ? a+4 : a;
    const row = iy+1 < image.height ? image.width*4 : 0;
    const fx = sx-ix, fy = sy-iy, p = image.data;
    return (p[a]*(1-fx) + p[b]*fx)*(1-fy) + (p[a+row]*(1-fx) + p[b+row]*fx)*fy;
  }

  function paint() {
    frame = 0;
    const rect = phone.getBoundingClientRect(), view = phone.dataset.view;
    if (!view || !lenses.size) return;
    if (phone.querySelector("#map.moving") && ["home","planning","go"].includes(view)) return;
    const visible=[...lenses].filter(([el])=>el.clientWidth && el.clientHeight && getComputedStyle(el).visibility!=="hidden");
    if(!visible.length)return;
    let image;
    try { image = capture(rect, view); }
    catch (error) {
      // A custom cross-origin tile without CORS can still be frosted by CSS.
      if (error.name !== "SecurityError") throw error;
      backdrop.width = 0;
      for (const {canvas} of lenses.values()) canvas.hidden = true;
      return;
    }
    if (!image) return;
    for (const [el, lens] of visible) {
      const box = el.getBoundingClientRect();
      const width = el.clientWidth, height = el.clientHeight;
      const {canvas, ink, material} = lens;
      canvas.hidden = false;
      if (canvas.width !== width || canvas.height !== height || !lens.rim) {
        canvas.width = width; canvas.height = height;
        const round = Math.min(width,height)/2;
        const r = el.classList.contains("round") ? round : Math.min(27,round);
        const corners = el.classList.contains("side") ? [0,r,r,0] : [r,r,r,r];
        lens.rim = buildRim(width,height,corners,material);
        lens.pixels = ink.createImageData(width,height);
      }
      const pixels = lens.pixels.data, left = box.left+el.clientLeft-rect.left, top = box.top+el.clientTop-rect.top;
      for (const edge of lens.rim) {
        const i = (edge.y*width+edge.x)*4;
        for (let c=0; c<3; c++) {
          const shift = 1 + (1-c)*material.dispersion*.24;
          const value = sample(image,left+edge.x-edge.dx*shift,top+edge.y-edge.dy*shift,c);
          const tinted = value + (255-value)*material.tint;
          pixels[i+c] = tinted + (255-tinted)*edge.glint*.42;
        }
        pixels[i+3] = edge.alpha*255;
      }
      ink.putImageData(lens.pixels,0,0);
    }
  }

  const sizes = new ResizeObserver(schedule);
  function sync() {
    for (const el of lenses.keys()) {
      if (!el.isConnected) { sizes.unobserve(el); lenses.delete(el); }
    }
    for (const el of phone.querySelectorAll(".glass,.round")) {
      if (lenses.has(el)) continue;
      const canvas = document.createElement("canvas");
      canvas.className = "glass-lens"; canvas.setAttribute("aria-hidden","true");
      const ink = canvas.getContext("2d");
      if (!ink) continue;
      const material = el.classList.contains("round") ? materials.control : materials.panel;
      lenses.set(el,{canvas,ink,material:el.classList.contains("map-buttons") ? {...material,tint:.1} : material});
      el.prepend(canvas);
      sizes.observe(el);
    }
    schedule();
  }
  new MutationObserver(sync).observe(screen,{childList:true});
  // Native backdrop blur follows the gesture; resample the optical rim once it settles.
  phone.addEventListener("wanderhood:mapdraw",schedule);
  phone.addEventListener("load",schedule,true);
  phone.addEventListener("scroll",event=>{
    if(!event.target.closest?.("#place-filters"))schedule();
  },true);
  phone.addEventListener("animationend",schedule);
  sync();
})();
