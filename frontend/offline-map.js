/* Keep the most recent street bitmap anchored under the fingers while a worker
   prepares the next geographic extent. Only one render can be in flight. */
window.createOfflineStreets = function createOfflineStreets(parent,refresh,projection){
  const layer=document.createElement("div");
  let canvas=document.createElement("canvas"),bitmapContext;
  layer.className="local-streets";canvas.hidden=true;canvas.setAttribute("aria-hidden","true");
  canvas.style.transformOrigin="0 0";layer.append(canvas);parent.append(layer);
  let worker,ready=false,busy=false,buffer,renderLocal,desiredMode,desiredScale;
  function load(src){
    return new Promise((resolve,reject)=>{
      const script=document.createElement("script");script.onload=resolve;script.onerror=reject;
      script.src=src;document.head.append(script);
    });
  }
  function fallback(){
    worker?.terminate();worker=null;ready=false;busy=false;buffer=null;
    if(bitmapContext){
      const replacement=canvas.cloneNode(false);canvas.replaceWith(replacement);canvas=replacement;
      bitmapContext=null;
    }
    Promise.all(["assets/nyc-land.js","assets/nyc-streets.js","street-renderer.js"].map(load))
      .then(()=>{renderLocal=createStreetRenderer(canvas,projection);ready=true;refresh();})
      .catch(()=>{canvas.hidden=true;});
  }
  function useBuffer(frame){
    buffer=frame;canvas.style.width=frame.w+"px";canvas.style.height=frame.h+"px";
  }
  if(typeof Worker==="function" && typeof OffscreenCanvas==="function" && location.protocol!=="file:"){
    try{
      worker=new Worker("street-renderer.js");
      worker.onerror=fallback;
      worker.onmessage=({data})=>{
        if(data.ready){ready=true;refresh();return;}
        const bitmap=data.bitmap;
        busy=false;
        const ratio=desiredScale/data.frame.scale;
        if(data.frame.mode!==desiredMode || ratio<.65 || ratio>1.6){
          bitmap.close();refresh();return;
        }
        if(canvas.width!==bitmap.width || canvas.height!==bitmap.height){
          canvas.width=bitmap.width;canvas.height=bitmap.height;
        }
        // Glass samples this small CPU image without reading back the compositor surface.
        const sample=canvas.glassBackdrop || (canvas.glassBackdrop=document.createElement("canvas"));
        if(sample.width!==data.backdrop.width || sample.height!==data.backdrop.height){
          sample.width=data.backdrop.width;sample.height=data.backdrop.height;
        }
        sample.getContext("2d",{willReadFrequently:true}).putImageData(data.backdrop,0,0);
        if(bitmapContext)bitmapContext.transferFromImageBitmap(bitmap);
        else{
          const ctx=canvas.getContext("2d");
          ctx.globalCompositeOperation="copy";ctx.drawImage(bitmap,0,0);bitmap.close();
        }
        useBuffer(data.frame);refresh();
      };
      bitmapContext=canvas.getContext("bitmaprenderer");
      worker.postMessage({projection});
    }catch{fallback();}
  }else fallback();

  return function paint(camera,scale,width,height,designPreview,mode,moving){
    const alpha=designPreview?Math.min(1,Math.max(0,(camera.z-1.2)/1.8)):1;
    desiredMode=alpha?mode:"hidden";desiredScale=scale;
    if(!ready || mode==="hidden" || !alpha){canvas.hidden=true;return;}
    // Bound bitmap transfers during desktop gestures. Reuse a sharper buffer if available.
    const pixelRatio=Math.min(devicePixelRatio||1,3);
    const dpr=moving && Math.min(width,height)>600?1:pixelRatio;
    function position(){
      const ratio=scale/buffer.scale;
      const x=width/2+(buffer.x-camera.x)*scale-buffer.w*ratio/2;
      const y=height/2+(buffer.y-camera.y)*scale-buffer.h*ratio/2;
      canvas.style.transform="translate3d("+x+"px,"+y+"px,0) scale("+ratio+")";
      const detail=buffer.mode==="detail" || buffer.mode==="major-detail";
      layer.classList.toggle("street-detail",detail);
      canvas.style.opacity=detail?".7":String(alpha);
      canvas.hidden=mode==="base" && detail;
      return buffer.mode===mode && buffer.dpr>=dpr && x<=0 && y<=0 &&
        x+buffer.w*ratio>=width && y+buffer.h*ratio>=height &&
        (moving?ratio>=.78 && ratio<=1.45:ratio>=.95 && ratio<=1.05);
    }
    if(buffer && position())return;
    if(busy)return;
    const frame={x:camera.x,y:camera.y,scale,mode,dpr,w:width+160,h:height+160};
    if(worker){busy=true;worker.postMessage({frame});}
    else{renderLocal(frame);useBuffer(frame);position();}
  };
};
