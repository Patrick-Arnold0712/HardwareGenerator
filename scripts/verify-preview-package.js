'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {verifyAdmission} = require('./verify-admission.js');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function verifyPreview(directory, template, requestSHA, issuedManifestSHA) {
  const fail = (status, detail) => ({status, detail, engineeringStatus:'UNKNOWN'});
  if (!/^[a-f0-9]{64}$/.test(issuedManifestSHA || '')) return fail('EXPECTED_MANIFEST_SHA_REQUIRED');
  const files = new Map();
  function walk(dir, prefix) {
    for (const child of fs.readdirSync(dir, {withFileTypes:true})) {
      const file = path.join(dir, child.name);
      const relative = prefix + child.name;
      if (child.isDirectory()) walk(file, relative + '/');
      else if (child.isFile()) files.set(relative, file);
      else throw Error('Unsupported filesystem object: ' + relative);
    }
  }
  walk(directory, '');
  if (!files.has('manifest.json') || !files.has('verification.json')) return fail('MISSING_METADATA');
  const raw = fs.readFileSync(files.get('manifest.json'));
  if (hash(raw) !== issuedManifestSHA) return fail('ISSUED_MANIFEST_MISMATCH');
  const manifest = JSON.parse(raw);
  const review = verifyAdmission(manifest, template, requestSHA);
  if (review.status !== 'MATCHED_ADMISSION_ONLY') return fail(review.status);
  const index = manifest.projectIndex;
  if (!Array.isArray(manifest.artifacts) ||
      !manifest.artifacts.some(item => item.path === index && index === manifest.projectName + '.eprj3'))
    return fail('MISSING_INDEX_BINDING');
  const reportBytes = fs.readFileSync(files.get('verification.json'));
  const binding = manifest.verificationReport;
  let reportBinding = 'LEGACY_NOT_BOUND';
  if (Object.hasOwn(manifest, 'verificationReport')) {
    if (!binding || binding.path !== 'verification.json' ||
        binding.bytes !== reportBytes.length || binding.sha256 !== hash(reportBytes))
      return fail('VERIFICATION_REPORT_MISMATCH');
    reportBinding = 'MATCHED_EXACT_BYTES';
  }
  const report = JSON.parse(reportBytes);
  if (report.projectId !== manifest.projectName || report.templateId !== manifest.template ||
      report.deliveryStatus !== 'engineering_preview' || !isDeepStrictEqual(report.artifacts, manifest.artifacts))
    return fail('VERIFICATION_METADATA_MISMATCH');
  files.delete('manifest.json');
  files.delete('verification.json');
  for (const artifact of manifest.artifacts) {
    if (!files.has(artifact.path)) return fail('MISSING_OR_DUPLICATE_PAYLOAD', artifact.path);
    const bytes = fs.readFileSync(files.get(artifact.path));
    if (artifact.bytes !== bytes.length || artifact.sha256 !== hash(bytes)) return fail('PAYLOAD_MISMATCH', artifact.path);
    files.delete(artifact.path);
  }
  if (files.size) return fail('UNDECLARED_PAYLOAD', [...files.keys()].sort());
  return {status:'MATCHED_PREVIEW_PACKAGE_ONLY', engineeringStatus:'UNKNOWN',
    template, issuedManifestSHA, requestSHA, verifiedPayloadFiles:manifest.artifacts.length, reportBinding, admissionReplay:review.replay};
}
if (require.main === module) {
  try {
    if (process.argv.length !== 6) throw Error('usage: node scripts/verify-preview-package.js <extracted-dir> <template> <request-sha256> <issued-manifest-sha256>');
    const result = verifyPreview(...process.argv.slice(2));
    console.log(JSON.stringify(result));
    process.exitCode = result.status === 'MATCHED_PREVIEW_PACKAGE_ONLY' ? 0 : 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
module.exports = {verifyPreview};
