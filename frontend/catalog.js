// Initial NYC viewport and the input structures consumed by the explorer.
window.WanderhoodStudy = {
  cityBounds: [[-74.26, 40.49], [-73.70, 40.92]],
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
