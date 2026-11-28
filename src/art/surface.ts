import { BufferAttribute, BufferGeometry } from 'three'

const smoothUnion = (a: number, b: number, radius: number) => {
  const h = Math.max(radius - Math.abs(a - b), 0) / radius
  return Math.min(a, b) - h * h * radius * .25
}

// An implicitly sculpted solid. Domain warping carries one continuous skin over
// the shoulders and the undercut galleries, including the walls of the apertures.
function field(x: number, y: number, z: number) {
  const u = x + .163 * Math.sin(2.6 * y + 1.9 * z) + .048 * Math.sin(4.5 * y - 1.6 * x)
  const v = y + .134 * Math.sin(3.25 * x - 2.4 * z)
  const w = z + .235 * Math.sin(2.7 * y + 2.1 * x) + .075 * Math.cos(4.3 * x - 2.2 * y)
  const oval = (cx: number, cy: number, cz: number, ax: number, ay: number, az: number, lean: number) => {
    const dx = u - cx - lean * (v - cy)
    const dy = v - cy
    const dz = w - cz
    return (Math.sqrt(dx * dx / (ax * ax) + dy * dy / (ay * ay) + dz * dz / (az * az)) - 1) * Math.min(ax, ay, az)
  }
  let solid = oval(-.39, .23, -.03, .49, .69, .45, .22)
  solid = smoothUnion(solid, oval(-.03, .68, -.08, .63, .32, .34, -.6), .38)
  solid = smoothUnion(solid, oval(.52, .20, -.08, .32, .63, .40, -.24), .30)
  solid = smoothUnion(solid, oval(.21, -.34, .11, .51, .53, .44, .49), .32)
  solid = smoothUnion(solid, oval(-.31, -.66, -.04, .43, .32, .34, .42), .29)
  solid = smoothUnion(solid, oval(-.67, -.30, -.07, .25, .47, .29, -.30), .26)
  // An elevated fold curves across the front. Its narrow, pinched root gives
  // reflected strip lights a continuous path over (and under) the central mass.
  solid = smoothUnion(solid, oval(-.30,.06,.31,.22,.52,.31,-.46), .19)
  solid = smoothUnion(solid, oval(.09,-.46,.34,.42,.19,.25,-.48), .20)
  solid = smoothUnion(solid, oval(.55,-.02,.11,.36,.29,.28,.35), .18)
  solid = smoothUnion(solid, oval(-.17,.85,-.07,.38,.22,.32,-.21), .21)
  // Two unequal, oblique bores open into one another as the piece turns.
  const bx = (u - .17 - .19 * w + .22 * (v - .30)) / .29
  const by = (v - .31 - .37 * w + .19 * (u - .17)) / .225
  const bore = (Math.sqrt(bx * bx + by * by) - 1) * .225
  solid = -smoothUnion(-solid, bore, .15)
  const sx = (u + .36 + .19 * w - .40 * (v + .28)) / .235
  const sy = (v + .30 + .25 * w + .34 * (u + .36)) / .115
  solid = -smoothUnion(-solid, (Math.sqrt(sx * sx + sy * sy) - 1) * .115, .095)
  return solid + .038 * Math.sin(7.2*u+3.4*v-2.1*w)*Math.cos(4.1*v-2.8*w)
    + .018 * Math.sin(8.3*v-5.7*w+2.6*u)
}

const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]
export function makeSurface() {
  const size = 71, extent = 1.40, step = extent * 2 / (size - 1), count = size ** 3
  const samples = new Float32Array(count), cell = new Int32Array(count).fill(-1)
  const pos: number[] = [], norm: number[] = [], shade: number[] = [], index: number[] = []
  const plane = size * size
  const stride = [0, 1, size, size + 1, plane, plane + 1, plane + size, plane + size + 1]
  for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    samples[x + y * size + z * plane] = field(x * step - extent, y * step - extent, z * step - extent)
  }
  for (let z = 0; z < size - 1; z++) for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
    const i = x + y * size + z * plane, first = samples[i] < 0
    if (stride.every(offset => (samples[i + offset] < 0) === first)) continue
    let px = 0, py = 0, pz = 0, hits = 0
    for (const [a, b] of edges) {
      const fa = samples[i + stride[a]], fb = samples[i + stride[b]]
      if ((fa < 0) === (fb < 0)) continue
      const t = fa / (fa - fb)
      px += (a & 1) + t * ((b & 1) - (a & 1))
      py += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1))
      pz += (a >> 2) + t * ((b >> 2) - (a >> 2))
      hits++
    }
    px = (x + px / hits) * step - extent
    py = (y + py / hits) * step - extent
    pz = (z + pz / hits) * step - extent
    const e = .003
    let nx = field(px + e, py, pz) - field(px - e, py, pz)
    let ny = field(px, py + e, pz) - field(px, py - e, pz)
    let nz = field(px, py, pz + e) - field(px, py, pz - e)
    const length = Math.hypot(nx, ny, nz) || 1
    nx /= length; ny /= length; nz /= length
    const near = field(px + .12 * nx, py + .12 * ny, pz + .12 * nz)
    const far = field(px + .38 * nx, py + .38 * ny, pz + .38 * nz)
    shade.push(Math.max(.32, Math.min(1, .37 + near * 2.8 + far * 1.25)))
    cell[i] = pos.length / 3
    pos.push(px, py, pz); norm.push(nx, ny, nz)
  }
  for (let z = 1; z < size - 1; z++) for (let y = 1; y < size - 1; y++) for (let x = 1; x < size - 1; x++) {
    const i = x + y * size + z * plane, a = cell[i]
    if (a < 0) continue
    for (let axis = 0; axis < 3; axis++) {
      const axes = [1, size, plane], d = axes[axis]
      if ((samples[i] < 0) === (samples[i + d] < 0)) continue
      const u = axes[(axis + 1) % 3], v = axes[(axis + 2) % 3]
      const b = cell[i - u], c = cell[i - u - v], f = cell[i - v]
      if (Math.min(b, c, f) < 0) continue
      if (samples[i] < 0) index.push(a, b, c, a, c, f)
      else index.push(a, c, b, a, f, c)
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3))
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(norm), 3))
  geometry.setAttribute('occlusion', new BufferAttribute(new Float32Array(shade), 1))
  geometry.setIndex(index)
  geometry.computeBoundingSphere()
  return geometry
}

// Farthest-point sampling partitions the actual skin into compact, irregular
// patches. Vertices share a pivot inside each patch and separate at its seams.
export function fractureSurface(surface: BufferGeometry) {
  const verts = surface.getAttribute('position')
  const centers: number[][] = []
  const nearest = new Float32Array(verts.count).fill(Infinity)
  const region = new Uint8Array(verts.count)
  let next = Math.floor(verts.count / 2)
  for (let k = 0; k < 104; k++) {
    const x = verts.getX(next), y = verts.getY(next), z = verts.getZ(next)
    centers.push([x,y,z])
    let farthest = -1
    for (let i = 0; i < verts.count; i++) {
      const dx = verts.getX(i)-x, dy = verts.getY(i)-y, dz = verts.getZ(i)-z
      const sq = dx*dx+dy*dy+dz*dz
      if (sq < nearest[i]) { nearest[i] = sq; region[i] = k }
      if (nearest[i] > farthest) { next=i; farthest=nearest[i] }
    }
  }
  const expanded = surface.toNonIndexed(), indices = surface.index!.array
  const groups = new Float32Array(indices.length * 4)
  for (let i = 0; i < indices.length; i += 3) {
    const a = region[indices[i]], b = region[indices[i+1]], c = region[indices[i+2]]
    const k = b === c ? b : a, pivot = centers[k]
    const seed = (k*.61803398875+.21)%1
    for (let j=i; j<i+3; j++) {
      groups[j*4]=pivot[0]; groups[j*4+1]=pivot[1]; groups[j*4+2]=pivot[2]; groups[j*4+3]=seed
    }
  }
  expanded.setAttribute('cluster', new BufferAttribute(groups,4))
  return expanded
}
