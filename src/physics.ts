import type { Edge, EntityState } from './link'
import type { SculptureState } from './sculpture'

export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi,n))
const damp = (a: number, b: number, k: number, dt: number) => a + (b-a) * (1-Math.exp(-k*dt))
export type Mode = 'sculpt' | 'fragment' | 'suspend'
const origin = (): EntityState => ({x:0,y:0,vx:0,vy:0,angle:0,spin:0,phase:0,stretch:0,fragment:0,interaction:'idle'})

export class FieldPhysics {
  state = origin()
  mode: Mode = 'sculpt'
  held = false
  target = {x:0,y:0,stretch:0}
  gravity = {x:0,y:0,spin:0}
  impact = {x:0,y:0}
  ripple = 0
  compression = 0
  intro = 0
  ascend = 0
  crystal = false
  mirror = false
  payloadMass = 1
  payloadMaterial = 0
  payloadCount = 1
  private ingest = 0
  private arrivalSplit = 0
  private reconstruction: number | null = null
  launch: {edge:Edge,elapsed:number} | null = null
  private burst = 0
  private releasedAt = 0
  reset() {
    this.state=origin(); this.mode='sculpt'; this.held=false; this.intro=0; this.ascend=0; this.burst=0
    this.ripple=.45; this.compression=0; this.crystal=false; this.mirror=false; this.launch=null
    this.gravity={x:0,y:0,spin:0}
    this.payloadMass=1;this.payloadMaterial=0;this.payloadCount=1;this.ingest=0;this.arrivalSplit=0;this.reconstruction=null
  }
  setPayload(bytes:number, material:number, count=1) {
    // Larger files and multi-file batches fuse visibly heavier shards into one transferable entity.
    this.payloadCount=Math.max(1,count)
    this.payloadMass=clamp(.94+Math.log2(Math.max(1024,bytes)/1024)*.045+Math.min(this.payloadCount-1,8)*.014,.94,1.50)
    this.payloadMaterial=material;this.ingest=count>1?1.45:1.18;this.ripple=1
  }
  clearPayload(){this.payloadMass=1;this.payloadMaterial=0;this.payloadCount=1;this.ingest=0;this.reconstruction=null}
  triggerBatchArrival(count:number){if(count>1){this.arrivalSplit=1.25;this.ripple=1}}
  setReconstruction(progress:number|null){this.reconstruction=progress==null?null:clamp(progress,0,1);if(progress!=null)this.ripple=Math.max(this.ripple,.28)}
  begin(x:number,y:number) {
    this.held=true; this.target={x,y,stretch:0}; this.ripple=.65; this.intro=0
    this.impact={x:clamp((x-this.state.x)*2,-1,1),y:clamp((y-this.state.y)*2,-1,1)}
  }
  release(vx=0,vy=0) {
    if(!this.held) return
    this.held=false; this.state.vx=clamp(this.state.vx*.38+vx*.62,-3.8,3.8)
    this.state.vy=clamp(this.state.vy*.38+vy*.62,-3.8,3.8)
    this.state.spin+=this.state.vx*.32; this.releasedAt=this.state.phase
  }
  disturb() { this.burst=1.9; this.ripple=1; this.intro=0 }
  setMode(mode:Mode) { this.mode=mode; this.ripple=.55; this.intro=0; this.burst=0 }
  receive(value:EntityState,edge:Edge,arriving:boolean) {
    this.state={...value}; this.held=false; this.intro=0; this.launch=null; this.burst=0; this.ascend=0
    this.mode=value.fragment>.65?'fragment':value.interaction==='suspended'?'suspend':'sculpt'
    if(arriving) {
      const s=this.state, speed=clamp(Math.hypot(s.vx,s.vy),1.6,3.5)
      if(edge==='left'||edge==='right') { s.x=edge==='left'?-.98:.98; s.vx=edge==='left'?speed:-speed }
      else { s.y=edge==='top'?-.98:.98; s.vy=edge==='top'?speed:-speed }
      this.ripple=.9; this.releasedAt=s.phase
    }
    this.state.interaction=this.mode==='suspend'?'suspended':'idle'
  }
  startLaunch(edge:Edge) {
    if(this.launch) return
    this.held=false; this.intro=0
    this.launch={edge,elapsed:0}; this.ripple=.75
  }
  step(dt:number,reduced:boolean) {
    // Substeps keep stiff pointer springs stable when a device drops frames.
    for(let left=Math.min(dt,.16);left>1e-7;){
      const step=Math.min(left,1/90); left-=step; this.integrate(step,reduced)
    }
  }
  private integrate(dt:number,reduced:boolean) {
    const s=this.state
    s.phase+=dt; this.intro=Math.max(0,this.intro-dt); this.burst=Math.max(0,this.burst-dt)
    this.ingest=Math.max(0,this.ingest-dt)
    this.arrivalSplit=Math.max(0,this.arrivalSplit-dt)
    this.ascend=Math.max(0,this.ascend-dt)
    const elapsed=5-this.ascend, ascendBlend=this.ascend>0?Math.sin(Math.PI*clamp((elapsed-.3)/4.3,0,1))**.75:0
    const floating=this.mode==='suspend'||this.ascend>0
    const launch=this.launch
    if(launch) {
      launch.elapsed+=dt
      const d=launch.edge==='left'||launch.edge==='top'?-1:1
      if(launch.edge==='left'||launch.edge==='right')s.vx=damp(s.vx,d*5.2,12,dt)
      else s.vy=damp(s.vy,d*5.2,12,dt)
    } else {
      const stiffness=this.held?104:floating?.1:4.3
      const damping=this.held?15.2:floating?1.2:s.phase-this.releasedAt<.32?1.35:3.5
      const tx=this.held?this.target.x:0, ty=this.held?this.target.y:0
      s.vx+=((tx-s.x)*stiffness+this.gravity.x*3.4)*dt/this.payloadMass
      s.vy+=((ty-s.y)*stiffness+this.gravity.y*3.4)*dt/this.payloadMass
      s.vx*=Math.exp(-damping*dt/Math.sqrt(this.payloadMass));s.vy*=Math.exp(-damping*dt/Math.sqrt(this.payloadMass))
    }
    s.x+=s.vx*dt;s.y+=s.vy*dt
    if(!launch) {
      if(Math.abs(s.x)>1.05){s.x=Math.sign(s.x)*1.05;s.vx*=-.45}
      if(Math.abs(s.y)>1.05){s.y=Math.sign(s.y)*1.05;s.vy*=-.45}
    }
    s.angle+=(s.spin+this.gravity.spin*.7)*dt; s.spin*=Math.exp(-1.9*dt)
    const speed=Math.hypot(s.vx,s.vy)
    s.stretch=damp(s.stretch,clamp(speed*.23+(this.held?this.target.stretch:0)+(launch?.35:0),0,1),10,dt)
    const fragmentTarget=Math.max(this.mode==='fragment'?.94:0, this.burst>.55?.98:0,ascendBlend)
    s.fragment=damp(s.fragment,fragmentTarget,fragmentTarget>s.fragment?6:4.3,dt)
    this.ripple*=Math.exp(-2.3*dt);this.compression=damp(this.compression,this.held?.44:0,10,dt)
    s.interaction=this.held?'grab':floating?'suspended':'idle'
    if(reduced) this.intro=0
  }
  frame(visible:boolean,reduced:boolean):SculptureState {
    const s=this.state
    const ingestDuration = this.payloadCount > 1 ? 1.45 : 1.18
    const ingestFrag = this.ingest ? Math.sin(Math.PI * (1 - this.ingest / ingestDuration)) * (this.payloadCount > 1 ? .86 : .72) : 0
    const splitFrag = this.arrivalSplit ? Math.sin(Math.PI * (1 - this.arrivalSplit / 1.25)) * .78 : 0
    return {time:s.phase,x:s.x,y:s.y,vx:s.vx,vy:s.vy,rotation:s.angle,
      tilt:clamp(s.vx*.08,-.22,.22),stretch:s.stretch,compression:this.compression,ripple:this.ripple,
      impactX:this.impact.x,impactY:this.impact.y,
      fragment:Math.max(s.fragment,this.intro>0?Math.min(1,(this.intro/1.5)**1.6):0,this.launch?clamp(this.launch.elapsed*1.15,0,.52):0,ingestFrag,splitFrag,this.reconstruction==null?0:1-this.reconstruction*.96),
      ascension:this.ascend>0?Math.sin(Math.PI*(1-this.ascend/5)):0,
      crystal:Number(this.crystal),mirror:Number(this.mirror),scale:this.payloadMass,material:this.payloadMaterial,visible,reducedMotion:reduced}
  }
}

// A take begins at contact and ends after release momentum settles.
export class InteractionRecorder {
  private frames:{t:number;frame:SculptureState}[]=[]
  private saved:typeof this.frames=[]
  private start=0
  private end=0
  private playing=0
  get ready(){return this.saved.length>3}
  begin(t:number){this.playing=0; this.start=t; this.end=Infinity; this.frames=[]}
  release(t:number){if(this.start)this.end=t+980}
  record(t:number,frame:SculptureState){
    if(!this.start)return
    if(!this.frames.length||t-this.start-this.frames[this.frames.length-1].t>= thirtyHz){
      this.frames.push({t:t-this.start,frame:{...frame}})
      if(this.frames.length>450)this.frames.shift()
    }
    if(t>=this.end){if(this.frames.length>3)this.saved=this.frames;this.frames=[];this.start=0}
  }
  play(t:number){if(this.ready)this.playing=t}
  stop(){this.playing=0;this.start=0;this.frames=[]}
  sample(t:number){
    if(!this.playing||!this.ready)return null
    const pos=t-this.playing+this.saved[0].t, frame=this.saved.find(f=>f.t>=pos)
    if(!frame){this.playing=0;return null}
    return frame.frame
  }
}
const thirtyHz=1000/30
