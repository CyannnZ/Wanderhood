// Configure these before app.js loads. A JSON endpoint can return an array of POIs
// or the fields/rows shape below. Coordinates are WGS84 longitude and latitude.
// With an empty catalog, preview uses the Figma examples. Set preview:false to
// show an empty production map. An XYZ template replaces the offline basemap.
window.WanderhoodSource ??= {preview:true, catalogUrl:null, tileUrl:null};
window.WanderhoodStudy = {
  // Extent of the five borough polygons (west/south, east/north).
  cityBounds: [[-74.255592, 40.496133], [-73.700009, 40.915533]],
  land: { type: "FeatureCollection", features: [] },
  profiles: {},
  regions: [],
  previewIds: [],
  retired: {}
};
window.WanderhoodPlaces = {
  fields: ["id", "name", "category", "longitude", "latitude", "borough", "address"],
  rows: []
};
