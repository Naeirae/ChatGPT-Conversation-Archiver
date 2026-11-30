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
  assert.match(wait, /fastReconcile/);
  assert.match(wait, /if \(potentialGap\)/);
  assert.match(wait, /await sleep\(250\);\s*continue;/);
  assert.doesNotMatch(wait, /longestUserRun < 3/);
  assert.match(wait, /throw new Error/);
  const full = source.slice(source.indexOf("      if (mode === 'full' || mode === 'reconcile') {\n        const firstMessages"));
  assert.match(full, /granularCapture: true/);
  assert.match(full, /buildNavigationSequence\(reverseWindows\)/);
  assert.match(full, /Обратный добор не нашёл часть сообщений/);
  assert.match(full, /rebuildCaptureMap\(map, order, verifiedMessages\)/);
  assert.doesNotMatch(full.slice(0, full.indexOf('const verifiedMessages =')),
    /await reachTopWithoutCapture\(firstMessages\.length/);
});

test('saved-archive reconcile uses reverse lazy-load verification', () => {
  const start = source.indexOf("if (mode === 'full' || mode === 'reconcile') {");
  assert.ok(start >= 0);
  const end = source.indexOf("mode === 'compare'", start);
  assert.ok(end > start);
  const block = source.slice(start, end);
  assert.match(block, /granularCapture: true/);
  assert.match(block, /rebuildCaptureMap/);
  const finalCollect = source.slice(source.indexOf('const finalTouchedIds ='),
    source.indexOf('let capturedMessages ='));
  assert.match(finalCollect, /mode === 'reconcile'/);
});

test('saved repair carries original snapshot boundary into background collector', () => {
  const worker = readFileSync(new URL('../service-worker.js', import.meta.url), 'utf8');
  const forwarding = worker.split("(['reconcile', 'images', 'resume-draft', 'images-draft'].includes(mode) || resumeNavigation) ? fixedCaptureBoundary : null");
  assert.equal(forwarding.length - 1, 3);
});

test('saved reconcile navigates upward without capture and scrolls downward without image hydration', () => {
  assert.match(source, /if \(mode === 'full' \|\| mode === 'reconcile'\) \{\s*\/\/ Restore the 0\.3\.87 fast path/);
  assert.match(source, /const walkResult = \(mode === 'full' \|\| mode === 'reconcile'\)/);
  assert.match(source, /hydrateVisibleImages: false/);
  assert.match(source, /if \(hydrateVisibleImages\) await hydrateSequentialImages\(/);
  const verifyStart = source.indexOf("if (mode === 'full' || mode === 'reconcile') {");
  assert.ok(verifyStart >= 0);
});

test('reverse traversal cannot certify an immobile virtual viewport as the real top', () => {
  const reverseStart = source.indexOf('  async function reachTop(');
  const reverseEnd = source.indexOf('  function sharedConversationStartVisible()', reverseStart);
  assert.ok(reverseStart > 0 && reverseEnd > reverseStart);
  const code = source.slice(reverseStart, reverseEnd);
  assert.match(code, /requiredTopId = ''/);
  assert.match(code, /granularCapture && requiredTopId && map\.has\(requiredTopId\)/);
  assert.match(code, /confirmedIdle >= 2/);
  assert.match(code, /обратный добор остановился раньше первой сохранённой реплики/i);
  const full = source.slice(source.indexOf("if (mode === 'full' || mode === 'reconcile') {"));
  assert.match(full, /requiredTopId: reverseTargetId/);
  assert.match(full, /reverseTopConfirmed: true|granularCapture: true/);
});

test('unresolved user-only runs block moving to the next window', () => {
  const start = source.indexOf('  async function waitForReverseWindowLoad(');
  const end = source.indexOf('  async function reachTop(', start);
  const code = source.slice(start, end);
  assert.match(code, /potentialGap = 'users:' /);
  assert.match(code, /Date\.now\(\) - stableAt >= quietMs/);
  assert.doesNotMatch(code, /longestUserRun < 3/);
});

test('unresolved consecutive user turns fail closed rather than releasing the scroll', async () => {
  const start = source.indexOf('  async function waitForReverseWindowLoad(');
  const end = source.indexOf('  async function reachTop(', start);
  let elapsed = 0;
  const mockTurns = Array.from({ length: 4 }, (_, i) => ({ id: String(i), role: 'user' }));
  const wait = runInNewContext(source.slice(start, end) +
    '\n waitForReverseWindowLoad', {
    Date: { now: () => elapsed },
    waitIfPaused: async () => {},
    visibleRetryButton: () => null,
    recoverVisibleLoadError: async () => {},
    expandVisible: async () => {},
    orderedTurns: () => mockTurns,
    turnIntersectsCaptureViewport: () => true,
    turnStableKey: turn => turn.id,
    turnTextSignature: turn => turn.id,
    roleOf: turn => turn.role,
    sleep: async ms => { elapsed += ms; },
    progress: async () => {},
    state: { verificationPassActive: true }
  });
  await assert.rejects(wait(4), /Догрузка ChatGPT не подтвердилась/);
  assert.equal(elapsed, 120000);
});

test('slow-loading assistant windows wait during both forward steps', () => {
  const first=source.indexOf('  async function walkDownFullLegacy(');
  const last=source.indexOf('  async function walkDown(',first);
  const block=source.slice(first,last);
  assert.ok(first>=0 && last>first);
  assert.equal(block.split('await requireLoadedWindow();').length-1,2);
  assert.match(block, /await saveRecoveryCheckpoint\(map, order, boundary, \{ force: true \}\)/);
  assert.match(source,/Date\.now\(\) - startedAt < maxWaitMs/);
});

test('local reconciliation passes archive reference and gap witnesses to both directions', () => {
  assert.match(source, /const reconcileArchivePositions = new Map\(\)/);
  assert.match(source, /fastReconcile: mode === 'reconcile'/);
  assert.match(source, /archivedPositions: reconcileArchivePositions/);
  assert.match(source, /inspectedGaps: mode === 'full' \? fullLoadingWitnesses : reconciledGapWitnesses/);
});

test('reconciliation skips long waits on known complete windows', async () => {
  const start = source.indexOf('  async function waitForReverseWindowLoad(');
  const end = source.indexOf('  async function reachTop(', start);
  let elapsed = 0;
  const turns = [
    {id:'a',role:'user'}, {id:'b',role:'assistant'},
    {id:'c',role:'user'}, {id:'d',role:'assistant'}
  ];
  const wait = runInNewContext(source.slice(start,end)+'\n waitForReverseWindowLoad',{
    Date:{now:()=>elapsed},waitIfPaused:async()=>{},visibleRetryButton:()=>null,
    recoverVisibleLoadError:async()=>{},expandVisible:async()=>{},orderedTurns:()=>turns,
    turnIntersectsCaptureViewport:()=>true,turnStableKey:t=>t.id,
    turnTextSignature:t=>t.id,roleOf:t=>t.role,
    sleep:async ms=>{elapsed+=ms},progress:async()=>{},state:{verificationPassActive:false}
  });
  await wait(4,{fastReconcile:true,
    archivedPositions:new Map([['a',0],['b',1],['c',2],['d',3]]),
    inspectedGaps:new Set()});
  assert.ok(elapsed <= 500, 'known complete window should not wait for slow hydration');
});

test('startup UI distinguishes hydration from the physical top traversal', () => {
  const popup = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');
  const worker = readFileSync(new URL('../service-worker.js', import.meta.url), 'utf8');
  assert.match(popup, /job\?\.status === 'starting'/);
  assert.match(popup, /Подготовка рабочей вкладки/);
  assert.match(worker, /async function waitForChatDomReady\(tabId, timeout = 45000, onRetry = null, onProgress = null\)/);
  assert.match(worker, /сообщений в DOM:/);
  assert.match(worker, /const errorRegions = \[/);
  const startupProbe = worker.slice(worker.indexOf('async function probeChatDom('),
    worker.indexOf('async function clickChatRetry('));
  assert.doesNotMatch(startupProbe, /const bodyText = String\(document\.body\?\.innerText/);
});

test('local reconcile starts without discarded full-DOM collection and uses faster scroll increments', () => {
  assert.match(source, /!\['fragment', 'full', 'reconcile'\]\.includes\(mode\)/);
  assert.match(source, /wheelDelta: fastReconcile \? 440 : fastFullCapture \? 280 : 120/);
  assert.match(source, /wheelDelta: fastReconcile \? 440 : fastFullCapture \? 280 : 220/);
  assert.match(source, /settleTimeout: fastReconcile \? 1100 : fastFullCapture \? 1600 : 5000/);
});

test('shared chat banner never certifies first message without upward traversal', () => {
  const begin = source.indexOf('  function sharedConversationStartVisible()');
  const end = source.indexOf('  function explicitConversationStartVisible()', begin);
  assert.ok(begin >= 0 && end > begin);
  assert.match(source.slice(begin, end), /return false/);
  const top = source.slice(source.indexOf('  async function reachTopWithoutCapture('),
    source.indexOf('  async function reachResumeAnchor('));
  assert.match(top, /requiredTopId = ''/);
  assert.match(top, /turnStableKey\(turn\) === requiredTopId/);
  assert.match(top, /Сверка не дошла до первой реплики локального архива/);
  assert.match(source, /requiredTopId: mode === 'reconcile' \? reconcileFirstSavedId : ''/);
});
test('one-turn virtualized window cannot replace longer saved archive during reconcile', () => {
  assert.match(source, /mode === 'reconcile' && reconcileSavedCount > 1/);
  assert.match(source, /order\.length < reconcileSavedCount/);
});

test('full capture stops at unresolved gap and continues only after assistant appears', async () => {
  const start = source.indexOf('  async function waitForReverseWindowLoad(');
  const end = source.indexOf('  async function reachTop(', start);
  const code = source.slice(start, end);
  const execute = async ({ resolveGap = false, witness = new Set() } = {}) => {
    let elapsed = 0;
    let turns = [
      {id:'u1',role:'user'}, {id:'u2',role:'user'},
      {id:'a3',role:'assistant'}
    ];
    const wait = runInNewContext(code + '\n waitForReverseWindowLoad', {
      Date: {now: () => elapsed}, waitIfPaused: async () => {},
      visibleRetryButton: () => null, recoverVisibleLoadError: async () => {},
      expandVisible: async () => {}, orderedTurns: () => turns,
      turnIntersectsCaptureViewport: () => true,
      turnStableKey: turn => turn.id, turnTextSignature: turn => turn.id,
      roleOf: turn => turn.role,
      sleep: async ms => {
        elapsed += ms;
        if (resolveGap && elapsed >= 3000) turns = [
          {id:'u1',role:'user'}, {id:'a2',role:'assistant'},
          {id:'u2',role:'user'}, {id:'a3',role:'assistant'}
        ];
      },
      progress: async () => {}, state: {verificationPassActive: false}
    });
    return {promise:wait(4,{fastFullCapture:true,inspectedGaps:witness}),
      elapsed:()=>elapsed};
  };
  const unresolved = await execute({witness:new Set(['users:u1|u2'])});
  await assert.rejects(unresolved.promise,/Догрузка ChatGPT не подтвердилась/);
  assert.equal(unresolved.elapsed(),120000);
  const loaded = await execute({resolveGap:true});
  await loaded.promise;
  assert.ok(loaded.elapsed() >= 3000 && loaded.elapsed() < 120000);
});

test('full capture hydrates visible images and retains final missing-binary retry', () => {
  assert.match(source, /hydrateVisibleImages: mode === 'full',\s*fastReconcile: mode === 'reconcile'/);
  assert.match(source, /fastFullCapture: mode === 'full'/);
  assert.match(source, /const binaryTargetMessages = \(mode === 'full' \|\| mode === 'fragment'\)/);
  assert.match(source, /await hydrateMessageImages\(binaryTargetMessages/);
  assert.match(source, /const fullLoadingWitnesses = new Set\(\)/);
  assert.match(source, /const fullReverseLoadingWitnesses = new Set\(\)/);
  assert.match(source, /inspectedGaps: mode === 'full' \? fullReverseLoadingWitnesses : reconciledGapWitnesses/);
});

test('a slow section never passes merely because it was inspected earlier', () => {
  const start = source.indexOf('  async function waitForReverseWindowLoad(');
  const end = source.indexOf('  async function reachTop(',start);
  const block = source.slice(start,end);
  assert.match(block,/if \(potentialGap\)/);
  assert.match(block,/await sleep\(250\);\s*continue;/);
  assert.doesNotMatch(block,/inspectedGaps\.add\(suspectKey\)/);
  assert.match(block,/Догрузка ChatGPT не подтвердилась за две минуты/);
});

test('incomplete full-capture window is checkpointed before throwing', () => {
  const begin=source.indexOf('  async function walkDownFullLegacy(');
  const end=source.indexOf('  async function walkDown(',begin);
  const block=source.slice(begin,end);
  assert.match(block,/const requireLoadedWindow = async \(\) =>/);
  assert.match(block,/collect\(map, order, settings, boundary\);\s*await saveRecoveryCheckpoint\(map, order, boundary, \{ force: true \}\);\s*throw error/);
});

test('viewport with a visible loading placeholder must stay blocked', async () => {
  const start=source.indexOf('  async function waitForReverseWindowLoad(');
  const end=source.indexOf('  async function reachTop(',start);
  const code=source.slice(start,end);
  let elapsed=0;
  const doc={querySelectorAll:()=>[{
    closest:()=>true,
    getBoundingClientRect:()=>({width:30,height:30,left:20,right:50,top:20,bottom:50})
  }]};
  const wait=runInNewContext(code+'\n waitForReverseWindowLoad',{
    Date:{now:()=>elapsed}, document:doc,window:{innerWidth:1000,innerHeight:800},
    waitIfPaused:async()=>{},visibleRetryButton:()=>null,
    recoverVisibleLoadError:async()=>{},expandVisible:async()=>{},
    orderedTurns:()=>[{id:'user',role:'user'},{id:'answer',role:'assistant'}],
    turnIntersectsCaptureViewport:()=>true,turnStableKey:x=>x.id,
    turnTextSignature:x=>x.id,roleOf:x=>x.role,
    sleep:async ms=>{elapsed+=ms},progress:async()=>{},
    state:{verificationPassActive:false}
  });
  await assert.rejects(wait(2,{fastFullCapture:true}),/Догрузка ChatGPT не подтвердилась/);
  assert.equal(elapsed,120000);
});
