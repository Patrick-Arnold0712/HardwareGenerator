'use strict';
const fs = require('node:fs');
const {isDeepStrictEqual} = require('node:util');
const {requirementAdmission} = require('../src/template-requirements.js');
const {requirementAdmission: replayV2} = require('../src/admission-archive/v2/template-requirements.js');
const {requirementAdmission: replayV4} = require('../src/admission-archive/v4/template-requirements.js');
const {requirementAdmission: replayV5} = require('../src/admission-archive/v5/template-requirements.js');

const {requirementAdmission: replayV6} = require('../src/admission-archive/v6/template-requirements.js');

const {requirementAdmission: replayV7} = require('../src/admission-archive/v7/template-requirements.js');

// Fixed, audited repository snapshots only. The submitted record selects a
// permitted identity, never a path, module, command or executable input.
const archivedRules = new Map([
  ['hg-fixed-template-admission/7', {sha256:'e2d73ed2b34229efe356c1f2ab12811f71d0d8d27f076fcd87d8436704b0a4cb', evaluate:replayV7}],
  ['hg-fixed-template-admission/6', {sha256:'a8841379547d61047ee32c608ae927eb75187f93b27ca8a879211a79337867e6', evaluate:replayV6}],
  ['hg-fixed-template-admission/2', {
    sha256:'8f6d2924403a365ea517cddd80022b0d8bc79c9bab9bdf2a1feae23488f3ed83',
    evaluate:replayV2
  }],
  ['hg-fixed-template-admission/4', {
    sha256:'8e447f24dfdf0fb93bb72db6acc072b163070c2f397548e4e1fbcbb354eeb7aa',
    evaluate:replayV4
  }],
  ['hg-fixed-template-admission/5', {
    sha256:'447f295028fc8fa75b99c5fcd947f48ccdef4f49bd4d7d0c2235067fb7a3a5e1',
    evaluate:replayV5
  }]
]);

function verifyAdmission(manifest, expectedTemplate, expectedInputSHA256) {
  function fail(code) { return {status:code, engineeringStatus:'UNKNOWN'}; }
  if (!['5v-led-indicator','rc-low-pass-filter'].includes(expectedTemplate) ||
      !/^[a-f0-9]{64}$/.test(expectedInputSHA256 || '')) return fail('INVALID_EXPECTATION');
  if (manifest?.template !== expectedTemplate || typeof manifest?.input !== 'string')
    return fail('TEMPLATE_OR_INPUT_MISMATCH');
  const current = requirementAdmission(manifest.input, expectedTemplate);
  if (current.inputSHA256 !== expectedInputSHA256) return fail('INPUT_HASH_MISMATCH');
  const recorded = manifest.requirementAdmission;
  let recomputed = current;
  let replay = 'CURRENT_RULESET';
  if (recorded?.version !== current.version) {
    const archived = archivedRules.get(recorded?.version);
    if (!archived || archived.sha256 !== recorded.rulesSHA256)
      return fail('UNSUPPORTED_ADMISSION_RULESET');
    recomputed = archived.evaluate(manifest.input, expectedTemplate);
    if (recomputed.rulesSHA256 !== archived.sha256)
      return fail('ADMISSION_RULESET_SNAPSHOT_MISMATCH');
    replay = 'ARCHIVED_RULESET';
  }
  if (!isDeepStrictEqual(recomputed, recorded)) return fail('ADMISSION_RECORD_MISMATCH');
  if (recomputed.decision === 'REJECT') return fail('BLOCKED_REQUIREMENT');
  return {status:'MATCHED_ADMISSION_ONLY', engineeringStatus:'UNKNOWN', record:recomputed, replay};
}

if (require.main === module) {
  try {
    const [, , file, template, sha] = process.argv;
    if (process.argv.length !== 5) throw Error('usage: node scripts/verify-admission.js <manifest.json> <template> <expected-input-sha256>');
    const result = verifyAdmission(JSON.parse(fs.readFileSync(file, 'utf8')), template, sha);
    console.log(JSON.stringify(result));
    process.exitCode = result.status === 'MATCHED_ADMISSION_ONLY' ? 0 : 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
module.exports = {verifyAdmission};
