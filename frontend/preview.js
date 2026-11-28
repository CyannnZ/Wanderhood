// The mobile prototype's Figma fixtures. A supplied catalog replaces this set.
window.WanderhoodPreview = (() => {
  const records = [
    ["gentle", "Gentle Monster", "Shop", "70 Wooster St, New York, NY 10012", "Luxury eyewear & art space", "gentle-monster", -74.0016, 40.7234],
    ["coffee", "Sunday Coffee", "Cafe", "18 W 8th St, New York", "Coffee, warm light, slow mornings.", "sunday-coffee", -73.9973, 40.7323],
    ["chapter", "Chapter House", "Shop", "42 Crosby St, New York", "A quiet corner for your next read.", "chapter-house", -73.9988, 40.7217],
    ["forma", "Forma Gallery", "Art", "126 W 22nd St, New York", "Art and a little room to breathe.", "forma-gallery", -73.9923, 40.7427],
    ["amber", "Amber Table", "Food", "31 Water St, Brooklyn", "Seasonal plates in a cozy setting.", "amber-table", -73.9931, 40.7031],
    ["square", "Washington Square Park", "Park", "Greenwich Village", "An afternoon by the fountain.", null, -73.9973, 40.7308],
    ["island", "Little Island", "Park", "Pier 55, Hudson River", "Waterfront paths and gardens.", null, -74.0103, 40.7419],
    ["highline", "The High Line", "Park", "Chelsea", "Green corners above the busy streets.", null, -74.0048, 40.748],
    ["bridge", "Brooklyn Bridge Park", "Park", "DUMBO", "Along the East River waterfront.", null, -73.9957, 40.7015],
    ["promenade", "Brooklyn Heights Promenade", "Park", "Brooklyn Heights", "A skyline view across the river.", null, -73.997, 40.697]
  ];
  const places = records.map(([id,name,category,address,tagline,photo,longitude,latitude]) => ({
    id,name,category,address,tagline,photo:photo ? 'assets/'+photo+'.png' : '',longitude,latitude
  }));
  Object.assign(places[0], {rating:4.9, description:"Explore an eyewear shop arranged like a gallery. Sculptural installations share the space with the collection inside the SoHo storefront."});
  places[0].markerPhoto="assets/marker-shop.png";
  for (const [id,name,longitude,latitude,pin] of [
    ["studio","Studio Shop",-73.80,40.71,2],["corner","Corner Shop",-73.975,40.655,3],["design","Design Store",-73.817,40.636,4]
  ]) places.push({id,name,longitude,latitude,pin,category:"Shop",photo:"assets/marker-shop.png",address:"New York City",tagline:"An independent design shop."});
  // The overview in the design spaces stickers apart for legibility.
  const stickers = {gentle:[253,366,71.16,-40.92],studio:[330,437,46.66,44.84],corner:[209,484,52.44,49.23],design:[315,504,64.82,-28.28]};
  return {places,stickers, personal:() => ({
    likes:["coffee","chapter","forma","amber"],
    trips:[
      {id:"west",name:"West side wandering",stops:["square","island","highline"],distance:"2.8 km"},
      {id:"river",name:"Across the river",stops:["bridge","promenade"],distance:"1.9 km"}
    ],
    memories:[
      {place:"square",date:"2026-06-08",area:"Greenwich Village"},
      {place:"bridge",date:"2026-06-02",area:"DUMBO",rating:5,text:"The skyline never gets old. Best at sunset."},
      {place:"highline",date:"2026-05-26",area:"Chelsea",rating:4,text:"Green corners above the busy streets."}
    ]
  })};
})();
