import './style.css'
import { Sculpture } from './sculpture'
import { FieldPhysics, InteractionRecorder, clamp, type Mode } from './physics'
import { Link, type Edge, type LinkView } from './link'
import { GestureInput, MotionInput, Soundscape } from './senses'
import { Panels, byId } from './dialogs'
import { icon } from './icons'
import { formatBytes, formatTime, materialFor, type TransferView } from './transfer'
import { deriveGuidance, type GestureState, type GuidanceAction } from './guidance'
import { FieldManual } from './manual'
import { initAnalytics, track } from './analytics'

document.querySelectorAll<HTMLElement>('[data-icon]').forEach(el=>{el.innerHTML=icon(el.dataset.icon!,Number(el.dataset.size)||18)})
const canvas=byId<HTMLCanvasElement>('entity'), field=byId('field'), workspace=byId('workspace')
const art=new Sculpture(canvas), physics=new FieldPhysics(), recorder=new InteractionRecorder(), audio=new Soundscape()
const reduced=matchMedia('(prefers-reduced-motion: reduce)'), touch=matchMedia('(pointer: coarse)')
const modeButtons=Array.from(document.querySelectorAll<HTMLButtonElement>('[data-mode]'))
let toastTimer=0, cinemaTimer=0, interacted=false, cinema=false, guideStart=0, guideStep=-1
let gestureDrag=false, fromX=0, fromY=0, rigX=0, rigY=0, activeFrames=0, lastSample=performance.now()
let pointerVelocity={x:0,y:0}, previousPointer={x:0,y:0,t:0}, multiDistance=0, multiAngle=0
const pointers=new Map<number,{x:number,y:number}>()
let hello = !reduced.matches && !location.hash
physics.intro=hello?1.5:0
byId('skip').hidden=!hello
workspace.dataset.renderer=art.mode

function notify(message:string){
  const el=byId('toast');el.textContent=message;el.classList.add('show')
  clearTimeout(toastTimer);toastTimer=window.setTimeout(()=>el.classList.remove('show'),2900)
}
function vibrate(ms:number|number[]){if(navigator.userActivation?.hasBeenActive)navigator.vibrate?.(ms)}
function clearGrip(){
  if(physics.held)physics.release()
  pointers.clear();gestureDrag=false;multiDistance=0
}
function skip(){hello=false;physics.intro=0;byId('skip').hidden=true}
function active(){return link.view.active&&!link.view.transferring}
function startInteraction(x:number,y:number){
  if(!active()||physics.launch)return false
  skip();interacted=true;recorder.begin(performance.now());physics.begin(x,y);audio.cue('grab');vibrate(8)
  return true
}
function finishInteraction(vx:number,vy:number){
  if(physics.held){physics.release(vx,vy);audio.cue('release');recorder.release(performance.now())}
}
function mode(value:Mode){
  if(!active())return
  physics.setMode(value);interacted=true
  if(value==='fragment'){audio.cue('fragment');vibrate([9,25,12])}
  else audio.cue('release')
  renderModes()
}
function renderModes(){
  modeButtons.forEach(b=>{
    const selected=b.dataset.mode===physics.mode
    b.classList.toggle('selected',selected);b.setAttribute('aria-pressed',String(selected));b.disabled=!active()
  })
}
function edgeNear(x:number,y:number,edge:Edge){return ({right:x,left:-x,top:-y,bottom:y})[edge]>.92}
function sendEntity(){
  if(!active()||!link.view.paired||physics.launch)return
  if(link.view.file.phase==='hashing'){notify('Preparing the file’s integrity seal…');return}
  if(link.hasOutboundFile&&!link.transferReady){notify(link.view.file.connection==='unavailable'?'Private channel unavailable. Open Device link to retry; check Wi-Fi, VPN/firewall, or TURN configuration.':'Private channel opening. Keep both screens awake and try again when ready.');return}
  if(!link.signalingReady){notify('The device link is reconnecting. Wait a moment, then try again.');return}
  clearGrip();physics.startLaunch(link.view.edge);recorder.release(performance.now())
  audio.cue('transfer');vibrate(14)
}
function ascend(){
  if(!active()||!link.view.transfers)return
  clearGrip();skip();physics.setMode('suspend');physics.ascend=5;audio.cue('ascend');cinemaOn(true);renderModes()
}
let panels:Panels
const link=new Link({
  onAnalytics:track,
  onChange(view){displayLink(view)},
  onReceive(state,edge,reason){clearGrip();recorder.stop();skip();physics.receive(state,edge,reason==='transfer');if(reason==='transfer'){physics.triggerBatchArrival(link.view.receivedFiles.length);audio.cue('arrive');vibrate([12,22,18]);notify(link.view.receivedFiles.length>1?`${link.view.receivedFiles.length} files received and separated. This screen holds the entity.`:'Transfer received. This screen holds the entity.')}renderModes()},
  onIncomingFile(file,files){panels.openIncoming(file,files)},
  onIncomingEntity(tx){panels.openIncomingEntity(tx)},
  onEntityRequest(tx){panels.openEntityRequest(tx)},
  onError(message){notify(message);if(panels.current==='pair')panels.status(message)}
})
const gestureCursor=byId('gesture-cursor')
let gestureState:GestureState={phase:'off',calibrated:false,error:null},lastGuideSig=''
function setGestureState(patch:Partial<GestureState>){
  const next={...gestureState,...patch}
  if(next.phase===gestureState.phase&&next.calibrated===gestureState.calibrated&&next.error===gestureState.error)return
  gestureState=next
  renderGuidance()
}
function runGuidanceAction(action?:GuidanceAction){
  if(action==='connect')panels.open('pair')
  else if(action==='choose-files')byId<HTMLInputElement>('file-input').click()
  else if(action==='gestures')panels.open('gestures')
  else if(action==='request-entity')link.requestEntity()
  else if(action==='send-entity')sendEntity()
  else if(action==='restart-ice')link.restartIce()
  else if(action==='retry-channel')link.retryPeer()
  else if(action==='open-code')panels.openCodeEntry()
  else if(action==='new-qr')panels.open('pair')
  else if(action==='download'){if(link.view.receivedFiles.length>1)void link.downloadAllReceived();else link.downloadReceived(0)}
}
function renderGuidance(){
  const cue=deriveGuidance({link:link.view,gesture:gestureState,motionActive:motion.active})
  manual?.syncState(link.view,gestureState)
  const sig=[cue.stage,cue.tone,cue.message,cue.actionLabel||'',cue.action||''].join('|')
  if(sig===lastGuideSig)return
  lastGuideSig=sig
  const box=byId('live-guide'),stage=byId('guide-stage'),text=byId('guide-text'),btn=byId<HTMLButtonElement>('guide-action')
  box.hidden=false;box.dataset.tone=cue.tone
  stage.textContent=cue.stage;text.textContent=cue.message
  if(cue.actionLabel&&cue.action){
    btn.hidden=false;btn.textContent=cue.actionLabel;btn.onclick=()=>runGuidanceAction(cue.action)
  }else{btn.hidden=true;btn.onclick=null}
}
function setCursor(x:number,y:number,pinch:boolean){
  gestureCursor.hidden=false
  gestureCursor.style.left=clamp(x*.5+.5,0.03,0.97)*100+'%'
  gestureCursor.style.top=clamp(y*.5+.5,0.03,0.97)*100+'%'
  gestureCursor.dataset.pinch=String(pinch)
}
const gestures=new GestureInput({
  cameraEnabled(){track('camera_enabled')},
  status(message){
    if(message.startsWith('Allow camera'))setGestureState({phase:'requesting-permission',calibrated:false,error:null})
    else if(message.startsWith('Loading the local'))setGestureState({phase:'loading-tracker',calibrated:false,error:null})
    else if(message.startsWith('Hold an open palm'))setGestureState({phase:'calibrating',calibrated:false,error:null})
    else if(message.startsWith('Calibrated.'))setGestureState({phase:'ready',calibrated:true,error:null})
    else if(/disconnected|stopped/i.test(message))setGestureState({phase:'error',calibrated:false,error:message})
    if(panels.current==='gestures')panels.status(message);else notify(message)
  },
  grab(x,y){setGestureState({phase:'pinching',calibrated:true,error:null});setCursor(x,y,true);if(!pointers.size&&startInteraction(physics.state.x,physics.state.y)){track('gesture_detected');gestureDrag=true;fromX=x;fromY=y;rigX=physics.state.x;rigY=physics.state.y}},
  move(x,y,stretch){setCursor(x,y,true);if(!gestureDrag||!active())return;physics.target={x:clamp(rigX+(x-fromX)*1.45,-1.15,1.15),y:clamp(rigY+(y-fromY)*1.45,-1.15,1.15),stretch};if(link.view.paired&&edgeNear(physics.target.x,physics.target.y,link.view.edge))sendEntity()},
  release(vx,vy){
    gestureCursor.dataset.pinch='false'
    setGestureState({phase:gestureState.calibrated?'ready':'calibrating',error:null})
    if(gestureDrag){
      const toward={left:-vx,right:vx,top:-vy,bottom:vy}[link.view.edge]
      if(toward>0.65)sendEntity()
      else finishInteraction(vx,vy)
    }
    gestureDrag=false
  },
  hover(x,y){
    setGestureState({phase:'ready',calibrated:true,error:null})
    setCursor(x,y,false)
    if(!gestureDrag&&!pointers.size&&active()&&!physics.held){
      physics.impact={x:clamp((x-physics.state.x)*2,-1,1),y:clamp((y-physics.state.y)*2,-1,1)}
      physics.ripple=Math.max(physics.ripple,.20)
    }
  },
  flick(vx,vy){
    gestureCursor.dataset.pinch='false'
    setGestureState({phase:gestureState.calibrated?'ready':'calibrating',error:null})
    if(!active())return
    track('gesture_detected')
    const toward={left:-vx,right:vx,top:-vy,bottom:vy}[link.view.edge]
    if(link.view.paired&&toward>1.1){sendEntity();return}
    physics.state.vx=clamp(vx*0.8,-3,3);physics.state.vy=clamp(vy*0.8,-3,3);physics.ripple=.6
  },
  fragment(){if(active()){mode(physics.mode==='fragment'?'sculpt':'fragment');track('gesture_detected')}},
  stopped(){gestureDrag=false;gestureCursor.hidden=true;if(gestureState.phase!=='error')setGestureState({phase:'off',calibrated:false,error:null});refreshInputs()}
})
const motion=new MotionInput({
  status(message){if(panels.current==='motion')panels.status(message);else notify(message)},
  gravity(x,y,spin){physics.gravity={x,y,spin}},
  shake(){if(active()){physics.disturb();audio.cue('fragment');vibrate(16)}},stopped(){refreshInputs()}
})
let manual:FieldManual
panels=new Panels(link,gestures,motion,{
  send:sendEntity,
  ascend,
  cinema:()=>cinemaOn(true),
  manual:()=>manual.open(),
  onGestureStarting:()=>setGestureState({phase:'requesting-permission',calibrated:false,error:null}),
  onGestureError:(msg)=>setGestureState({phase:'error',calibrated:false,error:msg}),
  notify,
  refresh:refreshInputs,
})
manual=new FieldManual(byId('field-manual'),{
  onOpen:()=>track('tutorial_opened'),
  onComplete:()=>track('tutorial_completed'),
  onConnect:()=>panels.open('pair'),
  onChooseFiles:()=>byId<HTMLInputElement>('file-input').click(),
  onEnableGestures:()=>panels.open('gestures'),
  onClose:()=>renderGuidance(),
})
let lastPayload='',lastTransferProgress=-1
function transferLabel(file:TransferView){
  if(file.phase==='hashing')return 'SEALING SHA-256'
  if(file.phase==='ready')return 'CONTAINED · READY TO THROW'
  if(file.phase==='awaiting')return file.direction==='send'?'THROWN · AWAITING ACCEPTANCE':'INCOMING · REVIEW REQUIRED'
  if(file.phase==='sending')return 'THROW IN PROGRESS · RECEIVER CONFIRMED'
  if(file.phase==='receiving')return 'MATERIALIZING · RECEIVER CONFIRMED'
  if(file.phase==='verifying')return 'VERIFYING ORIGINAL SHA-256'
  if(file.phase==='complete')return file.direction==='receive'?'INTEGRITY VERIFIED · ARRIVED':'INTEGRITY VERIFIED · DELIVERED'
  if(file.phase==='failed')return 'TRANSFER RECOVERABLE'
  if(file.phase==='cancelled')return 'TRANSFER CANCELLED'
  return 'AWAITING MATTER'
}
function renderList(container:HTMLElement, items:{name:string;size:number;status?:string;stateClass?:string;actionLabel?:string;actionArg?:string}[]){
  container.replaceChildren()
  if(!items.length){container.hidden=true;return}
  container.hidden=false
  for(const item of items){
    const row=document.createElement('div')
    row.className='artifact-item'+(item.stateClass?' '+item.stateClass:'')
    const name=document.createElement('span')
    name.className='artifact-item-name'
    name.textContent=item.name
    const meta=document.createElement('span')
    meta.className='artifact-item-meta'
    meta.textContent=item.status?item.status+' · '+formatBytes(item.size):formatBytes(item.size)
    row.append(name,meta)
    if(item.actionLabel&&item.actionArg!=null){
      const btn=document.createElement('button')
      btn.type='button'
      btn.textContent=item.actionLabel
      btn.dataset.arg=item.actionArg
      row.append(btn)
    }
    container.append(row)
  }
}
function displayFile(view:LinkView){
  const file=view.file, payload=view.payload, receivedFiles=view.receivedFiles
  const queued=view.queuedFiles
  const hasQueued=!view.active&&queued.length>0&&['empty','complete','cancelled'].includes(file.phase)
  const staged=view.stagedFiles
  const activeFiles=hasQueued?queued:(file.batch?.files||staged||(file.file?[file.file]:[]))
  const meta=hasQueued?queued[0]:file.file
  const artifact=byId('artifact')
  artifact.hidden=!meta&&!receivedFiles.length
  const totalPayloadSize=staged.reduce((s,f)=>s+f.size,0)
  const payloadId=payload?staged.map(f=>f.id).join(',')+':'+totalPayloadSize:''
  if(payloadId!==lastPayload){
    lastPayload=payloadId
    if(payload)physics.setPayload(totalPayloadSize||payload.size,materialFor(payload.type,payload.name),staged.length||1)
    else physics.clearPayload()
  }
  const multiStage=activeFiles.length>1
  const redundantReceipt=file.phase==='complete'&&file.direction==='receive'&&view.receivedFiles.length>0&&!hasQueued&&!staged.length
  const crest=byId('artifact-ext').parentElement!,copy=byId('artifact-name').parentElement!
  crest.hidden=!meta;copy.hidden=!meta
  byId('artifact-ext').textContent=multiStage?String(activeFiles.length)+'F':(meta?.extension||'FILE')
  byId('artifact-state').textContent=hasQueued?`QUEUED · ${queued.length} ${queued.length===1?'FILE':'FILES'}`:transferLabel(file)
  const totalActiveSize=activeFiles.reduce((s,f)=>s+f.size,0)
  byId('artifact-name').textContent=!meta?'':multiStage?`${activeFiles.length} files · ${formatBytes(totalActiveSize)}`:meta.name
  const rate=file.speed>0?formatBytes(file.speed)+'/s':''
  const eta=file.eta==null?'': ' · '+formatTime(file.eta)+' remaining'
  const fileStep=multiStage&&['sending','receiving','verifying'].includes(file.phase)&&file.file?`File ${file.batchIndex+1}/${activeFiles.length}: ${file.file.name} · `:''
  byId('artifact-meta').textContent=!meta?'':hasQueued?'Ready to absorb when entity returns':file.phase==='complete'?formatBytes(totalActiveSize)+' · SHA-256 verified · entity empty':file.error||fileStep+formatBytes(totalActiveSize)+(rate?' · '+rate+eta:'')
  const editableStage=hasQueued||(file.phase==='ready'&&view.active&&staged.length>0)
  byId('stage-actions').hidden=!editableStage
  const listEl=byId('artifact-list')
  if(editableStage&&(activeFiles.length>1||hasQueued||staged.length===1)){
    renderList(listEl,editableStage?activeFiles.map(f=>({name:f.name,size:f.size,actionLabel:'×',actionArg:f.id})):[])
  }else if(multiStage&&['awaiting','sending','receiving','verifying'].includes(file.phase)){
    renderList(listEl,activeFiles.map((f,idx)=>({
      name:f.name,
      size:f.size,
      stateClass:idx<file.batchIndex?'done':idx===file.batchIndex?'active':'',
      status:idx<file.batchIndex?'Verified':idx===file.batchIndex?(file.phase==='verifying'?'Verifying':Math.round(file.fileProgress*100)+'%'):'Queued',
    })))
  }else{
    listEl.hidden=true
  }
  const hasReceived=receivedFiles.length>0
  byId('received-file').hidden=!hasReceived
  byId('received-file').classList.toggle('compact-receipt',redundantReceipt)
  const receivedTotal=receivedFiles.reduce((s,f)=>s+f.size,0)
  byId('received-name').textContent=receivedFiles.length>1?`${receivedFiles.length} files received`:(receivedFiles[0]?.name||'')
  byId('received-meta').textContent=hasReceived?formatBytes(receivedTotal)+' · SHA-256 verified · entity empty':''
  renderList(byId('received-list'),receivedFiles.length>1?receivedFiles.map((f,i)=>({name:f.name,size:f.size,actionLabel:'Save',actionArg:String(i)})):[])
  byId('download-file').hidden=receivedFiles.length!==1
  byId('download-all').hidden=receivedFiles.length<=1
  const live=['hashing','awaiting','sending','receiving','verifying'].includes(file.phase)
  byId('artifact-progress').hidden=!live
  byId('artifact-progress-fill').style.width=Math.round(file.progress*100)+'%'
  byId('artifact-progress-text').textContent=file.phase==='hashing'?'Preparing integrity seal':Math.round(file.progress*100)+'% · '+(rate||'receiver confirmation pending')
  byId('preview-file').hidden=receivedFiles.length!==1||!link.canPreview
  byId('share-file').hidden=!link.canShare
  if(file.direction==='receive'&&['receiving','verifying'].includes(file.phase)){
    physics.setReconstruction(file.progress);lastTransferProgress=file.progress
  }else if(lastTransferProgress!==-1){physics.setReconstruction(null);lastTransferProgress=-1}
}
function displayLink(view:LinkView){
  displayFile(view)
  byId('cancel-file').hidden=!['awaiting','sending','receiving','verifying'].includes(view.file.phase)
  if(panels.current==='incoming' && view.file.phase!=='awaiting')panels.close()
  const labels={solo:'LOCAL SESSION',connecting:'CONNECTING',waiting:'LINK OPEN',paired:'DEVICES LINKED',reconnecting:'RECONNECTING',error:'LOCAL SESSION'}
  byId('session-label').textContent=labels[view.status]
  byId('session-label').parentElement!.dataset.status=view.status
  const routeLabel=byId('route-label')
  routeLabel.hidden=!view.paired
  routeLabel.textContent=view.file.connection==='relayed'?'TURN RELAY':view.file.connection==='direct'?'DIRECT P2P':view.file.connection==='connecting'?'CONNECTING':view.file.connection==='unavailable'?'OFFLINE':'ROUTE PENDING'
  routeLabel.dataset.quality=view.file.connection
  byId('connect').querySelector('span')!.textContent=view.paired?'Device link':view.self?'Session link':'Connect device'
  workspace.dataset.owner=String(view.active);workspace.dataset.transfers=String(view.transfers)
  workspace.dataset.payload=view.payload?.id||'empty'
  workspace.classList.toggle('linked',view.paired||!!view.transfers)
  const incoming=view.file.direction==='receive'&&['receiving','verifying'].includes(view.file.phase)
  byId('away').hidden=view.active||incoming||view.status==='error'
  byId('away-title').textContent=view.transferring?(view.file.direction==='receive'?'Receiving matter':'In transit'):view.status==='reconnecting'?'Peer disconnected':view.status==='connecting'?'Joining session':'Peer has the entity'
  byId('away-hint').textContent=view.paired?(view.file.connection==='relayed'?'TURN relay · encrypted':'Paired edge · '+view.edge):view.status==='reconnecting'?'Waiting for peer to return (state preserved).':'Connecting to signaling relay.'
  byId('away-request').hidden=!(view.paired&&!view.active&&!view.transferring&&!view.entityPending&&!view.entityRequesting)
  if(view.confirmation){
    byId('away-title').textContent='Pairing code · '+view.confirmation
    byId('away-hint').textContent='Confirm this code on the other screen.'
    if(view.self==='host' && panels.current!=='pair')panels.open('pair')
  }
  const issueBanner=byId('issue-banner'),issuePrimary=byId<HTMLButtonElement>('issue-primary'),issueSecondary=byId<HTMLButtonElement>('issue-secondary')
  const issue=view.issue
  issueBanner.hidden=!issue
  if(issue){
    const kickers={
      'website-unreachable':'WEBSITE / NETWORK OFFLINE',
      'invalid-link':'INVALID PAIRING URL',
      'expired-session':'EXPIRED PAIRING SESSION',
      'signaling-unavailable':'SIGNALING UNAVAILABLE',
      'peer-disconnected':'PEER DISCONNECTED',
      'webrtc-failed':'WEBRTC NEGOTIATION FAILED',
      'channel-unavailable':'TRANSFER CHANNEL UNAVAILABLE',
    }
    byId('issue-kicker').textContent=kickers[issue.kind]
    byId('issue-title').textContent=issue.title
    byId('issue-detail').textContent=issue.detail
    issueSecondary.hidden=true
    if(issue.kind==='expired-session'||issue.kind==='invalid-link'){
      issuePrimary.textContent='Enter pairing code'
      issuePrimary.onclick=()=>panels.openCodeEntry()
      issueSecondary.hidden=false
      issueSecondary.textContent='New QR session'
      issueSecondary.onclick=()=>panels.open('pair')
    }else if(issue.kind==='webrtc-failed'){
      issuePrimary.textContent='Restart ICE'
      issuePrimary.onclick=()=>link.restartIce()
      issueSecondary.hidden=false
      issueSecondary.textContent='Retry private channel'
      issueSecondary.onclick=()=>link.retryPeer()
    }else if(issue.kind==='channel-unavailable'){
      issuePrimary.textContent='Retry private channel'
      issuePrimary.onclick=()=>link.retryPeer()
      issueSecondary.hidden=false
      issueSecondary.textContent='Restart ICE'
      issueSecondary.onclick=()=>link.restartIce()
    }else{
      issuePrimary.textContent='Retry connection'
      issuePrimary.onclick=()=>{link.dismissIssue();panels.open('pair')}
    }
  }
  byId('transfer-edge').hidden=!view.paired;byId('transfer-edge').dataset.edge=view.edge
  byId('reset').toggleAttribute('disabled',!view.active)
  if(!view.active){clearGrip();recorder.stop();physics.launch=null}
  if(view.paired&&!view.transferring){
    byId('hint').textContent=view.active?'Throw to the '+view.edge+' edge':'Awaiting entity'
    byId('hint-extra').textContent=view.active?({direct:'Direct private path',relayed:'TURN-relayed private path',unknown:'Encrypted path · route pending',connecting:'Private channel opening',unavailable:'Private channel unavailable'}[view.file.connection]):view.entityRequesting?'Request sent · waiting for peer':'Session linked'
  }else defaultHints()
  if(view.queuedFileName){
    byId('hint').textContent=view.active?'Throw to send '+view.queuedFileName:'Queued · '+view.queuedFileName
    byId('hint-extra').textContent=view.active?'Files ready when you are':'Tap Request entity or wait for your turn'
  }else if(view.entityRequesting){
    byId('hint').textContent='Requesting the entity'
    byId('hint-extra').textContent='Waiting for peer acknowledgment'
  }else if(view.entityPending){
    byId('hint').textContent=view.entityPending==='offer'?'Entity handoff in progress':'Entity request needs acknowledgment'
    byId('hint-extra').textContent='Confirm in the device link dialog'
  }
  renderModes();panels.renderPair();renderGuidance()
}
function defaultHints(){
  byId('hint').textContent='Drag to sculpt';byId('hint-extra').textContent=touch.matches?'Pinch to stretch':'Scroll to rotate'
}
function refreshInputs(){
  for(const [id,on] of [['gestures',gestures.active],['motion',motion.active],['sound',audio.active]] as const){
    byId(id).classList.toggle('active',on);byId(id).setAttribute('aria-pressed',String(on))
  }
  byId('sound').querySelector('i')!.innerHTML=icon(audio.active?'sound':'mute')
  byId('sound').querySelector('span')!.textContent=audio.active?'Sound on':'Sound off'
  byId('motion').hidden=!touch.matches&&!navigator.maxTouchPoints
}
function normalized(e:PointerEvent){const b=canvas.getBoundingClientRect();return {x:(e.clientX-b.left)*2/b.width-1,y:(e.clientY-b.top)*2/b.height-1}}
function multi(){
  const [p,q]=[...pointers.values()]
  return {distance:Math.hypot(q.x-p.x,q.y-p.y),angle:Math.atan2(q.y-p.y,q.x-p.x),x:(p.x+q.x)/2,y:(p.y+q.y)/2}
}
canvas.addEventListener('pointerdown',e=>{
  if(e.button!==0||!active()||physics.launch||pointers.size>=2)return
  e.preventDefault();const p=normalized(e)
  if(!pointers.size){
    if(!startInteraction(physics.state.x,physics.state.y))return
    fromX=p.x;fromY=p.y;rigX=physics.state.x;rigY=physics.state.y
    previousPointer={...p,t:e.timeStamp};pointerVelocity={x:0,y:0}
  }
  pointers.set(e.pointerId,p);canvas.setPointerCapture(e.pointerId)
  if(pointers.size===2){const q=multi();multiDistance=q.distance;multiAngle=q.angle;fromX=q.x;fromY=q.y;rigX=physics.state.x;rigY=physics.state.y}
})
canvas.addEventListener('pointermove',e=>{
  if(!active()||physics.launch)return
  const p=normalized(e)
  if(!pointers.has(e.pointerId)){
    if(e.pointerType==='mouse'&&!physics.held){
      physics.impact={x:clamp((p.x-physics.state.x)*2,-1,1),y:clamp((p.y-physics.state.y)*2,-1,1)}
      const near=Math.max(0,1-Math.hypot((p.x-physics.state.x)*1.6,p.y-physics.state.y)*2)
      physics.ripple=Math.max(physics.ripple,near*.24)
    }
    return
  }
  pointers.set(e.pointerId,p)
  let x=p.x,y=p.y,stretch=0
  if(pointers.size===2){
    const q=multi();x=q.x;y=q.y;stretch=clamp(Math.abs(q.distance-multiDistance)*2,0,1)
    const da=q.angle-multiAngle;physics.state.angle+=Math.atan2(Math.sin(da),Math.cos(da));multiAngle=q.angle
  }
  const dt=Math.max(.008,(e.timeStamp-previousPointer.t)/1000)
  pointerVelocity={x:clamp((x-previousPointer.x)/dt,-5,5),y:clamp((y-previousPointer.y)/dt,-5,5)}
  previousPointer={x,y,t:e.timeStamp}
  physics.target={x:clamp(rigX+x-fromX,-1.16,1.16),y:clamp(rigY+y-fromY,-1.16,1.16),stretch}
  physics.ripple=Math.max(.23,physics.ripple)
  if(link.view.paired&&edgeNear(x,y,link.view.edge)&&edgeNear(physics.target.x*1.22,physics.target.y*1.22,link.view.edge))sendEntity()
})
function pointerEnd(e:PointerEvent){
  if(!pointers.delete(e.pointerId))return
  if(pointers.size){
    const p=[...pointers.values()][0];fromX=p.x;fromY=p.y;rigX=physics.state.x;rigY=physics.state.y;multiDistance=0;previousPointer={...p,t:e.timeStamp};return
  }
  const fresh=e.type!=='pointercancel'&&e.timeStamp-previousPointer.t<95
  finishInteraction(fresh?pointerVelocity.x:0,fresh?pointerVelocity.y:0)
}
for(const event of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(event,e=>pointerEnd(e as PointerEvent))
canvas.addEventListener('wheel',e=>{if(!active())return;e.preventDefault();skip();physics.state.spin=clamp(physics.state.spin+(e.deltaY+e.deltaX)*.012,-4,4);physics.ripple=.25;interacted=true},{passive:false})
function cinemaAwake(){
  document.body.classList.remove('quiet');clearTimeout(cinemaTimer)
  if(cinema)cinemaTimer=window.setTimeout(()=>document.body.classList.add('quiet'),2400)
}
function cinemaOn(on:boolean){
  cinema=on;document.body.classList.toggle('cinema',on);byId('exit-cinema').hidden=!on;byId('cinema-strip').hidden=!on
  if(!on){guideStart=0;byId('cue').hidden=true;recorder.stop();byId('cinema').focus()}
  else {skip();byId('exit-cinema').focus({preventScroll:true})}
  cinemaAwake()
}
document.addEventListener('pointermove',cinemaAwake,{passive:true});document.addEventListener('pointerdown',cinemaAwake,{passive:true})
byId('connect').onclick=()=>panels.open('pair');byId('gestures').onclick=()=>panels.open('gestures')
byId('motion').onclick=()=>panels.open('motion');byId('notes').onclick=()=>panels.open('notes')
const fileInput=byId<HTMLInputElement>('file-input')
async function chooseFiles(files:FileList|File[]|undefined){
  const list=files?Array.from(files):[]
  if(!list.length)return
  const label=list.length===1?list[0].name:`${list.length} files`
  try{
    const state=await link.stageFiles(list,'append')
    notify(state==='queued'?label+' is queued until this screen can send.':state==='superseded'?'A newer selection replaced '+label+'.':`The entity absorbed ${label}. Pair a device and throw it.`)
  }
  catch(error){notify(error instanceof Error?error.message:'The files could not be prepared.')}
  finally{fileInput.value=''}
}
byId('choose-file').onclick=()=>fileInput.click()
byId('add-files').onclick=()=>fileInput.click()
byId('clear-files').onclick=()=>link.clearFile()
byId('away-request').onclick=()=>link.requestEntity()
byId('issue-dismiss').onclick=()=>link.dismissIssue()
byId('artifact-list').onclick=(e)=>{
  const btn=(e.target as HTMLElement).closest('button[data-arg]') as HTMLButtonElement|null
  if(btn?.dataset.arg)link.removeStagedFile(btn.dataset.arg)
}
byId('received-list').onclick=(e)=>{
  const btn=(e.target as HTMLElement).closest('button[data-arg]') as HTMLButtonElement|null
  if(btn?.dataset.arg!=null)link.downloadReceived(Number(btn.dataset.arg))
}
fileInput.onchange=()=>void chooseFiles(fileInput.files||undefined)
workspace.addEventListener('dragover',event=>{event.preventDefault();if(!link.view.transferring)workspace.classList.add('drop-active')})
workspace.addEventListener('dragleave',event=>{if(event.relatedTarget instanceof Node&&workspace.contains(event.relatedTarget))return;workspace.classList.remove('drop-active')})
workspace.addEventListener('drop',event=>{event.preventDefault();workspace.classList.remove('drop-active');void chooseFiles(event.dataTransfer?.files)})
byId('download-file').onclick=()=>link.downloadReceived(0)
byId('download-all').onclick=()=>void link.downloadAllReceived()
byId('cancel-file').onclick=()=>link.cancelTransfer()
byId('preview-file').onclick=()=>link.previewReceived(0)
byId('share-file').onclick=()=>void link.shareReceived()
byId('cinema').onclick=()=>cinemaOn(true);byId('exit-cinema').onclick=()=>cinemaOn(false)
byId('open-manual').onclick=()=>manual.open()
byId('skip').onclick=skip
byId('reset').onclick=()=>{if(active()){clearGrip();skip();physics.reset();recorder.stop();renderModes();audio.cue('release');notify('Entity restored to equilibrium.')}}
byId('sound').onclick=async()=>{try{if(audio.active)audio.stop();else{await audio.start();audio.cue('arrive')}refreshInputs()}catch(e){notify((e as Error).message)}}
for(const b of modeButtons)b.onclick=()=>mode(b.dataset.mode as Mode)
const replay=byId<HTMLButtonElement>('replay')
replay.onclick=()=>{if(recorder.ready&&active()&&!link.view.self){recorder.play(performance.now());audio.cue('release');cinemaAwake()}}
byId('guide').onclick=()=>{
  if(guideStart){guideStart=0;byId('cue').hidden=true;byId('guide').innerHTML=icon('play')+'15s capture guide';return}
  guideStart=performance.now();guideStep=-1
  byId('guide').innerHTML=icon('close')+'Stop guide'
  if(active()&&!reduced.matches)physics.intro=1.5
}
function guide(t:number){
  if(!guideStart)return
  const elapsed=(t-guideStart)/1000
  if(elapsed>=15){guideStart=0;byId('cue').hidden=true;byId('guide').innerHTML=icon('play')+'15s capture guide';return}
  const step=elapsed<3?0:elapsed<6?1:elapsed<10?2:elapsed<13?3:4
  if(step===guideStep)return
  guideStep=step
  const cued=['Frame the awakening','Pinch and move the entity','Pass the entity to the paired screen','Tilt the receiving phone','BREACH · APS LABS'][step]
  byId('cue').innerHTML='<small>CAPTURE GUIDE · '+['00–03','03–06','06–10','10–13','13–15'][step]+' S</small>'+cued;byId('cue').hidden=false
}
let secret=''
document.addEventListener('keydown',e=>{
  if(e.repeat&&e.key!=='ArrowLeft'&&e.key!=='ArrowRight'&&e.key!=='ArrowUp'&&e.key!=='ArrowDown')return
  if(e.ctrlKey||e.metaKey||e.altKey||byId<HTMLDialogElement>('dialog').open)return
  if(e.key==='Escape'&&manual.isOpen){manual.close(false);return}
  if(e.key==='Escape'&&cinema){cinemaOn(false);return}
  if(e.key.toLowerCase()==='c'){cinemaOn(!cinema);return}
  if(!active())return
  if(e.code==='Space'&&(document.activeElement===canvas||document.activeElement===document.body)){
    e.preventDefault();skip();physics.disturb();audio.cue('fragment');interacted=true
  }
  if(e.key.startsWith('Arrow')){
    e.preventDefault();skip();interacted=true
    const x=e.key==='ArrowLeft'?-1:e.key==='ArrowRight'?1:0,y=e.key==='ArrowUp'?-1:e.key==='ArrowDown'?1:0
    physics.state.vx=clamp(physics.state.vx+x*.85,-3,3);physics.state.vy=clamp(physics.state.vy+y*.85,-3,3);physics.ripple=.45
    if(link.view.paired&&edgeNear(physics.state.x*1.3,physics.state.y*1.3,link.view.edge))sendEntity()
  }
  if(e.key.length===1){secret=(secret+e.key.toLowerCase()).slice(-8)
    if(secret.endsWith('frost')){physics.crystal=!physics.crystal;notify(physics.crystal?'Absolute zero · crystalline surface':'Mercury surface restored')}
    if(secret.endsWith('mirror')){physics.mirror=!physics.mirror;notify(physics.mirror?'The mirror · surface symmetry':'Original surface restored')}
  }
})
touch.addEventListener('change',()=>{refreshInputs();defaultHints()})
reduced.addEventListener('change',()=>{if(reduced.matches)skip()})
initAnalytics()
displayLink(link.view);link.start();refreshInputs()
let prev=0,raf=0,lastTelemetry=0,finaleShown=false,lastMode:Mode=physics.mode
function draw(now:number){
  const dt=prev?(now-prev)/1000:1/60;prev=now
  const v=link.view, p=physics
  const incomingVisual=v.file.direction==='receive'&&['receiving','verifying'].includes(v.file.phase)
  if(v.active||incomingVisual){
    const concluding=p.ascend>0
    p.step(dt,reduced.matches)
    if(concluding&&!p.ascend){p.setMode('sculpt');renderModes();notify('Ascension complete. The field is yours.')}
    if(p.launch&&p.launch.elapsed>=.24){
      link.offerEntity({...p.state})
      p.launch=null
    }
    if(link.view.active)link.publish(p.state)
  }
  if(hello&&!p.intro)skip()
  if(p.mode!==lastMode){lastMode=p.mode;renderModes()}
  const frame=p.frame(v.active||incomingVisual,reduced.matches)
  if(v.active)recorder.record(now,frame)
  const playback=cinema&&v.active?recorder.sample(now):null
  art.render(playback||frame)
  if(cinema){replay.disabled=!recorder.ready||!v.active;replay.title='Replay your last drag, including release momentum.'}
  guide(now)
  const showFinal=p.ascend>0&&p.ascend<1.8
  if(showFinal!==finaleShown){byId('finale').hidden=!showFinal;finaleShown=showFinal}
  const speed=Math.hypot(p.state.vx,p.state.vy)
  audio.update(v.active||incomingVisual?Math.min(1,speed):0,v.active||incomingVisual?Math.max(p.state.stretch,p.ripple,p.state.fragment*.6):0,p.state.x)
  activeFrames++
  if(now-lastSample>1250){byId('fps').textContent=Math.round(activeFrames*1000/(now-lastSample))+' FPS';lastSample=now;activeFrames=0}
  if(now-lastTelemetry>90){
    lastTelemetry=now
    const amplitude=v.active?(reduced.matches?.12:.28)+Math.min(.7,speed*.35+p.ripple*.4+p.state.fragment*.35):0
    const wave=Array.from({length:51},(_,i)=>{
      const t=i*.65+p.state.phase*3, shape=Math.exp(-((i-24)**2)/160)
      return (i?'L':'M')+(i*1.43).toFixed(1)+','+(12+amplitude*(Math.sin(t)*10+Math.cos(t*1.77)*5)*shape).toFixed(1)
    }).join(' ')
    byId('wave').setAttribute('d',wave)
    byId('surface-state').textContent=!v.active?'Remote field':p.crystal?'Crystalline':p.state.fragment>.6?'Fragmented':p.mode==='suspend'?'Suspended':p.held?'Under tension':speed>.09?'In motion':'Equilibrium'
  }
  raf=requestAnimationFrame(draw)
}
raf=requestAnimationFrame(draw)
document.addEventListener('visibilitychange',()=>{if(document.hidden){clearGrip();prev=0}else{prev=0;activeFrames=0;lastSample=performance.now()}})
window.addEventListener('pagehide',e=>{
  gestures.stop();motion.stop();audio.stop();clearGrip()
  if(!e.persisted){cancelAnimationFrame(raf);link.destroy();art.dispose()}
})
window.addEventListener('pageshow',()=>{refreshInputs();prev=0})
if('serviceWorker' in navigator){
  window.addEventListener('load',()=>{void navigator.serviceWorker.register('/sw.js').catch(()=>{})})
}
