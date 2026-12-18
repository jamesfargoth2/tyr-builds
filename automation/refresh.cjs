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
async function fetchGame(version,ref,origin=root){
 const [bytes,lic]=await Promise.all([download(origin+'generated/runtime.json',16000000),download(origin+'LICENSE',50000)]);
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
// Store only the latest comparison inputs and a compact journal of changes.
// Stable game IDs keep name, capitalization and encoding changes out of kit diffs.
const tracked={
 MaxHealth:'Health', ShellDamage:'Shell damage', ShellPenetration:'Penetration', ReloadTime:'Reload',
 ClipSize:'Clip size', IntraClipReloadTime:'Time between shots', MaxSpeed:'Top speed',
 AbilityCost:'Ability cost',AbilityCooldown:'Ability cooldown',AbilityDuration:'Ability duration',
 ShellVelocity:'Shell velocity',CamoPercentage:'Camouflage',BaseDispersionPenalty:'Base dispersion',
 GunMaxDepression:'Gun depression',GunMaxElevation:'Gun elevation',Mass:'Mass',MaxReverseSpeed:'Reverse speed',
 VisionRadius:'Vision radius', DetectionRadius:'Detection radius', AccelerationTime:'Acceleration time',
 TurretTraverseSpeed:'Turret traverse', HullTraverseSpeed:'Hull traverse', ShellSwapTime:'Shell swap time',
 MaxAbilityResource:'Max energy',InitialAbilityResource:'Starting energy',AbilityWindUpTime:'Ability windup',
 AbilityWindDownTime:'Ability recovery', AltAmmoCountOne:'Base secondary rounds',AltAmmoCountTwo:'Base tertiary rounds'
};
const units={MaxSpeed:' km/h',MaxReverseSpeed:' km/h',MaxHealth:' HP',ShellPenetration:' mm',ReloadTime:' s',IntraClipReloadTime:' s',AbilityCooldown:' s',AbilityDuration:' s',GunMaxDepression:'°',GunMaxElevation:'°',AccelerationTime:' s',ShellSwapTime:' s',AbilityWindUpTime:' s',AbilityWindDownTime:' s'};
function capture(game,out,meta,trees,talents,gear){
 const lookup=(arr,key)=>Object.fromEntries(arr.map(c=>[c.id,{name:key(c),v:c.modifiers||c.pointValues,secondary:c.canLoadSecondary}]));
 const items=lookup(gear,display),shells=lookup(game.ammo.filter(a=>a.selectable),a=>clean(a.displayName));
 const roster=out.tanks.map(t=>{
  const {stats,score,load}=meta[t.id];
  const state={id:t.id,name:t.name,rank:t.rank,tier:t.tier,best:t.best,score,load,
   stats:Object.fromEntries(Object.keys(tracked).filter(k=>Number.isFinite(stats[k])).map(k=>[k,stats[k]])),
   tree:trees.get(t.id).version,keys:Object.fromEntries(t.styles[0].nodes.filter(n=>n.key).map(n=>[n.id,[n.name,n.effect]])),
   builds:t.styles.map(s=>({role:s.role,gear:s.comp.map(n=>out.mods[n].id),ammo:s.ammo.map(n=>out.ammo[n].id),start:s.start,
    tech:Object.fromEntries(s.nodes.filter(n=>n.p).map(n=>[n.id,[n.name,n.p,n.key,talents.get(n.id).pointValues[n.p-1]??null,n.effect]]))}))};
  return state;
 });
 return {roster,items,shells};
}
const together=names=>names.length<2?names[0]:names.slice(0,-1).join(', ')+' and '+names.at(-1);
const equalValues=(a,b)=>Array.isArray(a)?eq(a,b):a&&b&&new Set([...Object.keys(a),...Object.keys(b)]).size===Object.keys(a).length&&Object.keys(a).every(k=>a[k]===b[k]);
function buildDiff(before,after,a,b,i){
 const x=a?.builds[i],y=b.builds[i],diff=[],why=new Set();
 const add=(k,old,val,kind='edit')=>diff.push([k,String(old),String(val),kind]);
 const reason=s=>why.add(s);
 const prior=x?.tech||{},next=y.tech;
 const key=q=>Object.values(q).find(n=>n[2])?.[0];
 if(!x){
  add('Components','—',y.gear.map(id=>after.items[id].name).join(' · '));
  add('Ammunition','—',y.ammo.map((id,j)=>after.shells[id].name+' × '+y.start[j]).join(' · '));
  add('Keystone','—',key(next));
  add('Tech points','—',Object.values(next).filter(n=>!n[2]).map(n=>n[0]+' × '+n[1]).join(' · '));
 }else{
  const changes=(kind,ids,oldIds,label)=>{
   const old=before[kind],now=after[kind],ammo=kind==='shells';
   const added=ammo?ids:ids.filter(id=>!oldIds.includes(id));
   const lost=ammo?oldIds:oldIds.filter(id=>!ids.includes(id));
   added.forEach((id,j)=>{
    const prev=lost[j];if(id===prev)return;
    const name=now[id].name,from=old[prev].name;
    add(ammo?(j?'Tertiary ammo':'Secondary ammo'):label,from,name);
    if(!now[prev])reason(from+' left the available '+(ammo?'ammo':'component')+' pool.');
    else if(ammo&&!j&&!now[prev].secondary)reason(from+' can no longer go in the secondary slot.');
    if(!old[id])reason(name+' became available and fits this playstyle.');
    else if(!equalValues(old[id].v,now[id].v)||now[prev]&&!equalValues(old[prev].v,now[prev].v))
     reason('Updated '+label.toLowerCase()+' values favor '+name+' for this role.');
    else if(now[prev]&&(!ammo||j||now[prev].secondary))reason(name+' scored higher for this role among the available options.');
   });
   for(const id of ids.filter(id=>oldIds.includes(id))){
    if(equalValues(old[id].v,now[id].v))continue;
    const p=old[id].v,q=now[id].v,name=now[id].name;
    if(ammo)for(const k of new Set([...Object.keys(p),...Object.keys(q)])){
     if(p[k]!==q[k])add(name+' · '+k,p[k]??'—',q[k]??'—','tune');
    }else add(name+' · effect value',p.map(number).join(' / '),q.map(number).join(' / '),'tune');
   }
  };
  changes('items',y.gear,x.gear,'Component');
  changes('shells',y.ammo,x.ammo,'Ammo');
  for(const [j,qty] of y.start.entries())if(qty!==x.start[j]){
   add(j?'Tertiary rounds':'Secondary rounds',x.start[j],qty,'tune');
   reason('Starting ammunition reflects base reserves, components and tech bonuses.');
  }
  if(key(prior)!==key(next)){
   add('Keystone',key(prior),key(next));
   for(const id of Object.keys(b.keys)){
    const p=a.keys[id],q=b.keys[id];
    if(p&&p[1]!==q[1]&&p[0]===q[0]&&!/\bvalue\b/i.test(p[1]+q[1]))add(q[0],p[1],q[1],'tune');
   }
   reason(key(next)+' won the keystone comparison for this playstyle.');
  }
  for(const id of new Set([...Object.keys(prior),...Object.keys(next)])){
   const p=prior[id],q=next[id];
   if(p?.[1]!==q?.[1]||p?.[0]!==q?.[0]){
    if(!(p?.[2]||q?.[2])){
     const renamed=p&&q&&p[0]!==q[0];
     add(renamed?'Talent':(q||p)[0]+' · points',renamed?p[0]+' × '+p[1]:p?.[1]||0,renamed?q[0]+' × '+q[1]:q?.[1]||0);
    }
    if(!(p?.[2]||q?.[2]))reason(a.tree!==b.tree?'The guide reallocated the 31 points to fit the revised tree.':'The allocation balances talent values, prerequisites and the 31-point limit for this role.');
   }else if(p[3]!==q[3]){
    const detail=p[4]!==q[4]&&!/\bvalue\b/i.test(p[4]+q[4]);
    add(q[0]+(detail?'':' · effect value'),detail?p[4]:p[3],detail?q[4]:q[3],'tune');
   }
  }
  if(diff.some(d=>d[3]==='tune')&&!why.size)reason('The equipment and point choices stayed the same. Their effects changed.');
 }
 const best=b.best===i,switched=!!a&&a.best!==b.best&&[a.best,b.best].includes(i);
 if(switched)add('Recommendation',a.best===i?'Best pick':'Alternative',best?'Best pick':'Alternative','pick');
 if(!diff.length)return null;
 return {i,role:y.role,best,diff,why:[...why].join(' ')};
}
function report(before,after){
 const prev=new Map(before.roster.map(t=>[t.id,t])),now=new Map(after.roster.map(t=>[t.id,t]));
 const rows=[];
 for(const id of new Set([...now.keys(),...prev.keys()])){
  const a=prev.get(id),b=now.get(id);
  const pos=t=>t?[t.tier,t.rank]:null;
  const row={id,name:(b||a).name,was:pos(a),is:pos(b),builds:[],stats:[],why:''};rows.push(row);
  if(!b){row.why=a.name+' left the playable roster in this export.';continue}
  row.builds=b.builds.map((s,i)=>buildDiff(before,after,a,b,i)).filter(Boolean);
  const best=b.builds[b.best].role;row.pick=best;
  if(!a){
   row.why=b.name+' joined the roster with three builds. '+best+' is the recommended pick.';
   continue;
  }
  if(a.name!==b.name)row.rename=a.name;
  const stats=Object.keys(tracked).filter(k=>Number.isFinite(a.stats[k])&&Number.isFinite(b.stats[k])&&a.stats[k]!==b.stats[k]);
  const val=(s,k)=>number(s[k])+(units[k]||'');
  row.stats=stats.map(k=>[tracked[k],val(a.stats,k),val(b.stats,k)]);
  const delta=a.rank-b.rank,tier=a.tier!==b.tier;
  const gained=[],lost=[];
  for(const t of after.roster){
   if(t.id===id)continue;
   const old=prev.get(t.id);
   if(!old){if(t.rank<b.rank)lost.push(t.name+' (new)');continue}
   if(old.rank<a.rank&&t.rank>b.rank)gained.push(t.name);
   else if(old.rank>a.rank&&t.rank<b.rank)lost.push(t.name);
  }
  for(const t of before.roster)if(!now.has(t.id)&&t.rank<a.rank)gained.push(t.name+' (removed)');
  const scoreDiff=b.score-a.score,loadDiff=b.load-a.load;
  const same=Math.abs(scoreDiff)<1e-7;
  const explain=[];
  const weights=compareStats(b.stats,a.stats).filter(q=>Math.abs(q.diff)>.0000001);
  const drivers=weights.map(q=>({label:q.label,diff:36*q.diff}));
  if(Math.abs(loadDiff)>1e-7)drivers.push({label:'recommended build',diff:loadDiff});
  drivers.sort((x,y)=>Math.abs(y.diff)-Math.abs(x.diff));
  const sources={'sustained fire':['ReloadTime','ShellDamage','IntraClipReloadTime','ClipSize'],'burst damage':['ShellDamage','ClipSize'],penetration:['ShellPenetration'],health:['MaxHealth'],mobility:['MaxSpeed'],'ability cost':['AbilityCost'],cooldown:['AbilityCooldown'],camouflage:['CamoPercentage'],accuracy:['BaseDispersionPenalty'],'shell speed':['ShellVelocity']};
  if(a.best!==b.best){
   row.oldPick=a.builds[a.best].role;
   explain.push(best+' overtook '+row.oldPick+' on the guide’s weighted build score.');
  }
  if(!same&&drivers.length){
   const hit=drivers.find(q=>q.diff*scoreDiff>0)||drivers[0];
   const k=sources[hit.label]?.find(k=>stats.includes(k));
   if(k){
    const v=tracked[k]+' '+(b.stats[k]>a.stats[k]?'rose':'fell')+' from '+val(a.stats,k)+' to '+val(b.stats,k);
    explain.push(v+', '+(hit.diff>0?'improving':'lowering')+' the '+hit.label+' score.');
   }else{
    const selected=row.builds.find(x=>x.best);
    const swap=selected?.diff.find(d=>d[3]==='edit'&&['Secondary ammo','Tertiary ammo','Keystone','Component'].includes(d[0]));
    const item=selected?.diff.find(d=>d[3]==='tune')||selected?.diff.find(d=>d[3]==='edit');
    const change=swap?' with '+swap[2]+' replacing '+swap[1]:item?' after the '+item[0].split(' · ')[0].toLowerCase()+' change':' under the new balance values';
    explain.push('The '+best+' build scored '+(hit.diff>0?'higher':'lower')+change+'.');
   }
  }
  if(!same&&drivers.length&&drivers[0].label==='recommended build'&&weights.length){
   const p=weights[0],k=sources[p.label]?.find(k=>stats.includes(k));
   if(k)explain.push(tracked[k]+' also '+(b.stats[k]>a.stats[k]?'rose':'fell')+' from '+val(a.stats,k)+' to '+val(b.stats,k)+'.');
  }
  if(delta){
   const crossed=delta>0?gained:lost;
   const few=crossed.length>3?crossed.slice(0,3).join(', ')+' and '+(crossed.length-3)+' more':together(crossed);
   if(delta<0&&lost.length===1&&lost[0].endsWith(' (new)'))explain.push(lost[0].slice(0,-6)+' entered above '+b.name+'.');
   else if(crossed.length)explain.push(delta>0?b.name+' moved ahead of '+few+'.':few+' moved ahead of '+b.name+'.');
   if(same){
    const rival=after.roster.find(t=>crossed.includes(t.name)&&prev.has(t.id)&&Math.abs(t.score-prev.get(t.id).score)>.0001);
    if(rival){
     const old=prev.get(rival.id),gain=rival.score>old.score;
     const factors=compareStats(rival.stats,old.stats),d=factors.find(x=>x.diff*(rival.score-old.score)>0)||factors[0];
     const cause=(rival.load-old.load)*(rival.score-old.score)>0&&Math.abs(rival.load-old.load)>Math.abs(36*d.diff)?'recommended build':d.label;
     explain.push(b.name+' held steady while '+rival.name+'’s '+cause+' score '+(gain?'rose.':'fell.'));
    }else explain.push(b.name+'’s own score held steady.');
   }
  }
  if(tier&&before.roster.length!==after.roster.length){
   const atRank=before.roster.find(t=>t.rank===b.rank);
   if(atRank&&atRank.tier!==b.tier)explain.push('The roster changed from '+before.roster.length+' to '+after.roster.length+' tanks, shifting the tier cutoff.');
  }
  if(!delta&&!tier&&row.builds.length&&!drivers.length)explain.push(row.builds.map(x=>x.role).join(' / ')+' changed.'+' The recommended build kept its score.');
  if(!delta&&!tier&&row.stats.length&&!drivers.length&&!row.builds.length)explain.push('These stat changes fall outside the ranking formula.');
  if(row.rename)explain.push(a.name+' is now called '+b.name+'.');
  if(!explain.length)explain.push('No tracked changes for this tank.');
  row.why=explain.join(' ');
  if(drivers.length)row.factors=drivers.map(q=>[q.label,Math.round(10000*q.diff)/10000]);
 }
 return rows;
}
function logRelease(db,output,current){
 const h=db.journal;
 assert(h&&h.state&&eq(h.latest,db.release),'Missing history baseline');
 if(eq(output.release,db.release)){output.journal=h;return}
 assert(later(output.release,db.release),'Out-of-order snapshot');
 const entry={from:db.release,to:output.release,rows:report(h.state,current)};
 output.journal={latest:output.release,state:current,entries:[...h.entries,entry]};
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
  meta[t.id]={score:num(score),load:seed?36*(match.loadout+match.favor-.043):match.loadout,seed,delta,applied,key:match.key,stats:s};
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
 logRelease(db,output,capture(g,output,meta,trees,talents,gear));
 return output;
}
// Pin missed exports by commit. Download data only, never publisher code.
async function catchUp(db,latest){
 const url='https://api.github.com/repos/StokeGames/GameData/commits?path=generated/runtime.json&per_page=100';
 const changes=JSON.parse(decoder.decode(await download(url,8000000)));
 assert(Array.isArray(changes)&&changes.length,'Invalid release list');
 const initial=db;
 const known=db.release;
 const seen=new Set(),queue=[];
 const start=Date.parse(known.stamp);
 for(const rev of changes){
  if(!/^[a-f0-9]{40}$/.test(rev.sha)||seen.has(rev.sha))continue;
  seen.add(rev.sha);
  const date=Date.parse(rev.commit.author.date);
  if(date<start-86400000)break;
  const base='https://raw.githubusercontent.com/StokeGames/GameData/'+rev.sha+'/';
  const version=release(JSON.parse(decoder.decode(await download(base+'generated/asset-manifest.json',1000000))));
  if(!later(version,known))break;
  if(later(latest,version))queue.push({version,base,sha:rev.sha});
 }
 for(const {version,base,sha} of queue.reverse()){
  if(!later(version,db.release))continue;
  const game=await fetchGame(version,db.reference,base);
  db=await build(game,db,async()=> 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=');
  db.journal.entries.at(-1).source={sha};
  console.log('Recovered CL',version.cl);
 }
 return {...initial,release:db.release,journal:db.journal};
}
return {release,later,latest,fetchGame,build,valid,catchUp};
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
 let startDb=db,partial=false;
 if(TyrPatches.later(version,db.release)){
   try{startDb=await TyrPatches.catchUp(db,version)}
   catch(err){partial=true;console.warn('Could not check for intermediate exports:',err.message)}
 }
 const out=await TyrPatches.build(game,startDb);
 if(partial)out.journal.entries.at(-1).partial=true;
 if(!out.journal||JSON.stringify(out.journal.latest)!==JSON.stringify(version))throw Error('Bad journal release');
 console.log('Patch history:',out.journal.entries.length,'comparisons.');

 console.log('Validated CL',version.cl,out.tanks.length,'tanks',out.tanks.length*3,'loadouts.');
 if(TyrPatches.later(version,db.release)){
   const result=html.slice(0,start)+JSON.stringify(out).replace(/<\//g,'<\\/')+html.slice(end);
   if(Buffer.byteLength(result)>40000000)throw Error('Unexpected guide size');
   fs.writeFileSync('index.html',result);
   console.log('Prepared a new game-data snapshot.');
 }else console.log('Current snapshot is up to date.');
})().catch(e=>{console.error('Update stopped:',e.message);process.exitCode=1});

