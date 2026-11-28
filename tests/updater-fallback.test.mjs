import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../updater.js', import.meta.url), 'utf8');
const start = source.indexOf('async function fetchJson(');
const end = source.indexOf('function concatBytes(a,b)', start);
assert.ok(start >= 0 && end > start);
const segment = source.slice(start,end);

test('HTTP 403 in GitHub REST API triggers raw.githubusercontent.com fallback', async () => {
  const encoder = new TextEncoder();
  const values = {
    'updater-index.json': JSON.stringify({version:'0.5.45',files:['manifest.json','popup.js']}),
    'manifest.json': JSON.stringify({version:'0.5.45'}),
    'popup.js':'window.archiver=true;'
  };
  const requests = [];
  const fetch = async url => {
    requests.push(String(url));
    if (String(url).includes('api.github.com')) return {ok:false,status:403};
    const name = String(url).split('?')[0].split('/').pop();
    const contents = values[name];
    if (!contents) return {ok:false,status:404};
    const bytes = encoder.encode(contents);
    return {ok:true,status:200,arrayBuffer:async()=>bytes.buffer};
  };
  const wrapped = `
    const REPO='Naeirae/ChatGPT-Conversation-Archiver',BRANCH='main';
    const RAW_BASE='https://raw.githubusercontent.com/'+REPO+'/';
    const API_COMMITS='https://api.github.com/repos/'+REPO+'/commits/';
    const API_TREES='',API_BLOBS='';
    const isManagedPath=path=>['manifest.json','popup.js'].includes(path);
    let activeSnapshotRef='main';
    ${segment}
    fetchRepositorySnapshot();
  `;
  const snapshot = await runInNewContext(wrapped, {
    fetch,TextEncoder,TextDecoder,Uint8Array,URL,Set,Date,
    gitBlobSha:async bytes=>String(bytes.length),
    log:()=>{},setStatus:()=>{},
    $:()=>({textContent:''})
  });
  assert.equal(snapshot.manifest.version,'0.5.45');
  assert.equal(snapshot.files.length,2);
  assert.ok(requests.some(url=>url.includes('api.github.com')));
  assert.ok(requests.some(url=>url.includes('raw.githubusercontent.com')));
});

test('raw updater never writes files before verifying the remote manifest twice', () => {
  assert.match(segment,/const confirmed=await fetchRawBytes\(BRANCH,'manifest.json'\)/);
  assert.match(segment,/await gitBlobSha\(confirmed\)!==await gitBlobSha\(manifestBytes\)/);
  assert.match(source,/changed.sort\(\(a,b\)=>\{/);
  assert.match(source,/if\(a.path==='manifest.json'\)return 1/);
});
