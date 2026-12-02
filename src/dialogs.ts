import { icon } from './icons'
import type { Edge, Link } from './link'
import type { GestureInput, MotionInput } from './senses'
import { formatBytes, type FileDescriptor } from './transfer'

export const byId = <T extends HTMLElement = HTMLElement>(id:string) => document.getElementById(id) as T
type Panel = 'pair'|'notes'|'gestures'|'motion'|'incoming'|'entity-offer'|'entity-request'
interface DialogHooks {
  send():void
  ascend():void
  cinema():void
  manual?():void
  onGestureStarting?():void
  onGestureError?(message:string):void
  notify(message:string):void
  refresh():void
}
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!))

function pairingScopeInfo(inviteUrl: string) {
  try {
    const u = new URL(inviteUrl)
    const h = u.hostname.toLowerCase()
    const isPrivate =
      h === 'localhost' ||
      h.endsWith('.local') ||
      h === '0.0.0.0' ||
      h === '[::1]' ||
      h.startsWith('127.') ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      h.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    if (isPrivate || u.protocol !== 'https:') {
      return {
        scope: 'lan' as const,
        label: `LOCAL WI-FI ONLY · ${escapeHtml(u.host)}`,
        note: 'Private address — phones on mobile data (4G/5G) or isolated Wi-Fi cannot open this URL. Host over public HTTPS (or set PUBLIC_ORIGIN) for anywhere access.',
      }
    }
    return {
      scope: 'public' as const,
      label: `PUBLIC HTTPS · ${escapeHtml(u.host)}`,
      note: 'Reachable across independent Wi-Fi and mobile data networks.',
    }
  } catch {
    return null
  }
}

export class Panels {
  current:Panel|null=null
  private dialog=byId<HTMLDialogElement>('dialog')
  private content=byId('dialog-content')
  private signature=''
  private starting:Panel|null=null
  private qrRevision=0
  private joinCodeMode=false
  private entityOfferTx:string|null=null
  private entityRequestTx:string|null=null
  private incomingFiles:FileDescriptor[]=[]
  constructor(private link:Link,private gestures:GestureInput,private motion:MotionInput,private hooks:DialogHooks) {
    byId('close-dialog').onclick=()=>this.close()
    this.dialog.addEventListener('close',()=>{
      if(this.current==='entity-offer'&&this.entityOfferTx){
        const tx=this.entityOfferTx;this.entityOfferTx=null;this.link.respondEntityOffer(tx,false)
      }
      if(this.current==='entity-request'&&this.entityRequestTx){
        const tx=this.entityRequestTx;this.entityRequestTx=null;this.link.respondEntityRequest(tx,false)
      }
      if(this.starting==='gestures')this.gestures.stop()
      if(this.starting==='motion')this.motion.stop()
      this.current=null; this.starting=null
    })
    this.dialog.addEventListener('click',e=>{if(e.target===this.dialog){const r=this.dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)this.close()}})
  }
  close(){this.dialog.close()}
  open(panel:Panel){
    this.current=panel;this.signature=''
    if(panel==='pair')this.joinCodeMode=false
    byId('dialog-kicker').textContent=panel==='pair'?'SPATIAL LINK':panel==='notes'?'APS LABS / APS/01':panel==='incoming'||panel==='entity-offer'?'INCOMING MATTER':panel==='entity-request'?'ENTITY REQUEST':'HUMAN INPUT'
    this.dialog.setAttribute('aria-labelledby','panel-title')
    if(panel==='pair') {
      this.renderPair()
      if(['solo','error'].includes(this.link.view.status))void this.link.pair().catch(err=>this.status(err.message))
    } else if(panel==='notes')this.notes()
    else if(panel==='incoming')this.incoming()
    else if(panel==='entity-offer')this.entityOffer()
    else if(panel==='entity-request')this.entityRequest()
    else this.input(panel)
    if(!this.dialog.open)this.dialog.showModal()
  }
  openCodeEntry(){
    this.current='pair';this.signature='';this.joinCodeMode=true
    byId('dialog-kicker').textContent='SPATIAL LINK'
    this.dialog.setAttribute('aria-labelledby','panel-title')
    this.renderPair()
    if(!this.dialog.open)this.dialog.showModal()
    byId<HTMLInputElement>('join-code')?.focus()
  }
  openIncoming(file:FileDescriptor, files:FileDescriptor[]=[file]){
    this.incomingFiles=files
    this.open('incoming')
    this.incoming(files)
  }
  openIncomingEntity(tx:string){
    this.entityOfferTx=tx
    this.open('entity-offer')
  }
  openEntityRequest(tx:string){
    this.entityRequestTx=tx
    this.open('entity-request')
  }
  status(message:string){const el=this.content.querySelector('[role="status"]');if(this.dialog.open&&el)el.textContent=message;else this.hooks.notify(message)}
  renderPair() {
    if(this.current!=='pair')return
    const v=this.link.view, sig=[v.status,v.active,v.transferring,v.inviteUrl,v.pairingCode,v.edge,v.transfers,v.file.connection,v.turnConfigured,v.confirmation,v.entityPending,v.entitySending,v.entityRequesting,this.link.canSendEntity].join('|')
    if(sig===this.signature)return
    this.signature=sig
    const priorFocus=this.dialog.contains(document.activeElement)?document.activeElement?.id:null
    const existingJoin=document.getElementById('join-code') as HTMLInputElement|null
    const priorJoinCode=existingJoin?.value||''
    const priorJoinCursor=existingJoin?.selectionStart??priorJoinCode.length
    const title=v.paired?'Devices linked':v.status==='reconnecting'?'Restoring link':'Connect a device'
    const turnNote=!v.turnConfigured&&['unavailable','unknown','connecting'].includes(v.file.connection)?' (Direct P2P only — configure TURN for strict cellular/corporate firewalls.)':''
    const route=v.file.connection==='direct'?'Direct peer-to-peer channel ready.':v.file.connection==='relayed'?'Private TURN-relayed channel ready.':v.file.connection==='connecting'?'Establishing a private transfer channel…':'Private path unavailable.'+turnNote
    const path=v.file.connection==='unknown'?'Encrypted channel open. Browser has not reported its route.':route
    const message=v.paired?(v.active?'Choose files to load them, or throw the empty entity through the selected edge. '+path:v.entityRequesting?'Entity request sent. Your peer will confirm the handoff.':v.entityPending?'Confirm the entity handoff in the open dialog.':'Your other screen holds the entity. Request it here, or choose files to queue. '+path):v.status==='reconnecting'?'Keep both screens open to reconnect.':v.inviteUrl?'Scan with your phone camera, or enter the pairing code on the other device.':'Opening a temporary session for your second screen.'
    const safeCode = v.pairingCode ? escapeHtml(v.pairingCode) : ''
    const scopeInfo = v.inviteUrl ? pairingScopeInfo(v.inviteUrl) : null
    this.content.innerHTML='<h2 id="panel-title">'+(v.confirmation?'Confirm device':title)+'</h2><p>'+(v.confirmation?'Match this code on both screens. <strong id="peer-code"></strong>':message)+'</p>'+
      (v.inviteUrl?'<div class="qr-frame"><canvas id="qr" aria-label="Pairing QR code"></canvas></div>':'')+
      (scopeInfo?'<div class="qr-scope" data-scope="'+scopeInfo.scope+'"><span class="mono">'+scopeInfo.label+'</span><small>'+scopeInfo.note+'</small></div>':'')+
      (v.inviteUrl?'<label class="pairing-manual" for="pairing-url">Manual pairing link<input id="pairing-url" type="url" readonly></label>':'')+
      (safeCode?'<div class="pairing-code-display"><span class="mono">PAIRING CODE</span><strong id="display-code">'+safeCode+'</strong><small>Share this code with the other device</small></div>':'')+
      (!v.paired&&!v.confirmation&&(this.joinCodeMode||!v.inviteUrl)?'<div class="pairing-code-join"><label for="join-code" class="mono">ENTER PAIRING CODE</label><div class="code-input-row"><input id="join-code" type="text" maxlength="6" placeholder="XXXXXX" autocomplete="off" spellcheck="false" class="mono"><button class="primary" id="join-code-btn">'+icon('devices',16)+'Join</button></div><small>Get a 6-character code from the other device</small></div>':'')+
      '<div class="pair-info"><label for="edge">Exit edge on this screen</label><select id="edge"><option value="right">Right</option><option value="left">Left</option><option value="top">Top</option><option value="bottom">Bottom</option></select></div>'+
      '<div class="status-line" role="status"></div><div class="button-row">'+
      (v.inviteUrl?'<button class="secondary" id="copy-link">'+icon('copy',15)+'Copy link</button>':'')+
      (v.status==='waiting'&&!v.confirmation&&v.self==='host'?'<button class="secondary" id="renew-qr">Refresh QR</button>':'')+
      (v.status==='error'?'<button class="primary" id="renew-qr">New QR code</button>':'')+
      (v.inviteUrl&&!v.paired?'<button class="secondary" id="join-code-toggle">Enter a code instead</button>':'')+
      (v.confirmation&&v.self==='host'?'<button class="primary" id="confirm-peer">Codes match · pair</button>':'')+
      (v.paired&&v.active?'<button class="primary" id="send-entity">'+icon('devices',16)+'Send entity</button>':'')+
      (v.paired&&!v.active&&!v.entityPending&&!v.entityRequesting?'<button class="primary" id="request-entity">'+icon('devices',16)+'Request entity</button>':'')+
      (v.entityRequesting?'<button class="secondary" id="cancel-entity-request">Cancel request</button>':'')+
      (v.entitySending?'<button class="secondary" id="cancel-entity-handoff">Cancel handoff</button>':'')+
      (v.paired&&['unknown','unavailable'].includes(v.file.connection)?'<button class="secondary" id="retry-channel">Retry private channel</button>':'')+
      (v.paired&&['connecting','unavailable'].includes(v.file.connection)?'<button class="secondary" id="restart-ice">Restart ICE</button>':'')+
      (v.transfers>0&&v.active?'<button class="secondary" id="ascend">Ascension</button>':'')+
      (v.self||v.status==='connecting'||v.status==='reconnecting'?'<button class="secondary" id="leave">End session</button>':'')+
      '</div>'
    const select=byId<HTMLSelectElement>('edge');select.value=v.edge;select.onchange=()=>this.link.setEdge(select.value as Edge)
    if(v.confirmation)byId('peer-code').textContent=v.confirmation
    if(byId('confirm-peer'))byId('confirm-peer').onclick=()=>this.link.confirmPeer()
    if(byId('join-code-toggle'))byId('join-code-toggle').onclick=()=>{
      this.joinCodeMode=true
      this.signature=''
      this.renderPair()
      byId<HTMLInputElement>('join-code')?.focus()
    }
    const joinInput = document.getElementById('join-code') as HTMLInputElement | null
    const joinBtn = document.getElementById('join-code-btn')
    if (joinInput && joinBtn) {
      if (priorJoinCode && !joinInput.value) joinInput.value = priorJoinCode
      joinInput.addEventListener('input', () => {
        joinInput.value = joinInput.value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '').slice(0, 6)
      })
      const doJoin = () => {
        const code = joinInput.value.trim()
        if (code.length === 6) {
          this.link.joinWithCode(code)
          this.close()
        } else {
          this.status('Enter all 6 characters of the pairing code.')
        }
      }
      joinBtn.onclick = doJoin
      joinInput.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter') doJoin()
      })
    }
    if(v.inviteUrl){
      const url=v.inviteUrl, canvas=byId<HTMLCanvasElement>('qr')
      const input=byId<HTMLInputElement>('pairing-url')
      input.value=url
      input.onclick=()=>input.select()
      const revision=++this.qrRevision
      void import('qrcode').then(q=>{
        if(revision!==this.qrRevision||byId('qr')!==canvas||this.link.view.inviteUrl!==url)return
        return q.toCanvas(canvas,url,{width:244,margin:4,errorCorrectionLevel:'M',color:{dark:'#151613',light:'#efefe9'}})
      }).catch(()=>{if(revision===this.qrRevision&&byId('qr')===canvas)this.status('QR unavailable. Copy the pairing link or use the manual code.')})
      byId('copy-link').onclick=async()=>{
        try{
          if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(url)
          else{const text=document.createElement('textarea');text.value=url;this.content.append(text);text.select();const ok=document.execCommand('copy');text.remove();if(!ok)throw Error()}
          this.status('Pairing link copied.')
        }catch{input.focus();input.select();this.status('Copy is unavailable. The manual pairing link is selected; copy it to your phone.')}
      }
    }
    if(byId('send-entity')){const send=byId<HTMLButtonElement>('send-entity');send.disabled=!this.link.canSendEntity;send.onclick=()=>{this.close();this.hooks.send()}}
    if(byId('request-entity'))byId('request-entity').onclick=()=>this.link.requestEntity()
    if(byId('cancel-entity-request'))byId('cancel-entity-request').onclick=()=>this.link.cancelEntityRequest()
    if(byId('cancel-entity-handoff'))byId('cancel-entity-handoff').onclick=()=>this.link.cancelEntityOffer()
    if(byId('retry-channel'))byId('retry-channel').onclick=()=>this.link.retryPeer()
    if(byId('renew-qr'))byId('renew-qr').onclick=()=>void this.link.renewPairing().catch(err=>this.status(err.message))
    if(byId('restart-ice'))byId('restart-ice').onclick=()=>this.link.restartIce()
    if(byId('ascend'))byId('ascend').onclick=()=>{this.close();this.hooks.ascend()}
    if(byId('leave'))byId('leave').onclick=()=>{this.close();this.link.leave();this.hooks.notify('Session ended. Local field ready.')}
    if(priorFocus)byId(priorFocus)?.focus()
    if(priorFocus==='join-code'&&joinInput){try{joinInput.setSelectionRange(priorJoinCursor,priorJoinCursor)}catch{}}
  }
  private incoming(files=this.link.view.file.batch?.files||(this.link.view.file.file?[this.link.view.file.file]:this.incomingFiles)){
    if(!files.length){this.close();return}
    const multi=files.length>1
    const total=files.reduce((s,f)=>s+f.size,0)
    const resume=this.link.view.resumeCandidate
    const resumeBanner=resume?'<div class="resume-banner">Interrupted transfer detected · Resuming from '+formatBytes(resume.receivedBytes)+' of '+formatBytes(resume.totalSize)+'</div>':''
    const heading=multi?`Incoming files (${files.length})`:'Incoming file'
    const btnLabel=multi?`Accept ${files.length} files`:'Accept file'
    const body=multi
      ? '<div class="batch-files">'+files.map(f=>'<div class="batch-file-row"><span>'+escapeHtml(f.name)+'</span><span>'+escapeHtml(f.extension)+' · '+formatBytes(f.size)+'</span></div>').join('')+'</div>'+
        '<dl><div><dt>Files</dt><dd>'+files.length+' items</dd></div><div><dt>Combined</dt><dd>'+formatBytes(total)+'</dd></div><div><dt>Integrity</dt><dd>Each file SHA-256 verified before materialization</dd></div></dl>'
      : '<dl><div><dt>Name</dt><dd>'+escapeHtml(files[0].name)+'</dd></div><div><dt>Type</dt><dd>'+escapeHtml(files[0].extension)+' · '+escapeHtml(files[0].type||'application/octet-stream')+'</dd></div><div><dt>Size</dt><dd>'+formatBytes(files[0].size)+'</dd></div><div><dt>Integrity</dt><dd>SHA-256 verified before materialization</dd></div></dl>'
    this.content.innerHTML='<h2 id="panel-title">'+heading+'</h2><p>Another paired device has thrown '+(multi?'a file batch':'a real file')+' toward this screen. Accepting starts a private WebRTC transfer; bytes do not pass through the pairing relay.</p>'+
      resumeBanner+body+
      '<p class="status-line" role="status">Review the details before accepting. Files never open automatically.</p><div class="button-row"><button class="primary" id="accept-file">'+icon('check',16)+btnLabel+'</button><button class="secondary" id="decline-file">Decline</button></div>'
    byId('accept-file').onclick=()=>{if(this.link.acceptIncoming())this.close()}
    byId('decline-file').onclick=()=>{this.link.rejectIncoming();this.close()}
  }
  private entityOffer(){
    this.content.innerHTML='<h2 id="panel-title">Incoming entity</h2><p>Your peer is handing over the empty entity. Accepting makes this screen the sole owner; the other device will no longer control it.</p><p class="status-line" role="status">Ownership changes only after you confirm.</p><div class="button-row"><button class="primary" id="accept-entity">'+icon('check',16)+'Accept entity</button><button class="secondary" id="decline-entity">Keep waiting</button></div>'
    const answer=(accepted:boolean)=>{
      if(!this.entityOfferTx)return
      const tx=this.entityOfferTx
      if(!this.link.respondEntityOffer(tx,accepted)){this.status('The link is reconnecting. Keep this screen open and try again.');return}
      this.entityOfferTx=null
      this.close()
    }
    byId('accept-entity').onclick=()=>answer(true)
    byId('decline-entity').onclick=()=>answer(false)
  }
  private entityRequest(){
    this.content.innerHTML='<h2 id="panel-title">Entity requested</h2><p>Your paired device is asking to take control of the entity. Granting the request hands over the current state without sending a file.</p><p class="status-line" role="status">Your confirmation is required before ownership changes.</p><div class="button-row"><button class="primary" id="grant-entity">'+icon('check',16)+'Grant entity</button><button class="secondary" id="deny-entity">Keep entity here</button></div>'
    const answer=(accepted:boolean)=>{
      if(!this.entityRequestTx)return
      const tx=this.entityRequestTx
      if(!this.link.respondEntityRequest(tx,accepted)){this.status('The link is reconnecting. Keep this screen open and try again.');return}
      this.entityRequestTx=null
      this.close()
    }
    byId('grant-entity').onclick=()=>answer(true)
    byId('deny-entity').onclick=()=>answer(false)
  }
  private notes(){
    this.content.innerHTML='<h2 id="panel-title">Transfer notes</h2><p>BREACH turns a living mercury object into a shared entity. Pair two screens, throw the empty entity or load a file, and confirm each incoming handoff.</p>'+
    '<dl><div><dt>Sculpt</dt><dd>Hold and drag to pull the surface. Scroll or drag with two fingers to rotate. Pinch with two fingers to stretch.</dd></div>'+
    '<div><dt>Field tools</dt><dd>Fragment separates the surface. Suspend releases its restoring force. Sculpt brings it back together.</dd></div>'+
    '<div><dt>Transfer</dt><dd>Both devices can choose files, request the entity, or accept a handoff. A file selected while the other screen holds the entity queues for your next turn. After SHA-256 verification, the entity is empty and the received file remains available to download, preview or share.</dd></div><div><dt>Keyboard</dt><dd>Arrow keys move the entity. Space sends a burst. C enters cinema. Escape returns to the field.</dd></div>'+
    '<div><dt>Material</dt><dd>Type "frost" or "mirror" in the field to uncover a second surface.</dd></div>'+
    '<div><dt>Network path</dt><dd>Pair with a QR code, link, or manual 6-character code. STUN finds direct paths; a reachable TURN service is required when network rules block them.</dd></div></dl>'+
    '<h3 class="trust-heading">Private by design</h3><p>Camera frames are processed on-device for gesture control. Files stay in browser memory and transfer directly over encrypted WebRTC; the signaling server only coordinates pairing. Temporary sessions expire and may end when every peer disconnects.</p>'+
    '<h3 class="trust-heading">Compatibility</h3><p>Chrome and Safari are recommended. Mouse/touch controls work everywhere; camera and motion controls need supported hardware and browser permission. Public HTTPS is required for camera access outside localhost.</p>'+
    '<nav class="trust-links" aria-label="Technical documentation"><a href="/privacy.html" target="_blank" rel="noopener">Privacy</a><a href="/compatibility.html" target="_blank" rel="noopener">Compatibility</a><a href="/architecture.html" target="_blank" rel="noopener">Architecture</a><a href="/about.html" target="_blank" rel="noopener">About</a></nav>'+
    '<div class="button-row"><button class="secondary" id="notes-manual">'+icon('manual',16)+'Field manual</button><button class="secondary" id="notes-cinema">'+icon('cinema',16)+'Cinema mode</button></div>'
    byId('notes-manual').onclick=()=>{this.close();this.hooks.manual?.()}
    byId('notes-cinema').onclick=()=>{this.close();this.hooks.cinema()}
  }
  private input(panel:'gestures'|'motion'){
    const isHand=panel==='gestures', device=isHand?this.gestures:this.motion
    this.content.innerHTML='<h2 id="panel-title">'+(isHand?'One-hand gestures':'Device motion')+'</h2><p>'+
      (isHand?'Show an open palm briefly (~0.15s) to lock tracking. Camera frames stay strictly on this device. Grab. Flick. Delivered.':'Hold your phone still to set its neutral angle. Tilt to steer the entity. Give it a deliberate shake to disturb the surface.')+'</p>'+
      (isHand?'<dl><div><dt>Pinch</dt><dd>Touch thumb and index finger together with either hand to grab the entity.</dd></div><div><dt>Move</dt><dd>Move your pinched hand anywhere in space to steer and carry the entity.</dd></div><div><dt>Flick &amp; release</dt><dd>Flick toward the paired edge and open your fingers (or wave an open palm) to throw.</dd></div></dl>':'')+
      '<p class="status-line" role="status"></p><div class="button-row"><button id="activate-input" class="primary">'+(device.active?'Turn off':isHand?'Enable camera':'Enable motion')+'</button></div>'
    const button=byId<HTMLButtonElement>('activate-input')
    button.onclick=async()=>{
      if(device.active){device.stop();this.close();this.hooks.refresh();return}
      this.starting=panel;button.disabled=true;button.textContent=isHand?'Starting camera…':'Reading sensors…'
      if(isHand)this.hooks.onGestureStarting?.()
      try{
        await device.start()
        if(this.current===panel){this.starting=null;this.close();this.hooks.notify(isHand?'Show an open palm to calibrate.':'Tilt control active.')}
      }catch(err){
        const msg=err instanceof Error?err.message:'Input unavailable. You can still drag the entity.'
        if(isHand)this.hooks.onGestureError?.(msg)
        if(this.current===panel)this.status(msg)
      }
      finally{this.starting=null;button.disabled=false;button.textContent=isHand?'Enable camera':'Enable motion';this.hooks.refresh()}
    }
  }
}
