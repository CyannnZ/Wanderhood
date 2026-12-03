const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const vm=require("node:vm");
const catalog=require("../frontend/walk-areas.json");
const editorSource=readFileSync(require.resolve("../frontend/outing.js"),"utf8");
const saved=new Map(),localStorage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)};
function newEditor(){
  const context={window:{},localStorage};
  vm.runInNewContext(editorSource,context);
  return context.window.createOutingEditor({});
}
const ids=new Set(catalog.map(c=>c.id));
let editor=newEditor(),last=null;
for(let pass=0;pass<2;pass++){
  const starts=new Set();
  for(let i=0;i<catalog.length;i++){
    if(i%11===0)editor=newEditor(); // Simulate a page reload.
    editor.enterGuide(catalog);
    const id=JSON.parse(saved.get("recommendation-starts")).at(-1);
    assert.ok(ids.has(id));assert.notEqual(id,last);assert.ok(!starts.has(id));
    starts.add(id);last=id;
  }
  assert.deepEqual(starts,ids);
}
console.log("PASS: two complete cycles of "+ids.size+" distinct entry cards, including reloads.");
