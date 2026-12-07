'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const wizard=require('../src/wizard.js');

test('指定外部负载或信号源阻抗不能静默套用固定RC预览',()=>{
  const supplied='RC低通滤波板，输出外接10 kΩ负载，保留测试点。';
  const output=path.join(os.tmpdir(),'rc-explicit-load-'+randomUUID());
  const run=spawnSync(process.execPath,[path.resolve(__dirname,'../src/generate.js'),
    '--template','rc-low-pass-filter','--input',supplied,'--out',output],{encoding:'utf8'});
  assert.equal(run.status,2,JSON.stringify({output,stderr:run.stderr,stdout:run.stdout}));
  assert.match(run.stderr,/负载|阻抗/);
  assert.equal(fs.existsSync(output),false);
  for(const text of [supplied,'RC低通滤波板，输出接10 kΩ负载，保留测试点。','RC滤波器，输出端需要连接 10kΩ 的阻性负荷','RC 低通滤波板，信号源内阻为５０ Ω','RC low-pass filter with load impedance of 10 kohms']){
    const state=wizard.createSession();
    const r=wizard.submitIdea(state,text);
    assert.equal(r.requirementAdmission.engineeringStatus,'UNKNOWN');
    assert.equal(r.requirementAdmission.constraints[0].constraint_id,'rc-external-impedance');
    assert.equal(wizard.answerQuestions(state,{purpose:'filter'}).options.some(x=>x.canGenerate),false);
  }
  for(const text of ['RC低通板，保留输入输出测试点','RC低通板，输出端不外接10kΩ负载，保留测试点','RC低通板，10 kΩ是板上的串联电阻，不是负载阻抗']){
    assert.equal(wizard.submitIdea(wizard.createSession(),text).degradation,null);
  }
});
