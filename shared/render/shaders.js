// GLSL for the path tracer. Kept apart from the JavaScript so the light transport reads top to bottom.
//
// One run of TRACE_FRAG traces one light path per pixel and adds it to a running sum. DISPLAY_FRAG divides
// the sum by the number of samples, applies exposure and tone mapping, and converts to sRGB for the screen.

export const TEX_W = 2048; // every data texture is this wide, so index i lives at (i % 2048, i / 2048)

export const VERT = /* glsl */`
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export const TRACE_FRAG = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uNodes, uTri, uNrm, uCol, uMat, uLights, uPrev;
uniform int uTriCount, uLightCount, uFrame, uBounces;
uniform vec3 uHemiSky, uHemiGround, uBg;
uniform float uBgAlpha, uEnv, uAperture, uFocus, uClamp;
uniform mat4 uCamWorld, uProjInv;
uniform vec2 uRes;
out vec4 outColor;

#define PI 3.14159265359
#define W ${TEX_W}
#define WSHIFT ${Math.log2(TEX_W)}

vec4 fetch(sampler2D t, int i) { return texelFetch(t, ivec2(i & (W - 1), i >> WSHIFT), 0); }

// ---- random numbers: a PCG hash, reseeded per pixel and per frame ----
uint seed;
float rnd() {
  seed = seed * 747796405u + 2891336453u;
  uint w = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u;
  return float((w >> 22u) ^ w) / 4294967296.0;
}

// ---- ray versus box and triangle ----
bool boxHit(vec3 lo, vec3 hi, vec3 o, vec3 inv, float tmax, out float tn) {
  vec3 a = (lo - o) * inv, b = (hi - o) * inv;
  vec3 mn = min(a, b), mx = max(a, b);
  tn = max(max(mn.x, mn.y), max(mn.z, 0.0));
  return tn <= min(min(mx.x, mx.y), min(mx.z, tmax));
}

// Möller–Trumbore. Returns t, or -1 on a miss; u and v are barycentric weights of corners 1 and 2.
float triHit(int i, vec3 o, vec3 d, out float u, out float v) {
  vec3 p0 = fetch(uTri, i * 3).xyz, p1 = fetch(uTri, i * 3 + 1).xyz, p2 = fetch(uTri, i * 3 + 2).xyz;
  vec3 e1 = p1 - p0, e2 = p2 - p0, p = cross(d, e2);
  float det = dot(e1, p);
  if (abs(det) < 1e-20) return -1.0;
  float inv = 1.0 / det;
  vec3 tv = o - p0;
  u = dot(tv, p) * inv;
  if (u < 0.0 || u > 1.0) return -1.0;
  vec3 q = cross(tv, e1);
  v = dot(d, q) * inv;
  if (v < 0.0 || u + v > 1.0) return -1.0;
  return dot(e2, q) * inv;
}

// Walks the BVH for the closest hit. Children are visited nearest first so far boxes are often skipped.
float trace(vec3 o, vec3 d, float tmax, out int tri, out vec2 bary) {
  tri = -1;
  float best = tmax;
  if (uTriCount == 0) return best;
  vec3 inv = 1.0 / d;
  int stack[48];
  int sp = 0, node = 0;
  float tn;
  vec4 ra = fetch(uNodes, 0), rb = fetch(uNodes, 1);
  if (!boxHit(ra.xyz, rb.xyz, o, inv, best, tn)) return best;
  for (int iter = 0; iter < 16384; iter++) {
    vec4 a = fetch(uNodes, node * 2), b = fetch(uNodes, node * 2 + 1);
    int count = int(b.w);
    if (count > 0) {
      int first = int(a.w);
      for (int k = 0; k < count; k++) {
        float u, v, t = triHit(first + k, o, d, u, v);
        if (t > 1e-6 && t < best) { best = t; tri = first + k; bary = vec2(u, v); }
      }
    } else {
      int l = int(a.w);
      vec4 la = fetch(uNodes, l * 2), lb = fetch(uNodes, l * 2 + 1), rA = fetch(uNodes, l * 2 + 2), rB = fetch(uNodes, l * 2 + 3);
      float tl, tr;
      bool hl = boxHit(la.xyz, lb.xyz, o, inv, best, tl), hr = boxHit(rA.xyz, rB.xyz, o, inv, best, tr);
      if (hl && hr) {
        bool lf = tl <= tr;
        if (sp < 48) stack[sp++] = lf ? l + 1 : l;
        node = lf ? l : l + 1;
        continue;
      }
      if (hl) { node = l; continue; }
      if (hr) { node = l + 1; continue; }
    }
    if (sp == 0) break;
    node = stack[--sp];
  }
  return best;
}

// ---- materials ----
struct Mat { vec3 base; float rough; vec3 emit; float metal; float trans; float ior; float coat; float opacity; bool flatN; float coatRough; };
Mat material(int id) {
  vec4 a = fetch(uMat, id * 4), b = fetch(uMat, id * 4 + 1), c = fetch(uMat, id * 4 + 2), e = fetch(uMat, id * 4 + 3);
  return Mat(a.rgb, a.a, b.rgb, b.a, c.x, c.y, c.z, c.w, e.x > 0.5, e.y);
}

// Shadow rays let light through glass and see-through surfaces, tinted, instead of stopping dead.
vec3 shadow(vec3 o, vec3 d, float tmax) {
  if (uTriCount == 0) return vec3(1.0);
  vec3 T = vec3(1.0), inv = 1.0 / d;
  int stack[48];
  int sp = 0, node = 0;
  float tn;
  vec4 ra = fetch(uNodes, 0), rb = fetch(uNodes, 1);
  if (!boxHit(ra.xyz, rb.xyz, o, inv, tmax, tn)) return T;
  for (int iter = 0; iter < 16384; iter++) {
    vec4 a = fetch(uNodes, node * 2), b = fetch(uNodes, node * 2 + 1);
    int count = int(b.w);
    if (count > 0) {
      int first = int(a.w);
      for (int k = 0; k < count; k++) {
        float u, v, t = triHit(first + k, o, d, u, v);
        if (t > 1e-6 && t < tmax) {
          Mat m = material(int(fetch(uTri, (first + k) * 3).w));
          float clear = (1.0 - m.opacity) + m.opacity * m.trans;
          if (clear < 0.01) return vec3(0.0);
          T *= mix(vec3(1.0), m.base, m.opacity * m.trans) * clear;
          if (max(T.r, max(T.g, T.b)) < 1e-3) return vec3(0.0);
        }
      }
    } else {
      int l = int(a.w);
      vec4 la = fetch(uNodes, l * 2), lb = fetch(uNodes, l * 2 + 1), rA = fetch(uNodes, l * 2 + 2), rB = fetch(uNodes, l * 2 + 3);
      float tl, tr;
      bool hl = boxHit(la.xyz, lb.xyz, o, inv, tmax, tl), hr = boxHit(rA.xyz, rB.xyz, o, inv, tmax, tr);
      if (hl && hr) { if (sp < 48) stack[sp++] = l + 1; node = l; continue; }
      if (hl) { node = l; continue; }
      if (hr) { node = l + 1; continue; }
    }
    if (sp == 0) break;
    node = stack[--sp];
  }
  return T;
}

// ---- microfacet reflection (GGX), the model behind physically based materials ----
float D_GGX(float nh, float a) { float a2 = a * a, d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (PI * d * d); }
float G1(float nx, float a) { float a2 = a * a; return 2.0 * nx / (nx + sqrt(a2 + (1.0 - a2) * nx * nx)); }
vec3 schlick(vec3 f0, float c) { return f0 + (1.0 - f0) * pow(1.0 - c, 5.0); }

void basis(vec3 n, out vec3 t, out vec3 b) {
  float s = n.z >= 0.0 ? 1.0 : -1.0, a = -1.0 / (s + n.z), c = n.x * n.y * a;
  t = vec3(1.0 + s * n.x * n.x * a, s * c, -s * n.x);
  b = vec3(c, s + n.y * n.y * a, -n.y);
}
vec3 toWorld(vec3 v, vec3 n) { vec3 t, b; basis(n, t, b); return t * v.x + b * v.y + n * v.z; }
vec3 cosineDir(vec3 n) { float r = sqrt(rnd()), p = 2.0 * PI * rnd(); return toWorld(vec3(r * cos(p), r * sin(p), sqrt(max(0.0, 1.0 - r * r))), n); }
vec3 ggxHalf(vec3 n, float a) {
  float u = rnd(), p = 2.0 * PI * rnd();
  float c = sqrt((1.0 - u) / (1.0 + (a * a - 1.0) * u)), s = sqrt(max(0.0, 1.0 - c * c));
  return toWorld(vec3(s * cos(p), s * sin(p), c), n);
}

// Chance of picking each lobe when sampling: diffuse, specular, clearcoat.
vec3 lobeWeights(Mat m) {
  float wc = m.coat * 0.25;
  float wd = (1.0 - m.metal) * 0.5;
  return vec3(wd, 1.0 - wd, 0.0) * (1.0 - wc) + vec3(0.0, 0.0, wc);
}

// The opaque surface response times the cosine term, plus the probability of sampling direction l.
vec3 evalOpaque(Mat m, vec3 n, vec3 v, vec3 l, out float pdf) {
  pdf = 0.0;
  float nl = dot(n, l), nv = dot(n, v);
  if (nl <= 0.0 || nv <= 0.0) return vec3(0.0);
  vec3 h = normalize(v + l);
  float nh = max(dot(n, h), 0.0), vh = max(dot(v, h), 1e-4);
  float a = max(m.rough * m.rough, 0.002), ca = max(m.coatRough * m.coatRough, 0.002);
  float f0d = pow((m.ior - 1.0) / (m.ior + 1.0), 2.0);
  vec3 F = schlick(mix(vec3(f0d), m.base, m.metal), vh);
  float D = D_GGX(nh, a), Dc = D_GGX(nh, ca);
  vec3 spec = F * D * G1(nl, a) * G1(nv, a) / (4.0 * nv * nl);
  vec3 diff = (1.0 - m.metal) * m.base / PI * (1.0 - F);
  float Fc = 0.04 + 0.96 * pow(1.0 - vh, 5.0);
  float coat = m.coat * Fc * Dc * G1(nl, ca) * G1(nv, ca) / (4.0 * nv * nl);
  vec3 w = lobeWeights(m);
  pdf = w.x * nl / PI + w.y * D * nh / (4.0 * vh) + w.z * Dc * nh / (4.0 * vh);
  return ((diff + spec) * (1.0 - m.coat * Fc) + coat) * nl;
}

float fresnelDielectric(float ci, float eta) {
  float s2 = eta * eta * (1.0 - ci * ci);
  if (s2 >= 1.0) return 1.0;
  float ct = sqrt(1.0 - s2);
  float rs = (eta * ci - ct) / (eta * ci + ct), rp = (ci - eta * ct) / (ci + eta * ct);
  return 0.5 * (rs * rs + rp * rp);
}

// ---- lighting from the world when a ray escapes ----
vec3 studio(vec3 d) {
  float key = smoothstep(0.72, 0.96, d.y) * 3.0;
  float sides = smoothstep(0.86, 0.97, abs(d.x)) * smoothstep(-0.15, 0.1, d.y) * (1.0 - smoothstep(0.45, 0.6, d.y)) * 1.6;
  return vec3(1.2 + 0.7 * d.y + key + sides); // calibrated against three.js RoomEnvironment lighting
}
vec3 world(vec3 d) { return mix(uHemiGround, uHemiSky, 0.5 + 0.5 * d.y) / PI + studio(d) * uEnv; }

// ---- direct light: pick one light, aim at it, and check it isn't blocked ----
vec3 lightSample(int i, vec3 p, out vec3 l, out float dist) {
  vec4 a = fetch(uLights, i * 5), b = fetch(uLights, i * 5 + 1), c = fetch(uLights, i * 5 + 2), ax = fetch(uLights, i * 5 + 3), ay = fetch(uLights, i * 5 + 4);
  int type = int(a.x);
  vec3 col = a.yzw;
  if (type == 0) { l = -c.xyz; dist = 1e30; return col; }
  vec3 target = b.xyz;
  float area = 1.0, cosL = 1.0;
  if (type == 3) { target += (2.0 * rnd() - 1.0) * ax.xyz + (2.0 * rnd() - 1.0) * ay.xyz; area = 4.0 * length(ax.xyz) * length(ay.xyz); }
  vec3 dv = target - p;
  dist = length(dv);
  l = dv / max(dist, 1e-6);
  if (type == 3) { cosL = dot(-l, c.xyz); if (cosL <= 0.0) return vec3(0.0); }
  vec3 Li = col * cosL * area / max(dist * dist, 1e-6);
  if (type == 2) Li *= smoothstep(b.w, c.w, dot(-l, c.xyz));
  return Li;
}

void main() {
  seed = uint(gl_FragCoord.x) * 1973u + uint(gl_FragCoord.y) * 9277u + uint(uFrame) * 26699u;
  seed = seed ^ (seed >> 16u); rnd();

  // Camera ray through a random point in this pixel (that jitter is the anti-aliasing).
  vec2 ndc = (gl_FragCoord.xy + vec2(rnd(), rnd())) / uRes * 2.0 - 1.0;
  vec4 pn = uProjInv * vec4(ndc, -1.0, 1.0), pf = uProjInv * vec4(ndc, 1.0, 1.0);
  vec3 ro = pn.xyz / pn.w, rd = normalize(pf.xyz / pf.w - ro);
  if (uAperture > 0.0) { // thin lens: blur everything away from the focus distance
    vec3 fp = ro + rd * (uFocus / max(-rd.z, 1e-4));
    float r = sqrt(rnd()) * uAperture, ph = 2.0 * PI * rnd();
    ro += vec3(cos(ph) * r, sin(ph) * r, 0.0);
    rd = normalize(fp - ro);
  }
  ro = (uCamWorld * vec4(ro, 1.0)).xyz;
  rd = normalize(mat3(uCamWorld) * rd);

  vec3 L = vec3(0.0), thr = vec3(1.0);
  float alpha = 1.0;
  bool camRay = true; // still on the straight line from the camera (only see-through hits so far)

  for (int bounce = 0; bounce < 24; bounce++) {
    if (bounce >= uBounces) break;
    int tri; vec2 bc;
    float t = trace(ro, rd, 1e30, tri, bc);
    if (tri < 0) {
      if (camRay) { L += thr * uBg; alpha = uBgAlpha; }
      else L += thr * world(rd);
      break;
    }
    vec4 t0 = fetch(uTri, tri * 3);
    vec3 p0 = t0.xyz, p1 = fetch(uTri, tri * 3 + 1).xyz, p2 = fetch(uTri, tri * 3 + 2).xyz;
    Mat m = material(int(t0.w));
    float w0 = 1.0 - bc.x - bc.y;
    vec3 p = ro + rd * t;
    vec3 ng = normalize(cross(p1 - p0, p2 - p0));
    vec3 n = m.flatN ? ng : normalize(fetch(uNrm, tri * 3).xyz * w0 + fetch(uNrm, tri * 3 + 1).xyz * bc.x + fetch(uNrm, tri * 3 + 2).xyz * bc.y);
    m.base *= fetch(uCol, tri * 3).rgb * w0 + fetch(uCol, tri * 3 + 1).rgb * bc.x + fetch(uCol, tri * 3 + 2).rgb * bc.y;
    bool front = dot(ng, rd) < 0.0;
    if (!front) { ng = -ng; n = -n; }
    vec3 v = -rd;
    if (dot(n, v) <= 0.0) n = ng;
    float eps = 1e-4 * (1.0 + max(abs(p.x), max(abs(p.y), abs(p.z))));

    // See-through (opacity below 1): sometimes the ray just carries on.
    if (rnd() > m.opacity) { ro = p - ng * eps; continue; }

    L += thr * m.emit;

    if (rnd() < m.trans) {
      // Glass: reflect or refract through a rough microfacet, chosen by the Fresnel amount.
      float a = max(m.rough * m.rough, 0.001);
      vec3 h = a < 0.002 ? n : ggxHalf(n, a);
      float eta = front ? 1.0 / m.ior : m.ior;
      float vh = dot(v, h);
      vec3 l;
      if (rnd() < fresnelDielectric(abs(vh), eta)) { l = reflect(rd, h); if (dot(l, ng) <= 0.0) break; ro = p + ng * eps; }
      else {
        l = refract(rd, h, eta);
        if (dot(l, l) < 0.5) { l = reflect(rd, h); ro = p + ng * eps; }
        else { if (dot(l, ng) >= 0.0) break; ro = p - ng * eps; thr *= m.base; }
      }
      if (a >= 0.002) thr *= abs(dot(v, h)) * G1(abs(dot(n, v)), a) * G1(abs(dot(n, l)), a) / max(abs(dot(n, v)) * abs(dot(n, h)), 1e-4);
      rd = l;
    } else {
      camRay = false;
      vec3 po = p + ng * eps;
      // Next event estimation: light arriving straight from a light source.
      if (uLightCount > 0) {
        int li = min(int(rnd() * float(uLightCount)), uLightCount - 1);
        vec3 l; float dist;
        vec3 Li = lightSample(li, po, l, dist);
        if (dot(Li, Li) > 0.0 && dot(l, ng) > 0.0) {
          float pdf;
          vec3 f = evalOpaque(m, n, v, l, pdf);
          if (dot(f, f) > 0.0) L += thr * f * Li * float(uLightCount) * shadow(po, l, dist * (1.0 - 1e-4));
        }
      }
      // Pick the next bounce from the material's lobes.
      vec3 w = lobeWeights(m), l;
      float r = rnd();
      if (r < w.x) l = cosineDir(n);
      else if (r < w.x + w.y) l = reflect(rd, ggxHalf(n, max(m.rough * m.rough, 0.002)));
      else l = reflect(rd, ggxHalf(n, max(m.coatRough * m.coatRough, 0.002)));
      if (dot(l, ng) <= 0.0) break;
      float pdf;
      vec3 f = evalOpaque(m, n, v, l, pdf);
      if (pdf <= 1e-8) break;
      thr *= f / pdf;
      ro = po; rd = l;
    }
    // Russian roulette: end weak paths early, and boost the survivors so the average stays correct.
    if (bounce >= 2) {
      float q = clamp(max(thr.r, max(thr.g, thr.b)), 0.05, 0.95);
      if (rnd() > q) break;
      thr /= q;
    }
  }
  // Clamp rare extreme samples ("fireflies") that would otherwise take thousands of samples to average out.
  float lum = dot(L, vec3(0.2126, 0.7152, 0.0722));
  if (lum > uClamp) L *= uClamp / lum;
  if (any(isnan(L)) || any(isinf(L))) L = vec3(0.0);
  outColor = texelFetch(uPrev, ivec2(gl_FragCoord.xy), 0) + vec4(L, alpha);
}
`;

export const DISPLAY_FRAG = /* glsl */`
precision highp float;
uniform sampler2D uAccum;
uniform float uSamples, uExposure;
uniform int uTone;
in vec2 vUv;
out vec4 outColor;

// The ACES filmic curve as fitted by Stephen Hill, the same curve three.js uses, so both renderers match.
vec3 rrtOdt(vec3 v) { vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
vec3 aces(vec3 c) {
  const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  c = outM * rrtOdt(inM * (c / 0.6));
  return clamp(c, 0.0, 1.0);
}
vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

void main() {
  vec4 s = texture(uAccum, vUv) / max(uSamples, 1.0);
  vec3 c = s.rgb * uExposure;
  c = uTone == 1 ? aces(c) : clamp(c, 0.0, 1.0);
  outColor = vec4(toSRGB(c), s.a);
}
`;
