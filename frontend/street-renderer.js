/* Used on a worker for the interactive map and directly on older browsers. */
function createStreetRenderer(canvas,projection){
  const {originX,originY,pixelsPerWorld}=projection;
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  function project({longitude,latitude}){
    const y=(1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2;
    return [((longitude+180)/360-originX)*pixelsPerWorld,(y-originY)*pixelsPerWorld];
  }
  const xy=(longitude,latitude)=>project({longitude,latitude});
  function streetPath(lines){
    const path=new Path2D();
    for(const line of lines){
      path.moveTo(...xy(line[0],line[1]));
      for(let i=2;i<line.length;i+=2)path.lineTo(...xy(line[i],line[i+1]));
    }
    return path;
  }
  let tiles,land;
  function prepare(){
    tiles=(globalThis.WanderhoodAtlasStreets?.tiles || []).map(tile=>({
      local:streetPath(tile.local || []),major:streetPath(tile.major || []),
      nw:xy(tile.bounds[0],tile.bounds[3]),se:xy(tile.bounds[2],tile.bounds[1])
    }));
    land=new Path2D();
    for(const feature of globalThis.WanderhoodStudy.land.features){
      const geometry=feature.geometry;
      const polygons=geometry.type==="Polygon"?[geometry.coordinates]:geometry.coordinates;
      for(const rings of polygons)for(const ring of rings){
        if(!ring.length)continue;
        land.moveTo(...xy(...ring[0]));
        for(let i=1;i<ring.length;i++)land.lineTo(...xy(...ring[i]));
        land.closePath();
      }
    }
  }
  prepare();
  return function render(frame){
    const {w,h,scale,dpr,mode}=frame;
    const overview=mode==="overview",detail=mode==="detail" || mode==="major-detail",camera=frame;
    const pw=Math.round(w*dpr),ph=Math.round(h*dpr);
    if(canvas.width!==pw || canvas.height!==ph){canvas.width=pw;canvas.height=ph;}
    ctx.setTransform(dpr,0,0,dpr,0,0);
    if(detail)ctx.clearRect(0,0,w,h);
    ctx.save();
    if(!detail){
      ctx.fillStyle="#191919";ctx.fillRect(0,0,w,h);
      ctx.translate(w/2,h/2);ctx.scale(scale,scale);ctx.translate(-camera.x,-camera.y);
      ctx.fillStyle="#2c2c2c";ctx.fill(land,"evenodd");
      ctx.strokeStyle="#444";ctx.lineWidth=.65/scale;ctx.stroke(land);
    }
    ctx.restore();
    ctx.translate(w/2,h/2);ctx.scale(scale,scale);ctx.translate(-camera.x,-camera.y);
    ctx.save();
    if(overview)ctx.clip(land,"evenodd");
    const dx=w/2/scale,dy=h/2/scale;
    const visible=tiles.filter(t=>t.nw[0]<=camera.x+dx && t.se[0]>=camera.x-dx && t.nw[1]<=camera.y+dy && t.se[1]>=camera.y-dy);
    for(const [layer,ink,weight] of [["local","#494949",.65],["major","#686868",1]]){
      if((overview || mode==="major-detail") && layer==="local")continue;
      ctx.strokeStyle=ink;ctx.lineWidth=weight/scale;
      for(const tile of visible)ctx.stroke(tile[layer]);
    }
    ctx.restore();
    if(overview){
      const labels=[["Manhattan",-73.97,40.787],["Bronx",-73.86,40.855],
        ["Queens",-73.81,40.716],["Brooklyn",-73.945,40.636],["Staten Island",-74.15,40.578]];
      ctx.font="600 "+13/scale+"px sans-serif";ctx.textAlign="center";
      ctx.lineJoin="round";ctx.lineWidth=3/scale;ctx.strokeStyle="#262626";ctx.fillStyle="#d2d2d2";
      for(const [name,lon,lat] of labels){
        const [x,y]=xy(lon,lat);ctx.strokeText(name,x,y);ctx.fillText(name,x,y);
      }
    }
  };
}

if(typeof document==="undefined"){
  // The bundled atlas scripts also run as classic scripts in standalone previews.
  self.window=self;self.WanderhoodStudy={};
  importScripts("assets/nyc-land.js","assets/nyc-streets.js");
  const canvas=new OffscreenCanvas(1,1);
  const sample=new OffscreenCanvas(1,1),ink=sample.getContext("2d",{willReadFrequently:true});
  let render;
  self.onmessage=({data})=>{
    if(data.projection){render=createStreetRenderer(canvas,data.projection);postMessage({ready:true});return;}
    render(data.frame);
    const width=Math.ceil(data.frame.w/3),height=Math.ceil(data.frame.h/3);
    if(sample.width!==width || sample.height!==height){sample.width=width;sample.height=height;}
    ink.globalCompositeOperation="copy";ink.drawImage(canvas,0,0,width,height);
    const backdrop=ink.getImageData(0,0,width,height);
    const bitmap=canvas.transferToImageBitmap();
    postMessage({bitmap,backdrop,frame:data.frame},[bitmap,backdrop.data.buffer]);
  };
}
