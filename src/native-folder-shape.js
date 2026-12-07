'use strict';
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const sha=v=>createHash('sha256').update(v).digest('hex');
const check=(ok,message)=>{if(!ok)throw new Error(message);};
const displayIds=new Set(['DRC','PROHIBITEDREGION','BOARDSHAPE','PARTITION'].map(x=>JSON.stringify(['PRIMITIVE',x,0])));
const record=(line)=>{
  const sep=line.indexOf('||');
  check(sep>0 && line.endsWith('|'),'unsupported record framing');
  const raw=line.slice(sep+2,-1);
  return {head:JSON.parse(line.slice(0,sep)), body:raw?JSON.parse(raw):null,headText:line.slice(0,sep)};
};
function split(bytes){
  const docs=new Map();
  let current=null;
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  for(const line of text.match(/[^\r\n]*(?:\r\n|\n|$)/g).filter(Boolean)){
    const bare=line.replace(/\r?\n$/,'');
    if(bare.trim()){
      const {head,body}=record(bare);
      if(head.type==='DOCHEAD'){
        check(body && /^[0-9a-f]{16}$/i.test(body.uuid)&&!docs.has(body.uuid),'unexpected or duplicate document id');
        current={kind:body.docType, lines:[]};
        docs.set(body.uuid,current);
      }
    }
    check(current,'unsupported records before first document');
    current.lines.push(line);
  }
  return docs;
}
function patch(doc,touched,kind){
  return doc.lines.map(raw=>{
    const line=raw.replace(/\r?\n$/,'');
    if(!line.trim())return raw;
    const {head,body,headText}=record(line);
    if(!body)return raw;
    let key, value;
    if(kind==='SCH_PAGE'&&head.type==='TEXT'){key='strikeout';value=null;}
    if(kind==='PCB'&&head.type==='PREFERENCE'&&head.id==='PREFERENCE'){key='preferenceConfig';value='user';}
    if(kind==='PCB'&&head.type==='PRIMITIVE'&&displayIds.has(head.id)){key='display';value=true;}
    if(!key||Object.hasOwn(body,key))return raw;
    touched.push({document:kind, record:head.id, field:key});
    return headText+'||'+JSON.stringify({...body,[key]:value})+'|'+raw.slice(line.length);
  }).join('');
}
function normalizeFolder(dir){
  const s=path.join(dir,'sch','Schematic1','P1.esch2'),p=path.join(dir,'pcb','PCB1.epcb2');
  const sb=fs.readFileSync(s),pb=fs.readFileSync(p);
  const sch=split(sb),pcb=split(pb);
  check([...sch.values()].filter(d=>d.kind==='SCH_PAGE').length===1&&
    [...pcb.values()].filter(d=>d.kind==='PCB').length===1,'requires one schematic and one PCB');
  const moved=[],removeSch=new Set(),removePcb=new Set(),filled=[];
  for(const [id,a] of sch){
    const b=pcb.get(id);
    if(!b)continue;
    check(a.kind===b.kind&&['SYMBOL','FOOTPRINT'].includes(a.kind)&&a.lines.join('')===b.lines.join(''),
      'different or unsupported cross-file duplicate '+id);
    const keep=a.kind==='SYMBOL'?'schematic':'pcb';
    (keep==='schematic'?removePcb:removeSch).add(id);
    moved.push({id,kind:a.kind,retainedIn:keep,sha256:sha(a.lines.join(''))});
  }
  const render=(docs,removed,kind)=>Buffer.from([...docs].filter(([id])=>!removed.has(id)).map(([,d])=>
    d.kind===kind?patch(d,filled,kind):d.lines.join('')).join(''),'utf8');
  const sn=render(sch,removeSch,'SCH_PAGE'),pn=render(pcb,removePcb,'PCB');
  fs.writeFileSync(s,sn);fs.writeFileSync(p,pn);
  return {scope:'FOLDER_LAYOUT_ONLY_NOT_CLIENT_READBACK',duplicates:moved,fields:filled,
    schematicSha256:sha(sn),pcbSha256:sha(pn)};
}
module.exports={normalizeFolder,split};
