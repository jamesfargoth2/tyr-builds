/* TYR data refresh. Same deterministic engine runs in the guide and on a standard GitHub runner.
   Only data from the publisher is fetched. No upstream code, models or user keys are used. */
const TyrPatches=(()=>{
'use strict';
const root='https://raw.githubusercontent.com/StokeGames/GameData/main/';
const base='https://media.githubusercontent.com/media/StokeGames/GameData/main/assets/images/';
const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const number=x=>Math.round(x*1000)/1000;
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const id=x=>{assert(typeof x==='string'&&/^[a-z0-9][a-z0-9_-]{0,88}$/.test(x)&&!(x in Object.prototype),'Unexpected game ID');return x};
function clean(s){
 assert(typeof s==='string'&&s.length>0&&s.length<=1500,'Missing game text');
 const val=s.replace(/<\/?bold>|<\/>/gi,'').replace(/[\r\n]+/g,' ').trim();
 assert(!/[<>\u0000-\u001f"]/.test(val)&&!val.includes('&')&&!(val in Object.prototype),'Unsupported game text');return val;
}
function ident(s){const k=clean(s);assert(/^[\w.-]+$/.test(k),'Unknown import key');return k}
function mapBy(rows,field='id'){
 const out=new Map();assert(Array.isArray(rows)&&rows.length>0&&rows.length<10000,'Unexpected table');
 for(const r of rows){const k=id(r[field]);assert(!out.has(k),'Duplicate '+k);out.set(k,r)}
 return out;
}
function release(g){
 const cl=g.sourceChangelist,stamp=g.generatedAt;
 assert(Number.isSafeInteger(cl)&&cl>0&&typeof stamp==='string'&&/^\d{4}-\d\d-\d\dT[\d:.+Z-]+$/.test(stamp)&&Number.isFinite(Date.parse(stamp)),'No valid release ID');
 return {cl,stamp};
}
function later(a,b){return a.cl>b.cl||(a.cl===b.cl&&Date.parse(a.stamp)>Date.parse(b.stamp))}
async function download(path,limit){
 const r=await fetch(path,{credentials:'omit',referrerPolicy:'no-referrer',cache:'no-cache',signal:AbortSignal.timeout(24000)});
 if(!r.ok)throw Error('Official data returned '+r.status);
 const bytes=new Uint8Array(await r.arrayBuffer());
 assert(bytes.length>0&&bytes.length<limit,'Unexpected download length');return bytes;
}
const decoder=new TextDecoder('utf-8',{fatal:true}),encoder=new TextEncoder();
async function latest(){return release(JSON.parse(decoder.decode(await download(root+'generated/asset-manifest.json',1000000))))}
async function fetchGame(version,ref){
 const [bytes,lic]=await Promise.all([download(root+'generated/runtime.json',16000000),download(root+'LICENSE',50000)]);
 const sum=await crypto.subtle.digest('SHA-256',encoder.encode(decoder.decode(lic).replace(/\r/g,'').trim()));
 assert(Array.from(new Uint8Array(sum),n=>n.toString(16).padStart(2,'0')).join('')===ref.license,'Publisher license changed');
 const data=JSON.parse(decoder.decode(bytes));
 assert(eq(release(data.metadata),version),'Waiting for matching data and manifest');return data;
}
function b64(u){let s='';for(let i=0;i<u.length;i+=24576)s+=btoa(String.fromCharCode(...u.subarray(i,i+24576)));return s}
async function png(group,k){
 assert(['vehicles','abilities','ammo','components','talents'].includes(group),'Invalid art category');
 const bytes=await download(base+group+'/'+id(k)+'.png',6000000);
 assert(bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71,'Image is not a PNG');
 return 'data:image/png;base64,'+b64(bytes);
}
const num=n=>{assert(Number.isFinite(n)&&Math.abs(n)<1e7,'Bad numeric stat');return n};
function textFor(t,rank=1){
 const v=t.pointValues;
 let s=clean(t.descriptionTemplate||t.description).replace(/ \([+-][^()]*per point\)/g,'');
 s=s.replace(/\{(Level|Point)Value(Abs|Percent(?:MultiplyIncrease|MultiplyDecrease)?)?\}/g,(_,who,mode)=>{
  const x=num(v[who==='Level'?rank-1:0]);
  if(mode?.includes('Multiply'))return number(Math.abs(1-x)*100)+'%';
  if(mode==='Percent')return number(100*x)+'%';
  return number(mode==='Abs'?Math.abs(x):x);
 });
 assert(!/[{}]/.test(s),'New description format');
 return s.replace('by -','by ').replace('by 1 seconds','by 1 second').replace('by 1 shells','by 1 shell').replace('the burn ability Increases','Burn increases').replace(/\.?$/,'.');
}
function magnitude(t,i=0){
 const a=t.pointValues;if(!a?.length)return 1;
 const x=num(a[Math.min(i,a.length-1)]);
 return Math.abs(t.descriptionTemplate?.includes('PercentMultiply')?1-x:x);
}
function power(t,old,i=0){
 if(!old)return 1;
 const now=magnitude(t,i),before=magnitude({pointValues:Array.isArray(old[1])?old[1]:[old[1]],descriptionTemplate:old[2]},i);
 return before>0?clamp(now/before,0,2.5):1;
}
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
const profile={
 fire:['Firepower','Durability','Ability'],front:['Durability','Ability','Firepower'],support:['Ability','Scouting','Durability'],
 scout:['Scouting','Mobility','Ability'],rush:['Mobility','Firepower','Durability'],range:['Firepower','Scouting','Ability']
};
function styleOf(role){
 if(/scout|observer|recon/i.test(role))return 'scout';
 if(/support|control|medic|escort|scan|denial|builder|extraction|defense|cycling|guard|routes/i.test(role))return 'support';
 if(/anchor|brawler|fortress|charger/i.test(role))return 'front';
 if(/sniper|concealed|marksman|ridge|siege gunner|ambusher/i.test(role))return 'range';
 if(/duelist|flank|raider|assassin|pursuit|hit and run|skirmisher/i.test(role))return 'rush';
 return 'fire';
}
function affinity(name,role){
 const core=/Shell Damage|Max Health|Reload|Secondary Shells|Tertiary Shells|Aim Speed/i.test(name)?1.2:0.69;
 const pref={fire:/Shell|Reload|Dispersion|Module Damage|Aim Speed/,front:/Health|Hull|Repair|Damage Taken|Bounce|Reverse/,support:/Ability|Energy|Health|Cooldown|Spotting|Duration/,scout:/Camouflage|Spot|Energy|Speed|Ability/,rush:/Speed|Movement|Intraclip|Acceleration|Reload|Shell Damage/,range:/Precision|Base Aiming|Aim Speed|Shell Velocity|Camouflage|Shell Damage/};
 return core+(pref[role].test(name)?0.82:0);
}
function valid(tree,p){
 let cost=0,keys=0;
 for(const n of tree){
  const a=p[n.talentId]||0;
  if(!Number.isInteger(a)||a<0||a>n.maxPoints)return false;
  if(!a)continue;
  if(tree.reduce((s,z)=>s+(z.tier<n.tier?(p[z.talentId]||0):0),0)<5*n.tier)return false;
  for(const dep of n.prerequisiteIds){const from=tree.find(z=>z.talentId===dep);if(!from||p[dep]!==from.maxPoints)return false}
  if(n.isKeystone)keys+=a;
  cost+=a;
 }
 return cost===31&&keys===1;
}
function allocate(tree,talents,seed,ref,role,index){
 const prior=seed.points||{},all=tree.map(n=>n.talentId),rows=new Map(tree.map(n=>[n.talentId,n]));
 const retained=valid(tree,prior)&&Object.keys(prior).every(k=>all.includes(k));
 const weights=tree.map(n=>{
  const k=n.talentId,t=talents.get(k),old=ref.talents[k],wanted=prior[k]||0;
  const fit=affinity(t.name,role);
  const ratio=power(t,old,Math.max(0,wanted-1));
  return {n,k,wanted,fit,ratio};
 });
 if(retained&&weights.every(w=>w.wanted?w.ratio>=0.8:w.ratio<=1.26))return {...prior};
 const keys=weights.filter(w=>w.n.isKeystone);
 const candidates=[];
 for(const [j,key] of keys.entries()){
  const forced=new Set();
  const requireDeps=n=>{for(const k of n.prerequisiteIds){if(!forced.has(k)){forced.add(k);requireDeps(rows.get(k))}}};
  requireDeps(key.n);
  const options=weights.filter(w=>!w.n.isKeystone);
  // A narrow beam keeps alternate prerequisite paths available at each tier gate.
  let states=[{p:{},score:0}];
  for(let used=0;used<30;used++){
   const next=new Map();
   for(const {p,score} of states){
    for(const {n,k,fit,wanted,ratio} of options){
     const a=p[k]||0;
     if(a>=n.maxPoints||5*n.tier>used||n.prerequisiteIds.some(d=>p[d]!==rows.get(d).maxPoints))continue;
     const np={...p,[k]:a+1},sig=options.map(w=>np[w.k]||0).join(',');
     const bonus=(a<wanted?2.6:0)+(forced.has(k)?40:0);
     const value=score+(fit+bonus)*(0.08+0.92*ratio)-0.02*a;
     if(!next.has(sig)||next.get(sig).score<value)next.set(sig,{p:np,score:value});
    }
   }
   states=[...next.values()].sort((a,b)=>b.score-a.score).slice(0,8);
   if(!states.length)break;
  }
  for(const s of states){
   s.p[key.k]=1;
   if(valid(tree,s.p)){
    const ks=key.ratio*(key.wanted?5:3)+(index%keys.length===j&&!Object.keys(prior).length?1:0);
    candidates.push({p:s.p,score:ks+s.score-40*[...forced].reduce((a,k)=>a+rows.get(k).maxPoints,0)});break;
   }
  }
 }
 assert(candidates.length>0,'No valid 31-point tree');return candidates.sort((a,b)=>b.score-a.score)[0].p;
}
async function zip(data,undo=false){
 const stream=undo?new DecompressionStream('deflate'):new CompressionStream('deflate');
 return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());
}
async function importCode(v,title,tree,items,ammo,points,talents){
 let bytes=[];
 const i32=n=>{assert(Number.isInteger(n)&&n>=0&&n<=2147483647,'Invalid code number');for(let i=0;i<4;i++)bytes.push(n>>>(8*i)&255)};
 const str=k=>{assert(/^[ -~]{1,256}$/.test(k),'Non-ASCII key');i32(k.length+1);bytes.push(...encoder.encode(k),0)};
 str(v.key);i32(3);for(const c of items)str(ident(c.key));
 i32(2);for(const a of ammo)str(ident(a.key));
 i32(0);str(title);str(v.key);str(title);i32(tree.version);
 const used=tree.nodes.filter(n=>points[n.talentId]);
 i32(used.length);for(const n of used){str(ident(talents.get(n.talentId).key));i32(points[n.talentId])}
 const body=Uint8Array.from(bytes),packed=await zip(body);
 bytes=[];i32(body.length);
 const token='TYR01_'+b64(new Uint8Array([...bytes,...packed])).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
 const raw=Uint8Array.from(atob(token.slice(6).replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0));
 const decoded=await zip(raw.subarray(4),true);
 assert(new DataView(raw.buffer).getUint32(0,true)===decoded.length&&decoded.length===body.length&&decoded.every((b,i)=>b===body[i]),'Import round trip failed');
 return token;
}
function shellValue(a){
 const m=a.modifiers;
 return Math.pow(num(m.damage),.65)*Math.pow(num(m.penetration),.35)*Math.pow(num(m.velocity),.14)/Math.pow(num(m.dispersion),.22)/Math.pow(num(m.reload),.25);
}
function equip(v,seed,ref,role,componentList,ammoList,other,idx){
 const preferred=profile[role];
 const components=componentList.filter(c=>c.id!=='hullbellows'||v.id==='ram').map(c=>{
  const base=ref.items[c.id],p=power(c,base),cat=preferred.indexOf(c.category);
  const want=seed.items.indexOf(c.id),prior=want>=0?1.65-want*.025:0;
  let fit=cat>=0?1-.15*cat:.48;
  if(/momentumimparter|phasemodule/.test(c.id)&&v.stats.MaxSpeed<=40&&want<0)fit=0;
  if(c.id==='frictioncapacitor'&&!['vtol','ranger'].includes(v.id))fit*=.5;
  if(other.some(s=>s.ids.includes(c.id))&&want<0)fit*=.8;
  const staples={rush:['phasemodule','shellcharger','redirectorgear'],range:['sensitivesights','quickslot','shellstabilizer'],scout:['shiftcloak','synchronizer','signatureobscurer'],front:['bulkheads','repairmechanism','densifier'],support:['coreinjector','coreamp','powerconverter'],fire:['quickslot','shellcharger','duplicator']};
  const pick=staples[role].indexOf(c.id);
  if(pick>=0&&fit>0)fit+=.36-.04*pick;
  return {c,score:(fit+prior)*(.15+.85*p),p};
 }).sort((a,b)=>b.score-a.score||a.c.id.localeCompare(b.c.id));
 const set=components.slice(0,3);
 if(other.some(s=>set.every(x=>s.ids.includes(x.c.id))))set[2]=components[3];
 set.sort((a,b)=>(seed.items.includes(a.c.id)?seed.items.indexOf(a.c.id):4)-(seed.items.includes(b.c.id)?seed.items.indexOf(b.c.id):4));
 const chosen=[];
 for(let slot=0;slot<2;slot++){
  const favorites={fire:['technical','impact'],front:['gargantuan','leech'],range:['momentum','highaccuracy'],scout:['spotting','mobility'],rush:['highexplosive','leech'],support:['technical','abilityresource']};
  const list=ammoList.filter(a=>a.id!=='standard'&&a.selectable&&(slot||a.canLoadSecondary)&&!chosen.some(b=>b.a.id===a.id)).map(a=>{
   const old=ref.shells[a.id];
   const potency=shellValue(a)/(old?shellValue({modifiers:old[1]}):1);
   const fit=seed.shells[slot]===a.id?1.7:(favorites[role][slot]===a.id?1.28:1);
   return {a,score:fit*potency*(slot&&!a.canLoadSecondary?1.15:1),potency};
  }).sort((a,b)=>b.score-a.score||a.a.id.localeCompare(b.a.id));
  assert(list.length,'Missing compatible shell');chosen.push(list[0]);
 }
 const lost=(old,k)=>!old.includes(k) ? .15 : 0;
 const loadPower=mean(set.map(x=>x.p-1-lost(seed.items,x.c.id)))+
  mean(chosen.map(x=>x.potency-1-lost(seed.shells,x.a.id)));
 return {items:set.map(x=>x.c),shells:chosen.map(x=>x.a),loadPower};
}
// Weights represent relative priorities. A score is never a measured win rate.
function impact(s){
 const burst=s.ShellDamage*s.ClipSize;
 const cycle=s.ReloadTime+Math.max(0,s.ClipSize-1)*s.IntraClipReloadTime;
 const metrics=[
  ['sustained fire',burst/cycle,.28],['burst damage',burst,.1],['penetration',s.ShellPenetration,.13],
  ['health',s.MaxHealth,.2],['mobility',s.MaxSpeed,.14],['ability cost',1/(5+s.AbilityCost),.085],
  ['cooldown',1/(5+s.AbilityCooldown),.065],['camouflage',25+s.CamoPercentage,.045],
  ['accuracy',1/(.12+s.BaseDispersionPenalty),.055],['shell speed',s.ShellVelocity,.035]
 ];
 return metrics.map(([label,v,w])=>({label,value:Math.log(Math.max(.0001,num(v)))*w}));
}
function compareStats(a,b){
 const prev=impact(b);
 return impact(a).map((p,i)=>({...p,diff:p.value-prev[i].value})).sort((a,b)=>Math.abs(b.diff)-Math.abs(a.diff));
}
const display=c=>clean(c.name).toLowerCase().replace(/\b[a-z]/g,ch=>ch.toUpperCase());
const tactics={
 fire:'Wait for a clear shot before committing. Fire from cover and pull back during the reload.',
 rush:'Approach from the side while an ally holds attention. Leave yourself a route back to cover.',
 scout:'Take a forward angle your allies can shoot into. Change position as soon as the enemy finds you.',
 front:'Hold a corner near the objective. Angle the hull between shots and back off before enemies can surround you.',
 range:'Use a long sightline with a short reverse route into cover. Wait for the enemy to commit before firing.',
 support:'Play one position behind the lead tank. Save the ability for a teammate’s push or retreat.'
};
function fresh(v){
 const roles={Light:['Forward scout','Mobile raider','Fire support'],Heavy:['Armored anchor','Gun platform','Team support'],Medium:['Mobile flanker','Ridge sniper','Objective control']}[v.classLabel];
 return roles.map((role,i)=>({role,focus:clean(v.ability.name)+' · '+role,items:[],shells:[],points:{}}));
}
function explainStyle(kit,rows,points,role){
 const main=rows.find(n=>n.key&&n.p),plus=rows.find(n=>n.p&&/Max Health|Shell Damage|Max Speed|Reload Time/.test(n.name));
 return tactics[role]+' '+main.name+' — '+main.effect+(plus?' '+plus.name+' — '+plus.effect:'');
}
function basicCheck(g,ref){
 assert(g.metadata.schemaVersion===1,'Game data format changed');
 const vehicles=mapBy(g.vehicles),talents=mapBy(g.talents),trees=mapBy(g.talentTrees,'vehicleId');
 mapBy(g.ammo);mapBy(g.components);
 const roster=g.vehicles.filter(v=>v.selectable===true);
 assert(roster.length>=Math.ceil(Object.keys(ref.tanks).length*.75)&&roster.length<=80,'Partial roster');
 assert(g.components.length>=16&&g.ammo.length>=5,'Partial gear catalog');
 const names=new Set();
 for(const v of roster){
  const tree=trees.get(v.id),s=v.stats;
  assert(v.loadout?.componentSlotCount===3&&v.loadout?.ammoSlotCount===3,'Equipment layout changed');
  assert(v.loadout.defaultAmmoIds[0]==='standard'&&['Light','Heavy','Medium'].includes(v.classLabel),'New class or primary ammo');
  assert(/^[a-z][a-z0-9 -]{0,30}$/i.test(clean(v.name))&&!names.has(v.name),'Unknown tank name');
  names.add(v.name);ident(v.key);clean(v.ability.name);clean(v.ability.description);
  for(const k of ['MaxHealth','ShellDamage','ShellPenetration','ReloadTime','MaxSpeed','ClipSize','ShellVelocity'])assert(num(s[k])>0,'Nonpositive '+k);
  for(const k of ['AbilityCost','AbilityCooldown','IntraClipReloadTime','AltAmmoCountOne','AltAmmoCountTwo','CamoPercentage','BaseDispersionPenalty'])assert(num(s[k])>=0,'Negative '+k);
  assert(Number.isInteger(s.ClipSize)&&s.ClipSize<101&&tree?.nodes?.length<=28,'Unknown magazine or tree');
  const rowMap=mapBy(tree.nodes,'talentId'),positions=new Set();
  for(const n of tree.nodes){
   const t=talents.get(n.talentId),pos=n.tier+'-'+n.row;
   assert(t&&Number.isInteger(n.maxPoints)&&n.maxPoints>=1&&n.maxPoints<=15,'Missing talent');
   assert(Number.isInteger(n.tier)&&Number.isInteger(n.row)&&n.tier>=0&&n.tier<=6&&n.row>=0&&n.row<=3&&!positions.has(pos),'New tree shape');
   assert(typeof n.isKeystone==='boolean'&&n.isKeystone===(n.tier===6)&&(!n.isKeystone||([1,2].includes(n.row)&&n.maxPoints===1)),'New keystone rules');
   assert(n.prerequisiteIds.every(k=>rowMap.has(k)&&k!==n.talentId),'Unresolved prerequisite');
   assert(t.pointValues.length>=n.maxPoints||(!t.pointValues.length&&!t.descriptionTemplate.includes('{')),'Missing talent values');
   positions.add(pos);clean(t.name);ident(t.key);t.pointValues.forEach(num);
  }
 }
 return {vehicles,roster,talents,trees};
}
async function build(g,db,getArt=png){
 const ref=db.reference,version=release(g.metadata);
 const {roster,talents,trees,vehicles}=basicCheck(g,ref);
 const output={reference:ref,release:version,tanks:[],ammo:{},mods:{},icons:{},automatic:true};
 const prior=new Map(db.tanks.map(t=>[t.id,t])),memo=new Map();
 const waiting=[];
 function asset(obj,field,group,k,previous){
  if(previous&&previous.startsWith('data:image/')){obj[field]=previous;return}
  obj[field]='';
  waiting.push(async()=>{
   const path=group+'/'+id(k);
   if(!memo.has(path))memo.set(path,getArt(group,k));
   obj[field]=await memo.get(path);
   assert(/^data:image\/(png|webp);base64,[\w+/=]+$/.test(obj[field]),'Missing art for '+path);
  });
 }
 const gear=g.components.filter(c=>c.nativeVehicles?.some(a=>vehicles.has(a.vehicleId)));
 const meta={};
 for(const v of roster){
  const seed=ref.tanks[v.id],old=prior.get(v.id),tree=trees.get(v.id),s=v.stats;
  const t={id:v.id,name:clean(v.name),slug:v.name.toLowerCase().replace(/ /g,'-'),type:v.classLabel,ability:clean(v.ability.name),ad:clean(v.ability.description),hp:s.MaxHealth,speed:number(s.MaxSpeed),clip:s.ClipSize,damage:number(s.ShellDamage),pen:number(s.ShellPenetration),reload:number(s.ReloadTime),cost:number(s.AbilityCost),cd:number(s.AbilityCooldown),styles:[]};
  asset(t,'art','vehicles',v.id,old?.art);
  asset(t,'ai','abilities',v.id,old?.ability===t.ability?old.ai:null);
  const iconLookup=new Map(old?.styles[0].nodes.map(n=>[n.id,n])||[]);
  const layout=tree.nodes.map(n=>{
   const talent=talents.get(n.talentId),prev=iconLookup.get(n.talentId);
   const cached=prev?.name===talent.name&&db.icons[prev.img];
   const glyph=cached?prev.img:n.talentId;
   if(!Object.hasOwn(output.icons,glyph))asset(output.icons,glyph,'talents',glyph,cached);
   return {id:n.talentId,name:clean(talent.name),img:glyph,t:n.tier,r:n.row,req:n.prerequisiteIds,key:n.isKeystone,m:n.maxPoints};
  });
  const plans=seed?.builds||fresh(v),built=[];
  const changed=!seed||!eq(s,seed.stats)||t.ability!==seed.ability||t.ad!==seed.ad||t.type!==seed.type;
  const delta=seed?compareStats(s,seed.stats):[];
  for(const [i,plan] of plans.entries()){
   const role=styleOf(plan.role);
   const kit=equip(v,plan,ref,role,gear,g.ammo,built,i);
   const points=allocate(tree.nodes,talents,plan,ref,role,i);
   assert(valid(tree.nodes,points),'Bad point budget for '+v.name);
   const nodes=layout.map(n=>{
    const p=points[n.id]||0;return {...n,p,effect:textFor(talents.get(n.id),p||n.m)};
   });
   const key=nodes.find(n=>n.key&&n.p);
   const comp=kit.items.map(c=>display(c)),ammo=kit.shells.map(a=>clean(a.displayName));
   assert(new Set(comp).size===3&&new Set(ammo).size===2,'Equipment conflict');
   let gearChanged=false;
   for(const [j,c] of kit.items.entries()){
    const name=comp[j],baseItem=ref.items[c.id];
    const same=baseItem&&eq(c.pointValues[0],baseItem[1])&&c.descriptionTemplate===baseItem[2];
    gearChanged||=!same||!plan.items.includes(c.id);
    if(!output.mods[name]){
     const unlocks=c.nativeVehicles.filter(n=>vehicles.has(n.vehicleId)).sort((a,b)=>a.level-b.level).map(n=>clean(vehicles.get(n.vehicleId).name)+' Lv. '+num(n.level));
     assert(unlocks.length>0,'No unlock path');
     const entry=output.mods[name]={id:c.id,text:textFor(c),unlocks};
     asset(entry,'img','components',c.id,db.mods[name]?.img);
    }
   }
   for(const [j,a] of kit.shells.entries()){
    const name=ammo[j],baseAmmo=ref.shells[a.id];
    const same=baseAmmo&&eq(a.modifiers,baseAmmo[1])&&a.description===baseAmmo[2];
    gearChanged||=!same||a.id!==plan.shells[j];
    if(!output.ammo[name]){
     const entry=output.ammo[name]={id:a.id,text:clean(a.description)};
     asset(entry,'img','ammo',a.id,db.ammo[name]?.img);
    }
   }
   let skillChanged=false;
   const start=[s.AltAmmoCountOne,s.AltAmmoCountTwo];
   const bonus=[];
   for(const n of nodes.filter(n=>n.p)){
    const oldSkill=ref.talents[n.id],talent=talents.get(n.id);
    skillChanged||=!oldSkill||oldSkill[0]!==talent.name||!eq(talent.pointValues,oldSkill[1])||talent.descriptionTemplate!==oldSkill[2]||plan.points[n.id]!==n.p;
    const slot=['Secondary Shells','Tertiary Shells'].indexOf(n.name);
    if(slot>=0)start[slot]+=num(talent.pointValues[n.p-1]);
    if(!n.key)bonus.push((power(talent,oldSkill,n.p-1)-1)*n.p);
   }
   const dup=kit.items.find(c=>c.id==='duplicator');
   if(dup)start[0]*=num(dup.pointValues[0]);
   assert(start.every(n=>Number.isInteger(n)&&n>=0&&n<500),'Unknown starting ammo rule');
   let code=await importCode(v,t.name+' - '+plan.role,tree,kit.items,kit.shells,points,talents);
   const before=old?.styles[i]?.code;
   if(before&&before!==code){
    const expand=token=>zip(Uint8Array.from(atob(token.slice(6).replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0)).subarray(4),true);
    const [a,b]=await Promise.all([expand(before),expand(code)]);
    if(a.length===b.length&&a.every((v,i)=>v===b[i]))code=before;
   }
   const affected=changed||skillChanged||gearChanged;
   const focus=affected?key.name:plan.focus;
   t.styles.push({role:plan.role,focus,comp,ammo,start,nodes,code,tip:affected?explainStyle(kit,nodes,points,role):plan.tip});
   const speedBonus=kit.items.some(c=>['momentumimparter','phasemodule'].includes(c.id))&&s.MaxSpeed<=40?-.10:0;
   const loadout=.24*kit.loadPower+.12*(power(talents.get(key.id),ref.talents[key.id])-1)+.32*bonus.reduce((a,b)=>a+b,0)/30+speedBonus;
   const favor=(seed?seed.best===i:i===0) ? .043 : 0;
   built.push({ids:kit.items.map(c=>c.id),loadout,favor,affected,key});
  }
  assert(new Set(t.styles.map(a=>a.code)).size===3,'Duplicate build codes');
  assert(new Set(t.styles.map(a=>JSON.stringify([a.comp.slice().sort(),a.ammo,a.nodes.map(n=>n.p)]))).size===3,'Duplicate loadouts');
  const values=built.map(b=>b.loadout+b.favor);t.best=values.indexOf(Math.max(...values));
  const win=t.styles[t.best],match=built[t.best],applied=match.affected||t.best!==seed?.best;
  const score=seed?21-seed.rank+36*(delta.reduce((a,b)=>a+b.diff,0)+match.loadout+match.favor-.043):10.5+36*(mean(Object.values(ref.tanks).map(b=>compareStats(s,b.stats).reduce((a,d)=>a+d.diff,0))))+match.loadout;
  const rationale=win.comp.map(c=>output.mods[c].text);
  t.why=applied?win.role+' pairs '+win.comp[0]+' with '+match.key.name+'. '+rationale[0]+' '+match.key.effect:seed.why;
  meta[t.id]={score:num(score),seed,delta,applied,key:match.key,stats:s};
  output.tanks.push(t);
 }
 output.tanks.sort((a,b)=>meta[b.id].score-meta[a.id].score||a.id.localeCompare(b.id));
 const count=output.tanks.length;
 for(const [i,t] of output.tanks.entries()){
  t.rank=i+1;const pct=(i+.5)/count;
  t.tier=pct<.15?'S':pct<.4?'A':pct<.7?'B':pct<.9?'C':'D';
 }
 const reranked=output.tanks.some(t=>t.rank!==meta[t.id].seed?.rank||t.tier!==meta[t.id].seed?.tier);
 for(const t of output.tanks){
  const {stats:s,seed,key,applied,delta}=meta[t.id];
  const pos=seed?seed.rank-t.rank:0;
  const move=!seed?'New to this roster.':pos?'Moved '+(pos>0?'up ':'down ')+Math.abs(pos)+' from the original #'+seed.rank+'.':'Holds its original rank.';
  const comparison=delta[0]&&Math.abs(delta[0].diff)>.001?' The largest weighted stat change is '+delta[0].label+'.':'';
  const metrics=[['base health','MaxHealth',' HP'],['base speed','MaxSpeed',' km/h'],['base penetration','ShellPenetration',' mm'],['base damage','ShellDamage',' per shot'],['base reload','ReloadTime',' s']];
  const scored=metrics.map(([label,k,suffix])=>({label,value:number(s[k])+suffix,p:output.tanks.filter(z=>k==='ReloadTime'?meta[z.id].stats[k]>s[k]:meta[z.id].stats[k]<s[k]).length})).sort((a,b)=>b.p-a.p);
  const high=scored[0],low=scored.at(-1);
  t.reason=!reranked&&!applied?seed.reason:move+comparison+' Its strongest relative stat here is '+high.label+' ('+high.value+'), with '+low.label+' ('+low.value+') the trade-off. '+key.name+' — '+key.effect;
 }
 output.tanks.sort((a,b)=>a.name.localeCompare(b.name,'en'));
 let at=0;
 await Promise.all(Array.from({length:4},async()=>{while(at<waiting.length)await waiting[at++]()}));
 return output;
}
return {release,later,latest,fetchGame,build,valid};
})();

if(typeof module!=="undefined") module.exports=TyrPatches;

// Run with Node 22+ from the repository root. Only the validated data block is replaced.
if(require.main===module)(async()=>{
 const fs=require('node:fs');
 const html=fs.readFileSync('index.html','utf8');
 const marker='<script id="bundle" type="application/json">';
 const start=html.indexOf(marker)+marker.length, end=html.indexOf('</script>',start);
 if(start<marker.length||end<start)throw Error('Guide not found');
 const db=JSON.parse(html.slice(start,end));
 const version=await TyrPatches.latest();
 const game=await TyrPatches.fetchGame(version,db.reference);
 if(TyrPatches.later(db.release,version))throw Error('Upstream data is older than the guide');
 const out=await TyrPatches.build(game,db);
 console.log('Validated CL',version.cl,out.tanks.length,'tanks',out.tanks.length*3,'loadouts.');
 if(TyrPatches.later(version,db.release)){
   const result=html.slice(0,start)+JSON.stringify(out).replace(/<\//g,'<\\/')+html.slice(end);
   if(Buffer.byteLength(result)>40000000)throw Error('Unexpected guide size');
   fs.writeFileSync('index.html',result);
   console.log('Prepared a new game-data snapshot.');
 }else console.log('Current snapshot is up to date.');
})().catch(e=>{console.error('Update stopped:',e.message);process.exitCode=1});

