// The planet and its ring, drawn in one shader. The ring is the position: how far from the planet = the price, the bright
// band = the range. Inside the price's orbit it is dollars (ice), outside it is ETH (pink), as in a real position.
export type View = {
  cx: number; // the planet's centre and radius, in CSS pixels
  cy: number;
  r: number;
  tilt: number; // how open the ring is: 0 edge-on, PI/2 from above
  roll: number;
  dim: number; // 1 = full light
  veil: number; // how far from the left edge (0..1 of the width) it stays faint, behind the text
};
export type Scene = {
  lo: number; // all in planet radii
  hi: number;
  price: number;
  lines: [number, number]; // the rules' orbits, 0 = none: the one below the price (negative: the way back), and take profit
  left: number; // how much of the position is still in the ring
  fees: number;
  pulse: number; // 1 right after a run, then down to 0
  stream: number; // 0..1 while what was sold flies to the wallet, else -1
  moon: [number, number]; // the price's moon, in planet radii from the centre
  wallet: [number, number, number]; // x, y, size
};

const VERT = `attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }`;
const FRAG = `
precision highp float;
uniform vec2 res, center, moon, lines;
uniform float time, dpr, R, st, ct, cr, sr, dim, veil, scroll;
uniform float lo, hi, price, left, fees, pulse, stream;
uniform vec3 wallet;

const vec3 ICE = vec3(0.56, 0.76, 1.0);
const vec3 PINK = vec3(1.0, 0.42, 0.70);
const vec3 STOP = vec3(1.0, 0.62, 0.30), BACK = vec3(0.56, 0.76, 1.0), TAKE = vec3(0.38, 0.95, 0.68); // as in landing.css
const vec3 L = vec3(-0.62, 0.50, 0.605);

// 1 below a, 0 above b (smoothstep with its edges swapped is undefined in GLSL)
float fall(float a, float b, float x){ return 1.0 - smoothstep(a, b, x); }
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float h3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float n1(float x){ float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(hash(vec2(i, 7.0)), hash(vec2(i + 1.0, 7.0)), f); }
float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float n3(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fbm3(vec3 p){ return 0.52 * n3(p) + 0.27 * n3(p * 2.03 + 4.1) + 0.14 * n3(p * 4.1 + 9.2) + 0.07 * n3(p * 8.3 + 1.7); }

// the fine lines every ring has
float grooves(float r){ return 0.35 + 0.65 * n1(r * 34.0) * (0.45 + 0.55 * n1(r * 121.0 + 3.0)) + 0.25 * n1(r * 260.0); }
float band(float r, float w){ return smoothstep(lo - w, lo + w, r) * fall(hi - w, hi + w, r); }
float faint(float r){ return smoothstep(1.34, 1.42, r) * fall(2.9, 3.5, r) * (0.05 + 0.10 * n1(r * 9.0 + 2.0)); }
float density(float r){ return grooves(r) * (faint(r) + band(r, 0.012) * left * 0.85); }

vec4 ring(vec2 q, float px){
  float v = q.y / st;
  float r = length(vec2(q.x, v));
  if (r < 1.3 || r > 3.6) return vec4(0.0);
  float a = atan(v, q.x);
  vec3 P = vec3(q.x, q.y, -v * ct);
  float w = px / max(0.25, abs(v) / r * st + abs(q.x) / r); // a pixel, in radii
  float g = grooves(r);
  float inr = band(r, w);

  // the sold part leaves grain by grain
  float turn = a + time * 0.35 / pow(r, 1.5);
  float grain = n2(vec2(turn * r * 26.0, r * 60.0));
  float keep = fall(left - 0.06, left + 0.06, grain * 0.94 + 0.03) ;
  float b = inr * mix(keep, 1.0, step(0.999, left));

  vec3 tint = mix(ICE, PINK, smoothstep(price - w, price + w, r));
  float shade = dot(P, L);
  vec3 off = P - shade * L;
  float dark = shade < 0.0 ? fall(0.90, 1.04, length(off)) : 0.0;
  float light = (0.62 + 0.38 * smoothstep(-2.5, 2.5, dot(P, vec3(-0.6, 0.6, 0.5)))) * (1.0 - 0.94 * dark);

  vec3 col = tint * g * b * 1.05 + vec3(0.62, 0.55, 0.95) * g * faint(r);
  float alpha = g * (b * 0.92 + faint(r));

  // grains that catch the light, more of them when there are fees to collect
  vec2 cell = vec2(floor(turn * r * 70.0), floor(r * 92.0));
  float tw = hash(cell);
  float spark = step(0.982 - 0.016 * fees, tw) * (0.5 + 0.5 * sin(time * 3.0 + tw * 900.0));
  col += b * spark * mix(tint, vec3(1.0), 0.6) * 1.6;

  // the edges of the range, the price's orbit, the rule's orbit
  float edge = max(fall(0.0, 2.0 * w, abs(r - lo)), fall(0.0, 2.0 * w, abs(r - hi))) * step(0.02, left);
  col += tint * edge * 0.9; alpha += edge * 0.8;
  float orbit = fall(0.2 * w, 1.7 * w, abs(r - price));
  float haze = exp(-abs(r - price) * 26.0) * 0.35;
  col += vec3(1.0, 0.94, 0.98) * (orbit * 1.1 + haze * 0.5); alpha += orbit * 0.9;
  if (lines.x != 0.0) {
    float dash = smoothstep(0.42, 0.5, abs(fract(a * 14.0 + time * 0.12) - 0.5) * 2.0);
    vec2 o = vec2(fall(0.6 * w, 2.2 * w, abs(r - abs(lines.x))), fall(0.6 * w, 2.2 * w, abs(r - lines.y)) * step(0.1, lines.y)) * dash;
    col += ((lines.x < 0.0 ? BACK : STOP) * o.x + TAKE * o.y) * 1.3; alpha += max(o.x, o.y);
  }
  // a run sends a wave through the ring
  float far = (r - mix(3.4, 1.3, pulse)) * 9.0;
  float wave = exp(-far * far) * pulse * 1.2;
  col += vec3(1.0, 0.8, 0.95) * wave * (0.4 + g);  alpha += wave * 0.5;
  return vec4(col * light, clamp(alpha, 0.0, 1.0));
}

vec3 planet(vec2 q){
  vec3 S = vec3(q, sqrt(max(0.0, 1.0 - dot(q, q))));
  vec3 N = vec3(0.0, ct, st), E = vec3(0.0, st, -ct);
  float lat = dot(S, N);
  float spin = time * 0.05;
  vec2 eq = vec2(S.x, dot(S, E));
  eq = mat2(cos(spin), -sin(spin), sin(spin), cos(spin)) * eq;
  vec3 p = vec3(eq.x * 1.5, lat * 4.2, eq.y * 1.5);
  float warp = fbm3(p * 1.3 + vec3(0.0, time * 0.012, 0.0));
  float t = fbm3(vec3(eq.x * 1.1, lat * 9.0 + warp * 3.4, eq.y * 1.1));
  float fine = fbm3(vec3(eq.x * 3.0 + warp * 2.0, lat * 26.0 + warp * 5.0, eq.y * 3.0));
  if (R > 330.0) fine = mix(fine, fbm3(vec3(eq.x * 9.0 + warp * 7.0, lat * 64.0 + fine * 9.0, eq.y * 9.0)), 0.42); // close up
  float k = smoothstep(0.22, 0.78, t * 0.78 + fine * 0.28);

  vec3 c = mix(vec3(0.16, 0.10, 0.45), vec3(0.50, 0.36, 0.93), smoothstep(0.0, 0.38, k));
  c = mix(c, vec3(0.92, 0.38, 0.66), smoothstep(0.32, 0.62, k));
  c = mix(c, vec3(1.0, 0.84, 0.92), smoothstep(0.62, 0.98, k));
  c *= 0.82 + 0.3 * fine;

  float d = dot(S, L);
  float day = smoothstep(-0.12, 0.85, d);
  // the ring's shadow lies across it
  float h = -dot(S, N) / dot(L, N);
  float sh = 0.0;
  if (h > 0.0) { vec3 H = S + h * L; sh = clamp(density(length(H)) * 1.15, 0.0, 0.82); }
  vec3 col = c * (day * 1.18 * (1.0 - sh) + 0.018);
  col += vec3(1.0, 0.55, 0.38) * fall(0.02, 0.26, abs(d - 0.06)) * 0.10; // dusk along the terminator
  float f = pow(1.0 - S.z, 3.2);
  col += mix(vec3(0.45, 0.35, 1.0), vec3(1.0, 0.66, 0.86), day) * f * (0.12 + 1.15 * smoothstep(-0.35, 0.7, d));
  vec3 half_ = normalize(L + vec3(0.0, 0.0, 1.0));
  col += vec3(1.0, 0.9, 0.95) * pow(max(dot(S, half_), 0.0), 26.0) * 0.16;
  return col;
}

vec4 ball(vec2 d, float r, vec3 tint, float glow){
  float q = length(d) / max(r, 1e-4);
  vec3 col = vec3(0.0); float al = 0.0;
  if (q < 1.05) {
    vec3 S = vec3(d / r, sqrt(max(0.0, 1.0 - q * q)));
    float day = smoothstep(-0.2, 0.9, dot(S, L));
    float cover = fall(0.95, 1.03, q);
    col = (tint * (0.10 + day) + pow(1.0 - S.z, 3.0) * tint * 0.5) * cover; al = cover;
  }
  col += tint * glow * exp(-max(q - 0.9, 0.0) * 1.25) * (1.0 - al);
  return vec4(col, al);
}

void main(){
  vec2 px = vec2(gl_FragCoord.x, res.y - gl_FragCoord.y) / dpr;
  vec2 d = (px - center) / R; d.y = -d.y;
  vec2 q = vec2(cr * d.x + sr * d.y, -sr * d.x + cr * d.y);
  float one = 1.0 / (R * dpr);
  float disc = length(q);

  vec4 rg = ring(q, one);
  bool front = q.y < 0.0;
  vec3 col = vec3(0.0); float al = 0.0;

  // light in the air around it
  float side = 0.5 + 0.5 * dot(normalize(q + 1e-5), vec2(-0.75, 0.6));
  float out_ = max(disc - 1.0, 0.0);
  col += vec3(0.88, 0.40, 0.78) * exp(-out_ * 9.0) * (0.10 + 0.62 * side * side) * step(1.0, disc);
  col += vec3(0.55, 0.40, 1.0) * exp(-out_ * 1.9) * 0.15 * (0.4 + side);

  if (!front) { col = mix(col, rg.rgb, min(rg.a, 1.0)) + rg.rgb * (1.0 - min(rg.a, 1.0)) * 0.6; al = rg.a; }
  float body = fall(1.0 - one * 1.2, 1.0 + one * 1.2, disc);
  if (body > 0.0) { col = mix(col, planet(q), body); al = max(al * (1.0 - body), body); }
  if (front) { col = col * (1.0 - rg.a) + rg.rgb; al = max(al, rg.a); }

  // the price, and what is in the wallet
  vec4 m = ball(q - moon, 0.085, vec3(1.0, 0.95, 0.98), 0.75);
  col = col * (1.0 - m.a) + m.rgb; al = max(al, m.a);
  if (wallet.z > 0.01) {
    vec4 b = ball(q - wallet.xy, 0.27 * wallet.z, ICE, 0.30 * wallet.z);
    col = col * (1.0 - b.a) + b.rgb; al = max(al, b.a);
  }
  if (stream >= 0.0) {
    for (int i = 0; i < 34; i++) {
      float fi = float(i);
      float a = hash(vec2(fi, 1.0)) * 6.283, rr = mix(lo, hi, hash(vec2(fi, 2.0)));
      float k = clamp(stream * 1.9 - hash(vec2(fi, 3.0)) * 0.9, 0.0, 1.0);
      if (k <= 0.0 || k >= 1.0) continue;
      k = k * k * (3.0 - 2.0 * k);
      vec2 A = vec2(cos(a), sin(a) * st) * rr, B = wallet.xy, C = (A + B) * 0.5 + vec2(0.1, 0.9 + 0.5 * hash(vec2(fi, 4.0)));
      vec2 pos = mix(mix(A, C, k), mix(C, B, k), k);
      float e = length(q - pos);
      col += mix(PINK, ICE, k) * (0.0007 / (e * e + 0.00035)) * 0.45;
    }
  }
  float lamp = dim * mix(0.16, 1.0, smoothstep(veil - 0.16, veil + 0.05, gl_FragCoord.x / res.x));
  if (veil <= 0.0) lamp = dim;
  col *= lamp; al *= lamp;

  // stars, where nothing else is
  for (int i = 0; i < 2; i++) {
    float size = i == 0 ? 46.0 : 88.0;
    vec2 g = (px + vec2(0.0, scroll) * (i == 0 ? 0.05 : 0.11)) / size, id = floor(g);
    float seed = hash(id + float(i) * 17.0);
    if (seed > 0.72) {
      vec2 at = vec2(hash(id + 3.1), hash(id + 8.7)) * 0.8 + 0.1;
      float e = length((g - at) * size);
      float tw = 0.65 + 0.35 * sin(time * (0.6 + seed) + seed * 90.0);
      col += mix(vec3(0.75, 0.82, 1.0), vec3(1.0, 0.85, 0.94), hash(id + 5.5)) * exp(-e * e * (i == 0 ? 2.6 : 0.9)) * tw * (seed - 0.6) * 2.0 * (1.0 - al);
    }
  }
  col = 1.0 - exp(-col * 1.22); // soft shoulder, so that nothing burns out
  float lum = max(col.r, max(col.g, col.b));
  col += (hash(gl_FragCoord.xy + fract(time)) - 0.5) / 220.0 * step(0.003, lum);
  gl_FragColor = vec4(max(col, 0.0), clamp(max(al, lum), 0.0, 1.0));
}`;

export type Cosmos = { resize(w: number, h: number, dpr: number): void; draw(v: View, s: Scene, time: number, scroll: number): void; destroy(): void };

const NAMES = ["res", "center", "moon", "time", "dpr", "R", "st", "ct", "cr", "sr", "dim", "veil", "scroll", "lo", "hi", "price", "lines", "left", "fees", "pulse", "stream", "wallet"] as const;

export function createCosmos(canvas: HTMLCanvasElement): Cosmos | null {
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return null;
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (process.env.NODE_ENV !== "production" && !gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(prog, "a");
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  const at = Object.fromEntries(NAMES.map((n) => [n, gl.getUniformLocation(prog, n)])) as Record<(typeof NAMES)[number], WebGLUniformLocation | null>;
  let ratio = 1;
  return {
    resize(w, h, dpr) {
      ratio = dpr;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    draw(v, s, time, scroll) {
      const f = (n: (typeof NAMES)[number], x: number) => gl.uniform1f(at[n], x);
      gl.uniform2f(at.res, canvas.width, canvas.height);
      gl.uniform2f(at.center, v.cx, v.cy);
      gl.uniform2f(at.moon, s.moon[0], s.moon[1]);
      gl.uniform2f(at.lines, s.lines[0], s.lines[1]);
      gl.uniform3f(at.wallet, s.wallet[0], s.wallet[1], s.wallet[2]);
      f("time", time), f("dpr", ratio), f("R", v.r), f("dim", v.dim), f("veil", v.veil), f("scroll", scroll);
      f("st", Math.sin(v.tilt)), f("ct", Math.cos(v.tilt)), f("cr", Math.cos(v.roll)), f("sr", Math.sin(v.roll));
      f("lo", s.lo), f("hi", s.hi), f("price", s.price), f("left", s.left);
      f("fees", s.fees), f("pulse", s.pulse), f("stream", s.stream);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    // the context itself stays: React mounts twice in development, and one canvas never gives a second context
    destroy() {
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
    },
  };
}
