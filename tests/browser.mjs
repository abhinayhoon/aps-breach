// Exercises real DataChannel payloads in two independent browser contexts.
import assert from 'node:assert/strict'
import { createHash, X509Certificate } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, truncate, writeFile, readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { chromium, webkit, devices } from 'playwright'
import { PNG } from 'pngjs'
import jsQR from 'jsqr'
import { lanAddress } from '../server/relay.mjs'

async function unusedPort(){
  const probe=createServer()
  await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve)})
  const port=probe.address().port
  await new Promise((resolve,reject)=>probe.close(error=>error?reject(error):resolve()))
  return port
}
const port=Number(process.env.QA_PORT)||await unusedPort(),base=process.env.QA_RUNNING_LOCAL_PORT?'http://localhost:'+Number(process.env.QA_RUNNING_LOCAL_PORT):'https://'+lanAddress()+':'+port
const tempDir=await mkdtemp(join(tmpdir(),'breach-browser-'))
const key=join(tempDir,'key.pem'),cert=join(tempDir,'cert.pem')
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:'+lanAddress(),'-keyout',key,'-out',cert],{stdio:'ignore'})
const pin=createHash('sha256').update(new X509Certificate(await readFile(cert)).publicKey.export({format:'der',type:'spki'})).digest('base64')
const service=process.env.QA_RUNNING_LOCAL_PORT?null:spawn(process.execPath,['server/index.mjs','--production','--port',String(port)],{env:{...process.env,TLS_CERT:cert,TLS_KEY:key,PUBLIC_ORIGIN:'https://'+lanAddress()+':'+port,SIGNAL_URL:'wss://'+lanAddress()+':'+port,TURN_PORT:String(await unusedPort())},stdio:['ignore','pipe','inherit']})
let browser,secondBrowser
const hash=buffer=>createHash('sha256').update(buffer).digest('hex')
try{
  if(service)await Promise.race([once(service.stdout,'data'),once(service,'exit').then(()=>{throw Error('Production server exited')})])
  const chrome=process.env.PLAYWRIGHT_CHANNEL
  browser=await chromium.launch({...(chrome?{channel:chrome}:process.platform==='darwin'?{channel:'chrome'}:{}),args:['--ignore-certificate-errors-spki-list='+pin,'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
  const desktop=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'})
  if(process.env.QA_WEBKIT==='1')secondBrowser=await webkit.launch()
  const mobile=await (secondBrowser||browser).newContext({...devices['iPhone 13'],deviceScaleFactor:1,reducedMotion:'reduce',ignoreHTTPSErrors:!!secondBrowser})
  await Promise.all([desktop,mobile].map(context=>context.addInitScript((forceRelay)=>{
    window.__breachPeers=[]
    window.__breachSockets=[]
    const NativePeer=window.RTCPeerConnection
    window.RTCPeerConnection=class extends NativePeer{constructor(config){super(forceRelay?{...config,iceTransportPolicy:'relay'}:config);window.__breachPeers.push(this);window.qaPeer=this}}
    const NativeWS=window.WebSocket
    window.WebSocket=class extends NativeWS{constructor(url,protocols){super(url,protocols);window.__breachSockets.push(this)}}
    const WorkerClass=window.Worker
    window.Worker=class extends WorkerClass{constructor(url,opts){super(url,opts);if(opts?.name==='breach-hand-tracking')window.handWorker=this}}
  },process.env.QA_FORCE_RELAY==='1')))
  const host=await desktop.newPage(),guest=await mobile.newPage(),errors=[]
  for(const page of [host,guest]){page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error'||message.type()==='warning')console.log('browser',message.type(),message.text())})}
  await mkdir('test-results',{recursive:true})
  await host.goto(base);await host.waitForFunction(()=>document.getElementById('workspace').dataset.renderer==='webgl');await host.evaluate(()=>document.fonts.ready)
  await host.screenshot({path:'test-results/desktop.png'})
  await host.getByRole('button',{name:'Fragment',exact:true}).click();await host.getByText('Fragmented',{exact:true}).waitFor()
  await host.getByRole('button',{name:'Reset entity'}).click()
  const one=Buffer.alloc(1024*1024);for(let i=0;i<one.length;i++)one[i]=(i*17+3)%251
  await host.locator('#connect').click();await host.waitForFunction(()=>document.getElementById('qr')?.width===244)
  const shot=PNG.sync.read(await host.locator('#qr').screenshot()),code=jsQR(new Uint8ClampedArray(shot.data),shot.width,shot.height)
  assert(code&&new URL(code.data).hash.startsWith('#join='));assert(!['localhost','127.0.0.1','[::1]'].includes(new URL(code.data).hostname))
  assert.equal(await host.locator('#pairing-url').inputValue(),code.data)
  await guest.goto(code.data)
  await host.locator('#confirm-peer').waitFor()
  assert((await guest.locator('#away-title').textContent()).endsWith(await host.locator('#peer-code').textContent()))
  const phoneFile=Buffer.alloc(256*1024+31);for(let i=0;i<phoneFile.length;i++)phoneFile[i]=(i*23+71)%251
  await host.locator('#confirm-peer').click()
  await Promise.all([host,guest].map(page=>page.getByText('DEVICES LINKED',{exact:true}).waitFor()))
  const ownership=async(a,b,count)=>Promise.all([[a,'true'],[b,'false']].map(([page,active])=>page.waitForFunction(([owner,transfers])=>{const ws=document.getElementById('workspace');return ws.dataset.owner===owner&&ws.dataset.transfers===transfers},[active,String(count)],{timeout:120000}).catch(async err=>{console.log('Pending transfer',count,await page.locator('#artifact').innerText(),await page.locator('#toast').textContent());throw err})))
  let transferOffset=0
  await ownership(host,guest,0)
  await host.keyboard.press('Escape')
  console.log('transport state',await Promise.all([host,guest].map(page=>page.locator('#hint-extra').textContent())))
  await host.waitForFunction(()=>window.qaPeer?.connectionState==='connected',null,{timeout:15000}).catch(async error=>{
    for(const p of [host,guest])console.log(await p.evaluate(async()=>{let pc=window.qaPeer;return [isSecureContext,pc?.signalingState,pc?.iceConnectionState,pc?.iceGatheringState,...Array.from((await pc?.getStats())?.values()||[]).map(r=>[r.type,r.candidateType,r.state])]}))
    throw error
  })
  if(!secondBrowser && !process.env.QA_RUNNING_LOCAL_PORT){
  await Promise.all([host,guest].map(page=>page.evaluate(()=>window.__breachPeers.forEach(peer=>peer.close()))))
  await host.locator('#hint-extra').filter({hasText:/Private channel unavailable/i}).waitFor({timeout:10_000})
  await host.locator('#connect').click()
  await host.locator('#send-entity').waitFor()
  assert.equal(await host.locator('#send-entity').isDisabled(),false)
  await host.locator('#send-entity').click()
  await guest.getByRole('heading',{name:'Incoming entity'}).waitFor()
  await guest.locator('#accept-entity').click()
  transferOffset=1
  await ownership(guest,host,transferOffset)
  const retry=host.getByRole('button',{name:'Retry private channel'})
  if(await retry.count())await retry.click()
  const route=process.env.QA_FORCE_RELAY==='1'?/Private TURN-relayed channel ready/:/(Direct peer-to-peer|Private TURN-relayed) channel ready/
  const waitRoute=async page=>page.getByText(route).first().waitFor({timeout:25_000}).catch(async error=>{
    console.log('Private path diagnostics',await Promise.all([host,guest].map(p=>p.evaluate(async()=>{
      const peer=window.qaPeer,stats=peer?await peer.getStats():null
      return {hint:document.querySelector('#hint-extra')?.textContent,connection:peer?.connectionState,ice:peer?.iceConnectionState,
        channels:window.__breachPeers.map(pc=>[pc.connectionState,pc.iceConnectionState]),pairs:Array.from(stats?.values()||[]).filter(r=>r.type==='candidate-pair').map(r=>[r.state,r.nominated,r.selected,r.localCandidateId,r.remoteCandidateId])}
    }))))
    throw error
  })
  await guest.locator('#connect').click()
  await waitRoute(guest)
  await host.keyboard.press('Escape');await guest.keyboard.press('Escape')
  await host.locator('#connect').click()
  await host.locator('#request-entity').click()
  await guest.getByRole('heading',{name:'Entity requested'}).waitFor()
  await guest.locator('#grant-entity').click()
  transferOffset=2
  await ownership(host,guest,transferOffset)
  await host.keyboard.press('Escape');await guest.keyboard.press('Escape')
  }
  async function queueFile(page,name,buffer){
    const chooser=page.waitForEvent('filechooser')
    await page.locator('#choose-file').click()
    await (await chooser).setFiles({name,mimeType:'application/octet-stream',buffer})
    await page.locator('#toast').filter({hasText:`${name} is queued`}).waitFor()
  }
  async function stage(page,name,buffer,type='application/octet-stream'){
    const chooser=page.waitForEvent('filechooser')
    await page.locator('#choose-file').click()
    await (await chooser).setFiles({name,mimeType:type,buffer})
    await page.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor({timeout:45_000})
  }
  async function selectFile(page,file){
    const chooser=page.waitForEvent('filechooser')
    await page.locator('#choose-file').click()
    await (await chooser).setFiles(file)
  }
  async function drag(page,edge){
    const r=await page.locator('#entity').boundingBox(),y=r.y+r.height/2
    const startX=edge==='right'?r.x+r.width*.015:r.x+r.width*.985
    await page.mouse.move(startX,y);await page.mouse.down();await page.mouse.move(edge==='right'?r.x+r.width*.985:r.x+r.width*.015,y+8,{steps:12});await page.mouse.up()
  }
  async function touchDrag(page,edge){
    const r=await page.locator('#entity').boundingBox(),y=r.y+r.height/2
    const startX=edge==='right'?r.x+r.width*.015:r.x+r.width*.985,endX=edge==='right'?r.x+r.width*.985:r.x+r.width*.015
    const session=await page.context().newCDPSession(page)
    await page.evaluate(()=>{window.__touchType=null;document.querySelector('#entity').addEventListener('pointerdown',event=>window.__touchType=event.pointerType,{once:true})})
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:startX,y}]})
    for(let step=1;step<=12;step++)await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:startX+(endX-startX)*step/12,y:y+8*step/12}]})
    await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    await session.detach()
    assert.equal(await page.evaluate(()=>window.__touchType),'touch')
  }
  async function throwFile(sender,receiver,edge,count,move=drag){
    await move(sender,edge)
    await receiver.getByRole('heading',{name:'Incoming file'}).waitFor({timeout:15_000})
    await receiver.getByRole('button',{name:'Accept file'}).click()
    await ownership(receiver,sender,count)
    await receiver.locator('#artifact-state').filter({hasText:'INTEGRITY VERIFIED'}).waitFor({timeout:90_000})
    await sender.locator('#artifact-state').filter({hasText:'INTEGRITY VERIFIED · DELIVERED'}).waitFor({timeout:15_000})
    assert.equal(await receiver.locator('#workspace').getAttribute('data-payload'),'empty')
    assert.equal(await sender.locator('#workspace').getAttribute('data-payload'),'empty')
    console.log('Verified transfer',count,await receiver.locator('#artifact-name').textContent())
  }
  async function throwEntity(sender,receiver,edge,count,move=drag){
    await move(sender,edge)
    await receiver.getByRole('heading',{name:'Incoming entity'}).waitFor({timeout:15_000})
    await receiver.getByRole('button',{name:'Accept entity'}).click()
    await ownership(receiver,sender,count)
    assert.equal(await receiver.locator('#artifact').isHidden(),true)
    assert.equal(await receiver.locator('#workspace').getAttribute('data-payload'),'empty')
    assert.equal(await sender.locator('#workspace').getAttribute('data-payload'),'empty')
    console.log('Verified empty entity handoff',count)
  }
  async function requestEntity(requester,owner,count){
    await requester.locator('#connect').click()
    await requester.locator('#request-entity').click()
    await owner.getByRole('heading',{name:'Entity requested'}).waitFor({timeout:15_000})
    await owner.locator('#grant-entity').click()
    await ownership(requester,owner,count)
    await Promise.all([requester,owner].map(page=>page.keyboard.press('Escape')))
  }
  async function gestureThrow(page){
    await page.locator('#gestures').click()
    await page.locator('#activate-input').click()
    await page.waitForFunction(()=>window.handWorker && !document.querySelector('#dialog').open)
    await page.evaluate(()=>{
      let t=performance.now()
      function pose(x,pinch){
        const h=Array.from({length:21},()=>({x,y:.57}))
        h[0].y=.76
        for(const [n,i] of [5,9,13,17].entries()){
          const fx=x-.075+.05*n
          h[i]={x:fx,y:.59};h[i+1]={x:fx,y:.48};h[i+3]={x:fx,y:.37}
        }
        h[4]=pinch?h[8]:{x:x-.19,y:.55}
        window.handWorker.dispatchEvent(new MessageEvent('message',{data:{hands:[h],time:t+=50}}))
      }
      for(let i=0;i<10;i++)pose(.60,false)
      for(let i=0;i<6;i++)pose(.60,true)
      for(let i=1;i<=6;i++)pose(.60-i*.042,true)
      for(let i=0;i<4;i++)pose(.348,false)
    })
  }
  async function verifyDownload(page,expected){
    const downloadPromise=page.waitForEvent('download')
    await page.locator('#download-file').click()
    const download=await downloadPromise,stream=await download.createReadStream()
    const chunks=[];for await(const chunk of stream)chunks.push(chunk)
    assert.equal(hash(Buffer.concat(chunks)),hash(expected))
  }
  await throwEntity(host,guest,'right',1+transferOffset)
  await throwEntity(guest,host,'left',2+transferOffset,secondBrowser?drag:touchDrag)
  await requestEntity(guest,host,3+transferOffset)
  await requestEntity(host,guest,4+transferOffset)
  await stage(host,'proof-1mb.bin',one)
  assert.notEqual(await host.locator('#workspace').getAttribute('data-payload'),'empty')
  await queueFile(guest,'phone-outbox.bin',phoneFile)
  await drag(host,'right')
  await guest.getByRole('button',{name:'Decline'}).waitFor({timeout:15_000}).catch(async error=>{
    console.log('Missing incoming-file offer',await Promise.all([host,guest].map(page=>page.evaluate(()=>({
      hint:document.querySelector('#hint')?.textContent,extra:document.querySelector('#hint-extra')?.textContent,
      toast:document.querySelector('#toast')?.textContent,owner:document.querySelector('#workspace')?.dataset.owner,
      artifact:document.querySelector('#artifact-state')?.textContent,transfer:document.querySelector('#workspace')?.dataset.transfers
    })))))
    throw error
  })
  await guest.getByRole('button',{name:'Decline'}).click()
  await ownership(host,guest,4+transferOffset)
  await host.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor()
  await guest.locator('#hint').filter({hasText:/Queued · phone-outbox\.bin/}).waitFor()
  await throwFile(host,guest,'right',5+transferOffset,gestureThrow);await verifyDownload(guest,one)
  assert.match(await guest.locator('#received-meta').textContent(),/entity empty/)
  await guest.locator('#hint').filter({hasText:/Throw to send phone-outbox\.bin/}).waitFor()
  await throwFile(guest,host,'left',6+transferOffset);await verifyDownload(host,phoneFile)
  if(secondBrowser || process.env.QA_RUNNING_LOCAL_PORT){
    assert.deepEqual(errors,[])
    console.log('PASS empty handoffs, acknowledged requests, loaded reversals, SHA-256 integrity and checked downloads.',base)
  }else{
  const ten=Buffer.alloc(10*1024*1024);for(let i=0;i<ten.length;i++)ten[i]=(i*7+91)%251
  await stage(host,'archive-10mb.bin',ten)
  await throwFile(host,guest,'right',7+transferOffset);await verifyDownload(guest,ten)
  await stage(guest,'archive-10mb.bin',ten)
  await throwFile(guest,host,'left',8+transferOffset);await verifyDownload(host,ten)
  const hundred=Buffer.alloc(100*1024*1024);for(let i=0;i<hundred.length;i++)hundred[i]=(i*13+29)%251
  const hundredPath=join(tempDir,'original-100mb.bin')
  await writeFile(hundredPath,hundred)
  await selectFile(host,hundredPath)
  await host.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor({timeout:45_000})
  await throwFile(host,guest,'right',9+transferOffset);await verifyDownload(guest,hundred)
  await selectFile(guest,hundredPath)
  await guest.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor({timeout:45_000})
  await throwFile(guest,host,'left',10+transferOffset,secondBrowser?drag:touchDrag);await verifyDownload(host,hundred)
  const oversizedPath=join(tempDir,'too-large.bin')
  await writeFile(oversizedPath,Buffer.alloc(0))
  await truncate(oversizedPath,100*1024*1024+1)
  await selectFile(guest,oversizedPath)
  await guest.locator('#toast').filter({hasText:/accepts files up to 100 MB/i}).waitFor()
  // Reload after actual byte progress, then retry the retained original.
  await selectFile(host,hundredPath)
  await host.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor({timeout:45_000})
  await drag(host,'right');await guest.getByRole('button',{name:'Accept file'}).click()
  await guest.waitForFunction(()=>document.querySelector('#artifact-state').textContent.includes('MATERIALIZING') && parseInt(document.querySelector('#artifact-progress-text').textContent)>0)
  await guest.reload()
  await host.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor({timeout:25_000})
  await guest.getByText('DEVICES LINKED',{exact:true}).waitFor()
  await host.waitForFunction(()=>window.qaPeer.connectionState==='connected' && /private path/i.test(document.querySelector('#hint-extra').textContent))
  await throwFile(host,guest,'right',11+transferOffset);await verifyDownload(guest,hundred)
  const photo=await readFile('public/breach-preview.jpg')
  await stage(guest,'original.jpg',photo,'image/jpeg')
  await throwFile(guest,host,'left',12+transferOffset,secondBrowser?drag:touchDrag);await verifyDownload(host,photo)
  const original=await readFile('package.json')
  await stage(host,'manifest.json',original,'application/json')
  await host.evaluate(()=>{
    const send=RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send=function(frame){
      if(frame instanceof ArrayBuffer){new Uint8Array(frame)[12]^=1;RTCDataChannel.prototype.send=send}
      return send.call(this,frame)
    }
  })
  await drag(host,'right');await guest.locator('#accept-file').click()
  await host.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor()
  assert.equal(await guest.locator('#workspace').getAttribute('data-transfers'),String(12+transferOffset))
  await throwFile(host,guest,'right',13+transferOffset);await verifyDownload(guest,original)

  // Verify selected ICE candidate-pair type directly from WebRTC stats
  const selectedRoute=await host.evaluate(async()=>{
    const stats=await window.qaPeer.getStats()
    for(const report of stats.values()){
      if(report.type==='candidate-pair'&&report.state==='succeeded'&&(report.nominated||report.selected)){
        const local=stats.get(report.localCandidateId),remote=stats.get(report.remoteCandidateId)
        return {localType:local?.candidateType,remoteType:remote?.candidateType,protocol:local?.protocol}
      }
    }
    return null
  })
  assert.ok(selectedRoute,'Expected a succeeded nominated ICE candidate pair')
  if(process.env.QA_FORCE_RELAY==='1'){
    assert.ok(selectedRoute.localType==='relay'||selectedRoute.remoteType==='relay','Expected relay candidate in forced TURN mode, got '+JSON.stringify(selectedRoute))
  }
  console.log('Verified ICE stats',selectedRoute)

  // Multi-file batch: stage 3 -> remove 1 -> add 1 -> throw guest->host -> verify all 3 downloads
  const batchA=Buffer.alloc(320*1024);for(let i=0;i<batchA.length;i++)batchA[i]=(i*3+11)%251
  const batchDrop=Buffer.alloc(64*1024)
  const batchB=Buffer.alloc(480*1024);for(let i=0;i<batchB.length;i++)batchB[i]=(i*5+19)%251
  const batchC=Buffer.alloc(210*1024);for(let i=0;i<batchC.length;i++)batchC[i]=(i*11+37)%251
  await selectFile(guest,[
    {name:'batch-a.bin',mimeType:'application/octet-stream',buffer:batchA},
    {name:'remove-me.bin',mimeType:'application/octet-stream',buffer:batchDrop},
    {name:'batch-b.bin',mimeType:'application/octet-stream',buffer:batchB},
  ])
  await guest.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor({timeout:45_000})
  await guest.locator('#artifact-ext').filter({hasText:'3F'}).waitFor()
  const removeBtn=guest.locator('#artifact-list .artifact-item').filter({hasText:'remove-me.bin'}).locator('button')
  await removeBtn.click()
  await guest.locator('#artifact-ext').filter({hasText:'2F'}).waitFor()
  const addChooser=guest.waitForEvent('filechooser')
  await guest.locator('#add-files').click()
  await (await addChooser).setFiles([{name:'batch-c.bin',mimeType:'application/octet-stream',buffer:batchC}])
  await guest.locator('#artifact-ext').filter({hasText:'3F'}).waitFor()
  await touchDrag(guest,'left')
  await host.getByRole('heading',{name:'Incoming files (3)'}).waitFor({timeout:15_000})
  await host.getByRole('button',{name:'Accept 3 files'}).click()
  await ownership(host,guest,14+transferOffset)
  await host.locator('#artifact-state').filter({hasText:'INTEGRITY VERIFIED'}).waitFor({timeout:90_000})
  const downloadedBatch=[]
  host.on('download',dl=>downloadedBatch.push(dl))
  await host.locator('#download-all').click()
  await host.waitForFunction(()=>true)
  for(let i=0;i<25&&downloadedBatch.length<3;i++)await new Promise(r=>setTimeout(r,150))
  assert.equal(downloadedBatch.length,3)
  const expectedBatch=new Map([['batch-a.bin',hash(batchA)],['batch-b.bin',hash(batchB)],['batch-c.bin',hash(batchC)]])
  for(const dl of downloadedBatch){
    const chunks=[];for await(const chunk of await dl.createReadStream())chunks.push(chunk)
    assert.equal(hash(Buffer.concat(chunks)),expectedBatch.get(dl.suggestedFilename()))
  }
  console.log('Verified 3-file batch transfer, edit, and Download all')

  // Mid-batch interruption + partial resume without reload
  const res1=Buffer.alloc(256*1024);for(let i=0;i<res1.length;i++)res1[i]=(i*17+5)%251
  const res2=Buffer.alloc(32*1024*1024);for(let i=0;i<res2.length;i++)res2[i]=(i*19+41)%251
  await selectFile(host,[
    {name:'resume-1.bin',mimeType:'application/octet-stream',buffer:res1},
    {name:'resume-2.bin',mimeType:'application/octet-stream',buffer:res2},
  ])
  await host.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor({timeout:45_000})
  await drag(host,'right')
  await guest.getByRole('heading',{name:'Incoming files (2)'}).waitFor({timeout:15_000})
  await guest.getByRole('button',{name:'Accept 2 files'}).click()
  await guest.waitForFunction(()=>document.querySelector('#artifact-meta')?.textContent?.includes('File 2/2') && parseInt(document.querySelector('#artifact-progress-text')?.textContent||'0',10)>=5,null,{timeout:45_000})
  await guest.evaluate(()=>window.__breachSockets.forEach(s=>s.close()))
  await host.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor({timeout:25_000})
  await guest.getByText('DEVICES LINKED',{exact:true}).waitFor({timeout:25_000})
  await host.waitForFunction(()=>window.qaPeer?.connectionState==='connected'&&/private path/i.test(document.querySelector('#hint-extra')?.textContent||''),null,{timeout:25_000})
  await drag(host,'right')
  await guest.locator('.resume-banner').waitFor({timeout:15_000})
  await guest.getByRole('button',{name:'Accept 2 files'}).click()
  await ownership(guest,host,15+transferOffset)
  await guest.locator('#artifact-state').filter({hasText:'INTEGRITY VERIFIED'}).waitFor({timeout:90_000})
  const resumedDownloads=[]
  guest.on('download',dl=>resumedDownloads.push(dl))
  await guest.locator('#download-all').click()
  for(let i=0;i<25&&resumedDownloads.length<2;i++)await new Promise(r=>setTimeout(r,150))
  assert.equal(resumedDownloads.length,2)
  const expectedResume=new Map([['resume-1.bin',hash(res1)],['resume-2.bin',hash(res2)]])
  for(const dl of resumedDownloads){
    const chunks=[];for await(const chunk of await dl.createReadStream())chunks.push(chunk)
    assert.equal(hash(Buffer.concat(chunks)),expectedResume.get(dl.suggestedFilename()))
  }
  console.log('Verified mid-batch interruption and resumable completion')

  // Open-palm flick gesture throw (without pinching) from guest->host
  await guest.locator('#gestures').click()
  await guest.locator('#activate-input').click()
  await guest.waitForFunction(()=>window.handWorker && !document.querySelector('#dialog').open)
  await guest.evaluate(()=>{
    let t=performance.now()
    function openPose(x){
      const h=Array.from({length:21},()=>({x,y:.57}))
      h[0].y=.76
      for(const [n,i] of [5,9,13,17].entries()){
        const fx=x-.075+.05*n
        h[i]={x:fx,y:.59};h[i+1]={x:fx,y:.48};h[i+3]={x:fx,y:.37}
      }
      h[4]={x:x-.19,y:.55}
      window.handWorker.dispatchEvent(new MessageEvent('message',{data:{hands:[h],time:t+=45}}))
    }
    for(let i=0;i<7;i++)openPose(.40)
    openPose(.52);openPose(.66);openPose(.80)
  })
  await host.getByRole('heading',{name:'Incoming entity'}).waitFor({timeout:15_000})
  await host.getByRole('button',{name:'Accept entity'}).click()
  await ownership(host,guest,16+transferOffset)
  console.log('Verified open-palm flick gesture throw')

  // Empty 0-byte file transfer + cancel-and-retry + live ICE restart recovery
  const zeroFile=Buffer.alloc(0)
  await stage(host,'empty.txt',zeroFile,'text/plain')
  await throwFile(host,guest,'right',17+transferOffset);await verifyDownload(guest,zeroFile)

  // Live WebRTC non-destructive ICE restart triggered by network change while paired
  await Promise.all([host,guest].map(p=>p.evaluate(()=>{
    window.__iceRestartOfferCount=0
    window.__peerCountBefore=window.__breachPeers.length
    const origSetLocal=RTCPeerConnection.prototype.setLocalDescription
    RTCPeerConnection.prototype.setLocalDescription=function(desc){
      if(desc?.type==='offer')window.__iceRestartOfferCount++
      return origSetLocal.apply(this,arguments)
    }
  })))
  if(await guest.evaluate(()=>'connection' in navigator)){
    await guest.evaluate(()=>navigator.connection.dispatchEvent(new Event('change')))
    await host.waitForFunction(()=>window.__iceRestartOfferCount>=1,null,{timeout:10_000})
    assert.equal(await host.evaluate(()=>window.__breachPeers.length===window.__peerCountBefore),true)
    console.log('Verified non-destructive WebRTC ICE restart on network change')
  }

  // Mid-transfer cancel via #cancel-file then clean re-throw in the same direction
  const cancelTarget=Buffer.alloc(48*1024*1024);for(let i=0;i<cancelTarget.length;i++)cancelTarget[i]=(i*31+7)%251
  await stage(guest,'cancel-retry.bin',cancelTarget)
  await touchDrag(guest,'left')
  await host.getByRole('heading',{name:'Incoming file'}).waitFor({timeout:15_000})
  await host.getByRole('button',{name:'Accept file'}).click()
  await host.locator('#cancel-file').waitFor({timeout:15_000})
  await host.locator('#cancel-file').click()
  await guest.locator('#artifact-state').filter({hasText:'CONTAINED'}).waitFor({timeout:15_000})
  await throwFile(guest,host,'left',18+transferOffset,secondBrowser?drag:touchDrag);await verifyDownload(host,cancelTarget)
  console.log('Verified empty file + mid-transfer cancel and clean retry')

  // Host page reload symmetry + consecutive same-direction transfers (host->guest twice)
  const seq1=Buffer.from('BREACH consecutive transfer 1\n')
  const seq2=Buffer.from('BREACH consecutive transfer 2\n')
  await stage(host,'note-1.txt',seq1,'text/plain')
  await throwFile(host,guest,'right',19+transferOffset);await verifyDownload(guest,seq1)
  await (secondBrowser?drag:touchDrag)(guest,'left')
  await host.getByRole('heading',{name:'Incoming entity'}).waitFor({timeout:15_000})
  await host.getByRole('button',{name:'Accept entity'}).click()
  await ownership(host,guest,20+transferOffset)
  await host.reload()
  await host.waitForFunction(()=>document.getElementById('workspace')?.dataset.owner==='true' && window.qaPeer?.connectionState==='connected',null,{timeout:25_000})
  await stage(host,'note-2.txt',seq2,'text/plain')
  await throwFile(host,guest,'right',21+transferOffset);await verifyDownload(guest,seq2)
  console.log('Verified host reload recovery and consecutive same-direction transfers')

  // Verify gesture cursor visual feedback during one-hand camera control
  await host.locator('#gesture-cursor').waitFor({state:'attached'})
  await guest.locator('#cinema').click();await guest.locator('#exit-cinema').waitFor();await guest.keyboard.press('Escape')
  await guest.screenshot({path:'test-results/phone.png'})
  await guest.waitForFunction(()=>Number.parseInt(document.getElementById('fps').textContent,10)>0)
  const fps=await guest.locator('#fps').textContent()
  assert(await guest.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[])

  // Verify malformed & expired QR code recovery UI
  const badPage=await mobile.newPage()
  badPage.on('pageerror',error=>errors.push(error.message))
  await badPage.goto(base+'/#join=malformed-token')
  await badPage.locator('#issue-kicker').filter({hasText:'INVALID PAIRING URL'}).waitFor({timeout:10_000})
  await badPage.locator('#issue-dismiss').click()
  await badPage.locator('#issue-banner').waitFor({state:'hidden'})
  await badPage.goto(base+'/#join=expiredSession01.0123456789abcdef0123456789abcdef')
  await badPage.locator('#issue-kicker').filter({hasText:'EXPIRED PAIRING SESSION'}).waitFor({timeout:10_000})
  await badPage.locator('#issue-secondary').click()
  await badPage.locator('#display-code').waitFor({timeout:10_000})
  await badPage.close()

  const codeHost=await desktop.newPage(),codeGuest=await mobile.newPage()
  await Promise.all([codeHost,codeGuest].map(page=>page.on('pageerror',error=>errors.push(error.message))))
  await Promise.all([codeHost,codeGuest].map(page=>page.goto(base)))
  await codeHost.locator('#connect').click()
  await codeHost.locator('#display-code').waitFor()
  const firstCode=await codeHost.locator('#display-code').textContent()
  await codeHost.locator('#renew-qr').click()
  await codeHost.waitForFunction((prev)=>document.querySelector('#display-code')?.textContent && document.querySelector('#display-code')?.textContent!==prev,firstCode,{timeout:10_000})
  const pairingCode=await codeHost.locator('#display-code').textContent()
  await codeGuest.locator('#connect').click()
  await codeGuest.locator('#join-code-toggle').click()
  await codeGuest.locator('#join-code').fill(pairingCode)
  await codeGuest.locator('#join-code-btn').click()
  await codeHost.locator('#confirm-peer').waitFor()
  await codeHost.locator('#confirm-peer').click()
  await Promise.all([codeHost,codeGuest].map(page=>page.getByText('DEVICES LINKED',{exact:true}).waitFor()))
  assert.deepEqual(errors,[])
  console.log(`PASS empty and loaded handoffs, requests, bidirectional 1/10/100 MiB, SHA-256, corruption rejection, mid-stream retry, gestures, touch, mouse, desktop and phone layout (${fps}).`)
  }
}finally{await secondBrowser?.close();await browser?.close();if(tempDir)await rm(tempDir,{recursive:true,force:true});service?.kill('SIGTERM')}
