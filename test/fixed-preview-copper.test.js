'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {check}=require('../src/fixed-preview-parity.js');
const {TEMPLATES,partsFor,buildBom}=require('../src/generate.js');
const {checkFixedMaterial}=require('../src/fixed-preview-material.js');
const hash=b=>createHash('sha256').update(b).digest('hex');
const source=path.join(__dirname,'..','src','generate.js');
const led='5v-led-indicator',rc='rc-low-pass-filter';
const typeMap={[led]:'led-indicator',[rc]:'rc-low-pass-filter'};
const pcb=root=>path.join(root,'pcb','PCB1.epcb2');
function changeOne(lines,predicate,change){
  let count=0;
  const out=[];
  for(const line of lines){
    if(predicate(line)){count++;const next=change(line);if(next!==null)out.push(next);}
    else out.push(line);
  }
  assert.equal(count,1,'expected exactly one fixture target');
  return out;
}
const line=(row,net,token)=>row.startsWith('{"type":"LINE"')&&row.includes('"netName":"'+net+'"')&&row.includes(token);
function changePads(lines,side){
  let count=0;
  const original='"width":31.751,"height":34.016';
  const result=lines.map(row=>{
    if(!row.startsWith('{"type":"PAD"')||!row.includes(original))return row;
    count++;
    return row.replace(original,'"width":'+side+',"height":'+side);
  });
  assert.equal(count,2,'exactly two resistor pads');
  return result;
}

test('真实固定工程：断支线、异网线线、线焊盘、焊盘互碰、不确定状态及物料不一致',t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'hg-copper-matrix-'));
  // Cleanup is bounded to this test's freshly created directory.
  t.after(()=>{
    const base=fs.realpathSync(os.tmpdir()), target=fs.realpathSync(temp);
    const relative=path.relative(base,target);
    assert.match(relative,/^hg-copper-matrix-[A-Za-z0-9]+$/);
    assert.equal(path.dirname(target),base);
    fs.rmSync(target,{recursive:true,force:true});
  });
  const originals={};
  for(const id of [led,rc]){
    const ran=spawnSync(process.execPath,[source,'--template',id,'--out',path.join(temp,'source')],{encoding:'utf8',timeout:30000});
    assert.equal(ran.status,0,ran.error?.message||ran.stderr);
    const directory=path.join(temp,'source',typeMap[id]), bytes=fs.readFileSync(pcb(directory));
    const result=check(directory,TEMPLATES[id].expected);
    assert.equal(result.status,'MATCH_FIXED_PARITY',JSON.stringify(result));
    assert.equal(result.copper.status,'MATCH_FIXED_COPPER');
    originals[id]={directory,bytes,digest:hash(bytes)};
  }
  const variant=(tag,id,edit,want,detail)=>{
    const folder=path.join(temp,tag,typeMap[id]);
    fs.cpSync(originals[id].directory,folder,{recursive:true});
    const bytes=Buffer.from(edit(originals[id].bytes.toString('utf8').split('\n')).join('\n'));
    assert.notEqual(hash(bytes),originals[id].digest);
    fs.writeFileSync(pcb(folder),bytes);
    const actual=check(folder,TEMPLATES[id].expected);
    assert.equal(actual.status,want,JSON.stringify(actual));
    assert.deepEqual(actual.differences,[]);
    detail(actual.copper);
  };
  variant('lost-branch',rc,rows=>changeOne(rows,r=>line(r,'FILTER_OUT','"startX":1170,"startY":800,"endX":1170,"endY":1100'),()=>null),
    'REJECT_FIXED_COPPER',r=>assert.deepEqual(r.nets.find(n=>n.net==='FILTER_OUT').untouched,['C1.1']));
  variant('crossed-tracks',rc,rows=>changeOne(rows,r=>line(r,'FILTER_IN','"endX":870.3'),r=>r.replace('"endX":870.3','"endX":970')),
    'REJECT_FIXED_TRACK_OVERLAP',r=>assert.deepEqual(r.trackPairCheck.overlaps.map(p=>p.nets),[['FILTER_IN','FILTER_OUT']]));
  const extend=(rows,x)=>changeOne(rows,r=>line(r,'5V','"endX":870.3'),r=>r.replace('"endX":870.3','"endX":'+x));
  variant('foreign-pad',led,rows=>extend(rows,913),'REJECT_FIXED_TRACK_PAD_CONTACT',
    r=>assert.deepEqual(r.trackPadCheck.contacts.map(p=>p.endpoint),['R1.2']));
  variant('uncertain-foreign-pad',led,rows=>extend(rows,904),'UNKNOWN_FIXED_TRACK_PAD_CONTACT',
    r=>assert.deepEqual(r.trackPadCheck.uncertain.map(p=>p.endpoint),['R1.2']));
  for(const [size,status,key] of [[64,'REJECT_FIXED_PAD_PAD_CONTACT','contacts'],[52,'UNKNOWN_FIXED_PAD_PAD_CONTACT','uncertain']]){
    variant('pad-pair-'+size,led,rows=>changePads(rows,size),status,
      r=>assert.deepEqual(r.padPairCheck[key].map(p=>p.endpoints.slice().sort()),[['R1.1','R1.2']]));
  }
  for(const {directory,digest} of Object.values(originals)) assert.equal(hash(fs.readFileSync(pcb(directory))),digest);

  const checkMaterial=directory=>checkFixedMaterial(directory,partsFor(rc),buildBom(rc));
  const sourceDir=originals[rc].directory;
  assert.equal(checkMaterial(sourceDir).status,'MATCH_FIXED_MATERIAL');
  const bomName=path.join(sourceDir,'BOM.csv'), schematicRelative=path.join('sch','Schematic1','P1.esch2');
  const originalBom=fs.readFileSync(bomName), originalSchematic=fs.readFileSync(path.join(sourceDir,schematicRelative));
  for(const [tag,file,from,to,expected] of [
    ['material-bom','BOM.csv','C1,1,100nF,','C1,1,220nF,',[{file:'BOM.csv',field:'canonical-template-content'}]],
    ['material-sch',schematicRelative,'"key":"Value","value":"100nF"','"key":"Value","value":"220nF"',
      [{refdes:'C1',field:'Value',expected:'100nF',observed:['220nF']}]]
  ]){
    const dir=path.join(temp,tag,typeMap[rc]);
    fs.cpSync(sourceDir,dir,{recursive:true});
    const target=path.join(dir,file), before=fs.readFileSync(target,'utf8');
    assert.equal(before.split(from).length,2);
    fs.writeFileSync(target,before.replace(from,to),'utf8');
    assert.equal(check(dir,TEMPLATES[rc].expected).status,'MATCH_FIXED_PARITY');
    const material=checkMaterial(dir);
    assert.equal(material.status,'REJECT_FIXED_MATERIAL');
    assert.deepEqual(material.differences,expected);
  }
  assert.deepEqual(fs.readFileSync(bomName),originalBom);
  assert.deepEqual(fs.readFileSync(path.join(sourceDir,schematicRelative)),originalSchematic);
});
