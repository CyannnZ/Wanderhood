const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const grid = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../frontend/sticker-grid.js"), "utf8"), grid);

const place = (id, x, y, category = "Cafe", rating = 4, photo = "cover") =>
  ({id, name: id, x, y, category, rating, photo});
const build = places => grid.createStickerGrid(places, p => [p.x, p.y]);
const inside = (index, depth) => Array.from(index.visible(depth, 0, 0, 112, 56));
const shop = place("bookshop", 29, 29, "Shop");
const places = [
  shop, place("coffee", 28, 28), place("tea", 29, 28),
  place("distant-gallery", 10, 10, "Art"), place("unpictured", 28, 28, "Museum", 5, ""),
  place("neighbor", 60, 27)
];
const index = build(places);
const home = inside(index, 0);
assert.equal(home.find(cell => cell.column === 0).place.id, shop.id);
assert.equal(home.find(cell => cell.column === 0).members.length, 5);
let previous = new Set();
for (let depth = 0; depth <= 7; depth++) {
  const current = inside(index, depth).map(cell => cell.place.id).sort();
  for (const id of previous) assert.ok(current.includes(id), "Lost inherited place " + id);
  assert.deepEqual(current, inside(build([...places].reverse()), depth).map(cell => cell.place.id).sort());
  previous = new Set(current);
}
const twins = [place("a",28,28), place("b",28,28,"Cafe",4.9), place("c",28.08,28)];
const twinIndex = build(twins);
assert.equal(inside(twinIndex,0)[0].place.id, "b");
assert.deepEqual(Array.from(twinIndex.companions(twins[1],0), p => p.id), ["a"]);
assert.deepEqual(Array.from(twinIndex.companions(twins[1],7), p => p.id), ["a","c"]);
assert.equal(twinIndex.revealZoom(twins[1]),16);
assert.equal(twinIndex.revealZoom(twins[0]),128);
const dense = [place("first",28,28,"Cafe",5),place("second",30,30)];
const denseIndex = build(dense);
for(const p of dense){
  const depth = Math.log2(denseIndex.revealZoom(p));
  assert.ok(inside(denseIndex,depth).some(cell => cell.place === p));
  if(depth>4)assert.ok(!inside(denseIndex,depth-1).some(cell => cell.place === p));
}
assert.deepEqual(dense.map(p=>denseIndex.revealZoom(p)).sort((a,b)=>a-b),[16,32]);
assert.deepEqual([1,2,4,5,9,10,140].map(grid.stickerDensityScale), [1,1.06,1.06,1.12,1.12,1.16,1.16]);
console.log("Passed sticker selection, zoom inheritance, density and companion checks.");
