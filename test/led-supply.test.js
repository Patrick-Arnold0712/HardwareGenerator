'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {test} = require('node:test');
const wizard = require('../src/wizard.js');

test('明确的非5V LED供电不得通过网页重选、强制生成或CLI写出固定板', () => {
  const input = '做一块 LED 指示灯板，用 ３．３Ｖ 供电';
  const out = path.join(require('node:os').tmpdir(), 'supply-reject-' + require('node:crypto').randomUUID());
  const session = wizard.createSession();
  const first = wizard.submitIdea(session, input);
  assert.match(first.degradation?.reason ?? '', /供电.*5V|5V.*供电/);
  const proposed = wizard.answerQuestions(session, {purpose:'indicator',supply:'5v'});
  assert.equal(proposed.options.some(x => x.canGenerate), false);
  assert.throws(() => wizard.chooseOption(session, '5v-led-indicator'), /供电/);
  assert.throws(() => wizard.generateFromSession(session, out), /供电/);
  for (const argv of [
    ['--template','5v-led-indicator','--input',input],
    ['--template','5v-led-indicator','--input','供电为 3300mV，用于状态显示'],
    ['--template','rc-low-pass-filter','--input','12V LED 指示灯板']
  ]) {
    const ran=spawnSync(process.execPath,[path.resolve(__dirname,'../src/generate.js'),...argv,'--out',out],{encoding:'utf8'});
    assert.equal(ran.status,2,ran.stderr);
    assert.match(ran.stderr,/供电/);
    assert.equal(fs.existsSync(out),false);
  }
});

test('未注明LED供电时不将LED正向压降误读成供电；5V和等值单位仍可选', () => {
  for (const input of ['5 V 供电 LED 指示灯，LED 正向压降 3.3V','5000mV供电的LED指示灯','LED指示灯，正向压降3.3V']) {
    const session = wizard.createSession();
    wizard.submitIdea(session,input);
    assert.equal(wizard.answerQuestions(session,{purpose:'indicator',supply:'5v'}).options.some(x=>x.id==='5v-led-indicator' && x.canGenerate),true,input);
  }
});

test('固定5V预览不能静默承诺供电范围、供电公差或不同的供电选项', () => {
  const cases = [
    ['LED 指示灯板，供电 3.3–5 V', 'range'],
    ['LED 指示灯板，5 V 到 12 V 供电', 'range'],
    ['LED indicator, supply voltage 4.75 to 5.25 V', 'range'],
    ['LED 指示灯板，供电 5 V ± 5%', 'tolerance'],
    ['LED 指示灯板，供电 5000mV±250mV', 'tolerance'],
    ['LED 指示灯板，供电可选 3.3 或 5 V', 'alternatives']
  ];
  for(const [text,kind] of cases){
    const s=wizard.createSession();
    const first=wizard.submitIdea(s,text);
    const blocked=first.requirementAdmission.constraints[0];
    assert.equal(blocked?.constraint_id,'led-supply-envelope',text);
    assert.equal(blocked.evidence.requested.kind,kind);
    assert.equal(blocked.evidence.previewNominalMillivolts,5000);
    assert.match(first.degradation.reason,/固定.*5V|5V.*预览/);
    assert.equal(wizard.answerQuestions(s,{purpose:'indicator',supply:'5v'}).options.some(x=>x.canGenerate),false);
  }
  for(const text of ['LED 指示灯板，供电 5 V','LED 指示灯板，LED 正向压降 3.1～3.3 V，5 V 供电']){
    const s=wizard.createSession();
    assert.equal(wizard.submitIdea(s,text).degradation,null,text);
  }
  const out=path.join(require('node:os').tmpdir(),'supply-envelope-'+require('node:crypto').randomUUID());
  const run=spawnSync(process.execPath,[path.resolve(__dirname,'../src/generate.js'),
    '--template','5v-led-indicator','--input',cases[0][0],'--out',out],{encoding:'utf8'});
  assert.equal(run.status,2,run.stderr);
  assert.equal(fs.existsSync(out),false);
});
