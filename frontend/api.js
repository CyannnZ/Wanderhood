/* serve.py marks the HTML entry point. Standalone HTML retains its local adapter. */
window.createWanderhoodApi = function createWanderhoodApi(base) {
  async function request(path, method="GET", data, signal) {
    const response=await fetch(base+path, {
      method, signal, credentials:"same-origin", cache:"no-store",
      headers:data===undefined?{}:{"Content-Type":"application/json"},
      body:data===undefined?undefined:JSON.stringify(data)
    });
    const result=await response.json();
    if(!response.ok){
      const err=new Error(result.error?.message || "The request could not be completed.");
      err.status=response.status;
      throw err;
    }
    return result;
  }
  return {
    config:()=>request("/config"),
    lines:()=>request("/map/lines"),
    place:(id,signal)=>request("/places/"+encodeURIComponent(id),"GET",undefined,signal),
    attribution:(zoom,bbox,signal)=>request("/map/attribution?"+new URLSearchParams({zoom,bbox:bbox.join(",")}),"GET",undefined,signal),
    route:(stops,signal)=>request("/routes","POST",{mode:"WALK",stops},signal),
    account:{
      async session(){try{return await request("/me");}catch(err){if(err.status===401)return null;throw err;}},
      login:data=>request("/auth/login","POST",data),
      signup:data=>request("/auth/signup","POST",data),
      logout:()=>request("/auth/logout","POST",{}),
      reset:({email,password})=>request("/auth/reset","POST",{email,password}),
      like:(id,saved)=>request("/me/likes/"+encodeURIComponent(id),saved?"PUT":"DELETE"),
      trip:trip=>request("/me/trips","POST",{id:trip.id,orderConfirmed:trip.orderConfirmed===true,name:trip.name,stops:trip.stops,drawing:trip.drawing || null}),
      updateTrip:trip=>request("/me/trips/"+encodeURIComponent(trip.id),"PUT",{id:trip.id,orderConfirmed:trip.orderConfirmed===true,name:trip.name,stops:trip.stops,drawing:trip.drawing || null}),
      getTrip:id=>request("/me/trips/"+encodeURIComponent(id)),
      review:(id,rating,text)=>request("/me/memories/"+encodeURIComponent(id),"PUT",{rating,text})
    }
  };
};
