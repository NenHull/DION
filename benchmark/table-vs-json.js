'use strict';

/**
 * DION @Table vs JSON.parse — the same output objects, through the public API.
 * Usage: npm run benchmark:table. To measure with the Rust accelerator, build
 * native/ and run with DION_NATIVE_PATH=native.
 * Prints a Markdown table with medians; DION/JSON < 1 = DION faster.
 */
const path = require('path');
const DION = require(path.join(__dirname, '..', 'src'));
const NAMES = ['Maria Silva','João Santos','Ana Oliveira','Pedro Costa','Lucia Ferreira'];
const CITIES = ['São Paulo','Rio de Janeiro','Belo Horizonte','Salvador','Curitiba'];
let sink;
function bench(fn, minMs = 500) { for (let i = 0; i < 10; i++) sink = fn(); const t=[]; const e=Date.now()+minMs;
  while (Date.now()<e||t.length<20){const s=process.hrtime.bigint();sink=fn();t.push(Number(process.hrtime.bigint()-s)/1e6);} t.sort((a,b)=>a-b); return t[t.length>>1]; }
console.log('| rows | strings | JSON.parse(string) | DION(string) | DION/JSON | JSON.parse(buf.toString()) | DION(Buffer) | DION/JSON | bytes DION/JSON |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const unique of [false, true]) for (const n of [100, 1000, 10000, 100000]) {
  const r=[]; for (let i=0;i<n;i++) r.push({id:i+1,name:unique?NAMES[i%5]+' '+i:NAMES[i%5],city:CITIES[i%5],price:Math.round((Math.sin(i)*100+200)*100)/100,active:i%3!==0,qty:i%50});
  let dion='@Table[t] #id | $name | $city | #price | ?active | #qty\n'; for (const x of r) dion+=`${x.id} | ${x.name} | ${x.city} | ${x.price} | ${x.active?1:0} | ${x.qty}\n`;
  const json = JSON.stringify({ t: r }); const jb = Buffer.from(json), db = Buffer.from(dion);
  const a = bench(() => JSON.parse(json)), b = bench(() => DION.parseDocument(dion));
  const c = bench(() => JSON.parse(jb.toString())), d = bench(() => DION.parseDocument(db));
  console.log(`| ${n} | ${unique?'unique':'repeated'} | ${a.toFixed(3)} ms | ${b.toFixed(3)} ms | **${(b/a).toFixed(2)}x** | ${c.toFixed(3)} ms | ${d.toFixed(3)} ms | **${(d/c).toFixed(2)}x** | ${(db.length/jb.length*100).toFixed(0)}% |`);
}
