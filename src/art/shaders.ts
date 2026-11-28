const deformation = /* glsl */`
uniform float clock, stretch, compression, ripple, fragmentation, ascension, crystal, mirror;
uniform vec2 impact, motion;
vec3 flow(vec3 p) {
  float t = clock;
  vec3 q = p;
  // Incompressible-feeling folds from three travelling waves at unequal speeds.
  float a = sin(3.7*p.y + 2.8*p.z - 1.4*p.x + .44*t);
  float b = sin(4.8*p.x - 2.4*p.y + 1.7*p.z - .31*t);
  float c = sin(6.0*p.z + 2.0*p.x + 3.1*p.y + .23*t);
  q.x += .047*a + .025*b;
  q.y += .032*b + .017*c;
  q.z += .076*a + .042*b + .027*c;
  q.z += .052*sin(7.4*p.y + 4.3*p.x + 1.3*a + .21*t);
  q += vec3(.015,.011,.025)*sin(12.1*p.y+4.2*p.x+2.4*a+.18*t);
  q += vec3(.007,.005,.012)*sin(15.9*p.y+7.4*p.x+2.6*b-.11*t);
  q.x += mirror*.18*cos(4.7*p.y + 2.3*p.z);
  float reach = exp(-2.8*dot(p.xy-impact,p.xy-impact));
  vec2 direction = normalize(motion + impact*.3 + vec2(.0001));
  q.xy += stretch * (reach*.48*direction + .085*p.xy);
  q.z += stretch*.11*reach + ripple*.095*sin(13.*distance(p.xy,impact)-4.*t)*exp(-1.15*distance(p.xy,impact));
  q.xy *= vec2(1.+compression*.14,1.-compression*.29);
  q.z *= 1.+compression*.16;
  q *= 1.+.016*sin(t*.56);
  return q;
}
`
export const bodyVert = deformation + /* glsl */`
attribute float occlusion;
#ifdef FRACTURED
attribute vec4 cluster;
vec3 turn(vec3 v, vec3 axis, float a) {
  return v*cos(a)+cross(axis,v)*sin(a)+axis*dot(axis,v)*(1.-cos(a));
}
#endif
varying vec3 surfaceNormal;
varying float ambient;
void main() {
  vec3 n = normalize(normal);
  vec3 tangent = normalize(cross(n, abs(n.y)>.85 ? vec3(1,0,0):vec3(0,1,0)));
  vec3 binormal = cross(n,tangent);
  vec3 q = flow(position);
  vec3 tangent2 = flow(position + .003*tangent)-q;
  vec3 binormal2 = flow(position + .003*binormal)-q;
  vec3 deformedNormal=normalize(cross(tangent2,binormal2));
#ifdef FRACTURED
  float f=smoothstep(.0,1.,fragmentation);
  vec3 pivot=flow(cluster.xyz);
  float seed=cluster.w, a=seed*6.28318;
  vec3 axis=normalize(vec3(cos(a),sin(a*2.),.4));
  vec3 displacementDir=normalize(pivot+.25*axis);
  float angle=f*(1.5+seed*3.0);
  vec3 shard=turn(q-pivot,axis,angle)*(1.-.88*f);
  vec3 center=pivot*(1.-.22*f)+displacementDir*f*(.19+.47*seed);
  float coil=seed*23.+clock*.23;
  center=mix(center,vec3(cos(coil)*.84,(seed-.5)*1.74,sin(coil)*.84),ascension*f*.90);
  q=center+shard;
  deformedNormal=turn(deformedNormal,axis,angle);
#endif
  surfaceNormal=normalize(normalMatrix*deformedNormal);
  ambient = occlusion;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(q,1.);
}
`
const studio = /* glsl */`
uniform sampler2D studioMap;
uniform float studioReady;
float source(vec3 r, vec3 center, vec2 aperture, float diffusion) {
  vec3 axis = normalize(center), side = normalize(cross(vec3(0,1,0),axis));
  vec3 up = cross(axis,side);
  float z = dot(r,axis);
  vec2 p = abs(vec2(dot(r,side),dot(r,up))) / max(.001,z);
  vec2 edge = 1.-smoothstep(aperture-diffusion,aperture+diffusion,p);
  return edge.x*edge.y*step(0.,z);
}
vec3 mercury(vec3 n, float ao) {
  vec3 r = reflect(vec3(0.,0.,-1.),n);
  vec3 color = vec3(.018,.020,.023);
  // Large diffusers and narrow kickers in a dark, curved photography studio.
  float vault = smoothstep(-.12,.98,r.y);
  color += vec3(.34,.35,.355)*vault*vault;
  color += vec3(.115,.127,.14)*smoothstep(.24,.81,-r.y);
  color += vec3(.66,.69,.73)*source(r,vec3(-.92,.58,.67),vec2(.64,.56),.14);
  color += vec3(.83,.84,.86)*source(r,vec3(-.80,.84,.26),vec2(.75,.12),.08);
  color += vec3(.60,.62,.64)*source(r,vec3(.80,.34,-.44),vec2(.52,.78),.10);
  color += vec3(.44,.45,.46)*source(r,vec3(-.67,-.38,-.72),vec2(.74,.22),.07);
  color += vec3(.68,.64,.59)*source(r,vec3(.78,-.19,.70),vec2(.115,.82),.052);
  color += vec3(.65,.65,.66)*source(r,vec3(.19,.98,-.30),vec2(.90,.20),.04);
  color += vec3(.38,.40,.41)*source(r,vec3(-.18,-.89,.44),vec2(.74,.08),.028);
  float rim = pow(1.-clamp(n.z,0.,1.),3.);
  color += rim*vec3(.125,.135,.14);
  color *= mix(.46,1.,ao);
  // Gentle highlight roll-off in optical display space.
  vec2 uv=vec2(atan(r.z,r.x)*.15915494+.70,asin(clamp(r.y,-1.,1.))*.31830989+.50);
  vec3 environment=texture2D(studioMap,uv).rgb;
  float lum=dot(environment,vec3(.24,.64,.12));
  environment=mix(vec3(lum),environment,.32);
  vec3 lamps=pow(color/(.54+color),vec3(.90));
  vec3 coating=.80*pow(environment,vec3(1.38))+.57*pow(lamps,vec3(1.65))+.17*rim;
  return min(vec3(.994),mix(lamps*1.2,coating,studioReady)*mix(.75,1.,ao));
}
`
export const bodyFrag = studio + /* glsl */`
uniform float fragmentation, crystal, material;
varying vec3 surfaceNormal;
varying float ambient;
void main() {
  vec3 n = normalize(surfaceNormal)*(gl_FrontFacing?1.:-1.);
  vec3 faceted = normalize(floor(n*13.+.5)/13.);
  vec3 metal=mercury(normalize(mix(n,faceted,crystal)),ambient);
  // File classes leave only a restrained optical trace in the mercury.
  vec3 tint=material<.5?vec3(.0):material<1.5?vec3(.008,.016,.025):material<2.5?vec3(.021,.014,.006):vec3(.006,.018,.017);
  gl_FragColor = vec4(min(vec3(.996),metal+tint),1.);
}
`
export const particleVert = deformation + /* glsl */`
attribute vec4 seed;
uniform float resolution;
varying vec3 specular;
void main(){
  float f = smoothstep(.0,1.,fragmentation), a = seed.x*6.28318;
  vec3 origin = flow(position);
  vec3 dir = normalize(position+vec3(cos(a),sin(a),sin(2.*a))*seed.y*.48);
  vec3 q = origin*(1.-.23*f) + dir*f*(.12+.69*seed.y);
  float twist = f*(.27+.43*seed.z);
  q.xy = mat2(cos(twist),-sin(twist),sin(twist),cos(twist))*q.xy;
  float spiral = seed.x*23.+clock*.23;
  vec3 orbital = vec3(cos(spiral)*(1.-.52*seed.z),1.72*(seed.x-.5),sin(spiral)*.9);
  q = mix(q,orbital,ascension*f*.86);
  vec4 mv = modelViewMatrix*vec4(q,1.);
  gl_Position = projectionMatrix * mv;
  float dance = .80+.20*sin(clock*.84+seed.z*110.);
  gl_PointSize = clamp(resolution*(.0012+.011*pow(seed.w,5.))*dance*(.2+.8*f),1.,14.);
  float metal = .20 + .77*pow(seed.w,.95);
  specular = vec3(metal*.985,metal,metal*1.014);
}
`
export const particleFrag = /* glsl */`
uniform float fragmentation;
varying vec3 specular;
void main(){
  vec2 xy=gl_PointCoord*2.-1.;
  float d=dot(xy,xy);
  if(d>1.) discard;
  float z=sqrt(max(0.,1.-d));
  float band=dot(vec3(xy,z),normalize(vec3(-.5,-.70,.5)));
  float v=.23+.32*z+.84*smoothstep(.42,.80,band)+.28*exp(-18.*abs(band+.29));
  float alpha=(1.-smoothstep(.65,1.,d))*smoothstep(.0,.23,fragmentation);
  gl_FragColor=vec4(specular*v,alpha);
}
`
