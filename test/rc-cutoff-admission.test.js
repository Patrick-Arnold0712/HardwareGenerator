'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const wizard=require('../src/wizard.js');
test('截止目标无法由固定RC模板保证，不能生成或重选其他模板代替',()=>{
  for(const text of ['RC 低通滤波板，截止频率 １００ Ｈｚ','做一个 1 kHz 低通滤波器','RC滤波器，fc = 1.59 kHz','RC滤波器，截止频率要低于 1 kHz','RC low-pass filter with a 1 kHz cutoff']){
    const s=wizard.createSession();
    assert.match(wizard.submitIdea(s,text).degradation?.reason || '', /截止频率/);
    const response=wizard.answerQuestions(s,{purpose:'filter'});
    assert.equal(response.options.some(x=>x.canGenerate),false);
    assert.ok(response.unmet.some(x=>x.id==='rc-cutoff-target'));
    assert.throws(()=>wizard.chooseOption(s,'rc-low-pass-filter'),/截止频率/);
    assert.throws(()=>wizard.generateFromSession(s,'not-used'),/截止频率/);
  }
  const folder=path.join(require('node:os').tmpdir(), 'rc-cutoff-'+require('node:crypto').randomUUID());
  const run=spawnSync(process.execPath,[path.resolve(__dirname,'../src/generate.js'),'--template','rc-low-pass-filter','--input','RC 低通滤波板，截止频率 100 Hz','--out',folder],{encoding:'utf8'});
  assert.equal(run.status,2,run.stderr);
  assert.match(run.stderr,/截止频率/);
  assert.equal(fs.existsSync(folder),false);
});
test('默认固定RC图仍可选，输入信号频率不被误认为截止目标',()=>{
  for(const text of ['RC 低通滤波板，输入输出测试点','RC低通滤波板，输入信号频率 100 Hz，供参考']){
    const s=wizard.createSession();
    assert.equal(wizard.submitIdea(s,text).degradation,null);
    const response=wizard.answerQuestions(s,{purpose:'filter'});
    assert.ok(response.options.some(x=>x.id==='rc-low-pass-filter' && x.canGenerate));
  }
});


test('需求准入证据绑定原始文本，未触发阻断不冒充电气通过',()=>{
  const crypto=require('node:crypto');
  const raw='  RC 低通滤波，截止频率 １００ Ｈｚ  ';
  const first=wizard.submitIdea(wizard.createSession(),raw).requirementAdmission;
  const expected=crypto.createHash('sha256').update(raw,'utf8').digest('hex');
  assert.equal(first.inputSHA256,expected);
  assert.equal(first.decision,'REJECT');
  assert.equal(first.engineeringStatus,'UNKNOWN');
  assert.equal(first.constraints[0].constraint_id,'rc-cutoff-target');
  assert.equal(first.constraints[0].unit,'Hz');
  assert.equal(first.constraints[0].severity,'BLOCKER');
  assert.equal(first.constraints[0].evidence.inputSHA256,expected);
  const ordinary=wizard.submitIdea(wizard.createSession(),'RC低通滤波板，有输入输出测试点').requirementAdmission;
  assert.equal(ordinary.decision,'NO_BLOCKING_RULE_MATCHED');
  assert.equal(ordinary.engineeringStatus,'UNKNOWN');
  assert.deepEqual(ordinary.constraints,[]);
});


test('明确要求板载 USB-C 接口不能误交付只有测试点的固定板',()=>{
  const text='做一块5V LED指示灯板，板载 USB-C 供电接口';
  const session=wizard.createSession();
  const first=wizard.submitIdea(session,text);
  assert.match(first.degradation?.reason || '', /板载.*接口/);
  assert.equal(first.requirementAdmission.constraints[0].constraint_id,'onboard-usbc-interface');
  assert.equal(wizard.answerQuestions(session,{purpose:'indicator',supply:'5v'}).options.some(x=>x.canGenerate),false);
  assert.throws(()=>wizard.chooseOption(session,'5v-led-indicator'),/板载.*接口/);
  for(const sample of ['5V LED 指示灯板，需要 USB-C 接口','RC低通滤波板，板上加 Type-C 插座']){
    const s=wizard.createSession();
    assert.match(wizard.submitIdea(s,sample).degradation?.reason || '', /板载.*接口/);
  }
  const ordinary=wizard.submitIdea(wizard.createSession(),'5V LED 指示灯板，用 USB-C 充电器外接到测试点供电');
  assert.equal(ordinary.degradation,null);
});


test('明确不装 USB-C 的普通测试点板可选，但另有肯定的板载要求时仍阻断',()=>{
  for (const text of [
    '5V LED 指示灯板，不需要 USB-C 接口，用测试点',
    '5V LED 指示灯板，不要板载 USB-C，保留测试点',
    'RC 低通滤波板，不用在板上加 Type-C 插座',
    '5V LED 指示灯板，无板载 USB-C 接口'
  ]) {
    const session=wizard.createSession();
    assert.equal(wizard.submitIdea(session,text).degradation,null,text);
  }
  const mixed='5V LED 指示灯板，不需要 USB-C 数据接口，但需要 USB-C 供电接口';
  assert.match(wizard.submitIdea(wizard.createSession(),mixed).degradation?.reason || '', /板载.*接口/);
});

test('固定RC只有一阶，不得替代明确要求的二阶或更高阶滤波', () => {
  const requested = [
    '做一个二阶 RC 低通滤波器',
    'RC 低通滤波板，要求 ２ 阶',
    'RC filter: 3rd-order low-pass',
    'RC low-pass: second order',
    'RC 低通滤波板，不要二阶，但必须是三阶'
  ];
  for (const text of requested) {
    const s = wizard.createSession();
    const first = wizard.submitIdea(s, text);
    assert.equal(first.requirementAdmission.constraints[0]?.constraint_id,'rc-filter-order',text);
    assert.match(first.degradation.reason, /一阶/);
    const answers = wizard.answerQuestions(s,{purpose:'filter'});
    assert.equal(answers.options.some(x=>x.canGenerate),false);
    assert.throws(()=>wizard.chooseOption(s,'rc-low-pass-filter'), /一阶/);
  }
  const input=requested[0];
  const dir=path.join(require('node:os').tmpdir(),'rc-multi-order-'+require('node:crypto').randomUUID());
  const exec=spawnSync(process.execPath,[path.resolve(__dirname,'../src/generate.js'),
    '--template','rc-low-pass-filter','--input',input,'--out',dir],{encoding:'utf8'});
  assert.equal(exec.status,2,exec.stderr);
  assert.match(exec.stderr,/一阶/);
  assert.equal(fs.existsSync(dir),false);
  for(const text of ['一阶 RC 低通滤波板','RC low-pass filter, 1st order',
    'RC 低通滤波板，不需要二阶，只要一阶']) {
    const s=wizard.createSession();
    assert.equal(wizard.submitIdea(s,text).degradation,null,text);
    assert.ok(wizard.answerQuestions(s,{purpose:'filter'}).options.some(x=>x.canGenerate));
  }
});
