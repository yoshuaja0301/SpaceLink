/**
 * SpaceLink — the small programs with which the graphics card draws the neurons.
 *
 * Every number between 0 and 1 is a part of something. In the dark look light is
 * added to the ground, in the light look ink is laid on it, so a light on
 * something would be invisible there if it were only added.
 */
import { ARM_SAID, BUNDLE, MOST_REGIONS, PIECE, WAY } from '../../core/brain/known'
import { MOST_PULLS } from '../../core/brain/pull'
import { MEANT } from './picture'

/** While one network turns into another the regions of both are there. */
export const ROWS = MOST_REGIONS * 2
/** How wide the tables are that the card looks numbers up in: whole pieces and whole strands of lines, whole cells, and all arms of one kind. */
export const LINE_WIDE = BUNDLE * 40
export const CELL_WIDE = 1024
export const TWIG_WIDE = 2048
/** Ways that lie on the card at the same time. */
export const WAY_ROWS = 512
/** Steps of a run along its way. */
export const STEPS = 48

/** In which place each table lies. */
export const TABLES = { line: 0, now: 1, own: 2, state: 3, twigs: 4, ways: 5 } as const

/**
 * What all programs know of a frame. It goes to the card once and as it is, so
 * these are in the same order as in `Frame` of `glPicture`: a matrix, then
 * always four numbers together.
 */
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
layout(std140) uniform Frame {
  mat4 view;
  vec3 eye; float scale;
  vec2 size; float dense, time;
  float focus, fades, sway, still;
  float light, dim, strong, grown;
  vec3 accent; float pulled;
  vec4 pulls[${MOST_PULLS * 3}];
  vec4 tones[${ROWS}];
  vec4 shifts[${ROWS}];
};
/* From where the light comes on the screen. */
const vec2 LAMP = vec2(-.55, .84);
/* What is right before the eye is out of the way. */
float awayAt(float w) { return smoothstep(.16, .55, w / focus); }
/* And what is far is fainter. */
float seenAt(float w) { return max(exp(-max(w - focus, 0.) / fades), mix(.10, .45, strong)) * awayAt(w); }
/* How far something loses its edge there, in points. */
float blurAt(float w) { return min(abs(w - focus) / w * 15., 15.) * dense; }
/* Half of how wide something is there, in points. */
float wideAt(float size, float w) { return size * scale / w; }
/* How much of a point is covered by something that is \`r\` wide on each side, when it is as soft as \`b\`. */
float within(float d, float r, float b) { float s = .62 + b; return 1. - smoothstep(r - s, r + s, abs(d)); }
/* The same, but what is soft is fainter: it has the same light on more points. */
float cover(float d, float r, float b) { return within(d, r, b) * (r + .45) / (r + b * .95 + .45); }
`

/** Where something is: the same sums as in \`core/brain/pull.ts\`, where they are explained. */
export const PLACE = `
vec3 shifted(vec3 p, int f, int g, float part) { vec4 a = shifts[f], b = shifts[g]; return mix(p * a.w + a.xyz, p * b.w + b.xyz, part); }
vec3 bent(vec3 p) {
  vec3 to = p;
  for (int i = 0; i < int(pulled) * 3; i += 3) {
    vec4 at = pulls[i], by = pulls[i + 1]; float body = pulls[i + 2].x;
    vec3 d = at.xyz - p; float part = max(0., length(d) - body) / (at.w - body);
    if (part < 1.) to += by.xyz * pow(1. - part, 3.) + d * by.w * pow(1. - part * part, 2.);
  }
  return to;
}
vec3 drifted(vec3 p) {
  return p + sway * vec3(sin(p.y * 1.7 + time * .43) + .5 * sin(p.z * 2.3 - time * .31), sin(p.x * 1.5 + time * .37 + 1.) + .5 * sin(p.z * 1.9 + time * .29), sin(p.x * 1.3 - time * .33 + 2.));
}
`

/** A strip along a line: one place of it, moved to its side. `q` is where it goes on, `r` half of how wide it is, `more` what it needs beside it. */
const STRIP = `
out float vD, vR, vB, vSeen; out vec2 vSide;
void strip(vec3 p, vec3 q, float r, float more) {
  vec4 c = view * vec4(p, 1.), e = view * vec4(q, 1.); float side = float(gl_VertexID & 1) * 2. - 1.;
  vec2 d = (e.xy / e.w - c.xy / c.w) * size; float l = length(d); d = l > 1e-5 ? vec2(-d.y, d.x) / l : vec2(0., 1.);
  // Thinner than a hair it does not get, but fainter.
  float px = wideAt(r, c.w), thin = mix(.42, .7, strong) * dense;
  vB = blurAt(c.w); vR = max(px, thin); vSeen = seenAt(c.w) * min(1., px / thin);
  float wide = vR + vB + 1.5 + more; vD = side * wide; vSide = d;
  c.xy += d * vD * 2. / size * c.w; gl_Position = c;
}
`
const STRIP_IN = 'in float vD, vR, vB, vSeen; in vec2 vSide;'

/** Round, with the light from above. A thin one is only a line. */
const ROUND = `
vec3 rounded(vec3 c) {
  float x = clamp(vD / vR, -1., 1.), z = sqrt(1. - x * x), k = smoothstep(1.6, 5., vR), up = x * dot(vSide, LAMP);
  return c * mix(1., light > .5 ? .80 + .26 * z + .10 * up : .50 + .50 * z + .30 * up, k);
}
`

/** A line of the network, one point after the other. `u` is counted in points. */
const LINE = (points: number): string => `
uniform sampler2D line; uniform int first;
vec4 one(int k) { int i = gl_InstanceID * ${points} + min(k, ${points - 1}); return texelFetch(line, ivec2(i % ${LINE_WIDE}, i / ${LINE_WIDE}), 0); }
vec4 at(float u) { float k = floor(u); return mix(one(int(k)), one(int(k) + 1), u - k); }
`

/** The arms of the large cells. */
export const ARM_V = `${HEAD}${PLACE}${STRIP}${LINE(PIECE)}
layout(location=0) in vec${ARM_SAID} said;
out vec3 vC; out float vGlow, vEnds;
vec2 onScreen(vec4 c) { return c.xy / max(c.w, .01) * size * .5; }
void main() {
  // At the very beginning it comes out of the body, with a point at its end.
  float till = clamp((grown * 1.15 - said.y) / max(said.z - said.y, 1e-3), 0., 1.) * ${PIECE - 1}., u = min(float(gl_VertexID >> 1), till);
  int row = first + int(said.x); vec4 a = at(u);
  vec3 p = shifted(a.xyz, row, row, 0.), q = shifted(at(min(u + 1., ${PIECE - 1}.)).xyz, row, row, 0.), o = shifted(at(max(u - 1., 0.)).xyz, row, row, 0.);
  p = drifted(bent(p)); q = drifted(bent(q)); o = drifted(bent(o));
  strip(p, p + (q - o), a.w * shifts[row].w * (grown < 1. ? min(1., (till - u) * .4) : 1.), 0.);
  vEnds = distance(onScreen(view * vec4(p, 1.)), onScreen(view * vec4(drifted(bent(shifted(one(0).xyz, row, row, 0.))), 1.)));
  vC = tones[row].rgb;
  // The slow glow goes along each arm at a time of its own, towards the body.
  float s = mix(said.y, said.z, u / ${PIECE - 1}.), turn = 10. + 4. * fract(said.w * 7.31);
  vGlow = still > .5 ? 0. : exp(-pow((s - 1.45 + 2.4 * fract(time / turn + said.w)) / .16, 2.));
}`
export const ARM_F = `${HEAD}${STRIP_IN}${ROUND}
in vec3 vC; in float vGlow, vEnds; uniform float shown; out vec4 o;
void main() {
  // It begins round, inside the one that it leaves.
  float a = cover(length(vec2(vD, max(0., vR - vEnds))), vR, vB) * vSeen; if (a < .004) discard;
  vec3 c = rounded(vC);
  if (light < .5) { c *= .74 + .50 * vGlow; a *= .95; }
  else c = mix(c, vec3(1.), .16 - .16 * vGlow);
  a *= dim * shown; o = vec4(c * a, a);
}`

/** The bundles between folders: thin threads in sheaths, one short piece after the other, as the long fibres of nerves have them. */
export const CORD_V = `${HEAD}${PLACE}${STRIP}${LINE(BUNDLE)}
layout(location=0) in vec4 said; layout(location=1) in float phase;
out vec3 vC; out float vGlow, vLong, vPx;
void main() {
  int k = gl_VertexID >> 1, f = first + int(said.x), g = first + int(said.y); float t = float(k) / ${BUNDLE - 1}., each = 1. / ${BUNDLE - 1}.; vec4 a = one(k);
  vec3 p = shifted(a.xyz, f, g, t), q = shifted(one(k + 1).xyz, f, g, min(t + each, 1.)), o = shifted(one(max(k - 1, 0)).xyz, f, g, max(t - each, 0.));
  p = drifted(bent(p)); q = drifted(bent(q)); o = drifted(bent(o));
  strip(p, p + (q - o), a.w, 0.);
  vC = mix(tones[f].rgb, tones[g].rgb, smoothstep(.15, .85, t)); vSeen *= said.z;
  vLong = t * said.w; vPx = wideAt(1., gl_Position.w);
  float turn = 9. + 5. * fract(phase * 5.7), c = -.3 + 1.6 * fract(time / turn + phase);
  vGlow = still > .5 ? 0. : exp(-pow((t - (phase > .5 ? 1. - c : c)) / .09, 2.));
}`
export const CORD_F = `${HEAD}${STRIP_IN}${ROUND}
in vec3 vC; in float vGlow, vLong, vPx; uniform float shown; out vec4 o;
void main() {
  float each = .078, x = (fract(vLong / each) - .5) * each * vPx, half_ = each * vPx * .5 - max(dense, .0065 * vPx);
  float s = .62 + vB, sheath = 1. - smoothstep(half_ - s, half_ + s, abs(x) + max(0., abs(vD) - vR * .35) * .7);
  float a = max(cover(vD, vR, vB) * mix(1., sheath, smoothstep(26., 6., vB / dense * 4.)), cover(vD, vR * .34, vB) * .55) * vSeen; if (a < .004) discard;
  vec3 c = rounded(vC);
  if (light < .5) { c *= .92 + .45 * vGlow; a *= .92; }
  else { c = mix(c, vec3(1.), .22 - .22 * vGlow); a *= .9; }
  a *= dim * shown * smoothstep(.6, 1., grown); o = vec4(c * a, a);
}`

/** What is known of a small neuron, or of the body of a folder. */
const CELL = `
layout(location=0) in int cell; uniform sampler2D now, own, state;
vec4 lookUp(sampler2D t, int i) { return texelFetch(t, ivec2(i % ${CELL_WIDE}, i / ${CELL_WIDE}), 0); }
/* The same sum as \`strengthOf\` in \`picture.ts\`. */
float strengthOf(float age, float takes) {
  if (age < 0.) return 0.;
  float comes = smoothstep(0., .12, age);
  if (still > .5) return comes * (1. - smoothstep(takes * 2., takes * 2. + .4, age));
  return comes * exp(-age / takes * 1.6) * (1. - smoothstep(takes * 1.6, takes * 2.6, age));
}
flat out vec3 vC, vLit; out float vLight; flat out float vHeld, vBright;
/* What lights it: what happened, and for as long as it is meant the accent. */
void lights() {
  vec4 a = lookUp(state, cell * 2), b = lookUp(state, cell * 2 + 1); float age = time - a.x;
  vLight = min(1., a.z * strengthOf(age, max(abs(a.y), .001))); vHeld = b.w;
  vLit = mix(accent, b.rgb, vLight / max(1. - (1. - vLight) * (1. - vHeld), .001));
  vBright = max(dim, max(a.w, min(1., vLight * 1.4)));
}
/* How far out in the arms the light is. */
float frontOf(vec4 a) { return a.y < 0. ? 9. : (time - a.x) * 1.5; }
`
const CELL_IN = 'flat in vec3 vC, vLit; in float vLight; flat in float vHeld, vBright;'

/** The arms of the small neurons that are near enough. */
export const TWIG_V = `${HEAD}${PLACE}${STRIP}${CELL}
uniform sampler2D twigs; uniform int row;
out float vFine, vEnds;
void main() {
  int k = gl_VertexID >> 1; vec4 t = texelFetch(twigs, ivec2(k * 2, row), 0), d = texelFetch(twigs, ivec2(k * 2 + 1, row), 0);
  vec4 me = lookUp(now, cell), mine = lookUp(own, cell); vec3 c = drifted(me.xyz);
  // Each is turned in its own way, and spread a little towards who looks.
  float u = mine.x * 6.2832, v = fract(mine.x * 57.31) * 1.4 - .7, cu = cos(u), su = sin(u), cv = cos(v), sv = sin(v);
  mat3 turn = mat3(cu, su, 0., -su, cu, 0., 0., 0., 1.) * mat3(1., 0., 0., 0., cv, sv, 0., -sv, cv);
  vec3 to = normalize(eye - c), p = turn * t.xyz, q = turn * normalize(d.xyz);
  // The ends are never quite still.
  if (still < .5) p += .66 * d.w * d.w * vec3(sin(time * .55 + u * 3. + p.y * .5), cos(time * .47 + u * 5. + p.x * .5), 0.);
  p -= to * dot(p, to) * .55; q -= to * dot(q, to) * .55;
  strip(c + p * me.w, c + (p + q * .05) * me.w, t.w * me.w, 0.); vEnds = wideAt((length(d.xyz) - 1.) * me.w, gl_Position.w);
  // A light goes from the body out to the ends of the arms.
  lights(); float front = frontOf(lookUp(state, cell * 2));
  vLight *= still > .5 ? .75 : smoothstep(front, front - .3, d.w) * .75 + .9 * exp(-pow((d.w - front) / .10, 2.));
  vC = tones[int(mine.y)].rgb; vSeen *= smoothstep(.45, 1.1, length(t.xyz));
  vFine = smoothstep(2.5, 11., wideAt(me.w, max(gl_Position.w, .01)) / dense) * (1. - .55 * d.w * d.w);
}`
export const TWIG_F = `${HEAD}${STRIP_IN}${ROUND}${CELL_IN}
in float vFine, vEnds; out vec4 o;
void main() {
  // Its end is round.
  float a = cover(length(vec2(vD, max(0., vR - vEnds))), vR, vB) * vSeen; if (a < .004) discard;
  float n = min(1., max(vLight, vHeld * .85)); vec3 c = rounded(vC);
  if (light < .5) { c = c * (.92 + .24 * vFine) + vLit * n * .9; c = mix(c, vLit * 1.15 + .12, n * .75); }
  else c = mix(c, vLit, n);
  a *= vBright * max(mix(mix(.34, .7, strong), 1., vFine), n); o = vec4(min(c, 1.) * a, a);
}`

/** The bodies. In each is a small square of light: a neuron has a nucleus there, and this one belongs to a computer. */
export const BODY_V = `${HEAD}${PLACE}${CELL}
invariant gl_Position;
out vec2 vQ; flat out float vPx, vB, vThere, vSeen, vSeed, vBig, vCore;
/* How deep it is, -1 to 1. Those that are meant are before all others, and among themselves as they are. */
float before(float deep, float held) { return held > ${MEANT} ? deep * .01 - .99 : deep; }
void main() {
  vec4 me = lookUp(now, cell), mine = lookUp(own, cell); vec3 c = drifted(me.xyz), to = normalize(eye - c); lights();
  // What is behind its middle goes into it, as into something round.
  vec4 p = view * vec4(c, 1.), front = view * vec4(c + to * me.w * .9, 1.);
  float px = wideAt(me.w, p.w) * (1. + .22 * vLight), least = .9 * dense;
  vB = blurAt(p.w); vPx = max(px, least); vThere = min(1., px / least); vSeen = seenAt(p.w) * vThere; vThere *= awayAt(p.w); vBig = mine.z; vCore = mine.w; vSeed = mine.x * 6.2832;
  vQ = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.) * (vPx * (1.16 + .52 * vCore) + vB + 1.5);
  p.xy += vQ * 2. / size * p.w; p.z = before(front.z / front.w, vHeld) * p.w; gl_Position = p; vC = tones[int(mine.y)].rgb;
}`
export const BODY_F = `${HEAD}${CELL_IN}
in vec2 vQ; flat in float vPx, vB, vThere, vSeen, vSeed, vBig, vCore; uniform float bare; out vec4 o;
void main() {
  float r = length(vQ), t = atan(vQ.y, vQ.x), R = vPx * (1. + .075 * sin(t * 3. + vSeed) + .05 * sin(t * 5. + vSeed * 3.));
  // One that is large keeps its light in the middle, however soft its edge is.
  float a = max(cover(r, R, vB), within(r, R, vB) * smoothstep(1., 3., (R + .45) / (vB * .95 + .45)));
  // At first only how deep it is, and not at its soft edge: what is behind it is seen through that. Then it takes away what lies there.
  if (bare > .5) { if (bare > 1.5 && (vThere < .5 || r > R - .62 - vB)) discard; o = vec4(0., 0., 0., a * vThere); return; }
  a *= vSeen;
  // The memory has a second skin.
  float skin = vCore * cover(r - R * 1.42, max(R * .032, .5 * dense), vB) * vSeen * .85; if (a + skin < .004) discard;
  vec2 x = vQ / R; float z = sqrt(max(0., 1. - dot(x, x))), near = smoothstep(3.5 * dense, 13. * dense, vPx), n = vLight, keep = max(n, vHeld);
  float up = dot(x, LAMP), rim = pow(1. - z, 1.6);
  // The square in it, as sharp as it can be at every size.
  float h = vPx * mix(.40, mix(.27, .25, vBig), near), s = .7 + vB; vec2 e = abs(vQ) - h + h * .22;
  float chip = 1. - smoothstep(-s, s, length(max(e, 0.)) + min(max(e.x, e.y), 0.) - h * .22);
  // From near one sees that it is a small processor: with pins on its four sides, and a square in it.
  float fine = smoothstep(11. * dense, 20. * dense, vPx * (1. + .35 * vBig)); vec2 q = abs(vQ), side = q.x > q.y ? q : q.yx;
  float every = h * .62, along = abs(fract(side.y / every + .5) - .5) * every;
  float pins = (1. - smoothstep(-s, s, abs(side.x - h * 1.36) - h * .20)) * (1. - smoothstep(-s, s, along - h * .11)) * step(side.y, h * .93) * fine;
  float cut = (1. - smoothstep(h * .055 - .5, h * .055 + .5, abs(max(q.x, q.y) - h * .58))) * fine * .55;
  chip = max(chip * (1. - cut), pins * .85);
  float moat = 1. - smoothstep(.40, .58, r / R); vec3 c, core;
  if (light < .5) {
    c = vC * mix(mix(.70, 1.05, sqrt(vBig)), .44 + .24 * z + .26 * up + .66 * rim, near);
    c = mix(c, vC * .16, moat * near * .80);
    c += vLit * n * mix(.75, .55 + .5 * rim, near);
    c = mix(c, vLit * mix(1., .62 + .55 * rim, near), min(1., max(n * .8, vHeld * .85)) * (1. - moat * near * .6));
    core = mix(vC, vec3(1.), .62 + .3 * near) * mix(.80, .92, near); core = mix(core, mix(vLit, vec3(1.), .80), keep);
  } else {
    c = mix(vec3(1.), vC, mix(mix(.68, 1., sqrt(vBig)), 1., near)) * mix(1., .86 + .20 * z + .10 * up, near);
    c = mix(c, vec3(1.), moat * near * .82 * (1. - keep * .5));
    c = mix(c, mix(vLit, vec3(1.), moat * near * .55), keep);
    core = mix(mix(vC * .62, vec3(1.), 1. - near), vLit * .92, keep * near);
  }
  c = min(mix(c, core, chip), 1.); a *= vBright; skin *= vBright;
  o = vec4(c * a, a) + vec4(mix(vC, vLit, keep), 1.) * skin * (light < .5 ? .8 : 1.) * (1. - a);
}`

/**
 * What goes along a way: a light that runs in short square pieces, as a computer
 * sends; ways that stay lit; and the threads of a neuron that is near.
 */
export const RUN_V = `${HEAD}${PLACE}${STRIP}
layout(location=0) in vec4 to; layout(location=1) in vec4 says; layout(location=2) in vec4 colour; layout(location=3) in vec4 other;
uniform sampler2D ways;
out vec3 vC; out float vPart, vGone, vPx; flat out float vHead, vKind, vMuch, vEach;
/* One place of the way, \`u\` being its part of all of it. */
vec3 on(float u) {
  float x = clamp(u, 0., 1.) * ${WAY - 1}., i = min(floor(x), ${WAY - 2}.); int k = int(i), row = int(to.x);
  vec4 p = mix(texelFetch(ways, ivec2(k, row), 0), texelFetch(ways, ivec2(k + 1, row), 0), x - i);
  return drifted(bent(shifted(p.xyz, int(colour.w), int(other.w), p.w)));
}
void main() {
  // to: its row, how far the head is, how long it is, and how long all of the way. says: how thick, what it is, how much is seen, and how long a piece is.
  vPart = float(gl_VertexID >> 1) / ${STEPS}.; vHead = to.y; vGone = clamp(to.y - to.z * vPart, 0., to.w); vKind = says.y; vMuch = says.z; vEach = says.w;
  float u = vGone / to.w; vec3 p = on(u), q = on(u + .004), o = on(u - .004);
  float w = (view * vec4(p, 1.)).w; vPx = wideAt(1., w);
  float r = vKind > 1.5 ? max(says.x, .55 * dense / vPx) : says.x * dense * clamp(1.2 * sqrt(focus / w), .7, 1.6) / vPx;
  // A light has a halo beside it.
  strip(p, p + (q - o), r, vKind > 1.5 ? 0. : (light > .5 ? 5. : 13.) * dense);
  vC = mix(colour.rgb, other.rgb, smoothstep(.1, .9, u)); if (vKind < 1.5) vSeen = mix(1., vSeen, .5);
}`
export const RUN_F = `${HEAD}${STRIP_IN}${ROUND}
in vec3 vC; in float vPart, vGone, vPx; flat in float vHead, vKind, vMuch, vEach; out vec4 o;
void main() {
  float s = .62 + min(vB, 2. * dense), each = vEach * vPx, a;
  if (vKind > 1.5) {
    float x = (fract(vGone / vEach) - .5) * each, h = each * .5 - max(1.2 * dense, .0011 * vPx), sheath = 1. - smoothstep(h - s, h + s, abs(x) + max(0., abs(vD) - vR * .35) * .7);
    a = max(cover(vD, vR, vB) * sheath, cover(vD, vR * .34, vB) * .6) * vSeen * vMuch; if (a < .004) discard;
    o = vec4(rounded(vC) * (light < .5 ? .92 : 1.) * a, a); return;
  }
  // Square pieces that move with it. Where nothing is to move they stand.
  bool runs = vKind < .5;
  float x = (fract(runs ? (vHead - vGone) / vEach : (still > .5 ? 0. : time * 1.5) - vGone / vEach) - .36) * each, h = each * .34;
  float piece = (1. - smoothstep(h - .8, h + .8, abs(x))) * (1. - smoothstep(vR - .7, vR + .7, abs(vD))), thread = 1. - smoothstep(vR * .42 - .7, vR * .42 + .7, abs(vD));
  float g = abs(vD) / ((runs ? 7.5 : 5.) * dense), halo = exp(-g * g * .9) * (1. - smoothstep(.7, 1., abs(vD) / (vR + 13. * dense)));
  // What runs is white at its head and fades behind it.
  float much = runs ? pow(1. - vPart, 1.5) : .85, white = runs ? pow(1. - vPart, 9.) * .85 + .06 : .12, on = runs ? max(piece, thread * .55) : max(thread * .72, piece * .9);
  if (light < .5) o = vec4(mix(vC, vec3(1.), white) * on * much + vC * halo * much * much * (runs ? .34 : .20), on * much) * vMuch * vSeen;
  else { a = max(on * mix(much, 1., .35 * (1. - vPart)), halo * .13 * much) * vMuch * vSeen; o = vec4(mix(vC, vC * .72, white * .5) * a, a); }
}`

/** Soft light, and the square frames, in the plane of the screen. */
export const SPARK_V = `${HEAD}
layout(location=0) in vec4 at; layout(location=1) in vec4 colour; layout(location=2) in float kind;
out vec2 vQ; flat out vec4 vC; flat out float vR, vThick, vKind;
void main() {
  vR = at.z * dense; vThick = at.w * dense * (1. + .6 * strong); vKind = kind; vC = colour;
  vQ = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.) * (vR + 1.);
  gl_Position = vec4((at.xy * dense + vec2(vQ.x, -vQ.y)) / size * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`
export const SPARK_F = `${HEAD}
in vec2 vQ; flat in vec4 vC; flat in float vR, vThick, vKind; out vec4 o;
void main() {
  float a;
  if (vKind < .5) {
    float x = length(vQ) / vR; if (x > 1.) discard;
    a = (exp(-x * x * 5.) * .8 + exp(-x * x * 40.) * .5) * (1. - x) * vC.a;
    o = light < .5 ? vec4(vC.rgb * a, a * .25) : vec4(vC.rgb, 1.) * a * .30; return;
  }
  vec2 q = abs(vQ); a = 1. - smoothstep(vThick * .5 - .5, vThick * .5 + .5, abs(max(q.x, q.y) - vR + vThick * .5));
  if (vKind > 1.5) a *= smoothstep(-.5, .5, min(q.x, q.y) - vR * .52);
  a *= vC.a; if (a < .004) discard; o = vec4(vC.rgb * a, a);
}`
