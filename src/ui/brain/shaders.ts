/** SpaceLink — the small programs of the graphics card that draw the brain. */

/** Places for colours of regions. The last one is for what belongs to none. */
export const TONES = 48

export const HEAD = '#version 300 es\nprecision highp float;\n'

/** Where a neuron is on its way from the brain before: around the outside, not through the middle. */
const GLIDE = `
vec3 glideTo(vec3 a, vec3 b, float t) {
  if (t >= 1.) return b;
  vec3 p = mix(a, b, t);
  return p * mix(1., mix(length(a), length(b), t) / max(length(p), .001), .85);
}`

/** The light on a neuron: it comes quickly and goes slowly. Without movement it stands, and goes after twice the time. */
const LIGHT = `
float lightOf(vec4 state, float time, float still) {
  float age = time - state.x; if (age < 0. || age > 60.) return 0.;
  float comes = smoothstep(0., .12, age);
  if (still > .5) return comes * (1. - smoothstep(state.y * 2., state.y * 2. + .4, age));
  return comes * exp(-age / state.y) * (1. - smoothstep(state.y * 2.5, state.y * 4., age));
}`

/** Points of the skin in one row of the pictures they lie in on the card. */
export const ROW = 512

/*
 * The folded skin. One sees through it: little where one looks straight at it, less at its edges and in its folds.
 * Its points lie on the card once, and are looked up there: from far one by one, and from near three at a time, by what
 * is fetched then.
 */
export const SKIN = `${HEAD}
layout(location=0) in uvec3 who; layout(location=1) in vec2 part;
uniform highp sampler2D skin; uniform sampler2D tints; uniform mat4 view; uniform vec3 little; uniform float folded, breath, grow;
out vec3 vNor, vAt; out vec4 vTint; out float vFold, vEnd, vStem;
vec3 p, n; vec4 tint; float fold, high, kind;
void point(uint of) {
  int i = int(of); ivec2 to = ivec2(i % ${ROW}, i / ${ROW}), t = to * ivec2(3, 1);
  vec4 a = texelFetch(skin, t, 0), up = texelFetch(skin, t + ivec2(1, 0), 0), nor = texelFetch(skin, t + ivec2(2, 0), 0);
  kind = up.w; p = a.xyz + up.xyz * (breath - a.w * folded) + (kind == 2. ? little : vec3(0.));
  n = normalize(mix(up.xyz, nor.xyz, folded)); fold = mix(.6, nor.w, folded); high = a.y; tint = texelFetch(tints, to, 0);
}
void put(vec3 at, float high) {
  vAt = at * grow; vStem = step(2.5, kind); vEnd = mix(1., smoothstep(-1.05, -.60, high) * smoothstep(-.22, -.50, high), vStem);
  gl_Position = view * vec4(vAt, 1.);
}`

export const SKIN_V = `${SKIN}
void main() { point(who.x); vNor = n; vTint = tint; vFold = fold; put(p, high); }`

/*
 * Its light. What is farther away stands in a little haze (`depth`), so that one half stands before the other.
 * The lamp is a cool one: under it all the regions belong to one brain, and still each has its own colour (`own`).
 * The valleys are not black: a little of the light at the edges falls into them, and some shines through the thin
 * crowns from behind them.
 */
export const SKIN_F = `${HEAD}
in vec3 vNor, vAt; in vec4 vTint; in float vFold, vEnd, vStem;
uniform vec3 eye, back, rim, lamp; uniform float far, light, strength, dim, calm; out vec4 o;
void main() {
  vec3 n = normalize(vNor), v = normalize(eye - vAt);
  float nv = dot(n, v); if (far > .5) nv = -nv; nv = clamp(nv, 0., 1.);
  float edge = pow(1. - nv, 2.4), crown = smoothstep(-.75, .55, vFold), top = smoothstep(.15, .95, vFold);
  float key = dot(n, lamp), day = .5 + .5 * key, shine = pow(max(dot(n, normalize(lamp + v)), 0.), 38.);
  float depth = smoothstep(-.85, .75, dot(vAt, back));
  vec3 own = vTint.rgb * (light < .5 ? vec3(.90, .93, 1.26) : vec3(.99, .96, 1.13));
  if (light < .5) {
    vec3 c = own * (.030 + .52 * day * day * crown + .12 * top * day) + mix(rim, own, .40) * edge * .70 + rim * shine * .24 * crown;
    c += rim * .035 * (1. - crown);
    c += own * rim * .22 * pow(clamp(-key * .5 + .5, 0., 1.), 3.) * crown;
    c *= mix(.58, 1.08, depth);
    float a = mix(.74, .36, crown) + edge * .30;
    if (far > .5) { c = own * .10 * crown + rim * edge * .16; a = .12; }
    c *= mix(.62, 1., dim) * mix(1., .62, calm);
    o = vec4(c, min(a, 1.)) * strength * vEnd * mix(1., .42, vStem);
  } else {
    vec3 c = mix(vec3(1.), own, .74) * (.72 + .38 * day); c = mix(c * mix(vec3(.72, .68, .84), own, .45), c, crown);
    c = mix(c, mix(rim, own * .55, .35), edge * .52); c += shine * .20 * crown;
    c = mix(mix(c, vec3(.93, .92, .97), .38), c, depth);
    float a = mix(.80, .56, crown) + edge * .40;
    if (far > .5) a = .10 + edge * .22;
    a = min(a, 1.) * strength * vEnd * mix(1., .55, vStem) * mix(.8, 1., dim); o = vec4(c * a, a);
  }
}`

/*
 * The fibres: thin lines, one strip for each strand. Along some of them goes the slow glow, which means nothing: the brain breathes.
 * Each has it at its own time (`way`): one passage in 9 to 14 seconds, and then nine times as long nothing.
 */
export const FIBRE = `${HEAD}
layout(location=0) in vec4 at; layout(location=1) in vec4 own;
uniform mat4 view; uniform vec3 eye, tones[${TONES}]; uniform float grow, time, dim, near, alpha, glows, grown; out vec4 c;
void line(vec4 q) {
  vec3 p = q.xyz * grow; gl_Position = view * vec4(p, 1.);
  float d = distance(eye, p), mid = smoothstep(0., .22, q.w) * smoothstep(1., .78, q.w), seed = (own.z + own.w / 256.) / 256.;
  vec3 tint = mix(tones[int(own.x + .5)], tones[int(own.y + .5)], smoothstep(.25, .75, q.w));
  float way = fract(time / (90. + 50. * fract(seed * 7.31)) + seed * 13.7) * 14. - .2, u = fract(seed * 57.3) < .5 ? q.w : 1. - q.w;
  float glow = glows * exp(-pow((u - way) / .10, 2.));
  float a = alpha * dim * smoothstep(0., 1., grown * 1.6 - q.w * .6) * mix(1., .46, mid) * mix(1., .34, smoothstep(near - .9, near + .8, d));
  c = vec4(tint * vec3(.94, .96, 1.14) * mix(1.10, .92, mid) * (1. + .33 * glow), min(a * (1. + 2.4 * glow) + .05 * glow * dim, 1.));
}`

export const FIBRE_V = `${FIBRE}
void main() { line(at); }`

export const FIBRE_F = `${HEAD}
in vec4 c; uniform float light; out vec4 o;
void main() { if (c.a < .002) discard; o = vec4(min(c.rgb, 1.) * c.a, light < .5 ? c.a * .82 : c.a); }`

/* The links between two folders, as nerves: a band, and in it thin threads that wind around each other. */
export const NERVE_V = `${HEAD}
layout(location=0) in vec4 at; layout(location=1) in vec4 next; layout(location=2) in vec4 own; layout(location=3) in float wide;
uniform mat4 view; uniform vec3 tones[${TONES}]; uniform vec2 size; uniform float grow, scale, dense;
out vec3 vTint; out float vSide, vAlong, vWide; flat out float vSeed;
void main() {
  vec4 a = view * vec4(at.xyz * grow, 1.), b = view * vec4(next.xyz * grow, 1.);
  vec2 d = normalize((b.xy / b.w - a.xy / a.w) * size + 1e-5);
  float ends = smoothstep(0., .16, next.w) * smoothstep(1., .84, next.w);
  vWide = clamp(wide * mix(.45, 1., ends) * scale * grow / a.w, 3. * dense, 26. * dense);
  vSide = at.w; vAlong = next.w; vSeed = own.z / 255.; vTint = mix(tones[int(own.x + .5)], tones[int(own.y + .5)], smoothstep(.2, .8, next.w));
  a.xy += vec2(-d.y, d.x) * vSide * vWide / size * a.w; gl_Position = a;
}`

/* `thin` is how wide a thread is, as a part of half the band. The glow that goes along it is only a breath: a spark means something, this does not. */
export const NERVE_F = `${HEAD}
in vec3 vTint; in float vSide, vAlong, vWide; flat in float vSeed; uniform float light, time, alpha, dense, glows; out vec4 o;
void main() {
  float thin = 1.9 * dense / vWide, a = 0., ends = smoothstep(0., .16, vAlong) * smoothstep(1., .84, vAlong);
  int many = int(clamp(vWide / (3.4 * dense), 2., 7.));
  for (int k = 0; k < 7; k++) {
    if (k >= many) break;
    float h = fract(sin(float(k) * 12.99 + vSeed * 78.2) * 43758.5), g = fract(h * 91.7);
    float d = (vSide - (1. - thin) * sin(vAlong * (2. + 3. * h) + g * 6.283 + vSeed * 40.)) / thin;
    a += exp(-d * d) * mix(.35, .9, g);
  }
  a = min(a, 1.1) * .55 + .20 * (1. - vSide * vSide);
  float way = fract(time / (15. + 9. * vSeed) + vSeed * 13.7) * 2.6 - .3, u = fract(vSeed * 57.3) < .5 ? vAlong : 1. - vAlong;
  float glow = glows * exp(-pow((u - way) / .11, 2.));
  a = min(a * alpha * ends * (.62 + .30 * glow), 1.);
  o = vec4(min(vTint * (.92 + .16 * glow), 1.) * a, light < .5 ? a * .8 : a);
}`

/**
 * All that is to be known of one neuron: where it is (`p`), how many points of the screen its body is wide (`s`),
 * how much of it is seen, its colour and its light. `close` says how much of its arms is drawn by themselves.
 * From far even a large one is a dot. From near it becomes a cell that one can look into.
 */
export const SELF = `
uniform mat4 view; uniform vec3 eye, accent, tones[${TONES}]; uniform float grow, time, still, glide, dim, scale, dense, crowd, least;
vec3 p, tint; float s, seen, glow, close, facing, young, there;
${GLIDE}${LIGHT}
void self(vec4 at, vec4 from, vec4 up, vec4 lit, vec4 state, vec2 life, float region) {
  p = glideTo(from.xyz, at.xyz, glide) * grow;
  float born = smoothstep(life.x, life.x + 1.3, time); there = born * (1. - smoothstep(life.y, life.y + 1.5, time));
  young = life.x < 0. ? 0. : crowd * born * (1. - smoothstep(life.x + .9, life.x + 4., time));
  facing = smoothstep(-.35, .35, dot(normalize(up.xyz), normalize(eye - p)));
  glow = lit.a * lightOf(state, time, still);
  seen = there * mix(.35, 1., facing) * mix(dim, 1., max(glow, state.z));
  s = mix(from.w, at.w, glide) * scale / (view * vec4(p, 1.)).w / dense; close = smoothstep(least, least * 1.8, s) * there;
  s *= dense / (1. + max(0., s - 7.) / mix(17., 95., smoothstep(12., 30., s)));
  tint = mix(tones[int(min(region, ${(TONES - 1).toFixed(1)}) + .5)], accent, state.w * state.z);
}`

/*
 * The neurons as dots, with their arms drawn into the dot. From near they are cells: `near` says how much, 0 to 1.
 * Its depth is taken a little nearer to the eye, so that the fold it stands on does not cut its light.
 * What shines behind the brain shines through it.
 */
export const neuronV = (near = '0.'): string => `${HEAD}
layout(location=0) in vec4 at; layout(location=1) in vec4 from; layout(location=2) in vec4 up; layout(location=3) in float region;
layout(location=4) in vec2 life; layout(location=5) in vec4 lit; layout(location=6) in vec4 state;
uniform float most, behind; out vec4 vTint, vLit, vState; out float vSize, vBody, vNear, vArms;
${SELF}
void main() {
  self(at, from, up, lit, state, life, region); gl_Position = view * vec4(p, 1.);
  vNear = ${near};
  s *= (1. + mix(1.1, .25, vNear) * glow + .5 * young + .4 * state.z) * mix(.75, 1., facing) * there * mix(1.5, 1., there);
  vSize = min(s * mix(6., 3.4, vNear), most); vBody = min(s / vSize, .45); vArms = 1. - max(close, vNear); gl_PointSize = there < .01 ? 0. : max(vSize, 5.);
  vec4 q = view * vec4(p + normalize(eye - p) * .055, 1.); gl_Position.z = q.z / q.w * gl_Position.w;
  if (there < .01) gl_Position = vec4(2., 2., 2., 1.);
  if (behind > .5) { seen *= mix(.30, .75, glow); glow *= .80; }
  vTint = vec4(mix(tint, vec3(1.), young * .35), seen); vLit = vec4(lit.rgb, glow); vState = vec4(up.w, state.z, facing, young);
}`

/*
 * Seven arms, none like the other: each has its own way, length and fork. Each branch forks once more, and they become
 * thinner towards their ends. On a light skin a neuron is darker than that (`ink`), or it would be lost there. What it is
 * from near is put in: its form, and what one sees of it by night and by day.
 */
export const neuronF = (form = '', night = '', day = ''): string => `${HEAD}
in vec4 vTint, vLit, vState; in float vSize, vBody, vNear, vArms; uniform float light, dense, crowd; out vec4 o;
void main() {
  vec2 q = gl_PointCoord * 2. - 1.; float r = length(q); if (r > 1.) discard;
  float body = vBody, aa = 1.6 / max(vSize, 5.), arms = 0., angle = atan(q.y, q.x);
  if (vSize > 34. * dense && vArms > 0.) {
    float turn = (angle / 6.2832 + .5 + vState.x) * 7., k = floor(turn);
    vec3 h = fract(sin(vec3(k * 12.99 + vState.x * 78.2, k * 39.35 + vState.x * 11.1, k * 73.16 + vState.x * 45.2)) * 43758.5);
    float away = (turn - k - .5 - (h.x - .5) * .45 - (h.y - .5) * .55 * r + .05 * sin(r * 26. + h.z * 6.)) * .8976, ends = .40 + .48 * h.z;
    float fork = max(0., r - ends * .42) * (.55 + .5 * h.y), twig = max(0., r - ends * .70) * (.35 + .4 * h.x);
    float d = abs(abs(abs(away) * r - fork * .55) - twig * .5), w = .036 * pow(max(1. - r / ends, 0.), 1.3) + .003 + aa * .38;
    arms = smoothstep(w, w * .35, d) * smoothstep(ends, ends * .8, r) * smoothstep(34. * dense, 80. * dense, vSize) * .60 * vArms;
  }
  float l = r, kernel = 0., seed = 0.; ${form}
  float soma = smoothstep(body + aa, body - aa, l), core = max(soma, arms), heart = smoothstep(body * .75, 0., r), white = heart;
  float g = vLit.a, halo = exp(-r * r * (7. - 2.5 * vNear)) * (1. - r), marked = vState.y;
  if (light < .5) {
    vec3 c = mix(vTint.rgb, vec3(1.), .12 + .60 * heart * (1. - .45 * marked)) * core * vTint.a;
    ${night}
    c += vTint.rgb * halo * (.24 * crowd + .5 * vState.w + .30 * marked) * vTint.a;
    c = mix(c, mix(vLit.rgb, vec3(1.), .85 * white) * core, min(1., g * 1.3));
    c += vLit.rgb * halo * 1.25 * g;
    o = vec4(c, min(1., core * max(vTint.a, g) * .9 + halo * (g * .55 + marked * .4)));
  } else {
    vec3 ink = clamp(mix(vec3(dot(vTint.rgb, vec3(.3, .59, .11))), vTint.rgb, 1.8), 0., 1.) * .74;
    ${day}
    vec3 c = mix(mix(ink, vTint.rgb, marked * (1. - seed * vNear)), vLit.rgb * mix(1., .75, seed * vNear), min(1., g * 1.4)); float a = core * vTint.a;
    float h = halo * (.20 * vTint.a + .85 * g + (.4 * vState.w + .5 * marked) * vTint.a) * (1. - a);
    o = vec4(c * a + mix(vTint.rgb, vLit.rgb, min(1., g * 2.)) * h, a + h);
  }
}`

/* Sparks and rings. One that is at work is a ring that is not closed, and goes round. */
export const SPARK_V = `${HEAD}
layout(location=0) in vec4 at; layout(location=1) in vec4 tint; layout(location=2) in float kind;
uniform mat4 view; uniform float scale, most; out vec4 c; flat out float k; out float px;
void main() { gl_Position = view * vec4(at.xyz, 1.); gl_PointSize = px = clamp(at.w * scale / gl_Position.w, 2., most); c = tint; k = kind; }`

export const SPARK_F = `${HEAD}
in vec4 c; flat in float k; in float px; uniform float light, dense, strong; out vec4 o;
void main() {
  vec2 q = gl_PointCoord * 2. - 1.; float r = length(q); if (r > 1.) discard;
  float a, white = 0., soft = .7;
  if (k < .5) { a = exp(-r * r * 6.) * (1. - r); white = smoothstep(.30, .0, r); soft = .6; }
  else {
    float w = 2.4 * dense * strong / px; a = smoothstep(w * 1.6, w * .4, abs(r - .8)) + .22 * exp(-pow((r - .8) / .13, 2.)) * smoothstep(1., .9, r);
    if (k > 1.5) { float t = fract(atan(q.y, q.x) / 6.2832 + fract(k)); a *= smoothstep(.02, .06, t) * smoothstep(.80, .76, t); }
  }
  a = min(a, 1.) * c.a;
  o = light < .5 ? vec4(mix(c.rgb, vec3(1.), white * .8) * a, a * soft) : vec4(mix(c.rgb, c.rgb * .8, white) * a, a);
}`

/* Bands of a few pixels, for what is to be noticed: links that are asked for, and the tails of the sparks. */
export const BAND_V = `${HEAD}
layout(location=0) in vec4 at; layout(location=1) in vec4 next; layout(location=2) in vec4 tint;
uniform mat4 view; uniform vec2 size; out vec4 c; out float side;
void main() {
  vec4 a = view * vec4(at.xyz, 1.), b = view * vec4(next.xyz, 1.);
  vec2 d = normalize((b.xy / b.w - a.xy / a.w) * size + 1e-5); side = at.w;
  a.xy += vec2(-d.y, d.x) * side * next.w / size * a.w; gl_Position = a; c = tint;
}`

export const BAND_F = `${HEAD}
in vec4 c; in float side; uniform float light; out vec4 o;
void main() { float a = c.a * (1. - side * side * .85); o = vec4(c.rgb * a, light < .5 ? a * .6 : a); }`
