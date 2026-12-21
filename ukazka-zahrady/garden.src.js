// Real-time garden walk for the "Hana Podzimková" sample site.
// Everything is procedural (no model downloads): one small JS bundle, rendered at the display's native resolution.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const C = (h) => new THREE.Color(h);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------- procedural textures ----------
function canvasTex(w, h, draw, { repeat = [1, 1], srgb = true, aniso = 16, scale = TEX_SCALE } = {}) {
  scale = Math.max(1, Math.min(scale, Math.floor(MAX_TEX / Math.max(w, h))));
  const c = document.createElement('canvas'); c.width = w * scale; c.height = h * scale;
  const g = c.getContext('2d'); g.scale(scale, scale); draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}
let TEX_SCALE = 2, MAX_TEX = 4096;
function speckle(g, w, h, n, cols, smin, smax, r) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = cols[(r() * cols.length) | 0];
    g.globalAlpha = 0.25 + r() * 0.6;
    const s = smin + r() * (smax - smin);
    g.beginPath(); g.arc(r() * w, r() * h, s, 0, 6.283); g.fill();
  }
  g.globalAlpha = 1;
}

export function createGarden(canvas, opts = {}) {
  const low = !!opts.low;
  TEX_SCALE = low ? 2 : 4;
  const R = rng(20261221);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!opts.capture });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  MAX_TEX = Math.min(4096, renderer.capabilities.maxTextureSize);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.05, 400);

  // ---------- sky (own gradient shader, keyed by time of day) ----------
  const skyU = { uZen: { value: C('#4f7fbf') }, uHor: { value: C('#f3c79a') }, uSun: { value: new THREE.Vector3(0, 0.2, -1) }, uGlow: { value: C('#ffb36b') }, uGlowK: { value: 1 } };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyU, side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: `varying vec3 vD; void main(){ vD = normalize(position); vec4 p = projectionMatrix*modelViewMatrix*vec4(position,1.); gl_Position = p.xyww; }`,
    fragmentShader: `uniform vec3 uZen,uHor,uGlow,uSun; uniform float uGlowK; varying vec3 vD;
      void main(){ float h = max(vD.y,0.); vec3 c = mix(uHor, uZen, pow(h,0.45));
        c = mix(c, uHor*0.55, smoothstep(0.0,-0.25,vD.y));
        float s = max(dot(normalize(vD), normalize(uSun)),0.);
        c += uGlow*uGlowK*(pow(s,6.)*0.55 + pow(s,64.)*1.2) * smoothstep(-0.2,0.12,vD.y);
        gl_FragColor = vec4(c,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), skyMat);
  sky.frustumCulled = false; sky.renderOrder = -10;
  scene.add(sky);
  // env map for reflections (water, glass): small separate scene with the same sky
  const envScene = new THREE.Scene();
  const envSky = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), skyMat.clone()); envSky.material.uniforms = skyU;
  envScene.add(envSky);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT = null, envT = -1;

  scene.fog = new THREE.FogExp2(C('#c9b9a2'), 0.012);

  // ---------- lights ----------
  const hemi = new THREE.HemisphereLight(C('#cfe0ff'), C('#5b5a3a'), 1.0);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(C('#ffd2a0'), 3);
  sun.castShadow = true;
  const sm = low ? 2048 : 4096;
  renderer.shadowMap.autoUpdate = false; let shadowT = -1;
  sun.shadow.mapSize.set(sm, sm);
  Object.assign(sun.shadow.camera, { left: -12, right: 12, top: 17, bottom: -17, near: 25, far: 100 });
  sun.shadow.bias = -0.0002; sun.shadow.normalBias = 0.02; sun.shadow.radius = 2;
  scene.add(sun, sun.target);
  sun.target.position.set(0, 0, -10);

  // ---------- materials ----------
  const A = maxAniso;
  const lawnTex = canvasTex(512, 512, (g, w, h) => { g.fillStyle = '#4b5f2a'; g.fillRect(0, 0, w, h); speckle(g, w, h, 9000, ['#3d5222', '#5a6e32', '#6b7a3a', '#44562a', '#5d5a30'], 0.6, 2.4, R); }, { repeat: [24, 24], aniso: A });
  const gravelTex = canvasTex(512, 512, (g, w, h) => { g.fillStyle = '#8f8a80'; g.fillRect(0, 0, w, h); speckle(g, w, h, 14000, ['#b7b0a3', '#6f6a62', '#a39c90', '#cfc9bd', '#57534d'], 1, 3.2, R); }, { repeat: [3, 3], aniso: A });
  const concTex = canvasTex(512, 512, (g, w, h) => { g.fillStyle = '#b9b4aa'; g.fillRect(0, 0, w, h); speckle(g, w, h, 6000, ['#a8a399', '#c7c2b8', '#9d988e', '#d1ccc2'], 0.5, 1.6, R); }, { repeat: [1, 1], aniso: A });
  const cortenTex = canvasTex(512, 512, (g, w, h) => { g.fillStyle = '#6a3b22'; g.fillRect(0, 0, w, h); speckle(g, w, h, 5000, ['#7c4524', '#57301c', '#8a5232', '#5f3520', '#734630'], 1, 6, R); for (let i = 0; i < 30; i++) { g.strokeStyle = 'rgba(60,25,10,.25)'; g.lineWidth = 1 + R() * 2; const x = R() * w; g.beginPath(); g.moveTo(x, R() * h * .3); g.lineTo(x + R() * 6 - 3, h * (0.5 + R() * .5)); g.stroke(); } }, { repeat: [1, 1], aniso: A });
  const woodTex = canvasTex(1024, 256, (g, w, h) => { const n = 8; for (let i = 0; i < n; i++) { const y = i * h / n; g.fillStyle = ['#7b5a3d', '#866447', '#6f5136', '#8c6a4a'][i % 4]; g.fillRect(0, y, w, h / n); for (let k = 0; k < 40; k++) { g.strokeStyle = 'rgba(50,30,15,.18)'; g.lineWidth = 1; const yy = y + R() * h / n; g.beginPath(); g.moveTo(0, yy); g.bezierCurveTo(w * .3, yy + R() * 4 - 2, w * .7, yy + R() * 4 - 2, w, yy); g.stroke(); } g.fillStyle = 'rgba(20,12,6,.6)'; g.fillRect(0, y, w, 2); } }, { repeat: [2, 4], aniso: A });
  const renderTex = canvasTex(512, 512, (g, w, h) => { g.fillStyle = '#e4e0d8'; g.fillRect(0, 0, w, h); speckle(g, w, h, 8000, ['#d8d4cb', '#eeebe4', '#d0ccc2'], 0.4, 1.2, R); }, { repeat: [4, 2], aniso: A });
  const leafTex = canvasTex(64, 64, (g, w, h) => { g.clearRect(0, 0, w, h); g.fillStyle = '#fff'; g.beginPath(); g.moveTo(w / 2, 2); g.bezierCurveTo(w * .95, h * .3, w * .8, h * .8, w / 2, h - 2); g.bezierCurveTo(w * .2, h * .8, w * .05, h * .3, w / 2, 2); g.fill(); g.strokeStyle = 'rgba(0,0,0,.18)'; g.lineWidth = 2; g.beginPath(); g.moveTo(w / 2, 4); g.lineTo(w / 2, h - 4); g.stroke(); }, { srgb: true, aniso: 16 });

  const M = {
    lawn: new THREE.MeshStandardMaterial({ map: lawnTex, roughness: 0.95 }),
    gravel: new THREE.MeshStandardMaterial({ map: gravelTex, roughness: 0.9 }),
    conc: new THREE.MeshStandardMaterial({ map: concTex, roughness: 0.82 }),
    corten: new THREE.MeshStandardMaterial({ map: cortenTex, roughness: 0.75, metalness: 0.35 }),
    wood: new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.7 }),
    render: new THREE.MeshStandardMaterial({ map: renderTex, roughness: 0.92 }),
    dark: new THREE.MeshStandardMaterial({ color: C('#2a2b2b'), roughness: 0.6, metalness: 0.4 }),
    hedgeCore: new THREE.MeshStandardMaterial({ color: C('#263a18'), roughness: 1 }),
    bark: new THREE.MeshStandardMaterial({ color: C('#4a4038'), roughness: 0.9 }),
    fabric: new THREE.MeshStandardMaterial({ color: C('#8d8578'), roughness: 1 }),
    stoneRim: new THREE.MeshStandardMaterial({ map: concTex, color: C('#9a958c'), roughness: 0.7 }),
  };
  M.conc.map = concTex.clone(); M.conc.map.repeat.set(1, 0.5); M.conc.map.needsUpdate = true;

  const uTime = { value: 0 };
  function windify(mat, amp, mode) {
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = uTime; sh.uniforms.uAmp = { value: amp };
      sh.vertexShader = 'uniform float uTime; uniform float uAmp;\n' + sh.vertexShader
        .replace('#include <beginnormal_vertex>', mode === 'blade' ? '#include <beginnormal_vertex>\n objectNormal = normalize(mix(objectNormal, vec3(0.,0.,1.), 0.0));' : '#include <beginnormal_vertex>')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vec3 ip = vec3(instanceMatrix[3]);
          float k = ${mode === 'blade' ? 'uv.y*uv.y' : '1.0'};
          float gust = 0.6 + 0.4*sin(uTime*0.7 + ip.x*0.15 + ip.z*0.11);
          vec3 w = vec3(sin(uTime*1.9 + ip.x*1.7 + ip.z*0.9), 0., cos(uTime*1.5 + ip.z*1.3 + ip.x*0.6)) * uAmp * gust * k;
          w = transpose(mat3(instanceMatrix)) * w;
          transformed += w;`);
      if (mode === 'blade') {
        sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= mix(0.38, 1.12, vBladeY);')
          .replace('void main() {', 'varying float vBladeY;\nvoid main() {');
        sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying float vBladeY;\nvoid main() {\n vBladeY = uv.y;');
      }
    };
    return mat;
  }
  const leafMat = windify(new THREE.MeshStandardMaterial({ map: leafTex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.75, alphaToCoverage: true }), 0.012, 'leaf');
  const bladeMat = windify(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.85 }), 0.05, 'blade');
  const tallMat = windify(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.8 }), 0.16, 'blade');

  // ---------- helpers ----------
  const add = (m, cast = true, recv = true) => { m.castShadow = cast; m.receiveShadow = recv; scene.add(m); return m; };
  const box = (x, y, z, sx, sy, sz, mat, cast = true) => { const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat); m.position.set(x, y + sy / 2, z); return add(m, cast); };
  const plane = (x0, x1, z0, z1, y, mat, rep) => { const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0); g.rotateX(-Math.PI / 2); const m = new THREE.Mesh(g, mat); m.position.set((x0 + x1) / 2, y, (z0 + z1) / 2); return add(m, false, true); };

  // leaf instances collected into one InstancedMesh
  const leaves = []; // {p, n, s, c}
  const tmpO = new THREE.Object3D();
  function leafAt(p, n, s, col) { leaves.push(p.x, p.y, p.z, n.x, n.y, n.z, s, col.r, col.g, col.b); }
  const greens = [C('#2f4a1b'), C('#3b5a22'), C('#466a28'), C('#2a4219'), C('#527430')];
  function boxLeaves(cx, cy, cz, sx, sy, sz, density, faces, palette = greens, size = 0.075) {
    const F = { px: [sy * sz, 1, 0, 0], nx: [sy * sz, -1, 0, 0], py: [sx * sz, 0, 1, 0], pz: [sx * sy, 0, 0, 1], nz: [sx * sy, 0, 0, -1] };
    for (const f of faces) {
      const [area, nx, ny, nz] = F[f]; const n = Math.round(area * density * (low ? 0.5 : 1));
      for (let i = 0; i < n; i++) {
        const u = R() - 0.5, v = R() - 0.5, d = (R() - 0.3) * 0.07;
        let x = cx, y = cy, z = cz;
        if (nx) { x += nx * (sx / 2 + d); y += u * sy; z += v * sz; }
        if (ny) { y += sy / 2 + d; x += u * sx; z += v * sz; }
        if (nz) { z += nz * (sz / 2 + d); x += u * sx; y += v * sy; }
        // slightly rounded edges: pull points at corners inward
        const c = palette[(R() * palette.length) | 0].clone().multiplyScalar(0.8 + R() * 0.45);
        leafAt(new THREE.Vector3(x, y, z), new THREE.Vector3(nx + (R() - .5) * 1.6, ny + (R() - .5) * 1.6 + 0.3, nz + (R() - .5) * 1.6).normalize(), size * (0.7 + R() * 0.6), c);
      }
    }
  }
  function sphereLeaves(c, r, n, palette = greens, size = 0.05, squash = 1) {
    n = Math.round(n * (low ? 0.5 : 1));
    for (let i = 0; i < n; i++) {
      const u = R() * 2 - 1, t = R() * 6.283, s = Math.sqrt(1 - u * u);
      const nn = new THREE.Vector3(s * Math.cos(t), u * squash, s * Math.sin(t)).normalize();
      const rr = r * (0.9 + R() * 0.14);
      const p = c.clone().add(new THREE.Vector3(s * Math.cos(t) * rr, u * rr * squash, s * Math.sin(t) * rr));
      if (p.y < 0.02) continue;
      const col = palette[(R() * palette.length) | 0].clone().multiplyScalar(0.75 + R() * 0.5);
      leafAt(p, nn.add(new THREE.Vector3((R() - .5) * 1.4, (R() - .5) * 1.4 + 0.2, (R() - .5) * 1.4)).normalize(), size * (0.7 + R() * 0.6), col);
    }
  }

  // ---------- ground ----------
  plane(-60, 60, -80, 40, 0, M.lawn);
  // street / pavement outside the gate
    const pav = new THREE.MeshStandardMaterial({ map: concTex.clone(), color: C('#8d8a84'), roughness: 0.85 }); pav.map.repeat.set(8, 3); pav.map.needsUpdate = true;
  plane(-14, 14, 3.2, 5.4, 0.012, pav);
  const asphalt = new THREE.MeshStandardMaterial({ color: C('#3a3a3c'), roughness: 0.9, map: gravelTex });
  plane(-40, 40, 5.4, 14, 0.008, asphalt);
  for (let z = 2.85; z > 0.2; z -= 0.92) box(0, 0.0, z, 1.45, 0.05, 0.74, M.conc, false);
  // gravel bed along the path
  const gMat = M.gravel.clone(); gMat.map = gravelTex.clone(); gMat.map.repeat.set(2, 24); gMat.map.needsUpdate = true;
  plane(-0.95, 0.95, -18.2, -0.4, 0.01, gMat);
  // path slabs (large format concrete)
  const slabs = [];
  for (let z = -0.9, i = 0; z > -18; z -= 0.92, i++) { const off = (i % 2 ? 0.08 : -0.08); slabs.push(box(off, 0.0, z, 1.45, 0.05, 0.74, M.conc, false)); }
  // gravel square + reflecting pool on the left
  const poolX0 = -6.6, poolX1 = -2.6, poolZ0 = -15.8, poolZ1 = -10.6;
  box((poolX0 + poolX1) / 2, 0, poolZ0 - 0.15, poolX1 - poolX0 + 0.6, 0.32, 0.3, M.stoneRim);
  box((poolX0 + poolX1) / 2, 0, poolZ1 + 0.15, poolX1 - poolX0 + 0.6, 0.32, 0.3, M.stoneRim);
  box(poolX0 - 0.15, 0, (poolZ0 + poolZ1) / 2, 0.3, 0.32, poolZ1 - poolZ0, M.stoneRim);
  box(poolX1 + 0.15, 0, (poolZ0 + poolZ1) / 2, 0.3, 0.32, poolZ1 - poolZ0, M.stoneRim);
  const rip = (() => { const n = 256, c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'); const hgt = new Float32Array(n * n);
    for (let k = 0; k < 40; k++) { const fx = 1 + ((R() * 6) | 0), fy = 1 + ((R() * 6) | 0), ph = R() * 6.28, a = 1 / (fx + fy); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) hgt[y * n + x] += Math.sin((x * fx + y * fy) / n * 6.283 + ph) * a; }
    const id = g.createImageData(n, n); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = y * n + x, dx = hgt[y * n + (x + 1) % n] - hgt[i], dy = hgt[((y + 1) % n) * n + x] - hgt[i]; const v = new THREE.Vector3(-dx * 3, -dy * 3, 1).normalize(); id.data.set([(v.x * .5 + .5) * 255, (v.y * .5 + .5) * 255, (v.z * .5 + .5) * 255, 255], i * 4); }
    g.putImageData(id, 0, 0); const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2.5); return t; })();
  const water = new THREE.Mesh(new THREE.PlaneGeometry(poolX1 - poolX0, poolZ1 - poolZ0).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: C('#050c0b'), roughness: 0.08, metalness: 0.0, envMapIntensity: 0.45, normalMap: rip, normalScale: new THREE.Vector2(0.18, 0.18) }));
  water.position.set((poolX0 + poolX1) / 2, 0.26, (poolZ0 + poolZ1) / 2); add(water, false, true);
  // stepping slabs from the path to the pool
  for (let i = 0; i < 3; i++) box(-1.4 - i * 0.55, 0, -13.2, 0.42, 0.05, 0.9, M.conc, false);

  // terrace (wooden deck) + house
  const deck = box(0, 0, -20.4, 13, 0.16, 4.6, M.wood, false);
  deck.material = M.wood.clone(); deck.material.map = woodTex.clone(); deck.material.map.repeat.set(1, 6); deck.material.map.rotation = Math.PI / 2; deck.material.map.needsUpdate = true;
  // house: ground floor with full glass, upper volume cantilevered
  const HZ = -22.7;
  box(-7.4, 0, HZ - 3.5, 1.2, 3.1, 7, M.render);
  box(7.4, 0, HZ - 3.5, 1.2, 3.1, 7, M.render);
  box(0, 3.1, HZ - 3.2, 16, 0.35, 7.6, M.render);             // slab
  box(-1.5, 3.45, HZ - 3.8, 13, 2.9, 7, M.render);            // upper volume
  box(-1.5, 6.35, HZ - 3.8, 13.3, 0.18, 7.3, M.dark);         // roof edge
  // wood slat screen on upper floor
  for (let i = 0; i < 26; i++) box(-7.6 + i * 0.2 + 3.6, 3.6, HZ - 0.24, 0.07, 2.6, 0.08, M.wood);
  // upper windows
  const glassMat = new THREE.MeshStandardMaterial({ color: C('#0d1316'), roughness: 0.03, metalness: 0.9, envMapIntensity: 1.3, transparent: true, opacity: 0.55 });
  // interior (emissive canvas seen through glass)
  const interiorTex = canvasTex(1536, 384, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#3a2a1c'); gr.addColorStop(0.62, '#6b4b2c'); gr.addColorStop(0.63, '#2a1f17'); gr.addColorStop(1, '#3b2c20'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    // warm wall washes
    for (const x of [0.12, 0.35, 0.58, 0.83]) { const rg = g.createRadialGradient(w * x, h * 0.18, 4, w * x, h * 0.35, h * 0.55); rg.addColorStop(0, 'rgba(255,214,160,.95)'); rg.addColorStop(1, 'rgba(255,190,120,0)'); g.fillStyle = rg; g.fillRect(0, 0, w, h); }
    // shelves + books
    g.fillStyle = '#1c140e'; for (let k = 0; k < 3; k++) g.fillRect(w * 0.66, h * (0.22 + k * 0.13), w * 0.14, 4);
    for (let k = 0; k < 40; k++) { g.fillStyle = ['#5a3a28', '#2e3a36', '#7a6a50', '#3a2a22'][k % 4]; const sx = w * 0.66 + (k % 13) * w * 0.0105, sy = h * (0.22 + Math.floor(k / 13) * 0.13); g.fillRect(sx, sy - 22 - (k * 7 % 9), w * 0.008, 22 + (k * 7 % 9)); }
    // sofa, table, plant silhouettes
    g.fillStyle = '#1a130d'; g.fillRect(w * 0.18, h * 0.5, w * 0.24, h * 0.14); g.fillRect(w * 0.18, h * 0.42, w * 0.03, h * 0.22); g.fillRect(w * 0.45, h * 0.56, w * 0.1, h * 0.03); g.fillRect(w * 0.49, h * 0.59, w * 0.02, h * 0.05);
    g.beginPath(); for (let k = 0; k < 14; k++) { g.ellipse(w * 0.9 + Math.cos(k) * 40, h * 0.36 + Math.sin(k * 1.7) * 50, 30, 12, k, 0, 6.28); } g.fill(); g.fillRect(w * 0.885, h * 0.45, w * 0.03, h * 0.2);
    // pendant lamps
    { const c2 = document.createElement('canvas'); c2.width = g.canvas.width; c2.height = g.canvas.height; const g2 = c2.getContext('2d'); g2.drawImage(g.canvas, 0, 0); g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.filter = `blur(${g.canvas.width / 900}px)`; g.drawImage(c2, 0, 0); g.restore(); }
    for (const x of [0.3, 0.5]) { g.fillStyle = '#20160e'; g.fillRect(w * x, 0, 2, h * 0.26); const rg = g.createRadialGradient(w * x, h * 0.3, 2, w * x, h * 0.3, 60); rg.addColorStop(0, 'rgba(255,240,210,1)'); rg.addColorStop(1, 'rgba(255,200,140,0)'); g.fillStyle = rg; g.fillRect(w * x - 60, h * 0.3 - 60, 120, 120); }
  }, { aniso: A });
  const interiorMat = new THREE.MeshStandardMaterial({ color: C('#000'), emissive: C('#ffffff'), emissiveMap: interiorTex, emissiveIntensity: 0.2, roughness: 1 });
  const interior = new THREE.Mesh(new THREE.PlaneGeometry(13.6, 3.4), interiorMat); interior.position.set(0, 1.55, HZ - 2.6); scene.add(interior);
  box(0, 0, HZ - 6.9, 14, 3.1, 0.2, M.render, false);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(13.6, 3.0), glassMat); glass.position.set(0, 1.55, HZ); scene.add(glass);
  for (let i = 0; i <= 5; i++) box(-6.8 + i * 2.72, 0.05, HZ, 0.06, 3.05, 0.1, M.dark, false); // mullions
  const upWin = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.9), interiorMat.clone()); upWin.material.emissiveMap = interiorTex; upWin.position.set(-5, 4.65, HZ - 0.29); scene.add(upWin);
  const upGlass = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.9), glassMat); upGlass.position.set(-5, 4.65, HZ - 0.27); scene.add(upGlass);

  const downMat = new THREE.MeshBasicMaterial({ color: C('#000000') });
  for (let i = 0; i < 6; i++) { const d = new THREE.Mesh(new THREE.CircleGeometry(0.07, 16).rotateX(Math.PI / 2), downMat); d.position.set(-6 + i * 2.4, 3.09, HZ + 0.25); scene.add(d); }
  // terrace furniture: low sofa + coffee table + two lanterns
  box(2.4, 0.16, -21.4, 2.6, 0.38, 0.9, M.fabric); box(2.4, 0.54, -21.78, 2.6, 0.38, 0.16, M.fabric);
  box(2.4, 0.16, -20.3, 1.0, 0.32, 0.6, M.corten);
  box(-3.4, 0.16, -21.2, 1.6, 0.74, 0.9, M.wood); // dining bench-ish block
  const lanternPos = [new THREE.Vector3(1.0, 0.16, -19.6), new THREE.Vector3(4.2, 0.16, -19.8)];
  const lanternGlow = new THREE.MeshBasicMaterial({ color: C('#ffb36a') });
  const lanternGlows = [];
  for (const p of lanternPos) { box(p.x, p.y, p.z, 0.26, 0.5, 0.26, M.dark); const gl = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.32, 0.18), lanternGlow.clone()); gl.position.set(p.x, p.y + 0.26, p.z); scene.add(gl); lanternGlows.push(gl); }

  // ---------- hedges ----------
  const hedge = (x0, x1, z0, z1, h, faces) => {
    const sx = x1 - x0, sz = z1 - z0; box((x0 + x1) / 2, 0, (z0 + z1) / 2, sx - 0.06, h - 0.04, sz - 0.06, M.hedgeCore);
    boxLeaves((x0 + x1) / 2, h / 2, (z0 + z1) / 2, sx, h, sz, 520, faces);
  };
  hedge(-9.5, -1.05, -0.8, 0.1, 1.9, ['pz', 'nz', 'py', 'px']);
  hedge(1.05, 9.5, -0.8, 0.1, 1.9, ['pz', 'nz', 'py', 'nx']);
  hedge(-9.5, -8.6, -22.6, -0.8, 2.3, ['px', 'py']);
  hedge(8.6, 9.5, -22.6, -0.8, 2.3, ['nx', 'py']);
  // low clipped hedge framing the terrace
  hedge(-6.4, -1.2, -18.4, -17.9, 0.55, ['pz', 'nz', 'py', 'px']);
  hedge(1.2, 6.4, -18.4, -17.9, 0.55, ['pz', 'nz', 'py', 'nx']);

  // ---------- corten gate ----------
  box(-1.05, 0, -0.35, 0.12, 2.35, 0.95, M.corten);
  box(1.05, 0, -0.35, 0.12, 2.35, 0.95, M.corten);
  box(0, 2.35, -0.35, 2.22, 0.12, 0.95, M.corten);
  // open gate leaf with vertical slots
  const leaf = new THREE.Group(); leaf.position.set(0.98, 0.04, -0.75); leaf.rotation.y = -1.5; scene.add(leaf);
  for (let i = 0; i < 9; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.13, 1.9, 0.02), M.corten); b.position.set(-0.1 - i * 0.205, 0.95, 0); b.castShadow = true; leaf.add(b); }
  const lt = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.06, 0.03), M.corten); lt.position.set(-0.92, 1.88, 0); leaf.add(lt);
  const lb = lt.clone(); lb.position.y = 0.05; leaf.add(lb);
  // house-number plate (canvas text, sans)
  const plateTex = canvasTex(256, 256, (g, w, h) => { g.fillStyle = '#6e3418'; g.fillRect(0, 0, w, h); g.fillStyle = '#e9e2d6'; g.font = '600 150px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('12', w / 2, h / 2 + 6); });
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.7, emissive: C('#ffffff'), emissiveMap: plateTex, emissiveIntensity: 0 }));
  plate.position.set(-1.05, 1.55, 0.13); scene.add(plate);

  // ---------- boxwood balls ----------
  const bwGreens = [C('#2f4a1e'), C('#3a5a24'), C('#46682a'), C('#35501f')];
  const balls = [];
  for (let z = -2.3; z > -16.8; z -= 2.75) for (const s of [-1, 1]) {
    const r = 0.32 + R() * 0.16; const c = new THREE.Vector3(s * (1.55 + R() * 0.2), r * 0.92, z + (R() - .5) * 0.4);
    const m = new THREE.Mesh(new THREE.SphereGeometry(r * 0.93, 24, 16), M.hedgeCore); m.position.copy(c); add(m);
    sphereLeaves(c, r, 11000 * r * r, bwGreens, 0.05);
    balls.push(c);
  }

  // ---------- corten planters with tall grasses ----------
  const blades = []; // x,y,z, rotY, lean, h, w, r,g,b
  const tall = [];
  function clump(cx, cz, n, h, cols, spread, arr) {
    for (let i = 0; i < n; i++) {
      const a = R() * 6.283, d = Math.sqrt(R()) * spread;
      const c = cols[(R() * cols.length) | 0].clone().multiplyScalar(0.8 + R() * 0.4);
      arr.push(cx + Math.cos(a) * d, 0, cz + Math.sin(a) * d, R() * 6.283, 0.15 + R() * 0.45, h * (0.6 + R() * 0.5), 1, c.r, c.g, c.b);
    }
  }
  const straw = [C('#b59a64'), C('#9c8452'), C('#c7ae78'), C('#7f7a45'), C('#a38f5a')];
  for (const s of [-1, 1]) {
    const px = s * 3.3, z0 = -3.2, z1 = -9.4;
    box(px, 0, (z0 + z1) / 2, 0.9, 0.45, z0 - z1, M.corten);
    for (let z = z0 - 0.35; z > z1 + 0.3; z -= 0.42) clump(px + (R() - .5) * 0.3, z, low ? 70 : 140, 1.15, straw, 0.28, tall);
  }
  // grass clumps around the pool and beside the terrace
  for (let i = 0; i < 9; i++) clump(-7.2 + R() * 0.6, -10.2 - i * 0.7, low ? 50 : 100, 0.9, straw, 0.3, tall);
  for (let i = 0; i < 7; i++) clump(5.4 + R() * 2.2, -11.5 - R() * 5, low ? 50 : 100, 0.95, straw, 0.34, tall);

  // ---------- trees (multi-stem) ----------
  const treeCols = [C('#3d5a22'), C('#4b6a28'), C('#56702c'), C('#6a6a2a'), C('#44612a'), C('#3a4f1e'), C('#8a6a2c')];
  const crownCore = new THREE.MeshStandardMaterial({ color: C('#3a3f1c'), roughness: 1 });
  const trees = [[5.6, -13.8, 5.4], [-5.8, -5.6, 4.6], [6.4, -4.2, 3.8], [-4.6, -19.6, 4.2]];
  for (const [tx, tz, th] of trees) {
    const stems = 3 + ((R() * 2) | 0);
    for (let k = 0; k < stems; k++) {
      const a = k / stems * 6.283 + R(); const lean = 0.12 + R() * 0.12;
      const top = new THREE.Vector3(tx + Math.cos(a) * th * lean, th * 0.62, tz + Math.sin(a) * th * lean);
      const base = new THREE.Vector3(tx + Math.cos(a) * 0.12, 0, tz + Math.sin(a) * 0.12);
      const curve = new THREE.QuadraticBezierCurve3(base, new THREE.Vector3((base.x * 2 + top.x) / 3, th * 0.3, (base.z * 2 + top.z) / 3), top);
      add(new THREE.Mesh(new THREE.TubeGeometry(curve, 10, 0.06 + R() * 0.03, 8), M.bark));
    }
    const crowns = 7;
    for (let k = 0; k < crowns; k++) {
      const a = R() * 6.283, d = R() * th * 0.28;
      const c = new THREE.Vector3(tx + Math.cos(a) * d, th * (0.68 + R() * 0.25), tz + Math.sin(a) * d);
      const cr = th * (0.17 + R() * 0.08);
      const core = new THREE.Mesh(new THREE.SphereGeometry(cr * 0.82, 16, 12), crownCore); core.position.copy(c); core.scale.y = 0.8; add(core);
      sphereLeaves(c, cr, 2200, treeCols, 0.12, 0.8);
    }
  }
  // distant tree line + neighbouring roofs (silhouettes in fog)
  // tree silhouettes drawn on canvas, used as camera-facing billboards far behind the hedges
  const farTex = [0, 1, 2].map(v => canvasTex(256, 384, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.fillStyle = '#fff';
    g.fillRect(w / 2 - 4, h * 0.6, 8, h * 0.4);
    const n = 900, cx = w / 2, cy = h * (v === 1 ? 0.36 : 0.42), rx = w * (v === 1 ? 0.26 : 0.42), ry = h * (v === 1 ? 0.34 : 0.3);
    for (let i = 0; i < n; i++) { const a = R() * 6.283, d = Math.sqrt(R()); g.beginPath(); g.arc(cx + Math.cos(a) * rx * d, cy + Math.sin(a) * ry * d, 2.5 + R() * 7 * (1 - d * 0.5), 0, 6.283); g.fill(); }
    for (let i = 0; i < 6; i++) { g.save(); g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.moveTo(w / 2, h * 0.62); g.lineTo(w / 2 + (R() - .5) * w * 0.5, h * (0.25 + R() * 0.3)); g.stroke(); g.restore(); }
  }, { aniso: 16 }));
  const farMats = farTex.map(t => new THREE.SpriteMaterial({ map: t, color: C('#2d3a26'), fog: true, alphaTest: 0.4 }));
  for (let i = 0; i < 64; i++) {
    const side = i % 3; let x, z;
    if (side === 0) { x = -45 + R() * 90; z = -36 - R() * 18; } else { x = (side === 1 ? -1 : 1) * (15 + R() * 18); z = 4 - R() * 44; }
    const s = 6 + R() * 7; const sp = new THREE.Sprite(farMats[(R() * 3) | 0]); sp.scale.set(s * 0.67, s, 1); sp.position.set(x, s / 2 - 0.2, z); scene.add(sp);
  }

  // ---------- lawn grass ----------
  const inside = (x, z) => {
    if (z > -0.9 || z < -17.9 || x < -8.5 || x > 8.5) return false;
    if (Math.abs(x) < 1.0) return false;                          // gravel path
    if (x > poolX0 - 0.35 && x < poolX1 + 0.35 && z > poolZ0 - 0.35 && z < poolZ1 + 0.35) return false;
    if (Math.abs(Math.abs(x) - 3.3) < 0.5 && z < -3.15 && z > -9.45) return false;
    if (z > -13.7 && z < -12.7 && x < -1 && x > -2.9) return false;
    return true;
  };
  const lawnCols = [C('#4f6e2a'), C('#5d7c31'), C('#466426'), C('#6a8238'), C('#56702c'), C('#7a8540')];
  const nGrass = low ? 60000 : 200000;
  for (let i = 0; i < nGrass * 3 && blades.length / 10 < nGrass; i++) {
    const x = (R() * 2 - 1) * 8.5, z = -0.9 - R() * 17;
    if (!inside(x, z)) continue;
    if (R() > 1.15 - Math.min(1, Math.abs(x) / 8) * 0.55) {} // keep denser near the path
    const c = lawnCols[(R() * lawnCols.length) | 0].clone().multiplyScalar(0.8 + R() * 0.35);
    blades.push(x, 0, z, R() * 6.283, 0.1 + R() * 0.35, 0.09 + R() * 0.07, 1, c.r, c.g, c.b);
  }
  // grass verge outside the hedge (street side)
  for (let i = 0; i < (low ? 8000 : 24000); i++) {
    const x = (R() * 2 - 1) * 12, z = 0.15 + R() * 3.0; if (Math.abs(x) < 0.76 && z < 3.2) continue;
    const c = lawnCols[(R() * lawnCols.length) | 0].clone().multiplyScalar(0.75 + R() * 0.3);
    blades.push(x, 0, z, R() * 6.283, 0.2 + R() * 0.4, 0.08 + R() * 0.08, 1, c.r, c.g, c.b);
  }

  function bladeGeo(w, segs, curve) {
    const pos = [], uv = [], idx = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs, ww = w * (1 - t) * (1 - t * 0.15);
      const z = curve * t * t;
      pos.push(-ww / 2, t, z, ww / 2, t, z); uv.push(0, t, 1, t);
      if (i < segs) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    return g;
  }
  function bladeMesh(arr, geo, mat, cast) {
    const n = arr.length / 10; const m = new THREE.InstancedMesh(geo, mat, n);
    const col = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const o = i * 10; tmpO.position.set(arr[o], arr[o + 1], arr[o + 2]); tmpO.rotation.set(0, arr[o + 3], 0); tmpO.rotateX(arr[o + 4]); tmpO.scale.set(1, arr[o + 5], arr[o + 5] * 0.6); tmpO.updateMatrix(); m.setMatrixAt(i, tmpO.matrix);
      col.setRGB(arr[o + 7], arr[o + 8], arr[o + 9]); m.setColorAt(i, col);
    }
    m.castShadow = cast; m.receiveShadow = true; m.frustumCulled = false; scene.add(m); return m;
  }
  bladeMesh(blades, bladeGeo(0.028, 3, 0.25), bladeMat, false);
  bladeMesh(tall, bladeGeo(0.022, 5, 0.5), tallMat, false);

  // leaf instances
  {
    const n = leaves.length / 10; const g = new THREE.PlaneGeometry(1, 1.35); g.translate(0, 0.45, 0);
    const m = new THREE.InstancedMesh(g, leafMat, n); const col = new THREE.Color(); const q = new THREE.Quaternion(); const up = new THREE.Vector3(0, 0, 1); const nv = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const o = i * 10; nv.set(leaves[o + 3], leaves[o + 4], leaves[o + 5]); q.setFromUnitVectors(up, nv);
      tmpO.position.set(leaves[o], leaves[o + 1], leaves[o + 2]); tmpO.quaternion.copy(q); tmpO.rotateZ(R() * 6.283); tmpO.scale.setScalar(leaves[o + 6]); tmpO.updateMatrix(); m.setMatrixAt(i, tmpO.matrix);
      col.setRGB(leaves[o + 7], leaves[o + 8], leaves[o + 9]); m.setColorAt(i, col);
    }
    m.castShadow = false; m.receiveShadow = true; m.frustumCulled = false; scene.add(m);
    m.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: leafTex, alphaTest: 0.5 });
  }

  // ---------- soft contact shadows (fake ambient occlusion) ----------
  {
    const aoTex = canvasTex(128, 128, (g, w, h) => { const rg = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); rg.addColorStop(0, 'rgba(0,0,0,.85)'); rg.addColorStop(0.45, 'rgba(0,0,0,.5)'); rg.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = rg; g.fillRect(0, 0, w, h); }, { srgb: false });
    const boxTex = canvasTex(128, 128, (g, w, h) => { g.filter = 'blur(14px)'; g.fillStyle = 'rgba(0,0,0,.8)'; g.fillRect(26, 26, w - 52, h - 52); }, { srgb: false });
    const ao = [];
    for (const b of balls) ao.push([b.x, b.z, b.y * 3.2, b.y * 3.2, 0]);
    for (const [tx, tz, th] of trees) ao.push([tx, tz, th * 0.9, th * 0.9, 0]);
    ao.push([-5.3, -0.35, 9.4, 2.2, 1], [5.3, -0.35, 9.4, 2.2, 1], [-8.4, -11.7, 2.4, 23, 1], [8.4, -11.7, 2.4, 23, 1]);
    for (const sx of [-3.3, 3.3]) ao.push([sx, -6.3, 1.8, 7.2, 1]);
    ao.push([(poolX0 + poolX1) / 2, (poolZ0 + poolZ1) / 2, poolX1 - poolX0 + 1.6, poolZ1 - poolZ0 + 1.6, 1]);
    ao.push([-3.8, -18.15, 5.8, 1.3, 1], [3.8, -18.15, 5.8, 1.3, 1], [0, -22.4, 15, 1.6, 1]);
    for (const k of [0, 1]) {
      const list = ao.filter(a => a[4] === k); const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
      const m = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial({ map: k ? boxTex : aoTex, transparent: true, depthWrite: false, opacity: 0.75, polygonOffset: true, polygonOffsetFactor: -2 }), list.length);
      list.forEach((a, i) => { tmpO.position.set(a[0], 0.022, a[1]); tmpO.rotation.set(0, 0, 0); tmpO.scale.set(a[2], 1, a[3]); tmpO.updateMatrix(); m.setMatrixAt(i, tmpO.matrix); });
      m.renderOrder = 1; scene.add(m);
    }
  }

  // ---------- night lighting: LED strips, light pools, tree uplights ----------
  // s = distance along the garden (0 at gate, 1 at terrace); lights switch on as a wave following the walk
  const uFront = { value: -1 }, uNight = { value: 0 };
  const ledMat = new THREE.ShaderMaterial({
    uniforms: { uFront, uNight, uCol: { value: C('#ffc98e') } },
    vertexShader: `varying float vS; void main(){ vec4 wp = modelMatrix*vec4(position,1.); vS = clamp(-wp.z/18.,0.,1.); gl_Position = projectionMatrix*viewMatrix*wp; }`,
    fragmentShader: `uniform float uFront,uNight; uniform vec3 uCol; varying float vS; void main(){ float on = smoothstep(vS-0.01, vS+0.06, uFront); gl_FragColor = vec4(uCol*(0.08 + on*3.2*uNight),1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`
  });
  for (const s of [-1, 1]) { const m = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.02, 17.4), ledMat); m.position.set(s * 0.93, 0.03, -9.3); scene.add(m); }
  for (const s of [-1, 1]) { const m = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.02, 0.025), ledMat); m.position.set(s * 3.8, 0.56, -17.86); scene.add(m); }

  // additive glow decals (light pools on ground, uplight cones on trees)
  const poolDefs = []; // x,y,z, rx, rz, s, r,g,b, k
  const warm = C('#ffae5e'), warm2 = C('#ffcf94');
  for (let z = -1.2; z > -17.8; z -= 0.9) for (const sx of [-1, 1]) poolDefs.push(sx * 0.93, 0.035, z, 0.55, 0.62, -z / 18, warm.r, warm.g, warm.b, 0.55);
  for (const b of balls) poolDefs.push(b.x, 0.04, b.z, 0.9, 0.9, -b.z / 18, warm2.r, warm2.g, warm2.b, 0.5);
  for (const [tx, tz] of trees) poolDefs.push(tx, 0.045, tz, 1.4, 1.4, -tz / 18, warm2.r, warm2.g, warm2.b, 0.55);
  poolDefs.push(0, 0.2, -20.6, 6, 1.8, 1.0, warm2.r, warm2.g, warm2.b, 0.45);
  for (let i = 0; i < 6; i++) poolDefs.push(-6 + i * 2.4, 0.2, HZ + 0.4, 0.9, 0.9, 1.0, warm2.r, warm2.g, warm2.b, 0.6); // spill from the windows on the deck
  for (const p of lanternPos) poolDefs.push(p.x, 0.19, p.z, 1.3, 1.3, 1.0, warm.r, warm.g, warm.b, 0.8);
  poolDefs.push(-0.9, 0.03, 0.9, 1.4, 1.2, 0.0, warm2.r, warm2.g, warm2.b, 0.7); // gate downlight
  const decalMat = new THREE.ShaderMaterial({
    uniforms: { uFront, uNight }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec4 aD; varying vec2 vUv; varying vec4 vD; void main(){ vUv = uv*2.-1.; vD = aD; gl_Position = projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform float uFront,uNight; varying vec2 vUv; varying vec4 vD; void main(){ float r = length(vUv); float a = pow(max(1.-r,0.),2.2); float on = smoothstep(vD.w-0.01, vD.w+0.06, uFront)*uNight; gl_FragColor = vec4(vD.rgb*a*on*0.55,1.); }`
  });
  {
    const g = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    const n = poolDefs.length / 10; const m = new THREE.InstancedMesh(g, decalMat, n); const aD = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { const o = i * 10; tmpO.position.set(poolDefs[o], poolDefs[o + 1], poolDefs[o + 2]); tmpO.rotation.set(0, 0, 0); tmpO.scale.set(poolDefs[o + 3], 1, poolDefs[o + 4]); tmpO.updateMatrix(); m.setMatrixAt(i, tmpO.matrix); aD.set([poolDefs[o + 6] * poolDefs[o + 9], poolDefs[o + 7] * poolDefs[o + 9], poolDefs[o + 8] * poolDefs[o + 9], poolDefs[o + 5]], i * 4); }
    g.setAttribute('aD', new THREE.InstancedBufferAttribute(aD, 4)); m.frustumCulled = false; m.renderOrder = 2; scene.add(m);
  }
  // tree uplights: soft vertical cones of light
  const coneMat = new THREE.ShaderMaterial({
    uniforms: { uFront, uNight }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `attribute float aS; varying float vY; varying float vS; varying vec3 vN; varying vec3 vV; void main(){ vY = uv.y; vS = aS; vec4 wp = modelMatrix*instanceMatrix*vec4(position,1.); vN = normalize(mat3(modelMatrix*instanceMatrix)*normal); vV = normalize(cameraPosition-wp.xyz); gl_Position = projectionMatrix*viewMatrix*wp; }`,
    fragmentShader: `uniform float uFront,uNight; varying float vY; varying float vS; varying vec3 vN; varying vec3 vV; void main(){ float on = smoothstep(vS-0.01, vS+0.06, uFront)*uNight; float rim = pow(abs(dot(vN,vV)),1.5); float a = (1.-vY)*(1.-vY)*rim*0.1; gl_FragColor = vec4(vec3(1.,.72,.42)*a*on,1.); }`
  });
  {
    const g = new THREE.CylinderGeometry(1, 0.15, 1, 24, 1, true); g.translate(0, 0.5, 0);
    // uv.y on a cylinder runs 1 (top) -> 0 (bottom); flip so it fades upward
    const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
    const m = new THREE.InstancedMesh(g, coneMat, trees.length); const aS = new Float32Array(trees.length);
    trees.forEach(([tx, tz, th], i) => { tmpO.position.set(tx, 0.02, tz); tmpO.rotation.set(0, 0, 0); tmpO.scale.set(th * 0.35, th * 0.95, th * 0.35); tmpO.updateMatrix(); m.setMatrixAt(i, tmpO.matrix); aS[i] = -tz / 18; });
    g.setAttribute('aS', new THREE.InstancedBufferAttribute(aS, 1)); m.frustumCulled = false; m.renderOrder = 3; scene.add(m);
  }
  // real point lights where light falls on geometry the decals can't fake
  const pl1 = new THREE.PointLight(C('#ffb26a'), 0, 7, 1.6); pl1.position.set(2.6, 0.9, -19.7); scene.add(pl1);
  const pl2 = new THREE.PointLight(C('#ffc58a'), 0, 9, 1.6); pl2.position.set(0, 1.4, -21.6); scene.add(pl2);
  const pl3 = new THREE.PointLight(C('#ffb26a'), 0, 5, 1.6); pl3.position.set(0, 2.1, -0.3); scene.add(pl3);
  // tree uplights as spot lights (crowns lit from below)
  const spots = trees.map(([tx, tz, th]) => { const s = new THREE.SpotLight(C('#ffbe7a'), 0, th * 2.2, 0.75, 0.8, 1.2); s.position.set(tx + 0.6, 0.15, tz + 0.6); s.target.position.set(tx, th * 0.8, tz); scene.add(s, s.target); return s; });

  // ---------- post ----------
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.4, 0.95);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // ---------- camera walk ----------
  const P = (x, y, z) => new THREE.Vector3(x, y, z);
  const camPath = new THREE.CatmullRomCurve3([P(0.35, 1.62, 8.5), P(0.15, 1.58, 4.2), P(0, 1.55, 1.4), P(0, 1.52, -1.8), P(0.25, 1.5, -4.4), P(0.45, 1.52, -7.0), P(0.55, 1.66, -9.2), P(0.95, 1.86, -10.8), P(1.3, 2.0, -11.6)], false, 'centripetal');
  const lookPath = new THREE.CatmullRomCurve3([P(0, 1.45, 0), P(0, 1.35, -4), P(0, 1.25, -9), P(-1.6, 1.0, -12.5), P(-2.6, 1.0, -15), P(-1.4, 1.6, -20), P(-0.9, 2.0, -24), P(-0.9, 2.1, -25.5), P(-1.0, 2.1, -26.5)], false, 'centripetal');
  const lookAt = new THREE.Vector3();

  // ---------- time of day ----------
  const dayK = {
    zen: [C('#5f8fcf'), C('#35558f'), C('#0e1a38')], hor: [C('#f6d6ac'), C('#f2b07a'), C('#55607e')], glow: [C('#ffc98a'), C('#ff9050'), C('#c06a5a')],
    fog: [C('#d6c8b4'), C('#a99a98'), C('#1e2638')], hemiS: [C('#d8e4ff'), C('#a8b0c8'), C('#2a3a66')], hemiG: [C('#6a6440'), C('#4a3a2a'), C('#14161c')],
  };
  const k3 = (arr, t, out) => { if (t < 0.5) return out.copy(arr[0]).lerp(arr[1], t * 2); return out.copy(arr[1]).lerp(arr[2], (t - 0.5) * 2); };
  const tmpC = new THREE.Color();
  const ENV_N = 9, envMaps = [];
  function setTime(t) {
    const elev = lerp(15, -5, t) * Math.PI / 180, az = -2.3; // sun behind-left of the walk direction, low
    const sd = new THREE.Vector3(Math.cos(elev) * Math.sin(az), Math.sin(elev), Math.cos(elev) * Math.cos(az));
    skyU.uSun.value.copy(sd);
    k3(dayK.zen, t, skyU.uZen.value); k3(dayK.hor, t, skyU.uHor.value); k3(dayK.glow, t, skyU.uGlow.value);
    skyU.uGlowK.value = lerp(1.0, 0.35, t);
    k3(dayK.fog, t, scene.fog.color); scene.fog.density = lerp(0.0055, 0.009, t);
    farMats.forEach(m => k3([C('#56644a'), C('#3a3a38'), C('#10141a')], t, m.color));
    k3(dayK.hemiS, t, hemi.color); k3(dayK.hemiG, t, hemi.groundColor); hemi.intensity = lerp(1.25, 0.3, t);
    const sunK = sstep(-0.04, 0.12, Math.sin(elev));
    sun.intensity = 3.2 * sunK; k3([C('#ffe2bc'), C('#ff9a55'), C('#ff6a3a')], t, sun.color);
    sun.position.copy(sd).multiplyScalar(60).add(sun.target.position);
    if (sunK > 0.001 && Math.abs(t - shadowT) > 0.012) { shadowT = t; renderer.shadowMap.needsUpdate = true; }
    renderer.toneMappingExposure = lerp(0.95, 1.15, t);
    // env map refresh (cheap, small)
    const ei = Math.round(t * (ENV_N - 1)); if (envMaps.length === ENV_N && ei !== envT) { envT = ei; scene.environment = envMaps[ei]; scene.environmentIntensity = lerp(0.6, 0.25, t); }
  }

  // all reflection maps are prepared up front, so nothing heavy is computed while scrolling
  for (let i = 0; i < ENV_N; i++) { setTime(i / (ENV_N - 1)); envMaps.push(pmrem.fromScene(envScene, 0, 0.1, 100, { size: 128 }).texture); }
  envT = -1; setTime(0);
  renderer.shadowMap.needsUpdate = true;
  camera.position.set(0, 1.6, 8); camera.lookAt(0, 1.4, 0);
  renderer.compile(scene, camera);

  // ---------- frame ----------
  let progress = 0, lastT = -1;
  // the walk starts just inside the gate (user 21.12); 0..1 from the page maps onto that part of the path
  const START = opts.start ?? 0.4;
  function setProgress(p) { progress = START + (1 - START) * clamp01(p); }
  function update(time) {
    const p = progress;
    uTime.value = time; rip.offset.set(time * 0.006, time * 0.004);
    const t = sstep(0.05, 0.8, p);
    if (Math.abs(t - lastT) > 0.002) { setTime(t); lastT = t; }
    const night = sstep(0.3, 0.62, p);
    uNight.value = night; bloom.enabled = night > 0.01;
    uFront.value = lerp(-0.08, 1.12, sstep(0.3, 0.84, p));
    const tr = (s) => sstep(s - 0.01, s + 0.06, uFront.value) * night;
    interiorMat.emissiveIntensity = lerp(0.12, 1.15, tr(0.95)); upWin.material.emissiveIntensity = interiorMat.emissiveIntensity * 0.85;
    pl1.intensity = 6 * tr(1); pl2.intensity = 5 * tr(0.95); pl3.intensity = 5 * tr(0.0);
    lanternGlows.forEach(g => g.material.color.setRGB(1, 0.7, 0.42).multiplyScalar(0.2 + 4 * tr(1)));
    downMat.color.setRGB(1, 0.85, 0.65).multiplyScalar(0.05 + 3 * tr(1));
    plate.material.emissiveIntensity = 0.35 * tr(0.0);
    spots.forEach((s, i) => { s.intensity = 22 * tr(-trees[i][1] / 18); });
    // camera
    const u = p;
    camPath.getPointAt(u, camera.position);
    lookPath.getPointAt(u, lookAt);
    // tiny steadicam breathing (kept very small so it never feels like shake)
    camera.position.y += Math.sin(time * 0.9) * 0.008; camera.position.x += Math.sin(time * 0.55) * 0.006;
    camera.lookAt(lookAt);
  }

  let pixelRatio = 1;
  function resize(w, h, pr) {
    pixelRatio = pr;
    renderer.setPixelRatio(pr); renderer.setSize(w, h, false);
    composer.setPixelRatio(pr); composer.setSize(w, h);
    bloom.resolution.set(w * pr * 0.5, h * pr * 0.5);
    camera.aspect = w / h; camera.fov = w / h < 1 ? 68 : 52; camera.updateProjectionMatrix();
  }
  function render(time) { update(time); composer.render(); }
  function warmUp() { const p = progress; for (const q of [0.75, START]) { progress = q; update(0); composer.render(); } progress = p; }
  return { warm: warmUp, setProgress, render, resize, renderer, get pixelRatio() { return pixelRatio; }, dispose() { renderer.dispose(); } };
}
