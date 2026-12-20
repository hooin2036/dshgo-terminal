// Run with `node test.mjs` on a DSH Go local engine. All images go under a new temp home.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
const kit=path.join(process.env.DSH_HOME||path.join(os.homedir(),'.dsh'),'skills/dsh-go-plugin/kit/lib')
const {createTestHost}=await import(path.join(kit,'testing.js'))
const {checkView}=await import(path.join(kit,'view-check.js'))
const home=await fs.mkdtemp(path.join(os.tmpdir(),'shell-images-test-'))
process.env.DSH_HOME=home
const {apply}=await import('./lib/index.js')
const {directory}=await import('./lib/store.js')
const host=createTestHost({dir:import.meta.dirname})
apply(host.ctx)
const scope={sessionId:'test-session'}
const feed=host.subscribe('images',scope)
const term=host.subscribe('terminal',scope)
const invoke=async(action,value={},panel='images')=>{
  const r=await host.invoke(panel,{action,value,scope,userGesture:true})
  assert.deepEqual(r.issues,[]);return r.effects
}
const check=async()=>{
  for(const f of [term,feed]){
    const {view}=await host.view(f.id,scope)
    const report=checkView(view,{data:f.data})
    assert.deepEqual(report.issues,[]);assert(report.ok);assert.deepEqual(f.errors,[])
  }
}
const idle=async()=>{
  const start=Date.now()
  while(feed.data.controls.some(c=>c.action==='cancel')){
    if(Date.now()-start>240000) throw Error('Timeout')
    await delay(150)
  }
  console.log(feed.data.progress.label,feed.data.progress.caption)
}
const id=process.argv[2]||'alpine-3.22'
const network=globalThis.fetch
try{
  await check()
  assert.equal((await invoke('host',{},'terminal'))[0].page,'terminal')
  assert.equal((await invoke('pull',{id:'../ignored'}))[0].type,'toast')
  await invoke('source',{value:'aliyun'});assert.equal(feed.data.source,'aliyun')
  globalThis.fetch=async()=>new Response('wrong data')
  await invoke('pull',{id:'alpine-3.24'});await idle()
  assert.match(feed.data.progress.caption,/校验/);assert.equal(feed.data.manage.length,0)
  globalThis.fetch=async(_url,{signal})=>{signal.throwIfAborted();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))}
  await invoke('pull',{id});await check();await invoke('cancel');await idle();assert.match(feed.data.progress.caption,/取消/)
  globalThis.fetch=network
  await invoke('source',{value:'official'});await invoke('pull',{id});await idle();await check()
  assert.equal(feed.data.progress.tone,'good')
  const row=term.data.installed[0].action
  const [copy,open]=await invoke(row.id,row.args,'terminal')
  assert.equal(copy.type,'copy');assert.equal(open.page,'terminal')
  const out=execFileSync('script',['-qec',copy.text,'/dev/null'],{input:'test -t 0 && echo interactive; pwd; cat /etc/os-release; exit\n',encoding:'utf8',timeout:15000})
  console.log(out.slice(0,290));assert.match(out,/PRETTY_NAME=/);assert.match(out,/\binteractive\r?\n/)
  const receipt=path.join(directory(id),'receipt.json')
  const before=await fs.readFile(receipt,'utf8');await invoke('pull',{id});assert.equal(await fs.readFile(receipt,'utf8'),before)
  await invoke('ask',row.args);await check();await invoke('remove',{token:'invalid'});assert.equal(feed.data.manage.length,1)
  await invoke('ask',row.args)
  const confirm=(await host.view('images',scope)).view.children[1].items[1].action
  await invoke(confirm.id,confirm.args);assert.equal(feed.data.manage.length,0)
  for(let i=0;i<200 && feed.data.progress.label.includes('清理中');i++) await delay(50)
  assert.match(feed.data.progress.label,/已移除/)
  assert.deepEqual(host.violations,[]);console.log('PASS: view, cancel, digest, pull, shell, duplicate, confirmation')
} finally {
  globalThis.fetch=network;host.dispose()
  if(path.dirname(home)===os.tmpdir() && path.basename(home).startsWith('shell-images-test-')) await fs.rm(home,{recursive:true,force:true,maxRetries:3})
}
