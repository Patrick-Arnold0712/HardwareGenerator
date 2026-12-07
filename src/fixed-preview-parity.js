'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const own = (x,k) => Object.hasOwn(x,k);
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const word = x => typeof x === 'string' && x.length > 0;
const need = (x,msg) => { if (!x) throw new Error(msg); };
const sorted = x => [...x].sort();
const equal = (a,b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const types = {
  SCH_PAGE:new Set('META TEXT COMPONENT ATTR WIRE LINE'.split(' ')),
  PCB:new Set('META CANVAS ACTIVE_LAYER LAYER LAYER_PHYS PRIMITIVE RULE RULE_TEMPLATE D3_ATTRIBUTE PREFERENCE PANELIZE NET RULE_SELECTOR SILK_OPTS COMPONENT ATTR PAD_NET LINE POLY STRING'.split(' '))
};
function readContainer(bytes,mainType){
  const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const docs=new Map(); let current=null;
  for(const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const sep=line.indexOf('||');need(sep>0&&line.endsWith('|'),'malformed record');
    const head=JSON.parse(line.slice(0,sep)), raw=line.slice(sep+2,-1);
    const body=raw===''?null:JSON.parse(raw);
    need(obj(head)&&word(head.type)&&(raw===''||obj(body)),'unknown body encoding');
    if(head.type==='DOCHEAD'){
      need(obj(body)&&['DEVICE','SYMBOL','FOOTPRINT',mainType].includes(body.docType)&&/^[0-9a-f]{16}$/i.test(body.uuid), 'unknown document');
      need((!current||current.kind!==mainType) && !docs.has(body.uuid),'duplicate/multiple/non-final main document');
      current={id:body.uuid,kind:body.docType,items:new Map(),idKinds:new Map(),tickets:new Set(),histories:{updates:0,empty:0,revoked:0}};
      docs.set(body.uuid,current); continue;
    }
    need(current && Number.isSafeInteger(head.ticket) && head.ticket>0 && !current.tickets.has(head.ticket),'invalid/duplicate document ticket');
    current.tickets.add(head.ticket);
    if (current.kind===mainType) need(types[mainType].has(head.type),'unsupported active record type '+head.type);
    if(!word(head.id)){
      need(body!==null && current.kind!==mainType,'missing object ID'); continue;
    }
    const kind=current.idKinds.get(head.id);
    need(!kind||kind===head.type,'ID type drift');
    current.idKinds.set(head.id,head.type);
    const k=head.type+'\0'+head.id, prior=current.items.get(k);
    if(prior) current.histories.updates++;
    if(body===null) current.histories.empty++;
    if(!prior||head.ticket>prior.ticket) current.items.set(k,{type:head.type,id:head.id,ticket:head.ticket,body});
  }
  need(current?.kind===mainType,'missing main document');
  for(const doc of docs.values()){
    for(const [k,r] of doc.items) if(r.body===null){doc.histories.revoked++;doc.items.delete(k);}
  }
  return {docs,main:current};
}
function records(doc,type){return [...doc.items.values()].filter(r=>r.type===type);}
function attrMap(doc,keys){
  const rows=new Map();
  for(const {body:a} of records(doc,'ATTR')){
    if(!keys.includes(a.key)) continue;
    need(typeof a.parentId==='string','invalid attribute parent');
    if(!a.parentId) continue; // unplaced library text cannot supply component or pin identity
    const k=a.parentId+'\0'+a.key;need(!rows.has(k),'ambiguous live attribute '+a.key);
    rows.set(k,a.value);
  }
  return (id,key) => rows.get(id+'\0'+key);
}
function one(doc,type){
  const rs=records(doc,type);need(rs.length===1,'expected one '+type+' in '+doc.kind);return rs[0].body;
}
function xy(p){return p.every(v=>Number.isSafeInteger(v)&&Math.abs(v)<=1e7);}
const pt=(x,y)=>[x,y];
const pk=p=>p.join(',');
const iseq=(a,b)=>a[0]===b[0]&&a[1]===b[1];
function range(x,a,b){return x>=Math.min(a,b)&&x<=Math.max(a,b);}
function on(p,a,b){return range(p[0],a[0],b[0])&&range(p[1],a[1],b[1]);} // only axis-aligned segments
function contact(a,b){
  if(a.vertical===b.vertical){
    const fixed=a.vertical?0:1, axis=1-fixed;
    if(a.p[fixed]!==b.p[fixed])return null;
    const lo=Math.max(Math.min(a.p[axis],a.q[axis]),Math.min(b.p[axis],b.q[axis]));
    const hi=Math.min(Math.max(a.p[axis],a.q[axis]),Math.max(b.p[axis],b.q[axis]));
    if(lo>hi)return null;
    need(lo===hi,'unsupported coincident schematic lines');
    return a.vertical?[a.p[0],lo]:[lo,a.p[1]];
  }
  const v=a.vertical?a:b, h=a.vertical?b:a, p=[v.p[0],h.p[1]];
  return on(p,v.p,v.q)&&on(p,h.p,h.q)?p:null;
}
const endpoint=(p,l)=>iseq(p,l.p)||iseq(p,l.q);
function collectSch(parsed,expected) {
  const doc=parsed.main, att=attrMap(doc,['Symbol','Footprint','Designator','NET','Global Net Name']);
  const wires=new Map(records(doc,'WIRE').map(x=>[x.id,0]));
  const lines=records(doc,'LINE').map(({body:l})=>{
    const p=pt(l.startX,l.startY),q=pt(l.endX,l.endY);
    need(xy(p)&&xy(q)&&!iseq(p,q)&&(p[0]===q[0]||p[1]===q[1]),'unsupported schematic segment coordinates');
    need(wires.has(l.lineGroup),'line has no live WIRE');
    wires.set(l.lineGroup,wires.get(l.lineGroup)+1);
    const n=att(l.lineGroup,'NET');need(expected.nets.includes(n),'missing or unrecognized WIRE NET');
    return {p,q,n,vertical:p[0]===q[0]};
  });
  need(wires.size>0&&[...wires.values()].every(x=>x>0),'WIRE without live line');
  for(let i=0;i<lines.length;i++) for(const b of lines.slice(i+1)){
    const a=lines[i],p=contact(a,b);
    if(p) need(endpoint(p,a)&&endpoint(p,b)&&a.n===b.n,'schematic crossing/interior/different-net joint unsupported');
  }
  const seen=new Set(), result=new Map(), fp=new Map(), terminalKeys=new Map();
  for(const {id,body:c} of records(doc,'COMPONENT')){
    need(xy(pt(c.x,c.y))&&[0,90,180,270,-90,-180,-270,360,-360].includes(c.rotation)&&c.isMirror===false&&(c.yAxisDirection??'down')==='down','unsupported schematic component coordinates/rotation/mirror');
    const ref=att(id,'Designator'), sym=parsed.docs.get(att(id,'Symbol'));
    need(sym?.kind==='SYMBOL','missing live symbol');
    const parts=records(sym,'PART');need(parts.length===1,'unsupported multi-part symbol');
    const pins=records(sym,'PIN'), title=one(sym,'META').title;
    const power=att(id,'Global Net Name'), footprint=att(id,'Footprint');
    if(!word(ref)&&!pins.length){need(title==='Drawing-Symbol_A4'&&!footprint&&!power,'unknown pinless component');continue;}
    if(word(ref)){
      need(!seen.has(ref)&&pins.length>0&&word(footprint)&&!power,'ambiguous/unbound schematic designator '+ref);
      seen.add(ref);fp.set(ref,footprint);
    } else {
      need(pins.length===1&&['5V','GND'].includes(power)&&power===title&&!footprint,'unsupported unnumbered electrical component');
    }
    const pa=attrMap(sym,['Pin Number']);
    for(const {id:pid,body:pin} of pins){
      const num=pa(pid,'Pin Number');
      need(word(num)&&/^[A-Za-z0-9_-]+$/.test(num)&&xy(pt(pin.x,pin.y))&&(pin.yAxisDirection??'down')==='down','invalid symbol Pin Number/coordinates');
      const r=((c.rotation/90)%4+4)%4;
      const [dx,dy]=[[pin.x,pin.y],[pin.y,-pin.x],[-pin.x,-pin.y],[-pin.y,pin.x]][r];
      const p=pt(c.x+dx,c.y+dy), hits=lines.filter(l=>on(p,l.p,l.q));
      need(hits.every(l=>endpoint(p,l)),'pin landed on unsupported interior wire segment');
      const nets=sorted(new Set(hits.map(l=>l.n)));
      if(!word(ref)){need(nets.length===1&&nets[0]===power,'power symbol does not match actual wire');continue;}
      const key=ref+'.'+num;need(!result.has(key)&&!terminalKeys.has(pk(p)),'duplicate schematic pin/coordinate');
      terminalKeys.set(pk(p),key);
      result.set(key,{nets,x:p[0],y:p[1]});
    }
  }
  need(equal(seen,expected.schDesignators),'schematic designator inventory differs');
  need(equal(new Set(lines.map(x=>x.n)),expected.nets),'schematic net inventory differs');
  return {result,fp};
}
function tuple(id,type,len){
  const a=JSON.parse(id);need(Array.isArray(a)&&a.length===len&&a[0]===type&&a.slice(1).every(word),'bad '+type+' key');return a;
}
function collectBoard(parsed,expected){
  const doc=parsed.main, att=attrMap(doc,['Designator','Footprint','Device']);
  const fp=new Map(), byId=new Map(), pads=new Map(), seen=new Set(), netNames=new Set();
  for (const {id} of records(doc,'NET'))netNames.add(tuple(id,'NET',2)[1]);
  need(equal(netNames,expected.nets),'PCB net inventory differs');
  for (const {body:r} of records(doc,'POLY'))need(r.layerId===11&&r.netName==='','unsupported copper polygon');
  for (const {body:r} of records(doc,'STRING'))need([3,4].includes(r.layerId)&&!r.netName,'unsupported PCB string layer');
  for(const {id,body:c} of records(doc,'COMPONENT')){
    const ref=att(id,'Designator'), deviceId=att(id,'Device'), dev=parsed.docs.get(deviceId);
    need(dev?.kind==='DEVICE','PCB instance has no live device');
    const spec=one(dev,'META');
    const direct=att(id,'Footprint'), fromDevice=spec.attributes?.Footprint;
    // The fixed TP generator writes Device on the same ATTR ID formerly used
    // by Footprint. Read through the live DEVICE link; never resurrect the old row.
    need(word(fromDevice)&&(direct===fromDevice ||
      (direct===undefined&&/^TP\d+$/.test(ref)&&spec.title==='TP0.5')),'PCB device/footprint link incomplete');
    const lib=fromDevice, footprint=parsed.docs.get(lib);
    need(word(ref)&&!seen.has(ref)&&footprint?.kind==='FOOTPRINT','missing/ambiguous PCB part or footprint');
    need(c.layerId===1&&c.pinSwap===false&&c.footprintPrimitives===true&&[c.x,c.y,c.angle].every(v=>Number.isFinite(v)&&Math.abs(v)<=1e7)&&c.angle%90===0&&!c.isMirror,'unsupported PCB component placement');
    fp.set(ref,lib); byId.set(id,ref); seen.add(ref);
    const nums=new Set();
    for(const {id:pid,body:p} of records(footprint,'PAD')){
      need(word(p.num)&&/^[A-Za-z0-9_-]+$/.test(p.num)&&!nums.has(p.num),'invalid actual footprint pad number');
      need([p.centerX,p.centerY].every(v=>Number.isFinite(v)&&Math.abs(v)<=1e7),'unknown footprint pad coordinates');
      need(c.angle===0&&p.layerId===1,'unsupported pad placement for continuity');
      const {padType,width,height}=p.defaultPad??{};
      const offset=Math.hypot(p.padOffsetX,p.padOffsetY);
      need(Number.isFinite(offset)&&p.hole===null&&Array.isArray(p.specialPad)&&p.specialPad.length===0&&
        [width,height].every(v=>Number.isFinite(v)&&v>0)&&
        (padType==='RECT'||(padType==='ELLIPSE'&&width===height)), 'unsupported pad geometry for contact');
      const inner=Math.max(0,Math.min(width,height)/2-offset);
      const outer=(padType==='RECT'?Math.hypot(width,height)/2:width/2)+offset;
      nums.add(p.num);pads.set(ref+'.'+p.num,{id:pid,net:null,x:c.x+p.centerX,y:c.y+p.centerY,inner,outer});
    }
    need(nums.size>0,'empty actual footprint pads');
  }
  need(equal(seen,expected.pcbDesignators),'PCB designator inventory differs');
  for (const {id,body:b} of records(doc,'PAD_NET')){
    const [,place,pin,pid]=tuple(id,'PAD_NET',4), ep=byId.get(place)+'.'+pin, record=pads.get(ep);
    need(record?.id===pid&&record.net===null,'PAD_NET does not identify a unique live pad: '+ep);
    need(netNames.has(b.padNet),'missing/unrecognized PCB pad net: '+ep);
    record.net=b.padNet;
  }
  return {pads,fp};
}
function checkCopper(doc,pads,nets) {
  const tracks=records(doc,'LINE').map(({id,body:t})=>{
    const {startX:x,startY:y,endX:u,endY:v,width,layerId,netName}=t;
    need(layerId===1 && nets.includes(netName) && [x,y,u,v,width].every(Number.isFinite)
      && width>0 && ((x===u)!==(y===v)),'unsupported fixed copper segment '+id);
    return {id,net:netName,x0:Math.min(x,u),x1:Math.max(x,u),y0:Math.min(y,v),y1:Math.max(y,v),width};
  });
  const touch=(a,b)=>a.x0<=b.x1&&b.x0<=a.x1&&a.y0<=b.y1&&b.y0<=a.y1;
  const gap=(v,lo,hi)=>Math.max(lo-v,v-hi,0);
  const reports=nets.map(net=>{
    const lines=tracks.filter(t=>t.net===net);
    const points=[...pads].filter(([,pad])=>pad.net===net);
    const visited=new Set(lines.slice(0,1));
    for(const a of visited) for(const b of lines) if(touch(a,b)) visited.add(b);
    const disconnected=lines.filter(t=>!visited.has(t)).map(t=>t.id);
    const untouched=points.filter(([,p])=>![...visited].some(t=>
      Math.hypot(gap(p.x,t.x0,t.x1),gap(p.y,t.y0,t.y1)) <= t.width/2+1e-7)).map(([ep])=>ep);
    return {net,pads:points.length,segments:lines.length,untouched,disconnected,
      connected:lines.length>0&&points.length>=2&&untouched.length===0&&disconnected.length===0};
  });
  const overlaps=[];
  let comparedPairs=0;
  for(let i=0;i<tracks.length;i++) for(let j=i+1;j<tracks.length;j++){
    const a=tracks[i],b=tracks[j];
    if(a.net===b.net)continue;
    comparedPairs++;
    const dx=Math.max(a.x0-b.x1,b.x0-a.x1,0);
    const dy=Math.max(a.y0-b.y1,b.y0-a.y1,0);
    const distance=Math.hypot(dx,dy);
    const halfWidths=(a.width+b.width)/2;
    // Projected circular strokes: a nonpositive gap is a touch/overlap witness.
    if(distance<=halfWidths+1e-7) overlaps.push({nets:[a.net,b.net],segments:[a.id,b.id],centerlineDistance:distance,halfWidths});
  }
  const contacts=[], uncertain=[];
  let trackPadPairs=0;
  for(const t of tracks) for(const [endpoint,p] of pads){
    if(t.net===p.net)continue;
    trackPadPairs++;
    const closest=Math.hypot(gap(p.x,t.x0,t.x1),gap(p.y,t.y0,t.y1));
    const witness={endpoint,padNet:p.net,trackNet:t.net,segment:t.id,closest,inner:p.inner,outer:p.outer,width:t.width};
    if(closest <= t.width/2+p.inner-1e-7) contacts.push(witness);
    else if(closest <= t.width/2+p.outer+1e-7) uncertain.push(witness);
  }
  const padEntries=[...pads], padContacts=[], padUncertain=[];
  let padPairs=0;
  for(let i=0;i<padEntries.length;i++) for(let j=i+1;j<padEntries.length;j++){
    const [a,p]=padEntries[i], [b,q]=padEntries[j];
    if(p.net===q.net)continue;
    padPairs++;
    const distance=Math.hypot(p.x-q.x,p.y-q.y);
    const minContact=p.inner+q.inner, maxContact=p.outer+q.outer;
    const witness={endpoints:[a,b],nets:[p.net,q.net],distance,minContact,maxContact};
    if(distance<=minContact-1e-7) padContacts.push(witness);
    else if(distance<=maxContact+1e-7) padUncertain.push(witness);
  }
  return {scope:'fixed top-side orthogonal tracks and circular or rectangular pad envelopes; copper contact only, not manufacturing clearance',
    status:overlaps.length?'REJECT_FIXED_TRACK_OVERLAP':contacts.length?'REJECT_FIXED_TRACK_PAD_CONTACT':
      padContacts.length?'REJECT_FIXED_PAD_PAD_CONTACT':uncertain.length?'UNKNOWN_FIXED_TRACK_PAD_CONTACT':
      padUncertain.length?'UNKNOWN_FIXED_PAD_PAD_CONTACT':reports.every(n=>n.connected)?'MATCH_FIXED_COPPER':'REJECT_FIXED_COPPER',
    nets:reports, trackPairCheck:{comparedPairs,overlaps}, trackPadCheck:{comparedPairs:trackPadPairs,contacts,uncertain},
    padPairCheck:{comparedPairs:padPairs,contacts:padContacts,uncertain:padUncertain}};
}
function walk(root,f=[]) {
  for(const entry of fs.readdirSync(root,{withFileTypes:true})){
    const p=path.join(root,entry.name);
    need(!entry.isSymbolicLink(),'symlink in package');
    if(entry.isDirectory())walk(p,f);else if(entry.isFile())f.push(p);else need(false,'non-file package object');
  }
  return f;
}
function profile(files,dir,indexPath,sch,pcb){
  const ix=JSON.parse(fs.readFileSync(indexPath,'utf8').replace(/^\uFEFF/,''));
  const uniq=k=>{const d=ix.profile?.[k];need(obj(d)&&Object.keys(d).length===1,'unsupported index '+k);const [id]=Object.keys(d);need(d[id]?.uuid===id,'index UUID mismatch');return d[id];};
  need(ix.pcb_count===1&&ix.format==='folder','unsupported PCB count/format');
  const board=uniq('boards'),schem=uniq('schematics'),page=uniq('sheets'),b=uniq('pcbs');
  need(page.uuid===sch.main.id&&page.schematic_uuid===schem.uuid&&b.uuid===pcb.main.id&&b.board===board.uuid&&schem.board===board.uuid,'index does not bind the same schematic and PCB');
  need(one(sch.main,'META').title===page.title&&one(pcb.main,'META').title===b.title,'index document title mismatch');
  need(files.includes(path.join(dir,'sch',schem.name,page.title+'.esch2'))&&files.includes(path.join(dir,'pcb',b.title+'.epcb2')),'index path mismatch');
}
function check(dir,expected){
  const result={rule:'HG-FIXED-SCH-PCB-PARITY/5',scope:'single-page fixed LED/RC symbol pin and board pad net identity; not ERC/DRC',status:'UNKNOWN_FIXED_PARITY',differences:[]};
  try{
    const files=walk(dir), ext=k=>{const f=files.filter(x=>x.toLowerCase().endsWith(k));need(f.length===1,'unsupported package count for '+k);return f[0];};
    const s=ext('.esch2'),p=ext('.epcb2'),i=ext('.eprj3');
    need(!files.some(x=>x.toLowerCase().endsWith('.epan2')),'panels unsupported');
    const sb=fs.readFileSync(s),pb=fs.readFileSync(p);
    result.inputs={schematicSha256:sha(sb),pcbSha256:sha(pb),indexSha256:sha(fs.readFileSync(i))};
    const sch=readContainer(sb,'SCH_PAGE'),pcb=readContainer(pb,'PCB');profile(files,dir,i,sch,pcb);
    const a=collectSch(sch,expected),b=collectBoard(pcb,expected);
    result.records={sch:sch.main.histories,pcb:pcb.main.histories,
      symbolEmpty:[...sch.docs.values()].filter(x=>x.kind==='SYMBOL').reduce((n,x)=>n+x.histories.empty,0)};
    const endpoints=sorted(new Set([...a.result.keys(),...b.pads.keys()]));
    for(const ep of endpoints){
      const s=a.result.get(ep),p=b.pads.get(ep),ref=ep.split('.')[0];
      if(!s||!p||s.nets.length!==1||p.net!==s.nets[0]||a.fp.get(ref)!==b.fp.get(ref))
        result.differences.push({endpoint:ep,schematic:s??null,pcbPad:p??null,
          schematicFootprint:a.fp.get(ref)??null,pcbFootprint:b.fp.get(ref)??null});
    }
    result.endpoints=endpoints.length;
    if (result.differences.length) result.status='REJECT_FIXED_PARITY';
    else {
      result.copper=checkCopper(pcb.main,b.pads,expected.nets);
      result.status=result.copper.status==='MATCH_FIXED_COPPER'?'MATCH_FIXED_PARITY':result.copper.status;
    }
  }catch(error){result.reason=error.message;}
  return result;
}
module.exports={check,readContainer,records};