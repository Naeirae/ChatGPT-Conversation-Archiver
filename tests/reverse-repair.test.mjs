import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const content = readFileSync(new URL('../content-chatgpt.js', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../service-worker.js', import.meta.url), 'utf8');
const popup = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');

const mergeStart = content.indexOf('  function mergeReverseRecoveredDraft(');
const mergeEnd = content.indexOf('  async function captureConversation(', mergeStart);
assert.ok(mergeStart > 0 && mergeEnd > mergeStart);
const merge = runInNewContext(content.slice(mergeStart, mergeEnd) +
  '\n mergeReverseRecoveredDraft', {
  messageStrongId: message => message?.id || '',
  mergeRicherCapture: (fresh, old) => ({
    ...old, ...fresh, images: fresh.images?.some(image => image?.dataUrl)
      ? fresh.images : old.images
  })
});
const msg = (id, role = 'assistant', images = []) => ({
  id, role, text: id, images
});

test('bottom-up rescue inserts only between proven immutable neighboring turns', () => {
  const base = [msg('u1','user'),msg('a1'),msg('u2','user'),msg('a2')];
  const scan = [msg('u1','user'),msg('a1'),msg('missing'),msg('u2','user'),msg('a2')];
  const result = merge(base, scan);
  assert.equal(result.ok, true);
  assert.equal(result.addedCount, 1);
  assert.deepEqual(Array.from(result.messages, item => item.id),
    ['u1','a1','missing','u2','a2']);
  assert.equal(result.unplaced.length, 0);
});

test('revisited and duplicate reverse windows do not duplicate messages', () => {
  const base = [msg('u1','user'),msg('a1'),msg('u2','user')];
  const result = merge(base, [
    msg('u1','user'),msg('a1'),msg('extra'),
    msg('u2','user'),msg('u2','user'),msg('extra')
  ]);
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(result.messages, item => item.id),
    ['u1','a1','extra','u2']);
});

test('unanchored recovery remains separate; contradictory identity order is rejected', () => {
  const base = [msg('u1','user'),msg('a1'),msg('u2','user')];
  const partial = merge(base,[msg('u1','user'),msg('unplaced'),msg('u2','user')]);
  assert.equal(partial.addedCount, 0);
  assert.deepEqual(Array.from(partial.unplaced,item=>item.id),['unplaced']);
  const contradictory = merge(base,[msg('u2','user'),msg('a1')]);
  assert.equal(contradictory.ok,false);
  assert.deepEqual(Array.from(contradictory.messages,item=>item.id),
    ['u1','a1','u2']);
});

test('already saved image binary is not replaced by a missing image', () => {
  const saved = [msg('u1','user',[{src:'image-1',dataUrl:'data:image/png;base64,AA',binaryStatus:'ready'}])];
  const scanned = [msg('u1','user',[{src:'image-1',dataUrl:'',binaryStatus:'pending'}])];
  const result = merge(saved, scanned);
  assert.equal(result.messages[0].images[0].dataUrl, saved[0].images[0].dataUrl);
});

test('rescue scan marks unresolved user gap after a short wait, not full-capture timeout', async () => {
  const start=content.indexOf('  async function waitForReverseWindowLoad(');
  const end=content.indexOf('  async function reachTop(',start);
  let elapsed=0;
  const seen=new Set();
  const wait=runInNewContext(content.slice(start,end)+'\n waitForReverseWindowLoad',{
    Date:{now:()=>elapsed},document:{querySelectorAll:()=>[]},
    window:{innerWidth:1024,innerHeight:768},
    waitIfPaused:async()=>{},visibleRetryButton:()=>null,
    recoverVisibleLoadError:async()=>{},expandVisible:async()=>{},
    orderedTurns:()=>[
      {id:'u1',role:'user'},{id:'u2',role:'user'},
      {id:'a3',role:'assistant'}
    ],
    turnIntersectsCaptureViewport:()=>true,turnStableKey:turn=>turn.id,
    turnTextSignature:turn=>turn.id,roleOf:turn=>turn.role,
    sleep:async ms=>{elapsed+=ms},progress:async()=>{},
    state:{verificationPassActive:true}
  });
  await wait(3,{fastReconcile:true,reverseRecovery:true,inspectedGaps:seen});
  assert.ok(elapsed>=6000 && elapsed<10000);
  assert.ok(seen.has('users:u1|u2'));
  elapsed=0;
  await wait(3,{fastReconcile:true,reverseRecovery:true,inspectedGaps:seen});
  assert.ok(elapsed<1000);
});

test('failure exposes reverse repair action and uses original draft', () => {
  assert.match(popup,/ARCHIVER_REVERSE_REPAIR_FAILED/);
  assert.match(popup,/Быстрый добор снизу вверх/);
  assert.match(worker,/async function reverseRepairFailedCapture\(/);
  assert.match(worker,/ARCHIVER_REVERSE_REPAIR_COMPLETE/);
  assert.match(content,/if \(mode === 'reverse-repair'\)/);
  assert.match(content,/requiredTopId: trustworthyFirst \? firstId : ''/);
  assert.match(content,/startProof\.startTravelObserved/);
  assert.match(content,/\['draft:' \+ existingDraftId\]: next/);
  assert.match(content,/reverseUnplacedMessages: unplaced/);
});

test('full pass captures images while visible; reverse repair retries visible image binaries', () => {
  assert.match(content,/hydrateVisibleImages: mode === 'full'/);
  assert.match(content,/await hydrateSequentialImages\(visible, imageAttempts,/);
  assert.match(content,/visibleOnly: true, walkStep: step/);
  assert.match(content,/data-original-src/);
  assert.match(content,/data-image-url/);
  assert.match(content,/await hydrateMessageImages\(binaryTargetMessages/);
});

test('reverse repair is offered instead of repeating the same failed forward scan', () => {
  assert.match(worker,/const reverseRepairRecommended = Boolean\(/);
  assert.match(worker,/!reverseRepairRecommended/);
  assert.match(worker,/Доступен быстрый добор снизу вверх/);
  assert.match(worker,/result\?\.jobId === message\.jobId && result\.status === 'done'/);
});

test('live-image hydration stores visible binary and skips already captured image', async () => {
  const start = content.indexOf('  async function hydrateSequentialImages(');
  const end = content.indexOf('  async function expandVisible(', start);
  const hydrate = runInNewContext(content.slice(start,end) +
    '\n hydrateSequentialImages', {
    physicallyVisibleImageSources: () => new Set(['https://img.example/a.png']),
    hydrateMessageImages: async messages => {
      for (const message of messages) for (const image of message.images) {
        image.dataUrl = 'data:image/png;base64,AA';
        image.binaryStatus = 'ready';
      }
      return {embedded:1,failed:0,unique:1};
    }
  });
  const image = {src:'https://img.example/a.png',binaryStatus:'pending',dataUrl:''};
  const message = msg('user1','user',[image]);
  const attempts = new Map();
  const first=await hydrate([message],attempts,{visibleOnly:true,walkStep:0});
  assert.equal(first.embedded,1);
  assert.equal(message.images[0].binaryStatus,'ready');
  const second=await hydrate([message],attempts,{visibleOnly:true,walkStep:1});
  assert.equal(second.unique,0);
});
