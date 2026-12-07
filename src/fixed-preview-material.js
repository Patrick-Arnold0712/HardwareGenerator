'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {readContainer,records}=require('./fixed-preview-parity.js');
const {attrPairs}=require('./enrich.js');
const sha=b=>createHash('sha256').update(b).digest('hex');

function checkFixedMaterial(dir,parts,canonicalBom){
  const result={rule:'HG-FIXED-MATERIAL/1',status:'UNKNOWN_FIXED_MATERIAL',scope:'fixed template live schematic attributes and generated BOM; no stock or electrical approval',differences:[]};
  try{
    const schematic=fs.readFileSync(path.join(dir,'sch','Schematic1','P1.esch2'));
    const bom=fs.readFileSync(path.join(dir,'BOM.csv'));
    result.inputs={schematicSHA256:sha(schematic),bomSHA256:sha(bom)};
    const doc=readContainer(schematic,'SCH_PAGE').main;
    const fields=new Map();
    for(const {body:a} of records(doc,'ATTR')){
      if(!a.parentId)continue;
      const attrs=fields.get(a.parentId)??new Map();
      const values=attrs.get(a.key)??[];
      values.push(a.value);attrs.set(a.key,values);fields.set(a.parentId,attrs);
    }
    const expected=new Map(parts.map(p=>[p.refdes,p]));
    for(const {id} of records(doc,'COMPONENT')){
      const attrs=fields.get(id);
      const names=attrs?.get('Designator')??[];
      // The preceding topology check already classifies unnumbered drawing and power symbols.
      if(names.length===0)continue;
      if(names.length!==1||!expected.has(names[0])){result.differences.push({instance:id,field:'Designator',observed:names});continue;}
      const refdes=names[0], required=expected.get(refdes);
      expected.delete(refdes);
      for(const [field,value] of attrPairs(required)){
        const observed=attrs.get(field)??[];
        if(observed.length!==1||observed[0]!==value)result.differences.push({refdes,field,expected:value,observed});
      }
    }
    for(const refdes of expected.keys())result.differences.push({refdes,field:'Designator',observed:[]});
    if(!bom.equals(Buffer.from(canonicalBom.endsWith('\n')?canonicalBom:canonicalBom+'\n')))
      result.differences.push({file:'BOM.csv',field:'canonical-template-content'});
    result.components=parts.length;
    result.status=result.differences.length?'REJECT_FIXED_MATERIAL':'MATCH_FIXED_MATERIAL';
  } catch(e){result.reason=e.message;}
  return result;
}
module.exports={checkFixedMaterial};
