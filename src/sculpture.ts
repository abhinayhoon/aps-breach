import {
  BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, OrthographicCamera, Points,
  Scene, ShaderMaterial, SphereGeometry, Texture, TextureLoader, RepeatWrapping, LinearFilter, Vector2, WebGLRenderer,
} from 'three'
import { fractureSurface, makeSurface } from './art/surface'
import { bodyFrag, bodyVert, particleFrag, particleVert } from './art/shaders'

export interface SculptureState {
  time: number
  x?: number
  y?: number
  vx?: number
  vy?: number
  rotation?: number
  tilt?: number
  stretch?: number
  compression?: number
  ripple?: number
  impactX?: number
  impactY?: number
  fragment?: number
  ascension?: number
  crystal?: number
  mirror?: number
  scale?: number
  material?: number
  visible?: boolean
  reducedMotion?: boolean
}
const drops = [
  [-1.12, .53, .08, .053, .078], [-1.03, .72, -.12, .021, .026],
  [.91, .72, .03, .099, .132], [1.02, .99, -.2, .033, .043],
  [1.03, -.42, .15, .048, .056], [-.62, -1.13, -.13, .040, .060],
]
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x))
function randomGenerator() {
  let seed = 91399
  return () => ((seed = Math.imul(seed, 1664525) + 1013904223 | 0) >>> 0) / 4294967296
}
function makeParticles(surface: BufferGeometry) {
  const random = randomGenerator(), pointCount = 3000
  const positions = new Float32Array(pointCount * 3), seeds = new Float32Array(pointCount * 4)
  const vertex = surface.getAttribute('position'), indices = surface.index!.array
  for (let i = 0; i < pointCount; i++) {
    const j = Math.floor(random() * indices.length / 3) * 3
    const a = indices[j], b = indices[j + 1], c = indices[j + 2]
    const s = Math.sqrt(random()), v = random() * s, u = s - v
    for (let k = 0; k < 3; k++) {
      positions[i * 3 + k] = vertex.array[a * 3 + k] * (1 - s) + vertex.array[b * 3 + k] * u + vertex.array[c * 3 + k] * v
    }
    for (let k = 0; k < 4; k++) seeds[i * 4 + k] = random()
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setAttribute('seed', new BufferAttribute(seeds, 4))
  return geometry
}

export class Sculpture {
  mode: 'webgl' | 'canvas' = 'canvas'
  private renderer?: WebGLRenderer
  private scene = new Scene()
  private camera = new OrthographicCamera(-1, 1, 1, -1, .1, 24)
  private field = new Group()
  private object = new Group()
  private body?: Mesh
  private pieces?: Mesh
  private particles?: Points
  private satellites: Mesh[] = []
  private uniforms = {
    studioMap: {value: null as Texture | null}, studioReady: {value: 0},
    clock: {value: 0}, stretch: {value: 0}, compression: {value: 0}, ripple: {value: 0},
    impact: {value: new Vector2()}, motion: {value: new Vector2()}, fragmentation: {value: 0},
    ascension: {value: 0}, crystal: {value: 0}, mirror: {value: 0}, material: {value: 0}, resolution: {value: 512},
  }
  private buffer: Array<BufferGeometry | ShaderMaterial | Texture> = []
  private width = 0
  private height = 0
  private halfWidth = 1
  private halfHeight = 1
  private dpr = 1
  private lastTime = -1
  private frameTime = 1/60
  private measured = 0
  private previous = -1
  private fallback?: FlatSurface
  private overlay?: HTMLCanvasElement
  private resize: ResizeObserver
  private dirty = true

  constructor(private canvas: HTMLCanvasElement) {
    try {
      this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' })
      this.renderer.setClearColor(0x000000, 0)
      this.camera.position.z = 7
      // Studio Small 03 by Greg Zaal / Poly Haven, CC0. The local grade is shared
      // by the sculpture and its satellite droplets.
      const environment = new TextureLoader().load('/art/reflection.jpg', () => { this.uniforms.studioReady.value = 1 })
      environment.wrapS = RepeatWrapping
      environment.generateMipmaps = false
      environment.minFilter = LinearFilter
      this.uniforms.studioMap.value = environment
      this.buffer.push(environment)
      const geometry = makeSurface()
      const material = new ShaderMaterial({ vertexShader: bodyVert, fragmentShader: bodyFrag, uniforms: this.uniforms })
      this.body = new Mesh(geometry, material)
      const fragments = fractureSurface(geometry)
      const fragmentMaterial = new ShaderMaterial({ vertexShader: bodyVert, fragmentShader: bodyFrag, uniforms: this.uniforms, defines: {FRACTURED: 1}, side: DoubleSide })
      this.pieces = new Mesh(fragments,fragmentMaterial)
      this.pieces.frustumCulled = false
      const dust = makeParticles(geometry)
      const dustMaterial = new ShaderMaterial({ vertexShader: particleVert, fragmentShader: particleFrag, uniforms: this.uniforms, transparent: true, depthWrite: false })
      this.particles = new Points(dust, dustMaterial)
      this.particles.frustumCulled = false
      this.object.add(this.body, this.pieces, this.particles)
      const bead = new SphereGeometry(1, 32, 24)
      bead.setAttribute('occlusion', new BufferAttribute(new Float32Array(bead.getAttribute('position').count).fill(1), 1))
      this.buffer.push(geometry, material, fragments, fragmentMaterial, bead, dust, dustMaterial)
      for (const [x, y, z, w, h] of drops) {
        const satellite = new Mesh(bead, material)
        satellite.position.set(x, y, z)
        satellite.scale.set(w, h, w)
        satellite.rotation.z = -.28
        this.satellites.push(satellite)
        this.field.add(satellite)
      }
      this.field.add(this.object)
      this.scene.add(this.field)
      this.mode = 'webgl'
    } catch {
      this.startFallback()
    }
    this.resize = new ResizeObserver(() => { this.dirty = true })
    this.resize.observe(canvas)
    canvas.addEventListener('webglcontextlost', this.lost)
    canvas.addEventListener('webglcontextrestored', this.restored)
  }

  private startFallback() {
    this.mode = 'canvas'
    let target = this.canvas
    if (!target.getContext('2d')) {
      target = document.createElement('canvas')
      target.setAttribute('aria-hidden', 'true')
      Object.assign(target.style, {position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none'})
      this.canvas.after(target)
      this.overlay = target
    }
    this.fallback = new FlatSurface(target)
    this.dirty = true
  }
  private lost = (event: Event) => { event.preventDefault(); if (!this.fallback) this.startFallback() }
  private restored = () => {
    if (!this.renderer) return
    this.overlay?.remove()
    this.overlay = undefined
    this.fallback = undefined
    this.mode = 'webgl'
    this.dirty = true
  }
  private size() {
    const { width, height } = this.canvas.getBoundingClientRect()
    this.width = Math.max(1, Math.round(width)); this.height = Math.max(1, Math.round(height))
    this.dpr = Math.min(window.devicePixelRatio || 1, this.width < 700 ? 1.65 : 2)
    this.applySize()
    this.dirty = false
  }
  private applySize() {
    const short = Math.min(this.width, this.height)
    this.halfWidth = this.width / short * 1.55
    this.halfHeight = this.height / short * 1.55
    this.camera.left = -this.halfWidth; this.camera.right = this.halfWidth
    this.camera.top = this.halfHeight; this.camera.bottom = -this.halfHeight
    this.camera.updateProjectionMatrix()
    if (this.mode === 'webgl') {
      this.renderer?.setPixelRatio(this.dpr)
      this.renderer?.setSize(this.width, this.height, false)
    } else this.fallback?.resize(this.width, this.height, this.dpr)
    this.uniforms.resolution.value = short * this.dpr
  }
  render(state: SculptureState) {
    if (this.dirty) this.size()
    const t = state.time, f = clamp(state.fragment ?? 0, 0, 1)
    if (this.mode === 'canvas') { this.fallback?.render(state); return }
    if (this.lastTime >= 0) {
      const dt = t - this.lastTime
      if (dt > 0 && dt < .14 && !state.reducedMotion) {
        this.frameTime += (dt - this.frameTime) * .035
        if (++this.measured >= 150) {
          this.measured = 0
          const max = Math.min(window.devicePixelRatio || 1, this.width < 700 ? 1.65 : 2)
          const next = clamp(this.dpr + (this.frameTime > .026 ? -.2 : this.frameTime < .018 ? .1 : 0), .78, max)
          if (Math.abs(next-this.dpr) > .02) { this.dpr = next; this.applySize() }
        }
      }
    }
    this.lastTime = t
    this.field.visible = state.visible !== false
    // A fully empty frame only needs clearing once.
    if (!this.field.visible && this.previous === 0) return
    this.previous = this.field.visible ? 1 : 0
    const slow = state.reducedMotion ? 0 : t
    const u = this.uniforms
    u.clock.value = slow; u.stretch.value = state.stretch ?? 0; u.compression.value = state.compression ?? 0
    u.ripple.value = state.ripple ?? 0; u.fragmentation.value = f; u.ascension.value = state.ascension ?? 0
    u.crystal.value = state.crystal ?? 0; u.mirror.value = state.mirror ?? 0; u.material.value = state.material ?? 0
    u.impact.value.set(state.impactX ?? 0, -(state.impactY ?? 0))
    u.motion.value.set(state.vx ?? 0, -(state.vy ?? 0))
    this.field.position.set((state.x ?? 0)*this.halfWidth, -(state.y ?? 0)*this.halfHeight + .014*Math.sin(slow*.57), 0)
    const scale=state.scale ?? 1
    this.object.scale.setScalar(scale)
    this.object.rotation.set(.056 + .068*Math.sin(slow*.22) + (state.tilt ?? 0), -.34 + .124*Math.sin(slow*.19) + (state.rotation ?? 0), -.16 + .025*Math.sin(slow*.27), 'YXZ')
    this.body!.visible = f < .004
    this.pieces!.visible = f >= .004
    this.particles!.visible = f > .001
    this.satellites.forEach((s,i) => {
      const [x,y,z,w,h] = drops[i]
      s.position.set(x*(1.+.25*f) + .013*Math.sin(slow*.6+i), y*(1.+.25*f)+.017*Math.cos(slow*.47+i), z)
      s.scale.set(w*(1-f),h*(1-f),w*(1-f))
      s.rotation.z = x*.40 + .12*Math.sin(slow*.55+i)
      s.visible = f < .95
    })
    this.renderer!.render(this.scene, this.camera)
  }
  dispose() {
    this.resize.disconnect()
    this.canvas.removeEventListener('webglcontextlost',this.lost)
    this.canvas.removeEventListener('webglcontextrestored',this.restored)
    this.overlay?.remove()
    this.buffer.forEach(resource => resource.dispose())
    this.renderer?.dispose()
    this.renderer?.forceContextLoss()
  }
}

// A cached studio view of the same mesh preserves its identity on canvas-only
// devices. Local forces deform scan strips and eject deterministic silver grains.
class FlatSurface {
  private context: CanvasRenderingContext2D | null
  private image = new Image()
  private width = 1
  private height = 1
  private grains = new Float32Array(480*4)
  constructor(private canvas: HTMLCanvasElement) {
    this.context = canvas.getContext('2d')
    this.image.src = '/entity.webp'
    const random = randomGenerator()
    for (let i=0; i<this.grains.length; i++) this.grains[i]=random()
  }
  resize(w: number, h: number, ratio: number) {
    this.canvas.width = Math.round(w*ratio); this.canvas.height = Math.round(h*ratio)
    this.width=w;this.height=h
    this.context?.setTransform(ratio,0,0,ratio,0,0)
  }
  render(s: SculptureState) {
    const ctx=this.context
    if (!ctx) return
    const w=this.width,h=this.height,small=Math.min(w,h),t=s.reducedMotion?0:s.time
    ctx.clearRect(0,0,w,h)
    if (s.visible === false) return
    const f=clamp(s.fragment??0,0,1), pulse=.008*Math.sin(t*.5)
    ctx.save()
    ctx.translate(w*(.5+.5*(s.x??0)),h*(.5+.5*(s.y??0)))
    ctx.rotate(.024*Math.sin(t*.21)+(s.tilt??0)*.13)
    const mass=s.scale??1
    ctx.scale(mass*(1+pulse)*(1+.11*(s.stretch??0)),mass*(1-pulse)*(1-.19*(s.compression??0)))
    if (this.image.complete && this.image.naturalWidth>0 && f<.999) {
      const size=small*(1-f*.65),segments=65
      ctx.globalAlpha=1-f*f
      for(let i=0;i<segments;i++){
        const v=i/segments,raw=this.image.naturalWidth
        const shift=(.002*Math.sin(v*13+t*.34)+.016*(s.ripple??0)*Math.sin(v*29-t*3)+.018*Math.sin(s.rotation??0)*Math.cos(v*5))*size
        ctx.drawImage(this.image,0,v*raw,raw,raw/segments,-size/2+shift,(v-.5)*size,size,size/segments+.55)
      }
    }
    if(f>.001){
      for(let i=0;i<this.grains.length;i+=4){
        const a=this.grains[i]*Math.PI*2,r=(.06+this.grains[i+1]*.25+f*(.08+.26*this.grains[i+2]))*small
        const x=Math.cos(a+f*this.grains[i+2])*r, y=Math.sin(a+f*this.grains[i+2])*r
        const brightness=Math.round(65+this.grains[i+3]*185)
        ctx.fillStyle='rgb('+brightness+' '+brightness+' '+brightness+')'
        ctx.globalAlpha=f
        ctx.beginPath();ctx.arc(x,y,small*(.0008+.002*this.grains[i+3]),0,Math.PI*2);ctx.fill()
      }
    }
    ctx.restore()
  }
}
