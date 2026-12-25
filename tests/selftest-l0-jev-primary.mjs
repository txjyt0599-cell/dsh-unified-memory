import assert from 'node:assert/strict';
import{ rerankL0Candidates as rank } from '../lib/retrieval/startlux-rerank.js';
const prevFetch = globalThis.fetch;
try {
  const candidates = [{id:'a',text:'A'},{id:'b',text:'B'}];
  const ans = (...scores) => ({answers:Object.fromEntries(scores.map((noul,i)=>['c'+i,{type:'noul',noul}]))});
  const valid = '[{"id":"a","relevant":false},{"id":"b","relevant":true}]';
  for (const[name, primary, backup, ids, ok] of[
   ['primary',ans(1,0),null,['a'],true], ['primary empty',ans(0,0),null,[],true],
   ['missing','offline',valid,['b'],true], ['http','http',valid,['b'],true], ['timeout','timeout',valid,['b'],true],
   ['partial',ans(1),valid,['b'],true], ['out of range',ans(1,2),valid,['b'],true], ['wrong type',ans(true,0),valid,['b'],true],
   ['backup empty','http','[]',[],true], ['both invalid',{},'junk',['a','b'],false], ['partial backup',{},'[{"id":"a","relevant":true}]',['a','b'],false],
  ]) {
   const calls=[];
   globalThis.fetch=async (url,opts)=>{
   const path=new URL(url).pathname; calls.push(path);
   if(path==='/v1/systemone') {
   const payload=JSON.parse(opts.body); assert.deepEqual(Object.keys(payload.questions),['c0','c1']);
   assert.equal(payload.questions.c1.type,'noul'); assert.equal(JSON.parse(payload.state).query,'Q');
   if(primary==='offline') throw Error('refused');
   if(primary==='timeout'){ const hold=setInterval(()=>{},100); try{ await new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error('timeout')),{once:true})); } finally{ clearInterval(hold); } }
   if(primary==='http') return new Response('',{status:503});
   return Response.json(primary);
   }
   if(path==='/v1/models') return Response.json({});
   assert.equal(path,'/v1/chat/completions'); return Response.json({choices:[{message:{content:backup}}]});
   };
   const r=await rank('Q',candidates,{jevTimeoutMs:40,autoShutdown:false,serverBin:'missing-test-bin',modelPath:'missing-test-model'});
   assert.deepEqual(calls,backup===null?['/v1/systemone']:['/v1/systemone','/v1/models','/v1/chat/completions'],name);
   assert.equal(r.ok,ok,name); assert.deepEqual([...r.relevantIds],ids,name); console.log('PASS',name);
  }
} finally { globalThis.fetch = prevFetch; }
