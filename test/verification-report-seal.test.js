'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const hash = data => createHash('sha256').update(data).digest('hex');
const repo = path.resolve(__dirname, '..');

test('收件端拒绝替换同一作业的检查报告，即使工程文件与清单都未改变', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-report-seal-'));
  const template = '5v-led-indicator';
  const generated = spawnSync(process.execPath, ['src/generate.js', '--template', template,
    '--input', '5V LED 指示灯板', '--out', out], {cwd: repo, encoding:'utf8'});
  assert.equal(generated.status, 0, generated.stderr);
  const dir = path.join(out, 'led-indicator');
  const manifestBytes = fs.readFileSync(path.join(dir, 'manifest.json'));
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.folderShape.scope,'FOLDER_LAYOUT_ONLY_NOT_CLIENT_READBACK');
  assert.equal(manifest.folderShape.duplicates.length,6);
  assert.equal(manifest.folderShape.fields.length,6);
  const {split}=require('../src/native-folder-shape.js');
  const sch=split(fs.readFileSync(path.join(dir,'sch','Schematic1','P1.esch2')));
  const pcb=split(fs.readFileSync(path.join(dir,'pcb','PCB1.epcb2')));
  assert.equal([...sch.keys()].some(id=>pcb.has(id)),false);
  for(const doc of manifest.folderShape.duplicates){
    const retained=doc.kind==='SYMBOL'?sch:pcb;
    assert.equal(hash(retained.get(doc.id).lines.join('')),doc.sha256);
  }
  const request = hash(Buffer.from(manifest.input, 'utf8'));
  const args = ['scripts/verify-preview-package.js', dir, template, request, hash(manifestBytes)];
  const call = () => spawnSync(process.execPath, args, {cwd: repo, encoding:'utf8'});
  const first = call();
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const reportPath = path.join(dir, 'verification.json');
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  report.checks.find(x => x.id === 'client.parse').status = 'pass';
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  const after = call();
  assert.equal(after.status, 2, after.stderr || after.stdout);
  assert.equal(JSON.parse(after.stdout).status, 'VERIFICATION_REPORT_MISMATCH');
  assert.equal(JSON.parse(first.stdout).reportBinding, 'MATCHED_EXACT_BYTES');
});

test('历史收件：只按可信历史版本重放，不把未知规则或改写结论当作旧报告', () => {
  const {verifyAdmission} = require('../scripts/verify-admission.js');
  // 来自已独立下载的固定 RC 工程；仅保留公开的模板需求与准入记录。
  const template = 'rc-low-pass-filter';
  const input = 'RC低通滤波板，保留输入输出测试点，仅做工程预览。';
  const inputSHA256 = '4d33099760dc724f983bf2f6cb52e4c8d6d9653685ba2e5df4edac1c55a8ae3e';
  const record = { version:'hg-fixed-template-admission/2',
    rulesSHA256:'8f6d2924403a365ea517cddd80022b0d8bc79c9bab9bdf2a1feae23488f3ed83',
    subject:template, inputSHA256, decision:'NO_BLOCKING_RULE_MATCHED',
    engineeringStatus:'UNKNOWN', constraints:[] };
  const check = (overrides={}) => verifyAdmission({input, template, requirementAdmission:{...record,...overrides}}, template, inputSHA256);
  assert.equal(check().status, 'MATCHED_ADMISSION_ONLY');
  assert.equal(check().replay, 'ARCHIVED_RULESET');
  assert.equal(check().engineeringStatus, 'UNKNOWN');
  assert.equal(check({rulesSHA256:'0'.repeat(64)}).status, 'UNSUPPORTED_ADMISSION_RULESET');
  assert.equal(check({version:'hg-fixed-template-admission/999'}).status, 'UNSUPPORTED_ADMISSION_RULESET');
  assert.equal(check({engineeringStatus:'PASS'}).status, 'ADMISSION_RECORD_MISMATCH');
});
