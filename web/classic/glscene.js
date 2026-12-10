import { glowFx, jumpMeters, jitterMeters } from "./fx.js";
// F1Dash WebGL2 static scene: smooth lit terrain with engraved contours, draped
// map layers, extruded buildings planted in the ground, and the raised track
// with glowing edges, all depth-tested together. It renders into an offscreen
// canvas that TrackView blits into its 2D cache, so it only runs when the
// camera moves far enough to need a fresh cache. Falls back to the 2D path if
// WebGL2 is missing.

const COMMON = `
uniform vec2 uRyAxis;   // (sin yaw, cos yaw): world -> view depth axis
uniform vec2 uRyRange;  // ry range of the circuit (near .. far)
uniform vec4 uBounds;   // mapped area x0,y0,x1,y1
uniform vec3 uFog;
uniform vec3 uCenter;   // circuit centre xy, radius
float fogAmt(vec2 w) {
  float ry = dot(w, uRyAxis);
  float t = clamp((ry - uRyRange.x) / (uRyRange.y - uRyRange.x), -0.5, 1.6);
  float far = smoothstep(0.35, 1.25, t) * 0.5;        // far side recedes
  float r = length(w - uCenter.xy) / uCenter.z;
  float out_ = smoothstep(0.85, 1.9, r) * 0.55;         // periphery sinks into the dark
  return clamp(far + out_, 0.0, 0.85);
}
float edgeA(vec2 w) {
  float d = min(min(w.x - uBounds.x, uBounds.z - w.x), min(w.y - uBounds.y, uBounds.w - w.y));
  return smoothstep(0.0, 300.0, d);
}
`;

const VS_TERRAIN = `#version 300 es
uniform mat4 uM;
in vec3 aPos; in float aH; in vec3 aN; in float aCav;
out vec3 vW; out float vH; out vec3 vN; out float vCav;
void main() { vW = aPos; vH = aH; vN = aN; vCav = aCav; gl_Position = uM * vec4(aPos, 1.0); }`;

const FS_TERRAIN = `#version 300 es
precision highp float;
${COMMON}
uniform vec3 uLight; uniform vec4 uWorld; uniform float uHRange;
uniform sampler2D uOverlay; uniform sampler2D uAO;
in vec3 vW; in float vH; in vec3 vN; in float vCav;
out vec4 o;
void main() {
  vec3 n = normalize(vN);
  float ndl = dot(n, uLight);
  float wrap = pow(clamp(ndl * 0.75 + 0.25, 0.0, 1.0), 1.15);
  // quiet up-left key: flats stay dark, faces toward the key lift, backs drop
  vec3 col = mix(vec3(0.038, 0.042, 0.05), vec3(0.225, 0.23, 0.245), wrap);
  col *= clamp(1.0 - vCav, 0.45, 1.25);
  col *= 0.86 + 0.22 * clamp(vH / uHRange, 0.0, 1.0);
  // engraved contours (1 m, major every 5 m) + faint terracing between them
  float hv = vH;
  float fw = fwidth(hv);
  float slope = fw / max(fwidth(vW.x) + fwidth(vW.y), 1e-4);
  float vis = smoothstep(0.003, 0.02, slope);
  float dist = abs(fract(hv - 0.5) - 0.5) / max(fw, 1e-4);
  float line = 1.0 - smoothstep(0.0, 1.3, dist);
  float major = 1.0 - step(0.5, abs(mod(floor(hv + 0.5), 5.0)));
  col *= 0.93 + 0.12 * fract(hv) * vis;
  col += line * vis * mix(vec3(0.07), vec3(0.16, 0.165, 0.175), major);
  vec2 uv = (vW.xy - uWorld.xy) * uWorld.zw;
  vec4 ov = texture(uOverlay, uv);
  col = mix(col, ov.rgb, ov.a);
  col *= 1.0 - 0.7 * texture(uAO, uv).r;
  col = mix(col, uFog, fogAmt(vW.xy));
  float a = edgeA(vW.xy);
  o = vec4(col * a, a);
}`;

const VS_BLD = `#version 300 es
uniform mat4 uM;
in vec3 aPos; in vec3 aN; in float aAbove; in float aFrac; in float aImp;
out vec3 vW; out vec3 vN; out float vAbove; out float vFrac; out float vImp;
void main() { vW = aPos; vN = aN; vAbove = aAbove; vFrac = aFrac; vImp = aImp; gl_Position = uM * vec4(aPos, 1.0); }`;

const FS_BLD = `#version 300 es
precision highp float;
${COMMON}
uniform vec3 uLight; uniform vec4 uWorld;
in vec3 vW; in vec3 vN; in float vAbove; in float vFrac; in float vImp;
out vec4 o;
void main() {
  vec3 n = normalize(vN);
  float lam = max(dot(n, uLight), 0.0);
  vec3 col;
  if (n.z > 0.5) {
    col = vec3(0.11, 0.115, 0.128) + lam * 0.07 + vImp * vec3(0.025, 0.026, 0.03);
  } else {
    col = mix(vec3(0.038, 0.041, 0.05), vec3(0.17, 0.175, 0.19), pow(lam, 1.05)) * (0.92 + 0.12 * vImp);
    col *= mix(0.3, 1.0, smoothstep(0.0, 14.0, vAbove));      // contact AO at the base
    col += smoothstep(0.965, 1.0, vFrac) * 0.035;               // crisp roof rim
  }
  col = mix(col, uFog, fogAmt(vW.xy));
  float a = edgeA(vW.xy);
  o = vec4(col * a, a);
}`;

const VS_FLAT = `#version 300 es
uniform mat4 uM;
uniform float uJump;
in vec3 aPos; in vec3 aCol; in float aU;
out vec3 vW; out vec3 vCol; out float vU;
void main() {
  vec3 p = vec3(aPos.xy, aPos.z + uJump);
  vW = p; vCol = aCol; vU = aU;
  gl_Position = uM * vec4(p, 1.0);
}`;

// track surface / skirts / kerbs: colour per vertex; kerbs stripe by distance
const FS_FLAT = `#version 300 es
precision highp float;
${COMMON}
uniform float uKerb;
uniform float uDepthOn;
uniform sampler2D uDepth;
uniform vec2 uRes;
in vec3 vW; in vec3 vCol; in float vU;
out vec4 o;
void main() {
  if (uDepthOn > 0.5) {
    float sceneD = texture(uDepth, gl_FragCoord.xy / uRes).r;
    if (gl_FragCoord.z > sceneD + 1.0e-4) discard;
  }
  vec3 col = vCol;
  if (uKerb > 0.5) col = mod(floor(vU / 3.5), 2.0) < 0.5 ? vec3(0.36, 0.05, 0.06) : vec3(0.36, 0.37, 0.4);
  col = mix(col, uFog, fogAmt(vW.xy) * 0.8);
  o = vec4(col, 1.0);
}`;

const MAX_CARS = 22;
// World-space lift of the floating rails. 14 m read clearly as a second layer
// (~5 CSS px at the default full-track zoom) but sat too high above the ribbon;
// 7 m is half that, close enough to hug the track while still sitting above it.
const RAIL_HEIGHT = 7;

const VS_GLOW = `#version 300 es
uniform mat4 uM; uniform float uWidth; uniform float uJump;
uniform float uRail; uniform float uJitter; uniform float uJitTime;
in vec3 aPos; in vec2 aNrm; in float aSide; in vec3 aCol; in float aAlong; in float aIn; in float aBoost; in float aLim;
out vec3 vW; out float vSide; out vec3 vCol; out float vAlong; out float vIn;
float jitHash(float x) { return fract(sin(x) * 43758.5453); }
void main() {
  // Constant screen-space width, pinched only by aLim so tight corners cannot fold.
  // uJump lifts the whole strip in world Z so rails stay 7 m above the ribbon.
  float w = min(uWidth, max(aLim, 0.2));
  vec3 p = aPos + vec3(aNrm * aSide * w, uJump);
  // Rails only: a quickly decaying, high-frequency shake driven by the music.
  if (uRail > 0.5 && uJitter > 0.001) {
    float t = uJitTime;
    float h1 = jitHash(aAlong * 0.37 + t * 23.0);
    float h2 = jitHash(aAlong * 0.91 - t * 17.0 + 2.7);
    float h3 = jitHash(aAlong * 0.07 + t * 6.5 + 8.1);
    float lat = (h1 * 2.0 - 1.0) * 0.7 + (h3 * 2.0 - 1.0) * 0.3;
    float vert = (h2 * 2.0 - 1.0);
    p += vec3(aNrm * lat * uJitter, vert * uJitter * 0.7);
  }
  vW = p; vSide = aSide; vCol = aCol; vAlong = aAlong; vIn = aIn;
  gl_Position = uM * vec4(p, 1.0);
}`;

// Even neon (and the white rails): two crisp edge lines and a modest, uniform
// soft halo. Intensity only is lifted by up to 10% near cars; width is unchanged.
const FS_GLOW = `#version 300 es
precision highp float;
${COMMON}
uniform float uCore;
uniform float uRail;
uniform int uNCars;
uniform float uCars[${MAX_CARS}];
uniform float uLoop;
uniform float uSigma;
uniform float uNear;
uniform float uBass;
uniform float uPulse;
uniform float uRipple;
uniform float uRippleAmp;
uniform sampler2D uDepth;
uniform vec2 uRes;
// Contact handling (v66). uDepthM converts a depth-buffer difference into
// metres along the view axis (the projection is affine, so it is exact).
// Glow behind the baked scenery fades over uFeather metres instead of being
// cut off; in the spill pass (uSpill = 1) the hidden part is written out as
// light for the occluding surface, weighted up the deeper it would have sunk.
uniform float uDepthM;
uniform float uFeather;
uniform float uSpill;
in vec3 vW; in float vSide; in vec3 vCol; in float vAlong; in float vIn;
out vec4 o;
float carInfl(float along) {
  if (uNCars <= 0 || uLoop < 1.0 || uSigma < 0.5) return 0.0;
  float m = 0.0;
  for (int i = 0; i < ${MAX_CARS}; i++) {
    if (i >= uNCars) break;
    float d = abs(along - uCars[i]);
    d = min(d, uLoop - d);
    m = max(m, exp(-0.5 * (d / uSigma) * (d / uSigma)));
  }
  return m;
}
void main() {
  // Occlude against the baked scene depth so buildings still hide the lines.
  vec2 uv = gl_FragCoord.xy / uRes;
  float sceneD = texture(uDepth, uv).r;
  // Penetration past the scenery in metres; the 0.8 m bias matches the old
  // 1e-4 tolerance so coplanar ground under the glow never counts as contact.
  float pen = (gl_FragCoord.z - sceneD) * uDepthM - 0.8;
  float occ = smoothstep(0.0, uFeather, pen);
  if (uSpill < 0.5) { if (occ >= 0.999) discard; }
  else if (pen <= 0.0) discard;
  float s = abs(vSide);
  float inward = (vSide * vIn > 0.0) ? 1.0 : 0.0;
  float rail = uRail;
  // Track glow: inward face stays dim so the asphalt is dark.
  // Rails float, so both sides of the strip glow the same.
  float damp = (rail > 0.5) ? 1.0 : mix(1.0, 0.28, inward);
  float bloom = exp(-s * s * (rail > 0.5 ? 9.0 : 7.0));
  float halo = exp(-s * s * (rail > 0.5 ? 4.2 : 2.6)) * (rail > 0.5 ? 0.11 : 0.20);
  float core = 1.0 - smoothstep(uCore * 0.35, uCore, s);
  vec3 col = vCol * (bloom + halo) * damp + mix(vCol, vec3(1.0), rail > 0.5 ? 0.55 : 0.32) * core;
  col *= (1.0 - fogAmt(vW.xy) * 0.4);
  // Near-car lift (+10%) plus, on the track glow only, a bass intensity
  // lift (+0..10%), a little extra on the bright core, and a traveling
  // ripple from the start/finish line. Rails are left alone. Combined
  // peak is clamped so the approved look never blows out.
  float lift = 1.0 + uNear * carInfl(vAlong);
  if (rail < 0.5) {
    float rip = 0.0;
    if (uRippleAmp > 0.001 && uLoop > 1.0) {
      float d = abs(vAlong / uLoop - uRipple);
      rip = uRippleAmp * exp(-d * d * 140.0);
    }
    float extra = 0.10 * uPulse * core + 0.10 * rip;
    lift = min(lift * (1.0 + uBass) + extra, 1.36);
  }
  col *= lift;
  // The whole raised rail (core and glow) is half as bright as in v48.
  if (rail > 0.5) col *= 0.5;
  if (uSpill > 0.5) {
    // Deeper contact = more light handed to the surface (up to 2.5x), easing
    // off for glow buried far inside a structure (a tunnel or the hotel
    // bridge) so the roof above does not read as see-through.
    float depthGain = 1.0 + 1.5 * smoothstep(0.0, 1.5 * uFeather, pen);
    depthGain *= 1.0 - 0.8 * smoothstep(1.5 * uFeather, 4.0 * uFeather, pen);
    o = vec4(col * occ * depthGain, 0.0);
  } else {
    o = vec4(col * (1.0 - occ), 0.0);
  }
}`;

const VS_BLIT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Separable Gaussian over the quarter-res spill buffer. Taps sit about one
// texel apart (bilinear) out to +-2 sigma so there are no ghost copies.
const FS_SPILL_BLUR = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uStep;   // one tap's offset in uv, along one axis
uniform int uTaps;    // taps each side (<= 24)
uniform float uInvSig; // 1 / sigma, in taps
in vec2 vUv;
out vec4 o;
void main() {
  vec4 acc = texture(uTex, vUv);
  float wsum = 1.0;
  for (int i = 1; i <= 24; i++) {
    if (i > uTaps) break;
    float x = float(i) * uInvSig;
    float w = exp(-0.5 * x * x);
    acc += (texture(uTex, vUv + uStep * float(i)) + texture(uTex, vUv - uStep * float(i))) * w;
    wsum += 2.0 * w;
  }
  o = acc / wsum;
}`;

// Adds the blurred spill onto the baked scenery as light: tinted by the glow,
// a little stronger on brighter (lit) faces so it reads as illumination, and
// masked by the scenery coverage. Drawn before the track surface so the
// ribbon itself never picks it up.
const FS_SPILL_COMP = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uScene;
uniform float uGain;
in vec2 vUv;
out vec4 o;
void main() {
  vec3 L = texture(uTex, vUv).rgb;
  vec4 sc = texture(uScene, vUv);
  float luma = dot(sc.rgb, vec3(0.299, 0.587, 0.114));
  vec3 add = L * uGain * (0.7 + 2.2 * luma) * sc.a;
  if (max(add.r, max(add.g, add.b)) < 1.0e-4) discard;
  add = add / (1.0 + add);   // soft knee so stacked spill never clips to white
  // tiny interleaved-gradient dither against banding in the long tails
  float d = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  o = vec4(max(add + d / 255.0, 0.0), 0.0);
}`;

const FS_BLIT = `#version 300 es
precision highp float;
uniform sampler2D uTex;
in vec2 vUv;
out vec4 o;
void main() { o = texture(uTex, vUv); }`;


// Tilt-shift post pass. The scene is drawn to a texture; a half-res separable
// blur then runs with a radius that grows with the distance from a focus band
// (the track's projected vertical extent), and the composite fades from the
// sharp scene to the blurred one outside that band.
// Tilt-shift focus band: padding past the ribbon (fraction of the view height,
// keeps the neon halo sharp) and the length over which blur ramps to full.
const TILT_PAD = 0.012, TILT_RAMP = 0.14, TILT_INSET = 0.11;

const FS_TILT_BLUR = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uStep;     // uv step of one source texel along the blur axis
uniform vec3 uBand;     // focus band top, bottom (0..1 from the top) and ramp length
uniform float uRadius;  // blur radius in source texels at full mask
in vec2 vUv;
out vec4 o;
float tiltMask(float yTop) {
  float d = max(max(uBand.x - yTop, yTop - uBand.y), 0.0);
  float t = clamp(d / uBand.z, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
void main() {
  float r = uRadius * tiltMask(1.0 - vUv.y);
  vec4 c = texture(uTex, vUv);
  if (r < 0.05) { o = c; return; }
  float stepPx = r / 8.0;
  vec4 acc = c; float wsum = 1.0;
  for (int i = 1; i <= 8; i++) {
    float fi = float(i);
    float w = exp(-0.5 * (fi * fi) / 12.25);   // sigma ~ 3.5 taps
    vec2 d = uStep * (fi * stepPx);
    acc += (texture(uTex, vUv + d) + texture(uTex, vUv - d)) * w;
    wsum += 2.0 * w;
  }
  o = acc / wsum;
}`;

const FS_TILT_COMP = `#version 300 es
precision highp float;
uniform sampler2D uSharp;
uniform sampler2D uBlur;
uniform vec3 uBand;
in vec2 vUv;
out vec4 o;
float tiltMask(float yTop) {
  float d = max(max(uBand.x - yTop, yTop - uBand.y), 0.0);
  float t = clamp(d / uBand.z, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
void main() {
  float m = tiltMask(1.0 - vUv.y);
  vec4 a = texture(uSharp, vUv);
  if (m <= 0.0) { o = a; return; }
  o = mix(a, texture(uBlur, vUv), clamp(m * 2.2, 0.0, 1.0));
}`;

function compile(gl, vs, fs) {
  const mk = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < nu; i++) {
    const info = gl.getActiveUniform(p, i);
    u[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

/** interleaved float buffer + attribute layout -> VAO */
function makeVAO(gl, prog, data, layout, indices) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vb = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const stride = layout.reduce((a, [, n]) => a + n, 0) * 4;
  let off = 0;
  for (const [name, n] of layout) {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc >= 0) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride, off);
    }
    off += n * 4;
  }
  let count = data.length / (stride / 4);
  let type = 0;
  if (indices) {
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    count = indices.length;
    type = indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
  }
  gl.bindVertexArray(null);
  return { vao, count, type };
}

/** In-place separable box blur (3 passes ~ gaussian) of an opaque canvas.
 *  Done in JS because canvas `filter: blur()` can take seconds on software
 *  rasterisers (and isn't in every Safari). */
function blurCanvas(c, r) {
  if (r < 1) return;
  const g = c.getContext("2d");
  const w = c.width, h = c.height;
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  const ch = [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)];
  for (let i = 0; i < w * h; i++) { ch[0][i] = d[i * 4]; ch[1][i] = d[i * 4 + 1]; ch[2][i] = d[i * 4 + 2]; }
  const tmp = new Float32Array(Math.max(w, h));
  const pass = (a, len, stride, count, cstride) => {
    for (let k = 0; k < count; k++) {
      const o = k * cstride;
      let s = 0;
      for (let i = -r; i <= r; i++) s += a[o + Math.max(0, Math.min(len - 1, i)) * stride];
      for (let i = 0; i < len; i++) {
        tmp[i] = s / (2 * r + 1);
        s += a[o + Math.min(len - 1, i + r + 1) * stride] - a[o + Math.max(0, i - r) * stride];
      }
      for (let i = 0; i < len; i++) a[o + i * stride] = tmp[i];
    }
  };
  for (const a of ch) for (let it = 0; it < 3; it++) { pass(a, w, 1, h, w); pass(a, h, w, w, 1); }
  for (let i = 0; i < w * h; i++) { d[i * 4] = ch[0][i]; d[i * 4 + 1] = ch[1][i]; d[i * 4 + 2] = ch[2][i]; d[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0);
}

function texFromCanvas(gl, c, mip) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  if (mip) {
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    // The ground is seen at a steep angle in 3D: trilinear alone smears the
    // draped map layers along the view direction.
    const an = gl.getExtension("EXT_texture_filter_anisotropic");
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  } else gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  return t;
}

// --- geometry helpers ------------------------------------------------------
function area2(p) {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i][0] * q[1] - q[0] * p[i][1];
  }
  return a;
}
function inTri(p, a, b, c) {
  const s = (u, v, w) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
  const d1 = s(a, b, p), d2 = s(b, c, p), d3 = s(c, a, p);
  return d1 >= 0 && d2 >= 0 && d3 >= 0;
}
/** ear clipping for a CCW simple polygon; returns index triples */
function earcut(p) {
  const idx = p.map((_, i) => i);
  const tris = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 4000) {
    let cut = false;
    for (let k = 0; k < idx.length; k++) {
      const a = idx[(k - 1 + idx.length) % idx.length], b = idx[k], c = idx[(k + 1) % idx.length];
      const A = p[a], B = p[b], C = p[c];
      if ((B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]) <= 1e-9) continue;
      let blocked = false;
      for (const j of idx) {
        if (j === a || j === b || j === c) continue;
        if (inTri(p[j], A, B, C)) { blocked = true; break; }
      }
      if (blocked) continue;
      tris.push(a, b, c);
      idx.splice(k, 1);
      cut = true;
      break;
    }
    if (!cut) break;
  }
  if (idx.length >= 3) for (let k = 1; k < idx.length - 1; k++) tris.push(idx[0], idx[k], idx[k + 1]);
  return tris;
}
function inPoly(x, y, p) {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  }
  return c;
}

/** Line-width unit in device px: 1.5 at the 2x baseline, and it scales with the
 *  backing-store ratio above that so Max (3x) keeps the same CSS thickness. */
export function lineUnit(dpr) {
  return Math.min(dpr, 1.5) * Math.max(1, dpr / 2);
}

/** Software GL (SwiftShader, llvmpipe) can't afford MSAA on a big cache. */
function softwareGL() {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return false;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const r = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /swiftshader|llvmpipe|software/i.test(String(r));
  } catch {
    return false;
  }
}

export class GLScene {
  static create(tv) {
    try {
      const SOFTWARE_HINT = softwareGL();
      // Prefer the on-page overlay canvas so the scene is composited by the
      // browser, not copied into the 2D map every frame (a costly sync on iPad).
      const canvas = (typeof document !== "undefined" && document.getElementById("map-gl")) || document.createElement("canvas");
      const gl = canvas.getContext("webgl2", { antialias: !SOFTWARE_HINT, premultipliedAlpha: true, preserveDrawingBuffer: false, alpha: true });
      if (!gl) return null;
      canvas.hidden = false;
      const sc = new GLScene(canvas, gl, tv);
      sc._software = SOFTWARE_HINT;
      return sc;
    } catch (e) {
      console.warn("F1Dash: WebGL scene unavailable, using 2D", e);
      return null;
    }
  }

  constructor(canvas, gl, tv) {
    this.canvas = canvas;
    this.gl = gl;
    this.tv = tv;
    const s = tv.scenery;
    this.bounds = s.bounds;
    this.pTerrain = compile(gl, VS_TERRAIN, FS_TERRAIN);
    this.pBld = compile(gl, VS_BLD, FS_BLD);
    this.pFlat = compile(gl, VS_FLAT, FS_FLAT);
    this.pGlow = compile(gl, VS_GLOW, FS_GLOW);
    this.pBlit = compile(gl, VS_BLIT, FS_BLIT);
    try {
      this.pTiltBlur = compile(gl, VS_BLIT, FS_TILT_BLUR);
      this.pTiltComp = compile(gl, VS_BLIT, FS_TILT_COMP);
    } catch (e) {
      console.warn("F1Dash: tilt-shift unavailable", e);
      this.pTiltBlur = this.pTiltComp = null;
    }
    try {
      this.pSpillBlur = compile(gl, VS_BLIT, FS_SPILL_BLUR);
      this.pSpillComp = compile(gl, VS_BLIT, FS_SPILL_COMP);
    } catch (e) {
      console.warn("F1Dash: glow light spill unavailable", e);
      this.pSpillBlur = this.pSpillComp = null;
    }
    this.quad = makeVAO(gl, this.pBlit, new Float32Array([
      -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1,
    ]), [["aPos", 2]]);
    this.staticKey = "";
    // 1x1 depth stub so FS_FLAT can keep a sampler bound during the bake,
    // when tDepth is attached to the FBO and must not be sampled.
    const stub = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, stub);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, 1, 1, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, new Uint32Array([0xffffffff]));
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.tDepthStub = stub;
    this.buildTextures();
    this.buildTerrain();
    this.buildBuildings();
    this.buildTrack();
    this.buildRoads();
  }

  /** Roads and other circuits as thin raised strips that follow the ground. */
  buildRoads() {
    const gl = this.gl, tv = this.tv, s = tv.scenery;
    const v = [];
    const RISE = 1.1, SINK = 4; // exaggerated metres above / below the local ground
    const top = [[0.12, 0.125, 0.137], [0.13, 0.135, 0.147], [0.14, 0.145, 0.158], [0.15, 0.155, 0.168], [0.16, 0.165, 0.178]];
    const side = [0.04, 0.043, 0.05];
    const roadW = [3, 4.5, 6, 8, 11];
    const add = (pts, w, ctop) => {
      // densify every ~6 m so the strip follows the terrain along its whole length
      const d = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6));
        for (let k = 0; k < n; k++) d.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
      }
      d.push(pts[pts.length - 1]);
      if (d.length < 2) return;
      const L = [], Rr = [], Z = [];
      for (let i = 0; i < d.length; i++) {
        const p0 = d[Math.max(0, i - 1)], p1 = d[Math.min(d.length - 1, i + 1)];
        let tx = p1[0] - p0[0], ty = p1[1] - p0[1];
        const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
        const nx = -ty * w / 2, ny = tx * w / 2;
        const l0 = [d[i][0] + nx, d[i][1] + ny], r0 = [d[i][0] - nx, d[i][1] - ny];
        // sit on the highest of centre/edges so the top never dips into the slope
        const zg = Math.max(tv.z(d[i][0], d[i][1]), tv.z(l0[0], l0[1]), tv.z(r0[0], r0[1]));
        L.push([...l0, Math.min(tv.z(l0[0], l0[1]), tv.z(r0[0], r0[1]))]);
        Rr.push(r0);
        Z.push(zg);
      }
      const q = (a, za, b, zb, c, zc, col) => v.push(a[0], a[1], za, ...col, 0, b[0], b[1], zb, ...col, 0, c[0], c[1], zc, ...col, 0);
      for (let i = 0; i < d.length - 1; i++) {
        const zt0 = Z[i] + RISE, zt1 = Z[i + 1] + RISE;
        const zb0 = L[i][2] - SINK, zb1 = L[i + 1][2] - SINK;
        const a = L[i], b = L[i + 1], c = Rr[i], e = Rr[i + 1];
        q(a, zt0, c, zt0, e, zt1, ctop); q(a, zt0, e, zt1, b, zt1, ctop);
        q(a, zt0, b, zt1, b, zb1, side); q(a, zt0, b, zb1, a, zb0, side);
        q(c, zt0, e, zt1, e, zb1, side); q(c, zt0, e, zb1, c, zb0, side);
      }
    };
    for (const r of s.roads || []) add(r.p, roadW[r.k] * 0.8, top[r.k]);
    for (const c of s.circuits || []) add(c, 8, [0.14, 0.145, 0.16]);
    this.roads = v.length ? makeVAO(gl, this.pFlat, new Float32Array(v), [["aPos", 3], ["aCol", 3], ["aU", 1]]) : null;
    this.roadVerts = v.length / 7;
  }

  // world-space rasters draped on the ground: map layers and contact AO
  buildTextures() {
    const gl = this.gl, tv = this.tv, s = tv.scenery;
    const [x0, y0, x1, y1] = this.bounds;
    const mk = (res) => {
      const c = document.createElement("canvas");
      c.width = Math.ceil((x1 - x0) / res);
      c.height = Math.ceil((y1 - y0) / res);
      const g = c.getContext("2d");
      g.setTransform(1 / res, 0, 0, 1 / res, -x0 / res, -y0 / res);
      g.lineJoin = "round";
      g.lineCap = "round";
      return [c, g];
    };
    const path = (g, pts, close) => {
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
      if (close) g.closePath();
    };

    // overlay (1 m/px): woods, water, roads, other circuits, runoff apron
    const [oc, og] = mk(1.4);
    og.fillStyle = "rgba(0,0,0,0.28)";
    for (const w of s.woods || []) { path(og, w, true); og.fill(); }
    og.fillStyle = "rgba(20,40,64,0.85)";
    for (const w of s.water || []) { path(og, w, true); og.fill(); }
    // roads and other circuits are extruded geometry (buildRoads), not draped
    og.lineWidth = 36;
    og.strokeStyle = "rgba(38,41,48,0.85)";
    path(og, tv.track.outline, true); og.stroke();
    this.tOverlay = texFromCanvas(gl, oc, true);

    // contact AO (2 m/px): around building footprints and the track bed
    const [ac, ag] = mk(2);
    ag.fillStyle = "#000";
    ag.fillRect(x0, y0, x1 - x0, y1 - y0);
    ag.fillStyle = "rgba(255,255,255,0.75)";
    for (const b of s.buildings || []) {
      if (b.p.length < 3) continue;
      ag.lineWidth = 6;
      ag.strokeStyle = "rgba(255,255,255,0.55)";
      path(ag, b.p, true); ag.fill(); ag.stroke();
    }
    ag.lineWidth = 36;
    ag.strokeStyle = "rgba(255,255,255,0.55)";
    path(ag, tv.track.outline, true); ag.stroke();
    blurCanvas(ac, 2);
    this.tAO = texFromCanvas(gl, ac, false);

    // The old dilated edge-light wash was draped on the terrain, so in the
    // tilted default view it read as a wide one-sided haze and as blobs in
    // slow corners. Glow is a tight screen-space neon on the ribbon instead.
    this.uWorld = [x0, y0, 1 / (x1 - x0), 1 / (y1 - y0)];
  }

  buildTerrain() {
    const gl = this.gl, tv = this.tv, g = tv.hg, EX = tv.EXAG_TERRAIN;
    const { w, h, H, step } = g;
    // cavity: height vs a wide blur of itself (valleys > 0, crests < 0)
    const blur = (src, r) => {
      const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        let s = 0, c = 0;
        for (let k = -r; k <= r; k++) { const ii = i + k; if (ii >= 0 && ii < w) { s += src[j * w + ii]; c++; } }
        tmp[j * w + i] = s / c;
      }
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        let s = 0, c = 0;
        for (let k = -r; k <= r; k++) { const jj = j + k; if (jj >= 0 && jj < h) { s += tmp[jj * w + i]; c++; } }
        out[j * w + i] = s / c;
      }
      return out;
    };
    const B = blur(blur(H, 7), 7);
    const data = new Float32Array(w * h * 8);
    const NE = EX * 2.6; // shading normals a bit stronger than the geometry
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const k = j * w + i;
        const hx = (H[j * w + Math.min(w - 1, i + 1)] - H[j * w + Math.max(0, i - 1)]) / (2 * step);
        const hy = (H[Math.min(h - 1, j + 1) * w + i] - H[Math.max(0, j - 1) * w + i]) / (2 * step);
        let nx = -hx * NE, ny = -hy * NE, nz = 1;
        const l = Math.hypot(nx, ny, nz);
        const o = k * 8;
        data[o] = g.x0 + i * step;
        data[o + 1] = g.y0 + j * step;
        data[o + 2] = H[k] * EX;
        data[o + 3] = H[k];
        data[o + 4] = nx / l; data[o + 5] = ny / l; data[o + 6] = nz / l;
        data[o + 7] = Math.max(-0.35, Math.min(0.6, (B[k] - H[k]) * 0.3));
      }
    }
    const idx = new Uint32Array((w - 1) * (h - 1) * 6);
    let q = 0;
    for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) {
      const a = j * w + i, b = a + 1, c = a + w, d = c + 1;
      idx[q++] = a; idx[q++] = b; idx[q++] = d; idx[q++] = a; idx[q++] = d; idx[q++] = c;
    }
    this.terrain = makeVAO(gl, this.pTerrain, data, [["aPos", 3], ["aH", 1], ["aN", 3], ["aCav", 1]], idx);
    this.hRange = tv.hMax || (tv.scenery.terrain.max - tv.scenery.terrain.min);
  }

  buildBuildings() {
    const gl = this.gl, tv = this.tv;
    const out = tv.track.outline;
    const verts = [];
    const push = (x, y, z, nx, ny, nz, above, frac, imp) => verts.push(x, y, z, nx, ny, nz, above, frac, imp);
    const SKIRT = 8; // walls run this far (exaggerated m) below the lowest ground: never a gap
    this.bldStats = { n: 0, maxSlope: 0 };
    for (const b of tv.scenery.buildings || []) {
      let p = b.p.slice();
      if (p.length > 3 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1]) p.pop();
      if (p.length < 3) continue;
      if (area2(p) < 0) p.reverse();
      // ground under the whole footprint: corners, edge midpoints and an interior grid
      let gmin = Infinity, gmax = -Infinity, gsum = 0, gn = 0;
      const take = (x, y) => { const z = tv.z(x, y); gmin = Math.min(gmin, z); gmax = Math.max(gmax, z); gsum += z; gn++; };
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (let i = 0; i < p.length; i++) {
        const a = p[i], c = p[(i + 1) % p.length];
        take(a[0], a[1]); take((a[0] + c[0]) / 2, (a[1] + c[1]) / 2);
        bx0 = Math.min(bx0, a[0]); by0 = Math.min(by0, a[1]); bx1 = Math.max(bx1, a[0]); by1 = Math.max(by1, a[1]);
      }
      for (let x = bx0 + 2; x < bx1; x += 4) for (let y = by0 + 2; y < by1; y += 4) if (inPoly(x, y, p)) take(x, y);
      const zb = gmin - SKIRT;
      const zt = Math.max(gmax + 2.5, gsum / gn + Math.max(3, b.h) * tv.EXAG_BUILDING);
      this.bldStats.n++;
      (this.occluders ||= []).push({ p, bb: [bx0, by0, bx1, by1], zt });
      this.bldStats.maxSlope = Math.max(this.bldStats.maxSlope, gmax - gmin);
      // importance: circuit buildings (near the track, big) read first
      const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
      let dmin = 1e9;
      for (let i = 0; i < out.length; i += 2) dmin = Math.min(dmin, Math.hypot(out[i][0] - cx, out[i][1] - cy));
      const big = Math.min(1, Math.abs(area2(p)) / 2 / 3000);
      const imp = Math.max(0, Math.min(1, 1 - (dmin - 60) / 240)) * (0.5 + 0.5 * big);
      for (let i = 0; i < p.length; i++) {
        const a = p[i], c = p[(i + 1) % p.length];
        let nx = c[1] - a[1], ny = -(c[0] - a[0]);
        const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
        const ga = tv.z(a[0], a[1]), gc = tv.z(c[0], c[1]);
        push(a[0], a[1], zb, nx, ny, 0, zb - ga, 0, imp);
        push(c[0], c[1], zb, nx, ny, 0, zb - gc, 0, imp);
        push(c[0], c[1], zt, nx, ny, 0, zt - gc, 1, imp);
        push(a[0], a[1], zb, nx, ny, 0, zb - ga, 0, imp);
        push(c[0], c[1], zt, nx, ny, 0, zt - gc, 1, imp);
        push(a[0], a[1], zt, nx, ny, 0, zt - ga, 1, imp);
      }
      const tri = earcut(p);
      for (const t of tri) push(p[t][0], p[t][1], zt, 0, 0, 1, 99, 1, imp);
    }
    this.blds = makeVAO(gl, this.pBld, new Float32Array(verts),
      [["aPos", 3], ["aN", 3], ["aAbove", 1], ["aFrac", 1], ["aImp", 1]]);
  }

  buildTrack() {
    const gl = this.gl, tv = this.tv;
    const L = tv.meshLeft3 || tv.left3, R = tv.meshRight3 || tv.right3, O = tv.meshOut3 || tv.out3;
    if (!L || !R) return;
    const n = L.length;
    const RAISE = tv.TRACK_RAISE;
    const sp = tv.meshSpeed || tv.speed;
    const flat = [];
    const put = (p, z, col, u = 0) => flat.push(p[0], p[1], z, col[0], col[1], col[2], u);
    const asphalt = [0.03, 0.034, 0.042], under = [0.012, 0.013, 0.017];
    const orient = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      // skip the rare folded quad so a tight corner cannot flip winding
      if (orient(L[i], R[i], R[j]) * orient(L[i], R[j], L[j]) < 0) continue;
      const zl0 = L[i][2] + RAISE, zl1 = L[j][2] + RAISE, zr0 = R[i][2] + RAISE, zr1 = R[j][2] + RAISE;
      // top
      put(L[i], zl0, asphalt); put(R[i], zr0, asphalt); put(R[j], zr1, asphalt);
      put(L[i], zl0, asphalt); put(R[j], zr1, asphalt); put(L[j], zl1, asphalt);
      // skirts: a dark edge running down into the ground gives the ribbon thickness
      for (const [E, zt0, zt1] of [[L, zl0, zl1], [R, zr0, zr1]]) {
        const zb0 = E[i][2] - 5, zb1 = E[j][2] - 5;
        put(E[i], zt0, under); put(E[j], zt1, under); put(E[j], zb1, under);
        put(E[i], zt0, under); put(E[j], zb1, under); put(E[i], zb0, under);
      }
    }
    this.trackSurf = makeVAO(gl, this.pFlat, new Float32Array(flat), [["aPos", 3], ["aCol", 3], ["aU", 1]]);
    // Ribbon edge points (ground-level and rail-top) for the tilt-shift focus band.
    const pts = [];
    const stride = Math.max(1, Math.floor(n / 600));
    for (let i = 0; i < n; i += stride) {
      for (const E of [L, R]) pts.push(E[i][0], E[i][1], E[i][2] + RAISE, E[i][0], E[i][1], E[i][2] + RAISE + RAIL_HEIGHT);
    }
    this.focusPts = new Float32Array(pts);

    // kerbs on the slow corners: a strip 0.3..1.9 m outside each edge
    const kerb = [];
    let along = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const seg = Math.hypot(O[j][0] - O[i][0], O[j][1] - O[i][1]);
      if (sp[i] < 0.32 && sp[j] < 0.32) {
        for (const E of [L, R]) {
          const off = (k, d) => {
            const ex = E[k][0] - O[k][0], ey = E[k][1] - O[k][1];
            const l = Math.hypot(ex, ey) || 1;
            return [E[k][0] + (ex / l) * d, E[k][1] + (ey / l) * d];
          };
          const a0 = off(i, 0.3), a1 = off(i, 1.1), b0 = off(j, 0.3), b1 = off(j, 1.1);
          const zi = E[i][2] + RAISE + 0.05, zj = E[j][2] + RAISE + 0.05;
          const c = [0, 0, 0];
          kerb.push(a0[0], a0[1], zi, ...c, along, a1[0], a1[1], zi, ...c, along, b1[0], b1[1], zj, ...c, along + seg,
            a0[0], a0[1], zi, ...c, along, b1[0], b1[1], zj, ...c, along + seg, b0[0], b0[1], zj, ...c, along + seg);
        }
      }
      along += seg;
    }
    this.kerbs = kerb.length ? makeVAO(gl, this.pFlat, new Float32Array(kerb), [["aPos", 3], ["aCol", 3], ["aU", 1]]) : null;

    // Glow strips on the two track edges only — never a third centreline.
    // Through corners the racing line (outline) hugs the inside; that edge
    // gets a brighter, more painterly stroke so it reads as the race line,
    // matching the photo. Straights stay two parallel strokes with a dark gap.
    const gv = [], rv = [];
    const alongAt = new Float32Array(n);
    if (tv.meshCum && tv.meshCum.length === n) {
      alongAt.set(tv.meshCum);
    } else {
      for (let i = 1; i < n; i++) {
        alongAt[i] = alongAt[i - 1] + Math.hypot(O[i][0] - O[i - 1][0], O[i][1] - O[i - 1][1]);
      }
    }
    this.glowLoop = (tv.meshLoop && tv.meshCum && tv.meshCum.length === n)
      ? tv.meshLoop
      : alongAt[n - 1] + Math.hypot(O[0][0] - O[n - 1][0], O[0][1] - O[n - 1][1]);
    const tw = Math.hypot(L[0][0] - R[0][0], L[0][1] - R[0][1]) || 18;
    // Soft gaussian: ~2 track-widths so a 10% lift never reads as a blotch.
    this.glowSigma = Math.max(12, tw * 2);
    const circR = (a, b, c) => {
      const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
      const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
      if (area < 1e-9) return Infinity;
      return (ab * bc * ca) / (4 * area);
    };
    const mid2 = L.map((p, i) => [(p[0] + R[i][0]) / 2, (p[1] + R[i][1]) / 2]);
    const walk = (i, dir, window = 16) => {
      let acc = 0, j = i;
      for (let s = 0; s < n; s++) {
        const k = (j + dir + n) % n;
        acc += Math.hypot(mid2[k][0] - mid2[j][0], mid2[k][1] - mid2[j][1]);
        j = k;
        if (acc >= window) break;
      }
      return j;
    };
    for (const [E, F] of [[L, R], [R, L]]) {
      const rawN = new Float32Array(n), rawP = new Float32Array(n);
      const rec = [];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const im = (i - 1 + n) % n;
        const pi = E[im], pj = E[j];
        let tx = pj[0] - pi[0], ty = pj[1] - pi[1];
        const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
        const nx = -ty, ny = tx;
        const inw = (F[i][0] - E[i][0]) * nx + (F[i][1] - E[i][1]) * ny > 0 ? 1 : -1;
        const dL = Math.hypot(O[i][0] - L[i][0], O[i][1] - L[i][1]);
        const dR = Math.hypot(O[i][0] - R[i][0], O[i][1] - R[i][1]);
        const tw = dL + dR || 1;
        const dE = Math.hypot(O[i][0] - E[i][0], O[i][1] - E[i][1]);
        const inner = Math.max(0, (0.5 - dE / tw) * 2);
        const corner = Math.max(0, 1 - sp[i] / 0.42);
        const boost = corner * (0.28 + 0.72 * inner);
        const c = tv.colorAtSpeed(sp[i]).map((v) => (v / 255) * (1 + 0.3 * boost));
        const z = E[i][2] + RAISE + 0.15;
        const mid = mid2[i];
        const midm = mid2[walk(i, -1)], midp = mid2[walk(i, 1)];
        const rad = circR(midm, mid, midp);
        const turn = (mid[0] - midm[0]) * (midp[1] - mid[1]) - (mid[1] - midm[1]) * (midp[0] - mid[0]);
        let mtx = midp[0] - midm[0], mty = midp[1] - midm[1];
        const ml = Math.hypot(mtx, mty) || 1;
        let cnX = -mty / ml, cnY = mtx / ml;
        if (turn < 0) { cnX = -cnX; cnY = -cnY; }
        // Only pinch the extrusion in a genuinely tight corner. A 500 m
        // threshold was catching gentle bends and made the glow width
        // wander along the straights (splotches, wobbly edges).
        const tight = Number.isFinite(rad) && rad < 36;
        const cR = tight ? rad : 0;
        const cx = mid[0] + cnX * cR, cy = mid[1] + cnY * cR;
        const limFor = (side) => {
          const dx = nx * side, dy = ny * side;
          let lim = 80;
          const ox = F[i][0] - E[i][0], oy = F[i][1] - E[i][1];
          const towardOpp = ox * dx + oy * dy;
          if (towardOpp > 0.2) lim = Math.min(lim, towardOpp * 0.85);
          if (cR > 0) {
            const ex = cx - E[i][0], ey = cy - E[i][1];
            const dist = Math.hypot(ex, ey);
            if (ex * dx + ey * dy > 0 && dist > 0.25) lim = Math.min(lim, dist * 0.75);
          }
          return Math.max(0.2, lim);
        };
        rawN[i] = limFor(-1);
        rawP[i] = limFor(1);
        rec.push({ nx, ny, inw, c, z, along: alongAt[i], boost });
      }
      // Smooth limits so a single tight vertex cannot pinch or spike the strip.
      const smooth = (src) => {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          out[i] = (src[(i - 2 + n) % n] + src[(i - 1 + n) % n] * 2 + src[i] * 3
            + src[(i + 1) % n] * 2 + src[(i + 2) % n]) / 9;
        }
        return out;
      };
      const limN = smooth(rawN), limP = smooth(rawP);
      const white = [0.96, 0.98, 1.0];
      for (let i = 0; i < n; i++) {
        const { nx, ny, inw, c, z, along, boost } = rec[i];
        gv.push(E[i][0], E[i][1], z, nx, ny, -1, ...c, along, inw, boost, limN[i],
                E[i][0], E[i][1], z, nx, ny, 1, ...c, along, inw, boost, limP[i]);
        const zr = z + RAIL_HEIGHT;
        rv.push(E[i][0], E[i][1], zr, nx, ny, -1, ...white, along, inw, 0, limN[i],
                E[i][0], E[i][1], zr, nx, ny, 1, ...white, along, inw, 0, limP[i]);
      }
    }
    const gi = [];
    for (let e = 0; e < 2; e++) {
      const base = e * n * 2;
      for (let i = 0; i < n; i++) {
        const a = base + i * 2, b = base + ((i + 1) % n) * 2;
        gi.push(a, a + 1, b + 1, a, b + 1, b);
      }
    }
    const layout = [["aPos", 3], ["aNrm", 2], ["aSide", 1], ["aCol", 3], ["aAlong", 1], ["aIn", 1], ["aBoost", 1], ["aLim", 1]];
    const idx = new Uint32Array(gi);
    this.glow = makeVAO(gl, this.pGlow, new Float32Array(gv), layout, idx);
    this.rails = makeVAO(gl, this.pGlow, new Float32Array(rv), layout, idx);
  }

  _allocStatic(w, h) {
    const gl = this.gl;
    if (this._fbo && this._fbW === w && this._fbH === h) return;
    const drop = (t) => { if (t) gl.deleteTexture(t); };
    drop(this.tStatic);
    drop(this.tDepth);
    if (this._fbo) gl.deleteFramebuffer(this._fbo);
    const color = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, color);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const depth = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, depth);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!ok) throw new Error("F1Dash: static scene framebuffer incomplete");
    this.tStatic = color;
    this.tDepth = depth;
    this._fbo = fbo;
    this._fbW = w;
    this._fbH = h;
  }

  /**
   * Bake terrain, buildings and roads when the camera changes. The track
   * ribbon, kerbs, glow and rails are drawn live so a beat jump is only a
   * uniform, with no geometry rebuild.
   */
  _ensureStatic(T, view, drawScene) {
    const key = [T.w, T.h, T.scale, T.ox, T.oy, T.lift, view.yaw, view.tilted, view.tiltDeg || 0].join("|");
    if (this.staticKey === key && this._fbo) return;
    this._allocStatic(T.w, T.h);
    const gl = this.gl;
    // Bake into a multisampled target, then resolve into the colour + depth
    // textures the live pass reads. Without this the terrain, roads and
    // building edges are drawn un-antialiased (only the default framebuffer is
    // MSAA), which reads as jagged/soft on a 2x iPad.
    const ms = this._msTarget(T.w, T.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, ms ? ms.fbo : this._fbo);
    gl.viewport(0, 0, T.w, T.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawScene(false);
    if (ms) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, ms.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._fbo);
      gl.blitFramebuffer(0, 0, T.w, T.h, 0, 0, T.w, T.h, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      this._freeMs(ms);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.staticKey = key;
  }

  /** A transient multisampled colour+depth framebuffer, or null when MSAA is
   *  unavailable or too big (bounded by total samples so a Max-quality iPad
   *  does not exhaust GPU memory). */
  _msTarget(w, h) {
    const gl = this.gl;
    if (this._noMs) return null;
    try {
      const avail = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA8, gl.SAMPLES) || [];
      const samples = [4, 2].find((n) => avail.includes(n) && w * h * n <= 14e6);
      if (!samples) return null;
      const mk = (fmt) => {
        const rb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, fmt, w, h);
        return rb;
      };
      const color = mk(gl.RGBA8), depth = mk(gl.DEPTH_COMPONENT24);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      const ms = { fbo, color, depth };
      if (!ok || gl.getError() !== gl.NO_ERROR) { this._freeMs(ms); this._noMs = true; return null; }
      return ms;
    } catch {
      this._noMs = true;
      return null;
    }
  }

  _freeMs(ms) {
    const gl = this.gl;
    gl.deleteFramebuffer(ms.fbo);
    gl.deleteRenderbuffer(ms.color);
    gl.deleteRenderbuffer(ms.depth);
  }

  /** Vertical extent of the track on screen as fractions of the height from
   *  the top, projected through the same matrix the scene uses. */
  _focusBand(M, H) {
    const P = this.focusPts;
    if (!P || !P.length) return null;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < P.length; i += 3) {
      const cy = M[1] * P[i] + M[5] * P[i + 1] + M[9] * P[i + 2] + M[13];
      const y = (1 - cy) * 0.5;
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
    return [lo, hi];
  }

  _freeTilt() {
    const gl = this.gl, t = this._tilt;
    if (!t) return;
    for (const x of [t.scene, t.a, t.b]) if (x) gl.deleteTexture(x);
    for (const x of [t.fboScene, t.fboA, t.fboB, t.fboMs]) if (x) gl.deleteFramebuffer(x);
    if (t.rb) gl.deleteRenderbuffer(t.rb);
    this._tilt = null;
  }

  /** Scene colour target (multisampled when available) plus two half-res
   *  blur buffers, all sized from the live canvas size so any render-scale
   *  or DPR cap applied upstream carries through. */
  _allocTilt(w, h) {
    const t = this._tilt;
    if (t && t.w === w && t.h === h) return t;
    this._freeTilt();
    const gl = this.gl;
    const tex = (tw, th) => {
      const x = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, x);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      return x;
    };
    const fbo = (x) => {
      const f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, x, 0);
      return f;
    };
    const hw = Math.max(1, (w + 1) >> 1), hh = Math.max(1, (h + 1) >> 1);
    const n = { w, h, hw, hh, scene: tex(w, h), a: tex(hw, hh), b: tex(hw, hh), rb: null, fboMs: null };
    n.fboScene = fbo(n.scene);
    n.fboA = fbo(n.a);
    n.fboB = fbo(n.b);
    let ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    // Keep the default framebuffer's antialiasing: draw into a multisampled
    // renderbuffer and resolve into the scene texture.
    if (!this._software) {
      try {
        const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) || 0);
        if (samples > 1) {
          const rb = gl.createRenderbuffer();
          gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
          gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, w, h);
          const f = gl.createFramebuffer();
          gl.bindFramebuffer(gl.FRAMEBUFFER, f);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) { n.rb = rb; n.fboMs = f; }
          else { gl.deleteFramebuffer(f); gl.deleteRenderbuffer(rb); }
          gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        }
      } catch { /* fall back to a plain texture target */ }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!ok) { this._tiltBroken = true; this._tilt = null; return null; }
    this._tilt = n;
    return n;
  }

  /** Blur + composite the scene texture to the canvas. `band` = [top, bottom, ramp]. */
  _tiltPass(T, band, strength) {
    const gl = this.gl, t = this._tilt;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.quad.vao);
    if (t.fboMs) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.fboMs);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.fboScene);
      gl.blitFramebuffer(0, 0, t.w, t.h, 0, 0, t.w, t.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    const tex = (unit, x) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, x); };
    // 1. half-res downsample (bilinear = exact 2x2 average)
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fboA);
    gl.viewport(0, 0, t.hw, t.hh);
    gl.useProgram(this.pBlit.p);
    tex(0, t.scene);
    gl.uniform1i(this.pBlit.u.uTex, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    // 2/3. separable blur at half res. Radius is in CSS px, so a 2x display
    // does not get half the blur; it follows T.dpr (the live render scale).
    const radius = Math.min(48, strength * 20 * (T.dpr || 1) * 0.5);
    const pb = this.pTiltBlur;
    gl.useProgram(pb.p);
    gl.uniform3f(pb.u.uBand, band[0], band[1], band[2]);
    gl.uniform1f(pb.u.uRadius, radius);
    gl.uniform1i(pb.u.uTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fboB);
    tex(0, t.a);
    gl.uniform2f(pb.u.uStep, 1 / t.hw, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fboA);
    tex(0, t.b);
    gl.uniform2f(pb.u.uStep, 0, 1 / t.hh);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    // composite to the canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, T.w, T.h);
    gl.clearColor(0.043, 0.047, 0.063, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pc = this.pTiltComp;
    gl.useProgram(pc.p);
    tex(0, t.scene);
    tex(1, t.a);
    gl.uniform1i(pc.u.uSharp, 0);
    gl.uniform1i(pc.u.uBlur, 1);
    gl.uniform3f(pc.u.uBand, band[0], band[1], band[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Render the scene for a TrackView transform T into this.canvas.
   *  `cars` is an optional { alongs, loop, sigma } for the 10% near-car lift. */
  render(T, view, cars) {
    const gl = this.gl;
    const c = this.canvas;
    if (c.width !== T.w || c.height !== T.h) { c.width = T.w; c.height = T.h; }

    const S = T.scale, W = T.w, Hh = T.h;
    const cy = view.yawC, sy = view.yawS, tc = view.tc;
    const sinT = view.tiltSin(), cosT = view.tilted ? Math.cos(Math.asin(sinT)) : 1;
    const dH = 4000;
    // column-major: clip = M * (x, y, z, 1)
    const M = new Float32Array([
      (2 * S * cy) / W, (2 * tc * S * sy) / Hh, (sy * sinT) / dH, 0,
      (-2 * S * sy) / W, (2 * tc * S * cy) / Hh, (cy * sinT) / dH, 0,
      0, (2 * T.lift) / Hh, -cosT / dH, 0,
      (2 * T.ox) / W - 1, 1 - (2 * T.oy) / Hh, 0, 1,
    ]);
    const L = view.lightDir();
    const common = (p) => {
      gl.useProgram(p.p);
      const u = p.u;
      gl.uniformMatrix4fv(u.uM, false, M);
      if (u.uRyAxis) gl.uniform2f(u.uRyAxis, sy, cy);
      if (u.uRyRange) gl.uniform2f(u.uRyRange, view.ryRange[0], view.ryRange[1]);
      if (u.uBounds) gl.uniform4f(u.uBounds, ...this.bounds);
      if (u.uFog) gl.uniform3f(u.uFog, 0.05, 0.055, 0.068);
      if (u.uCenter) gl.uniform3f(u.uCenter, ...view.circuitCenter);
      if (u.uLight) gl.uniform3f(u.uLight, ...L);
      if (u.uWorld) gl.uniform4f(u.uWorld, ...this.uWorld);
    };
    const bindTex = (p, name, unit, tex) => {
      if (!p.u[name]) return;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(p.u[name], unit);
    };
    const draw = (m) => {
      gl.bindVertexArray(m.vao);
      if (m.type) gl.drawElements(gl.TRIANGLES, m.count, m.type, 0);
      else gl.drawArrays(gl.TRIANGLES, 0, m.count);
    };

    const drawStatic = () => {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);

      common(this.pTerrain);
      gl.uniform1f(this.pTerrain.u.uHRange, this.hRange);
      bindTex(this.pTerrain, "uOverlay", 0, this.tOverlay);
      bindTex(this.pTerrain, "uAO", 1, this.tAO);
      draw(this.terrain);

      if (this.roads) {
        common(this.pFlat);
        gl.uniform1f(this.pFlat.u.uJump, 0);
        gl.uniform1f(this.pFlat.u.uDepthOn, 0);
        gl.uniform2f(this.pFlat.u.uRes, T.w, T.h);
        bindTex(this.pFlat, "uDepth", 3, this.tDepthStub);
        gl.uniform1f(this.pFlat.u.uKerb, 0);
        draw(this.roads);
      }

      common(this.pBld);
      draw(this.blds);
      // Track and kerbs are drawn live so a beat jump is a uniform, not a bake.
    };

    this._ensureStatic(T, view, drawStatic);

    // Tilt shift: when on and part of the view is outside the track's band,
    // draw the live scene into a texture and blur it afterwards. 0 skips it.
    const tilt = Math.min(2, Math.max(0, glowFx.tilt || 0));
    let tiltBand = null;
    if (tilt > 0.01 && this.pTiltBlur && !this._tiltBroken) {
      if (this._bandKey !== this.staticKey || this._bandH !== Hh) {
        this._band = this._focusBand(M, Hh);
        this._bandKey = this.staticKey;
        this._bandH = Hh;
      }
      const b = this._band;
      // The whole ribbon and its rails stay sharp; blur ramps in beyond it.
      // Skip when the track already fills the view top to bottom (zoomed in).
      if (b && (b[0] > 0.02 || b[1] < 0.98)) {
        const top = Math.max(0, b[0]), bot = Math.min(1, b[1]);
        // The band also pulls in from the ribbon's far and near ends as the
        // slider rises (a few % at the default), so the dark terrain margins
        // are not the only thing blurred. Cars are 2D and always stay sharp.
        const span = bot - top;
        const inset = span * TILT_INSET * tilt;
        tiltBand = [Math.max(0, top - TILT_PAD) + inset, Math.min(1, bot + TILT_PAD) - inset, TILT_RAMP];
      }
    }
    if (tiltBand && this._allocTilt(T.w, T.h)) {
      const t = this._tilt;
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fboMs || t.fboScene);
      gl.viewport(0, 0, T.w, T.h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    } else {
      tiltBand = null;
      if (this._tilt) this._freeTilt();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    // Composite the baked colour, then the live neon and rails.
    gl.viewport(0, 0, T.w, T.h);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    // #0b0c10 — same fill the 2D map used to paint before the (now removed)
    // WebGL-to-2D copy, so transparent edges of the bake don't show through.
    if (!tiltBand) {
      gl.clearColor(0.043, 0.047, 0.063, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.useProgram(this.pBlit.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tStatic);
    gl.uniform1i(this.pBlit.u.uTex, 0);
    draw(this.quad);

    const jump = jumpMeters(T);
    const hasGlow = !!(this.trackSurf && this.glow);
    // Where the live scene is going: the canvas, or the tilt-shift texture
    // (so tilt shift blurs the spill along with everything else).
    const sceneFbo = tiltBand ? (this._tilt.fboMs || this._tilt.fboScene) : null;

    // Glow uniforms shared by the spill pass and the visible glow pass.
    const d = lineUnit(T.dpr);
    const zf = Math.min(1.35, 1 + 0.15 * Math.log2(Math.max(1, T.zoom)));
    const bloomPx = 8 * d * zf, corePx = 2.1 * d;
    const railBloom = 3.6 * d * zf, railCore = 1.15 * d;
    const pulse = Math.min(2, Math.max(0, glowFx.pulse || 0));
    const squash = Math.min(1, Math.max(0, glowFx.squash || 0));
    // Contact feather: about one and a half glow widths, in metres.
    const feather = Math.min(30, Math.max(2, (1.5 * bloomPx) / S));
    const setupGlow = (resW, resH, spill) => {
      common(this.pGlow);
      const u = this.pGlow.u;
      gl.uniform1f(u.uJump, jump);
      const alongs = cars?.alongs || [];
      const packed = new Float32Array(MAX_CARS);
      const nCars = Math.min(MAX_CARS, alongs.length);
      for (let i = 0; i < nCars; i++) packed[i] = alongs[i];
      gl.uniform1f(u.uNear, 0.10);
      gl.uniform1f(u.uBass, Math.min(0.20, Math.max(0, glowFx.bass || 0)));
      gl.uniform1f(u.uPulse, pulse);
      gl.uniform1f(u.uRipple, Math.min(1, Math.max(0, glowFx.ripple || 0)));
      gl.uniform1f(u.uRippleAmp, Math.min(1, Math.max(0, glowFx.rippleAmp || 0)));
      gl.uniform1i(u.uNCars, nCars);
      gl.uniform1fv(u["uCars[0]"] || u.uCars, packed);
      gl.uniform1f(u.uLoop, cars?.loop || this.glowLoop || 1);
      gl.uniform1f(u.uSigma, cars?.sigma || this.glowSigma || 36);
      gl.uniform2f(u.uRes, resW, resH);
      gl.uniform1f(u.uDepthM, 2 * dH);
      gl.uniform1f(u.uFeather, feather);
      gl.uniform1f(u.uSpill, spill ? 1 : 0);
      bindTex(this.pGlow, "uDepth", 3, this.tDepth);
      gl.uniform1f(u.uJitTime, performance.now() / 1000);
    };
    const drawGlowGeo = () => {
      const u = this.pGlow.u;
      gl.uniform1f(u.uRail, 0);
      gl.uniform1f(u.uJitter, 0);
      // A few percent of width swell on bass peaks, plus a slight spread at
      // the landing of a jump. Corners still pinch via aLim.
      gl.uniform1f(u.uWidth, (bloomPx * (1 + 0.06 * pulse + 0.08 * squash)) / S);
      gl.uniform1f(u.uCore, corePx / bloomPx);
      draw(this.glow);
      if (this.rails) {
        gl.uniform1f(u.uRail, 1);
        gl.uniform1f(u.uJitter, jitterMeters(T));
        gl.uniform1f(u.uWidth, railBloom / S);
        gl.uniform1f(u.uCore, railCore / railBloom);
        draw(this.rails);
        gl.uniform1f(u.uJitter, 0);
      }
    };

    // Glow light spill: glow that would sink into terrain or buildings is
    // gathered into a quarter-res buffer, blurred once (H+V), and added onto
    // the scenery as light, before the track surface so the ribbon stays clean.
    const spillAmt = Math.min(2, Math.max(0, glowFx.spill ?? 1));
    if (hasGlow && spillAmt > 0.001 && this.pSpillComp && this._spillReady(T.w, T.h)) {
      const sp = this._spill;
      gl.bindFramebuffer(gl.FRAMEBUFFER, sp.fbo[0]);
      gl.viewport(0, 0, sp.w, sp.h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      // RGBA8 fallback stores energy pre-scaled by enc so it does not clip.
      gl.blendColor(sp.enc, sp.enc, sp.enc, sp.enc);
      gl.blendFunc(gl.CONSTANT_COLOR, gl.ONE);
      setupGlow(sp.w, sp.h, true);
      drawGlowGeo();
      gl.disable(gl.BLEND);
      // Spread ~2.5 glow widths (sigma), measured in spill texels.
      const sigma = Math.max(1.5, (2.5 * bloomPx) / sp.div);
      const taps = Math.min(24, Math.ceil(2 * sigma));
      const stepPx = (2 * sigma) / taps;
      gl.useProgram(this.pSpillBlur.p);
      gl.uniform1i(this.pSpillBlur.u.uTex, 0);
      gl.uniform1i(this.pSpillBlur.u.uTaps, taps);
      gl.uniform1f(this.pSpillBlur.u.uInvSig, stepPx / sigma);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, sp.fbo[1]);
      gl.bindTexture(gl.TEXTURE_2D, sp.tex[0]);
      gl.uniform2f(this.pSpillBlur.u.uStep, stepPx / sp.w, 0);
      draw(this.quad);
      gl.bindFramebuffer(gl.FRAMEBUFFER, sp.fbo[0]);
      gl.bindTexture(gl.TEXTURE_2D, sp.tex[1]);
      gl.uniform2f(this.pSpillBlur.u.uStep, 0, stepPx / sp.h);
      draw(this.quad);

      gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
      gl.viewport(0, 0, T.w, T.h);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
      gl.useProgram(this.pSpillComp.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sp.tex[0]);
      gl.uniform1i(this.pSpillComp.u.uTex, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.tStatic);
      gl.uniform1i(this.pSpillComp.u.uScene, 1);
      gl.uniform1f(this.pSpillComp.u.uGain, 1.2 * spillAmt / sp.enc);
      draw(this.quad);
      gl.disable(gl.BLEND);
      gl.activeTexture(gl.TEXTURE0);
    }

    // Live track + kerbs, lifted by uJump, occluded against the baked scene depth.
    if (this.trackSurf) {
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      common(this.pFlat);
      gl.uniform1f(this.pFlat.u.uJump, jump);
      gl.uniform1f(this.pFlat.u.uDepthOn, 1);
      gl.uniform2f(this.pFlat.u.uRes, T.w, T.h);
      bindTex(this.pFlat, "uDepth", 3, this.tDepth);
      gl.uniform1f(this.pFlat.u.uKerb, 0);
      draw(this.trackSurf);
      if (this.kerbs && S > 8) {
        gl.uniform1f(this.pFlat.u.uKerb, 1);
        draw(this.kerbs);
      }
    }

    if (hasGlow) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
      // Width is in CSS pixels so a 2x display does not get a twice-as-wide
      // haze. Capped so retina fill-rate stays in check; modest at default zoom.
      setupGlow(T.w, T.h, false);
      drawGlowGeo();
      gl.disable(gl.BLEND);
    }
    if (tiltBand) this._tiltPass(T, tiltBand, tilt);
    gl.depthMask(true);
    gl.bindVertexArray(null);
    return c;
  }

  /** Quarter-res ping-pong targets for the glow light spill. Half-float when
   *  the GPU can render to it, else RGBA8 with the energy pre-scaled (enc) so
   *  bright contact does not clip. Returns false if neither works. */
  _spillReady(w, h) {
    const gl = this.gl;
    if (this._spillBroken) return false;
    const div = 4;
    const sw = Math.max(1, Math.ceil(w / div)), sh = Math.max(1, Math.ceil(h / div));
    if (this._spill && this._spill.w === sw && this._spill.h === sh) return true;
    this._dropSpill();
    const half = !!gl.getExtension("EXT_color_buffer_half_float") || !!gl.getExtension("EXT_color_buffer_float");
    const tryMake = (useHalf) => {
      const tex = [], fbo = [];
      for (let i = 0; i < 2; i++) {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (useHalf) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, sw, sh, 0, gl.RGBA, gl.HALF_FLOAT, null);
        else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        const f = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
        tex.push(t); fbo.push(f);
      }
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      const sp = { tex, fbo, w: sw, h: sh, div, enc: useHalf ? 1 : 0.25 };
      if (!ok) { this._spill = sp; this._dropSpill(); return null; }
      return sp;
    };
    this._spill = (half && tryMake(true)) || tryMake(false);
    if (!this._spill) { this._spillBroken = true; return false; }
    return true;
  }

  _dropSpill() {
    const gl = this.gl, sp = this._spill;
    if (!sp) return;
    for (const t of sp.tex) gl.deleteTexture(t);
    for (const f of sp.fbo) gl.deleteFramebuffer(f);
    this._spill = null;
  }
}
