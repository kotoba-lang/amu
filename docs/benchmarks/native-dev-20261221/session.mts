// External stopwatch only. Every artifact is run after both routes finish.
import fs from 'node:fs'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {cpus} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
const dest=resolve(process.argv[2]),cli=resolve('amu/bin/amu')
const hash=(file:string)=>createHash('sha256').update(fs.readFileSync(file)).digest('hex')
assert.equal(hash(cli),'c66e53c7e20db535c9d279ff4d5d9da0cb4832ed8b3cc3136beecfd463a769a8')
fs.mkdirSync(dest)
function sample(){
 const c=cpus().map(x=>x.times)
 return [c.reduce((v,t)=>v+t.idle,0),c.reduce((v,t)=>v+t.idle+t.user+t.sys+t.irq+t.nice,0)]
}
async function quiet(){
 const [a,b]=sample();await wait(1100);const [c,d]=sample()
 assert(d>b);return 1-(c-a)/(d-b)
}
const versions=['before.kotoba','before.kotoba','after.kotoba']
function one(i:number){
 const cwd=resolve(dest,String(i))
 fs.mkdirSync(cwd)
 for(let j of [0,2])fs.copyFileSync('bench-d3/n1024/'+(j?'edit':'base')+'/input.kotoba',resolve(cwd,versions[j]))
 let r:{round:number,separate:number[],session:number,events:string[],hashes:string[]}={round:i,separate:[],session:0,events:[],hashes:[]}
 const timed=(args:string[])=>{
  const t=process.hrtime.bigint(),p=spawnSync(cli,args,{cwd,encoding:'utf8',timeout:60000})
  const ns=Number(process.hrtime.bigint()-t)
  assert.equal(p.status,0,p.stderr)
  return {ns,out:p.stdout.trim().split('\n').map(l=>l.split(' generated=')[1])}
 }
 for(let mode of (i%2===0?['session','separate']:['separate','session'])){
  if(mode==='separate'){
   for(let j=0;j<3;j++){
    const x=timed(['compile-dev',versions[j],'-o','f'+j])
    assert.deepEqual(x.out,['1025 reused=0 scalar']);r.separate.push(x.ns)
   }
  }else{
   const x=timed(versions.flatMap((file,j)=>[j?'--next':'compile-dev',file,'-o','b'+j]))
   assert.deepEqual(x.out,['1025 reused=0 scalar','0 reused=1025 scalar','1 reused=1024 scalar'])
   r.session=x.ns;r.events=x.out
  }
 }
 for(let j=0;j<3;j++){
  const a=hash(resolve(cwd,'b'+j))
  assert.equal(hash(resolve(cwd,'f'+j)),a);r.hashes.push(a)
  for(const prefix of ['f','b']){
   const p=spawnSync(resolve(cwd,prefix+j),[],{cwd,encoding:'utf8',timeout:10000})
   assert.equal(p.status,0);assert.equal(p.stdout,j===2?'23722\n':'49663\n');assert.equal(p.stderr,'')
  }
 }
 return r
}
const warmup=one(-1),before=[await quiet()]
for(let i=0;i<18&&before.at(-1)!>.1;i++)before.push(await quiet())
assert(before.at(-1)!<=.1)
const started=new Date().toISOString()
const rows=Array.from({length:24},(_,i)=>one(i))
const ended=new Date().toISOString(),after=await quiet()
const record={started,ended,warmup,before,after,quiet:after<=.1,cli:hash(cli),observer:hash(import.meta.filename),rows}
fs.writeFileSync(resolve(dest,'data.json'),JSON.stringify(record)+'\n')
console.log('OK',before.at(-1),after,record.quiet)
