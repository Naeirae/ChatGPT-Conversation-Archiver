import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../content-chatgpt.js', import.meta.url), 'utf8');
const begin = source.indexOf('  function buildNavigationSequence(');
const end = source.indexOf('  function mergeRicherCapture(', begin);
assert.ok(begin > 0 && end > begin);
const helpers = {
  sameNavigationRef: (a, b) => Boolean(a?.strongId && a.strongId === b?.strongId),
  sameNavigationSequence: (a, b) =>
    a.length === b.length && a.every((item, i) => item.strongId === b[i].strongId)
};
const buildNavigationSequence = runInNewContext(
  source.slice(begin, end) + '\n buildNavigationSequence',
  helpers
);
const refs = (...ids) => ids.map(id => ({ id, strongId: id, signature: '' }));

test('reverse windows recover a late-loaded ChatGPT reply in chronological order', () => {
  const windows = [
    refs('u4','u5','end'),
    refs('u3','a3','u4','u5'),
    refs('start','a1','u2','u3')
  ];
  const result = buildNavigationSequence(windows);
  assert.deepEqual(Array.from(result, item => item.id),
    ['start','a1','u2','u3','a3','u4','u5','end']);
});

test('unconfirmed runs of user messages are flagged without inventing assistant text', () => {
  const start = source.indexOf('  function suspectedUnloadedAssistantRuns(');
  const end = source.indexOf('  function reconcileNavigationCoverage(', start);
  assert.ok(start > 0 && end > start);
  const identify = runInNewContext(source.slice(start, end) +
    '\n suspectedUnloadedAssistantRuns');
  assert.equal(identify([
    {role:'assistant'}, {role:'user'}, {role:'user'}, {role:'user'},
    {role:'user'}, {role:'assistant'}
  ]).length, 1);
  assert.equal(identify([
    {role:'assistant'}, {role:'user'}, {role:'user'}, {role:'assistant'}
  ]).length, 0);
});

test('reverse full verification waits for loading, uses granular upward scroll and preserves drafts', () => {
  const reverseStart = source.indexOf('  async function waitForReverseWindowLoad(');
  const reverseEnd = source.indexOf('  async function reachTop(', reverseStart);
  const wait = source.slice(reverseStart, reverseEnd);
  assert.match(wait, /recoverVisibleLoadError\('reverse'/);
  assert.match(wait, /longestUserRun < 3/);
  assert.match(wait, /throw new Error/);
  const full = source.slice(source.indexOf("      if (mode === 'full') {\n        const firstMessages"));
  assert.match(full, /granularCapture: true/);
  assert.match(full, /buildNavigationSequence\(reverseWindows\)/);
  assert.match(full, /Обратный добор не нашёл часть сообщений/);
  assert.match(full, /rebuildCaptureMap\(map, order, verifiedMessages\)/);
  assert.doesNotMatch(full.slice(0, full.indexOf('const verifiedMessages =')),
    /await reachTopWithoutCapture\(firstMessages\.length/);
});

test('saved-archive reconcile uses the same reverse lazy-load verification as full capture', () => {
  const blockStart = source.indexOf("      if (mode === 'full' || mode === 'reconcile') {\\n        const firstMessages");
  assert.ok(blockStart >= 0, 'reconcile must enter reverse verification');
  const block = source.slice(blockStart, source.indexOf("      await progress(\\n        mode === 'compare'", blockStart));
  assert.match(block, /waitForReverseWindowLoad|granularCapture: true/);
  assert.match(block, /rebuildCaptureMap\\(map, order, verifiedMessages\\)/);
  const finalCollect = source.slice(source.indexOf('      const finalTouchedIds ='), source.indexOf('      let capturedMessages ='));
  assert.match(finalCollect, /mode === 'reconcile'/);
  const legacy = source.slice(source.indexOf('      if (mode === \'images\' || mode === \'images-draft\') {\\n        const reconciliation'));
  assert.ok(legacy, 'reconcile must not reintroduce weak navigational coverage');
});
