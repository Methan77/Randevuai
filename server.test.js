import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './server.js';

async function setup(t, config) {
  const server = createApp(config);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}`;
  return { get:path=>fetch(base+path), post:(body,headers={})=>fetch(base+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)}) };
}

test('HTML loads and private files are not exposed; missing key is reported',async t=>{
  const api=await setup(t,{apiKey:''});
  assert.match(await (await api.get('/')).text(),/RANDEVU AI/);
  for(const path of ['/.env','/.env.example','/server.js','/package.json'])assert.equal((await api.get(path)).status,404);
  assert.equal((await (await api.get('/api/health')).json()).ai,'missing_key');
  assert.equal((await api.post({message:'Hello'})).status,503);
});

test('Gemini request, conversation history and response via mock',async t=>{
  const api=await setup(t,{apiKey:'test-key',fetchImpl:async(url,options)=>{
    assert.match(url,/gemini-4-hydrogen:generateContent$/);
    assert.equal(options.headers['x-goog-api-key'],'test-key');
    const data=JSON.parse(options.body);
    assert.deepEqual(data.contents.map(c=>c.role),['user','model','user']);
    assert.match(data.systemInstruction.parts[0].text,/Always respond in English/);
    return Response.json({candidates:[{content:{parts:[{thought:true,text:'hidden'},{text:'Which district?'}]}}]});
  }});
  const result=await api.post({message:'Friday',history:[{role:'user',text:'Barber'},{role:'model',text:'When?'}]});
  assert.equal(result.status,200);assert.equal((await result.json()).reply,'Which district?');
  assert.equal((await (await api.get('/api/health')).json()).ai,'connected');
});

test('Validation, cross-origin restriction, quota and upstream errors',async t=>{
  const api=await setup(t,{apiKey:'test-key',hourlyLimit:1,fetchImpl:async()=>Response.json({error:{}},{status:429})});
  assert.equal((await api.post({message:''})).status,400);
  assert.equal((await api.post({message:'test'},{Origin:'https://example.org'})).status,403);
  const result=await api.post({message:'test'});assert.equal(result.status,429);assert.match((await result.json()).error,/Gemini/);
  assert.match((await (await api.post({message:'again'})).json()).error,/Demo/);
});
