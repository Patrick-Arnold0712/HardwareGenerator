'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const wizard = require('../src/wizard.js');

const VALIDATOR = path.join(__dirname, '..', 'vendor', 'easyeda-eprj3-skill', 'scripts', 'validate.js');

function makeTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jlc-wizard-test-'));
}

function cleanupTemp(root) {
  const resolved = path.resolve(root);
  const temp = path.resolve(os.tmpdir());
  const relative = path.relative(temp, resolved);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

function runFlow(idea, answers, optionId, root) {
  const session = wizard.createSession();
  const step1 = wizard.submitIdea(session, idea);
  const step2 = wizard.answerQuestions(session, answers);
  const step3 = wizard.chooseOption(session, optionId);
  return { session, step1, step2, step3, root };
}

test('向导：每一步最多 3 个问题，且每题都有「按推荐方案」', () => {
  assert.ok(wizard.QUESTIONS.length <= 3, '每轮问题数不超过 3');
  for (const q of wizard.QUESTIONS) {
    const labels = q.options.map((o) => o.label);
    assert.ok(
      labels.some((label) => label.includes('按推荐方案')),
      `问题 ${q.id} 缺少「按推荐方案」选项`
    );
  }
});

test('向导：未命中模板时明确降级，不静默套用', () => {
  const session = wizard.createSession();
  const result = wizard.submitIdea(session, '我想做一个带 WiFi 的智能花盆');
  assert.deepEqual(result.detected, []);
  assert.ok(result.degradation, '必须返回降级说明');
  assert.match(result.degradation.reason, /没有命中/);
});

test('向导：无法满足的要求会被显式记录，而不是静默忽略', () => {
  const session = wizard.createSession();
  wizard.submitIdea(session, '5V LED 指示灯板');
  const result = wizard.answerQuestions(session, {
    purpose: 'indicator',
    supply: 'other',
    testpoints: 'no'
  });
  const ids = result.unmet.map((item) => item.id).sort();
  assert.deepEqual(ids, ['supply', 'testpoints']);
  assert.ok(result.notice, '必须给出提示');
});

test('向导：选自定义电路会被拒绝并说明边界', () => {
  const session = wizard.createSession();
  wizard.submitIdea(session, '5V LED 指示灯板');
  wizard.answerQuestions(session, { purpose: 'indicator', supply: '5v', testpoints: 'yes' });
  const result = wizard.chooseOption(session, 'unsupported');
  assert.equal(result.blocked, true);
  assert.equal(result.session.step, 3, '被拒绝时不应推进步骤');
  assert.ok(result.alternatives.length > 0, '必须给出可生成替代方案');
  assert.ok(result.detail.some((line) => /不会生成占位文件/.test(line)));
});

test('向导：LED 模板端到端生成真实工程并通过上游校验', () => {
  const root = makeTempRoot();
  try {
    const session = wizard.createSession();
    wizard.submitIdea(session, '我想做一个 5V LED 指示灯板，带测试点，用来确认电源是否正常。');
    wizard.answerQuestions(session, { purpose: 'auto', supply: '5v', testpoints: 'yes' });
    wizard.chooseOption(session, '5v-led-indicator');
    const { result } = wizard.generateFromSession(session, root);

    assert.equal(result.templateId, '5v-led-indicator');
    assert.deepEqual(result.verification.nets, ['5V', 'LED_A', 'GND']);
    assert.ok(fs.existsSync(result.zipPath), 'ZIP 存在');
    assert.ok(fs.statSync(result.zipPath).size > 0, 'ZIP 非空');

    const projectDir = result.packageDir;
    assert.ok(fs.existsSync(path.join(projectDir, 'led-indicator.eprj3')), '工程索引存在');

    // 用户原话必须进入生成物，保证可追溯。
    const manifest = JSON.parse(fs.readFileSync(path.join(projectDir, 'manifest.json'), 'utf8'));
    assert.match(manifest.input, /我想做一个 5V LED 指示灯板/);

    const validation = require('node:child_process').spawnSync(
      process.execPath, [VALIDATOR, '--dir', projectDir], { encoding: 'utf8' }
    );
    assert.equal(validation.status, 0, `${validation.stdout}\n${validation.stderr}`);
    assert.match(validation.stdout, /0 errors/);
  } finally {
    cleanupTemp(root);
  }
});

test('向导：RC 模板端到端生成真实工程并通过上游校验', () => {
  const root = makeTempRoot();
  try {
    const session = wizard.createSession();
    wizard.submitIdea(session, '我想做一个 RC 低通滤波器板，需要输入和输出测试点。');
    wizard.answerQuestions(session, { purpose: 'auto', supply: '5v', testpoints: 'yes' });
    wizard.chooseOption(session, 'rc-low-pass-filter');
    const { result } = wizard.generateFromSession(session, root);

    assert.equal(result.templateId, 'rc-low-pass-filter');
    assert.deepEqual(result.verification.nets, ['FILTER_IN', 'FILTER_OUT', 'GND']);

    const validation = require('node:child_process').spawnSync(
      process.execPath, [VALIDATOR, '--dir', result.packageDir], { encoding: 'utf8' }
    );
    assert.equal(validation.status, 0, `${validation.stdout}\n${validation.stderr}`);
  } finally {
    cleanupTemp(root);
  }
});

test('向导：未选方案时不允许直接生成', () => {
  const root = makeTempRoot();
  try {
    const session = wizard.createSession();
    wizard.submitIdea(session, '5V LED 指示灯板');
    assert.throws(
      () => wizard.generateFromSession(session, root),
      /请先选择方案/
    );
  } finally {
    cleanupTemp(root);
  }
});

test('向导：HTTP 层跑通完整五步并返回真实产物', async () => {
  const root = makeTempRoot();
  const server = wizard.createServer(root);
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const post = async (p, body) => {
      const res = await fetch(base + p, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
      return { status: res.status, data: await res.json() };
    };

    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.deepEqual(health.templates.sort(), ['5v-led-indicator', 'rc-low-pass-filter']);

    const created = await post('/api/session', {});
    const sessionId = created.data.session.id;
    assert.ok(sessionId);

    const idea = await post('/api/idea', { sessionId, idea: '我想做一个 5V LED 指示灯板' });
    assert.equal(idea.status, 200);
    assert.deepEqual(idea.data.detected, ['5v-led-indicator']);

    const answers = await post('/api/answers', {
      sessionId,
      answers: { purpose: 'auto', supply: '5v', testpoints: 'yes' }
    });
    assert.equal(answers.status, 200);

    const chosen = await post('/api/choose', { sessionId, optionId: '5v-led-indicator' });
    assert.equal(chosen.status, 200);
    assert.equal(chosen.data.preview.templateId, '5v-led-indicator');

    const generated = await post('/api/generate', { sessionId });
    assert.equal(generated.status, 200);
    assert.ok(generated.data.result.artifacts.length > 0);
    const checks = generated.data.result.checks;
    const parity = checks.find(c => c.id === 'preview.parity');
    assert.equal(parity?.status, 'pass');
    assert.match(parity.detail, /6 个/);
    assert.deepEqual(parity.evidence, ['manifest.json#fixedPreviewParity']);
    const material=checks.find(c=>c.id==='preview.material');
    assert.equal(material?.status,'pass');
    assert.match(material.detail,/4 个/);
    assert.deepEqual(material.evidence,['manifest.json#fixedMaterial']);
    assert.equal(checks.find(c=>c.id==='supply_chain.lcsc').status,'not_run');
    assert.equal(checks.find(c => c.id === 'client.parse').status, 'not_run');
    assert.equal(checks.find(c => c.id === 'electrical.drc').status, 'not_run');

    const zip = await fetch(`${base}/api/download/${sessionId}/zip?revision=1`);
    assert.equal(zip.status, 200);
    const zipBytes = Buffer.from(await zip.arrayBuffer());
    assert.ok(zipBytes.length > 0);
    assert.equal(zipBytes.slice(0, 2).toString(), 'PK', 'ZIP 魔数正确');

    const index = await fetch(`${base}/api/download/${sessionId}/eprj3?revision=1`);
    assert.equal(index.status, 200);

    const manifestRes = await fetch(`${base}/api/artifact/${sessionId}/manifest.json?revision=1`);
    assert.equal(manifestRes.status, 200);
    const manifest = JSON.parse(await manifestRes.text());
    assert.equal(manifest.template, '5v-led-indicator');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupTemp(root);
  }
});

test('向导：HTTP 层拒绝路径穿越与未知会话', async () => {
  const root = makeTempRoot();
  const server = wizard.createServer(root);
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const unknown = await fetch(`${base}/api/download/not-a-session/zip`);
    assert.equal(unknown.status, 400);
    assert.match((await unknown.json()).error, /会话不存在/);

    const created = await fetch(`${base}/api/session`, { method: 'POST' });
    const { session } = await created.json();

    // 未生成前访问产物
    const early = await fetch(`${base}/api/artifact/${session.id}/manifest.json?revision=1`);
    assert.equal(early.status, 400);
    assert.match((await early.json()).error, /还没有生成工程包/);

    // 注入一个指向临时目录的产物根，专门验证路径守卫本身
    const fakeDir = path.join(root, 'fake-package');
    fs.mkdirSync(fakeDir, { recursive: true });
    fs.writeFileSync(path.join(fakeDir, 'manifest.json'), '{"ok":true}');
    fs.writeFileSync(path.join(root, 'secret.txt'), 'should-not-be-reachable');
    wizard.getSession(session.id).result = {
      packageDir: fakeDir, projectName: 'fake', generation: 1,
      deliveryReceipt: { manifestSHA256:require('node:crypto').createHash('sha256').update('{"ok":true}').digest('hex') }
    };

    // 合法访问仍然可用
    const ok = await fetch(`${base}/api/artifact/${session.id}/manifest.json?revision=1`);
    assert.equal(ok.status, 200);

    // 路径穿越必须被拒绝
    const escape = await fetch(
      `${base}/api/artifact/${session.id}/${encodeURIComponent('../../secret.txt')}?revision=1`
    );
    assert.equal(escape.status, 400);
    assert.match((await escape.json()).error, /非法路径/);

    // 绝对路径穿越同样拒绝
    const absolute = await fetch(
      `${base}/api/artifact/${session.id}/${encodeURIComponent('C:\\Windows\\win.ini')}?revision=1`
    );
    assert.equal(absolute.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupTemp(root);
  }
});

test('向导：温控附加项保留到生成门禁，普通选项、重选和直接生成均拒绝', () => {
  const root = makeTempRoot();
  try {
    const session = wizard.createSession();
    wizard.submitIdea(session, '5V LED 指示灯板 (template)');
    wizard.answerQuestions(session, { purpose: 'indicator' });
    wizard.chooseOption(session, '5v-led-indicator');
    const original = '5V LED 指示灯板，必须用 BME280，40 °C 及以上才亮。';
    assert.match(wizard.submitIdea(session, original).degradation.reason, /温控/);
    assert.equal(session.originalIdea, original);
    assert.throws(() => wizard.generateFromSession(session, root), /温控/);
    for (const purpose of ['indicator','filter']) {
      const result = wizard.answerQuestions(session, { purpose });
      assert.deepEqual(result.options.filter(o => o.canGenerate), []);
    }
    assert.throws(() => wizard.chooseOption(session, '5v-led-indicator'), /温控/);
    assert.throws(() => wizard.chooseOption(session, 'rc-low-pass-filter'), /温控/);
    assert.equal(wizard.chooseOption(session, 'unsupported').blocked, true);
    assert.throws(() => wizard.generateFromSession(session, root, { idea:'5V LED' }), /温控/);
    assert.deepEqual(fs.readdirSync(root), []);
  } finally { cleanupTemp(root); }
});

test('向导：超长替换明确拒收，旧选择不能继续生成，600长度单位完整保留', async () => {
  const root = makeTempRoot();
  const server = wizard.createServer(root);
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base='http://127.0.0.1:'+server.address().port;
    const post=async(p,body)=>{
      const res=await fetch(base+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      return {code:res.status,json:await res.json()};
    };
    const {json:{session:{id:sessionId}}}=await post('/api/session',{});
    const prefix='5V LED 指示灯板';
    const idea600=(prefix+'。'.repeat(600)).slice(0,600);
    let resp=await post('/api/idea',{sessionId,idea:idea600});
    assert.equal(resp.code,200);
    assert.equal(resp.json.session.idea,idea600);
    assert.equal((await post('/api/answers',{sessionId,answers:{purpose:'indicator'}})).code,200);
    assert.equal((await post('/api/choose',{sessionId,optionId:'5v-led-indicator'})).code,200);
    const tooLong=idea600+'必须无线控制';
    resp=await post('/api/idea',{sessionId,idea:tooLong});
    assert.equal(resp.code,400);
    assert.match(resp.json.error,/超过 600/);
    assert.equal((await post('/api/choose',{sessionId,optionId:'5v-led-indicator'})).code,400);
    assert.equal((await post('/api/generate',{sessionId})).code,400);
    assert.equal((await fetch(base+'/api/download/'+sessionId+'/zip')).status,400);
    assert.deepEqual(fs.readdirSync(root),[]);
    resp=await post('/api/idea',{sessionId,idea:prefix});
    assert.equal(resp.code,200);
    assert.equal(resp.json.session.idea,prefix);
    const page=await (await fetch(base+'/')).text();
    assert.doesNotMatch(page,/id="ideaInput"\s+maxlength=/);
  } finally {
    await new Promise(resolve=>server.close(resolve));cleanupTemp(root);
  }
});

test('向导：同会话先拒绝外接负载再生成新预览，旧版链接始终过期', async () => {
  const root = makeTempRoot();
  const server = wizard.createServer(root);
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    async function post(route, body) {
      const res = await fetch(origin + route, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)});
      return [res.status, await res.json()];
    }
    const [start, {session:{id:sessionId}}] = await post('/api/session', {});
    assert.equal(start, 200);
    const submit = idea => post('/api/idea', {sessionId, idea});
    const answers = () => post('/api/answers', {sessionId, answers:{purpose:'filter'}});
    const choose = () => post('/api/choose', {sessionId, optionId:'rc-low-pass-filter'});
    async function generate() {
      const [code, body] = await post('/api/generate', {sessionId, projectName:'fixed-rc'});
      assert.equal(code, 200, JSON.stringify(body));
      assert.equal(body.session.id, sessionId);
      return body.result;
    }
    function get(kind, revision) {
      return fetch(origin + '/api/download/' + sessionId + '/' + kind + '?revision=' + revision);
    }
    async function denied(kind, revision) {
      const res = await get(kind, revision);
      assert.equal(res.status, 400);
      assert.equal(res.headers.get('content-disposition'), null);
      await res.text();
    }
    const original = 'RC 低通滤波器板，有输入输出测试点';
    assert.equal((await submit(original))[0], 200);
    assert.equal((await answers())[0], 200);
    assert.equal((await choose())[0], 200);
    const first = await generate();
    assert.equal(first.generation, 1);
    const zip1 = fs.readFileSync(first.zipPath);
    const sha = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    const issued = await get('receipt', 1);
    assert.equal(issued.status, 200);
    const proof = await issued.json();
    assert.equal(proof.sessionId, sessionId);
    assert.equal(proof.generation, 1);
    assert.equal(proof.engineeringStatus, 'UNKNOWN');
    assert.equal(proof.requestSHA256, sha(original));
    assert.equal(proof.manifestSHA256, sha(fs.readFileSync(path.join(first.packageDir, 'manifest.json'))));
    assert.equal(proof.zipSHA256, sha(zip1));
    const [ok, rc] = await submit('RC低通滤波板，输出外接10 kΩ负载，保留测试点。');
    assert.equal(ok, 200);
    assert.equal(rc.session.id, sessionId);
    assert.match(rc.degradation.reason, /负载/);
    await denied('zip', 1);
    await denied('eprj3', 1);
    const [, selection] = await answers();
    assert.ok(selection.unmet.some(x => x.id === 'rc-external-impedance'));
    assert.equal((await choose())[0], 400);
    assert.equal((await post('/api/generate',{sessionId}))[0],400);
    const restored = 'RC 低通滤波器板，输入信号频率 100 Hz 供参考';
    assert.equal((await submit(restored))[0], 200);
    assert.equal((await answers())[0], 200);
    assert.equal((await choose())[0], 200);
    const second = await generate();
    assert.equal(second.generation, 2);
    assert.equal(second.projectName, first.projectName);
    assert.notEqual(second.zipPath, first.zipPath);
    await denied('receipt', 1);
    const latestReceipt = await get('receipt', 2);
    assert.equal(latestReceipt.status, 200);
    const latest = await latestReceipt.json();
    assert.equal(latest.requestSHA256, sha(restored));
    assert.equal(latest.zipSHA256, sha(fs.readFileSync(second.zipPath)));
    assert.notEqual(latest.manifestSHA256, proof.manifestSHA256);
    assert.deepEqual(fs.readFileSync(first.zipPath), zip1);
    await denied('zip', 1);
    await denied('eprj3', 1);
    for (const kind of ['zip','eprj3']) {
      const res = await get(kind, 2);
      assert.equal(res.status, 200);
      const file = kind === 'zip' ? second.zipPath : path.join(second.packageDir, 'fixed-rc.eprj3');
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), fs.readFileSync(file));
    }
    const artifact = (name, revision=2) => fetch(origin + '/api/artifact/' + sessionId + '/' + name +
      (revision === null ? '' : '?revision=' + revision));
    for (const request of [
      () => artifact('verification.json', 1),
      () => artifact('manifest.json', null),
      () => fetch(origin + '/api/download/' + sessionId + '/zip'),
      () => fetch(origin + '/api/download/' + sessionId + '/eprj3')
    ]) {
      const stale = await request();
      assert.equal(stale.status,400,'旧链接或不带版本的链接不能换成新版结果');
      await stale.text();
    }
    fs.writeFileSync(path.join(second.packageDir,'not-in-delivery.txt'),'not in this receipt');
    const absent=await artifact('not-in-delivery.txt');
    assert.equal(absent.status,400);
    assert.match((await absent.json()).error,/交付清单/);
    const ambiguous=await fetch(origin + '/api/download/' + sessionId + '/zip?revision=2&revision=1');
    assert.equal(ambiguous.status,400);
    const manifestFile = path.join(second.packageDir, 'manifest.json');
    const latestManifest = await artifact('manifest.json',2);
    assert.equal(latestManifest.status,200);
    assert.deepEqual(Buffer.from(await latestManifest.arrayBuffer()),fs.readFileSync(manifestFile));
    for (const [name, fetchFile] of [
      [second.zipPath, () => get('zip', 2)],
      [path.join(second.packageDir, 'fixed-rc.eprj3'), () => get('eprj3', 2)],
      [path.join(second.packageDir, 'verification.json'), () => artifact('verification.json')]
    ]) {
      const originalBytes = fs.readFileSync(name);
      const changed = Buffer.from(originalBytes);
      changed[changed.length - 1] ^= 1;
      fs.writeFileSync(name, changed);
      const invalid = await fetchFile();
      assert.equal(invalid.status, 409, name);
      assert.equal(invalid.headers.get('content-disposition'), null);
      assert.match((await invalid.json()).error, /原件不一致/);
      fs.writeFileSync(name, originalBytes);
      const valid = await fetchFile();
      assert.equal(valid.status, 200);
      assert.deepEqual(Buffer.from(await valid.arrayBuffer()), originalBytes);
    }
  } finally {
    await new Promise(resolve => {server.close(resolve); server.closeIdleConnections();});
    cleanupTemp(root);
  }
});
