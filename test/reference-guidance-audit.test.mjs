import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';

test('L-011 current prompt/tool guidance matches the authorized bundled Starter pack and dynamic/profile behavior',()=>{
  const index=fs.readFileSync(new URL('../index.js',import.meta.url),'utf8');
  assert.equal(index.includes('starter pack is not provisioned while permission is unrecorded'),false,'stale pending-permission prompt must be removed');
  assert.equal(index.includes('honest pending state of the official starter pack'),false,'stale status description must be removed');
  assert.ok(index.includes('70 blueprints with 70 flat previews'));
  assert.ok(index.includes('installed hidden when the reference library initializes'));
  assert.ok(index.includes('default pm_reference_find/completion excludes blueprints'));
  assert.ok(index.includes('include kinds or completionKinds with "blueprints" only when the user explicitly asks'));
  assert.ok(index.includes('Do not claim the authorized Starter is unavailable'));
  assert.ok(index.includes('actual Starter pack status'));
  const findDescStart=index.indexOf("name: 'pm_reference_find'");const findDesc=index.slice(findDescStart,index.indexOf('parameters:',findDescStart));
  assert.ok(findDesc.includes('Authorized Starter has 70 blueprints'));
  assert.ok(findDesc.includes('available only when kinds explicitly includes blueprints'));
  assert.ok(findDesc.includes('profile boundaries gate spatial purposes'));
  const statusStart=index.indexOf("name: 'pm_reference_status'");const statusBlock=index.slice(statusStart,index.indexOf('handler:',statusStart));
  assert.ok(statusBlock.includes('70 blueprints with 70 flat previews'));
  assert.ok(statusBlock.includes('actual Starter pack status'));
  assert.ok(statusBlock.includes('prefer dedicated pm_reference_completion'));
});
