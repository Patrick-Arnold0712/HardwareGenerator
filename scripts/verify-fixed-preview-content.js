'use strict';
const {verifyPreview}=require('./verify-preview-package.js');
const {check}=require('../src/fixed-preview-parity.js');
const {TEMPLATES,partsFor,buildBom}=require('../src/generate.js');
const {checkFixedMaterial}=require('../src/fixed-preview-material.js');

function verifyFixedPreview(directory,template,requestSHA,manifestSHA) {
  const delivery=verifyPreview(directory,template,requestSHA,manifestSHA);
  if (delivery.status!=='MATCHED_PREVIEW_PACKAGE_ONLY')
    return {status:'NOT_CHECKED_WRONG_DELIVERY', delivery, engineeringStatus:'UNKNOWN'};
  const parity=check(directory,TEMPLATES[template].expected);
  const material=parity.status==='MATCH_FIXED_PARITY'
    ? checkFixedMaterial(directory,partsFor(template),buildBom(template)) : {status:'NOT_RUN'};
  const status=parity.status!=='MATCH_FIXED_PARITY'?parity.status:
    material.status==='MATCH_FIXED_MATERIAL'?'MATCHED_FIXED_PREVIEW_CONTENT_ONLY':material.status;
  return {
    status,delivery,parity,material,engineeringStatus:'UNKNOWN',nativeClient:'NOT_RUN',electrical:'NOT_RUN'
  };
}
if (require.main===module) {
  try {
    if(process.argv.length!==6)throw Error('usage: node scripts/verify-fixed-preview-content.js <extracted-dir> <template> <request-sha256> <manifest-sha256>');
    const result=verifyFixedPreview(...process.argv.slice(2));
    console.log(JSON.stringify(result,null,2));
    process.exitCode=result.status==='MATCHED_FIXED_PREVIEW_CONTENT_ONLY'?0:result.status.startsWith('UNKNOWN_')?4:2;
  } catch(e) {
    console.error(e.message);
    process.exitCode=2;
  }
}
module.exports={verifyFixedPreview};
