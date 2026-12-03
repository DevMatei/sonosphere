import * as THREE from "three";

const BLUE = 0x2438d6;
const SUN = 0xffcf33;
const SUN_DARK = 0xf2bd0e;
const PAPER = 0xf6f2e9;
const SOLAR = 0xff9d1c;

export const DEFAULTS = {
  x: 0,
  y: 0,
  z: 0,
  scale: 1,
  tilt: 1.18,
  roll: 0.384,
  spin: 0.3,
  ringR: 1,
  ring: 1,
  flat: 0,
  warp: 0,
  moons: 0,
  grooves: 0,
  bars: 0,
  sun: 0,
  photo: 0,
  glow: 0.7,
  field: 0,
};
export type SceneState = typeof DEFAULTS;
export type Keyframe = Partial<SceneState>;
export type Planet = ReturnType<typeof createScene>;

type Moon = THREE.Mesh<THREE.SphereGeometry, THREE.MeshToonMaterial> & {
  userData: { r: number; speed: number; phase: number; size: number; name?: string };
};
type Wedge = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> & {
  userData: { h: number; a: number; v: number; len: number; peak: boolean; name?: string; tip: THREE.Object3D };
};

function canvas2d(width: number, height: number) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return [c, c.getContext("2d")!] as const;
}

function bandTexture() {
  const [c, g] = canvas2d(1024, 512);
  g.fillStyle = "#ffcf33";
  g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 26; i++) {
    const y = Math.random() * c.height;
    const h = 6 + Math.random() * 40;
    g.fillStyle = Math.random() > 0.5 ? "rgba(242,189,14,0.55)" : "rgba(255,226,120,0.45)";
    g.beginPath();
    for (let x = 0; x <= c.width; x += 16) {
      const yy = y + Math.sin(x * 0.012 + i) * 5;
      if (x === 0) g.moveTo(x, yy);
      else g.lineTo(x, yy);
    }
    for (let x = c.width; x >= 0; x -= 16) g.lineTo(x, y + h + Math.sin(x * 0.01 + i * 2) * 6);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

// Three hard light steps, so the planet shades like print rather than a render.
function toonRamp() {
  const d = new Uint8Array([70, 70, 70, 255, 160, 160, 160, 255, 255, 255, 255, 255]);
  const ramp = new THREE.DataTexture(d, 3, 1, THREE.RGBAFormat);
  ramp.minFilter = ramp.magFilter = THREE.NearestFilter;
  ramp.needsUpdate = true;
  return ramp;
}

function radialTexture(size: number, stops: [number, number][]) {
  const [c, g] = canvas2d(size, size);
  const half = size / 2;
  const grad = g.createRadialGradient(half, half, 0, half, half, half);
  for (const [at, alpha] of stops) grad.addColorStop(at, `rgba(255,255,255,${alpha})`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}

export function createScene(canvas: HTMLCanvasElement, labelLayer: HTMLElement, { reduced = false } = {}) {
  const phone = Math.min(innerWidth, innerHeight) < 600;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !phone, alpha: true });
  // An ultrawide at full resolution is about 5M pixels a frame.
  const budget = phone ? 1.4e6 : 2.4e6;
  const fitRatio = () => Math.min(devicePixelRatio || 1, 2, Math.sqrt(budget / (innerWidth * innerHeight)));
  renderer.setPixelRatio(fitRatio());
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 600);
  camera.position.set(0, 0, 8);
  const ramp = toonRamp();

  scene.add(new THREE.AmbientLight(0xffffff, 0.45));
  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(-4, 3, 5);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x6f86ff, 2.2);
  rim.position.set(5, -1, -4);
  scene.add(rim);

  const N = phone ? 900 : 1800;
  const DEPTH = 320;
  const starPos = new Float32Array(N * 3);
  const starCol = new Float32Array(N * 3);
  const tint = [new THREE.Color(0xffffff), new THREE.Color(0xbfd0ff), new THREE.Color(0xffe8a0)];
  for (let i = 0; i < N; i++) {
    starPos[i * 3] = (Math.random() - 0.5) * 220;
    starPos[i * 3 + 1] = (Math.random() - 0.5) * 140;
    starPos[i * 3 + 2] = 6 - Math.random() * DEPTH;
    const c = tint[Math.random() < 0.75 ? 0 : Math.random() < 0.6 ? 1 : 2]!;
    starCol.set([c.r, c.g, c.b], i * 3);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
  starGeo.setAttribute("color", new THREE.BufferAttribute(starCol, 3));
  const starMat = new THREE.PointsMaterial({
    size: 0.42,
    map: radialTexture(64, [
      [0, 1],
      [0.4, 0.6],
      [1, 0],
    ]),
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    opacity: 0.9,
  });
  scene.add(new THREE.Points(starGeo, starMat));

  const streakPos = new Float32Array(N * 6);
  const streakGeo = new THREE.BufferGeometry();
  streakGeo.setAttribute("position", new THREE.BufferAttribute(streakPos, 3));
  const streakMat = new THREE.LineBasicMaterial({
    color: 0xcfd8ff,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  scene.add(new THREE.LineSegments(streakGeo, streakMat));

  const root = new THREE.Group();
  scene.add(root);

  const glowMat = new THREE.SpriteMaterial({
    map: radialTexture(256, [
      [0, 1],
      [0.25, 0.45],
      [0.6, 0.08],
      [1, 0],
    ]),
    color: BLUE,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const glow = new THREE.Sprite(glowMat);
  glow.renderOrder = -1;
  root.add(glow);

  // Drawn first without a depth test, so it sits at the planet's depth (no parallax drift)
  // while the ring still passes in front of it.
  const diskMat = new THREE.MeshBasicMaterial({ color: BLUE, transparent: true, depthWrite: false, depthTest: false });
  const disk = new THREE.Mesh(new THREE.CircleGeometry(2.35, 160), diskMat);
  disk.renderOrder = -2;
  root.add(disk);

  const rollG = new THREE.Group();
  root.add(rollG);
  const tiltG = new THREE.Group();
  rollG.add(tiltG);
  const spinG = new THREE.Group();
  tiltG.add(spinG);

  const coreGeo = new THREE.SphereGeometry(1, phone ? 64 : 128, phone ? 48 : 96);
  coreGeo.rotateX(Math.PI / 2);
  const coreMat = new THREE.MeshToonMaterial({
    color: SUN,
    map: bandTexture(),
    gradientMap: ramp,
    emissive: new THREE.Color(SUN),
    emissiveIntensity: 1,
    // In the transparent pass so it draws after the logo disk.
    transparent: true,
  });
  const core = new THREE.Mesh(coreGeo, coreMat);
  tiltG.add(core);

  const atmoMat = new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(0x8fa0ff) }, opacity: { value: 0 } },
    vertexShader: `
      varying vec3 vN; varying vec3 vV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 color; uniform float opacity;
      varying vec3 vN; varying vec3 vV;
      void main() {
        float f = pow(1.0 - max(dot(vN, vV), 0.0), 2.6);
        gl_FragColor = vec4(color * f * opacity, f * opacity);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const atmo = new THREE.Mesh(new THREE.SphereGeometry(1.06, 96, 64), atmoMat);
  tiltG.add(atmo);

  const ringMat = new THREE.MeshToonMaterial({
    color: SUN,
    gradientMap: ramp,
    emissive: new THREE.Color(SUN),
    emissiveIntensity: 0.6,
    transparent: true,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.68, 0.085, 32, 320), ringMat);
  tiltG.add(ring);

  const recordMat = new THREE.MeshStandardMaterial({
    color: 0x17150f,
    roughness: 0.35,
    metalness: 0.2,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
  });
  const record = new THREE.Mesh(new THREE.RingGeometry(0.5, 1.62, 160), recordMat);
  spinG.add(record);
  const grooveMat = new THREE.LineBasicMaterial({ color: 0xf3efe4, transparent: true, opacity: 0 });
  for (let r = 0.62; r < 1.6; r += 0.035) {
    const pts: THREE.Vector3[] = [];
    for (let a = 0; a <= 128; a++) {
      const t = (a / 128) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(t) * r, Math.sin(t) * r, 0.002));
    }
    spinG.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), grooveMat));
  }
  const sheenMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const sheen = new THREE.Mesh(new THREE.RingGeometry(0.55, 1.6, 64, 1, -0.25, 0.5), sheenMat);
  sheen.position.z = 0.004;
  tiltG.add(sheen);

  const photoMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0 });
  const photo = new THREE.Mesh(new THREE.CircleGeometry(1, 128), photoMat);
  root.add(photo);
  const photoRimMat = new THREE.MeshBasicMaterial({ color: SUN, transparent: true, opacity: 0 });
  const photoRim = new THREE.Mesh(new THREE.RingGeometry(1, 1.045, 128), photoRimMat);
  root.add(photoRim);

  const moonG = new THREE.Group();
  tiltG.add(moonG);
  const moonColors = [PAPER, SUN, PAPER, SUN_DARK, PAPER, SUN, PAPER, SUN_DARK, PAPER];
  const moons = moonColors.map((color, i) => {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(1, 40, 30),
      new THREE.MeshToonMaterial({ color, gradientMap: ramp, emissive: color, emissiveIntensity: 0.1 })
    ) as Moon;
    m.userData = { r: 2.05 + i * 0.27, speed: 0.55 / Math.sqrt(1 + i * 0.6), phase: i * 2.399, size: 0.12 };
    moonG.add(m);
    return m;
  });

  // Months as flat wedges on the ring plane: a radial bar chart around the planet.
  const barG = new THREE.Group();
  tiltG.add(barG);
  const SEG = 20;
  const R0 = 1.98;
  const STEP = (Math.PI * 2) / 12;
  const GAP = 0.1;
  const trackMat = new THREE.MeshBasicMaterial({
    color: PAPER,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  barG.add(new THREE.Mesh(new THREE.RingGeometry(R0, R0 + 1.35, 160, 1), trackMat));
  const bars = Array.from({ length: 12 }, (_, i) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array((SEG + 1) * 6), 3));
    const idx: number[] = [];
    for (let k = 0; k < SEG; k++) {
      const a = k * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    geo.setIndex(idx);
    const b = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        color: PAPER,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    ) as Wedge;
    const tip = new THREE.Object3D();
    barG.add(tip);
    b.userData = { h: 0.2, a: Math.PI / 2 - (i + 0.5) * STEP, v: 0, len: -1, peak: false, tip };
    b.frustumCulled = false;
    barG.add(b);
    return b;
  });
  const setWedge = (b: Wedge, len: number) => {
    if (Math.abs(b.userData.len - len) < 1e-4) return;
    b.userData.len = len;
    const pos = b.geometry.attributes.position as THREE.BufferAttribute;
    const a0 = b.userData.a - STEP / 2 + GAP / 2;
    const span = STEP - GAP;
    for (let k = 0; k <= SEG; k++) {
      const t = a0 + (span * k) / SEG;
      const c = Math.cos(t);
      const s = Math.sin(t);
      (pos.array as Float32Array).set([c * R0, s * R0, 0, c * (R0 + len), s * (R0 + len), 0], k * 6);
    }
    pos.needsUpdate = true;
  };

  const mkLabel = (cls: string) => {
    const el = document.createElement("div");
    el.className = `orbit-float ${cls}`;
    labelLayer.appendChild(el);
    return el;
  };
  const moonLabels = moons.map(() => mkLabel("orbit-moon-label"));
  const barLabels = bars.map(() => mkLabel("orbit-bar-label"));
  const tip = new THREE.Vector3();

  const state: SceneState = { ...DEFAULTS, flat: 1, field: 1 };
  const target: SceneState = { ...state };
  const mouse = { x: 0, y: 0, tx: 0, ty: 0 };
  const onPointer = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    mouse.tx = (e.clientX / innerWidth - 0.5) * 2;
    mouse.ty = (e.clientY / innerHeight - 0.5) * 2;
  };
  addEventListener("pointermove", onPointer);

  const cSun = new THREE.Color(SUN);
  const cSolar = new THREE.Color(SOLAR);
  const cBlue = new THREE.Color(BLUE);
  const cAtmo = new THREE.Color(0x8fa0ff);
  const tmpC = new THREE.Color();

  let w = 1;
  let h = 1;
  const resize = () => {
    w = innerWidth;
    h = innerHeight;
    renderer.setPixelRatio(fitRatio());
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  resize();
  addEventListener("resize", resize);

  let placed: { x: number; y: number; w: number }[] = [];
  const project = (obj: THREE.Object3D, el: HTMLElement, opacity: number, avoid = false) => {
    obj.getWorldPosition(tip);
    tip.project(camera);
    const px = ((tip.x + 1) / 2) * w;
    const py = ((1 - tip.y) / 2) * h;
    let shown = opacity;
    if (avoid && shown >= 0.02) {
      const lw = el.offsetWidth || 120;
      if (placed.some((p) => Math.abs(p.y - py) < 26 && px < p.x + p.w + 10 && px + lw + 10 > p.x)) shown = 0;
      else placed.push({ x: px, y: py, w: lw });
    }
    if (shown < 0.02 || tip.z > 1) {
      el.style.opacity = "0";
      return;
    }
    el.style.opacity = shown.toFixed(3);
    el.style.transform = `translate(${px}px, ${py}px)`;
  };

  let time = 0;
  let spinAcc = 0;
  let last = performance.now();
  let raf = 0;
  let frameHook: ((s: SceneState) => void) | null = null;

  const frame = (now: number) => {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    time += dt;
    const k = reduced ? 1 : 1 - Math.exp(-dt * 4.2);
    for (const name of Object.keys(target) as (keyof SceneState)[]) state[name] += (target[name] - state[name]) * k;
    mouse.x += (mouse.tx - mouse.x) * 0.05;
    mouse.y += (mouse.ty - mouse.y) * 0.05;

    const s = state;
    const space = 1 - s.field;
    // x and y are fractions of the half screen at the planet's depth, so layouts hold on ultrawide.
    const halfH = Math.tan(THREE.MathUtils.degToRad(20)) * (8 - s.z);

    camera.position.x = mouse.x * 0.35 * (1 - s.flat * 0.8);
    camera.position.y = -mouse.y * 0.22 * (1 - s.flat * 0.8);
    camera.lookAt(0, 0, 0);

    root.position.set(s.x * halfH * Math.min(camera.aspect, 2.1), s.y * halfH, s.z);
    root.scale.setScalar(s.scale);
    root.position.y += reduced ? 0 : Math.sin(time * 0.8) * 0.04 * (1 - s.flat);
    rollG.rotation.z = s.roll;
    tiltG.rotation.x = -s.tilt;
    spinAcc += dt * s.spin;
    spinG.rotation.z = -spinAcc * 2.2;
    core.rotation.z = spinAcc * 0.6;

    const lit = 1 - s.flat;
    coreMat.emissiveIntensity = THREE.MathUtils.lerp(0.5, 0.12, lit) + s.sun * 0.9;
    tmpC.copy(cSun).lerp(cSolar, s.sun * 0.7);
    coreMat.emissive.copy(tmpC);
    coreMat.color.copy(cSun).lerp(cSolar, s.sun * 0.4);
    ringMat.emissiveIntensity = THREE.MathUtils.lerp(0.5, 0.35, lit);
    ringMat.opacity = s.ring;
    ring.visible = s.ring > 0.01;
    ring.scale.setScalar(s.ringR);
    diskMat.opacity = s.flat;
    disk.scale.setScalar(1 + lit * lit * 9);
    disk.visible = s.flat > 0.005;
    disk.quaternion.copy(camera.quaternion);

    const ph = photoMat.map ? s.photo : 0;
    const coreS = (1 - s.grooves * 0.62) * (1 - ph * 0.98);
    core.scale.set(coreS, coreS, Math.max(0.02, coreS * (1 - s.grooves * 0.93)));
    core.visible = coreS > 0.03 && ph < 0.6;
    atmo.scale.copy(core.scale);
    atmo.visible = core.visible;
    atmoMat.uniforms.opacity!.value = lit * space * (1 - s.grooves) * 0.9;
    (atmoMat.uniforms.color!.value as THREE.Color).copy(cAtmo).lerp(cSolar, s.sun);
    recordMat.opacity = s.grooves;
    record.visible = s.grooves > 0.01;
    grooveMat.opacity = s.grooves * 0.16;
    sheenMat.opacity = s.grooves * 0.07;

    photoMat.opacity = s.photo;
    photo.visible = s.photo > 0.01 && !!photoMat.map;
    photoRimMat.opacity = photo.visible ? s.photo : 0;
    // An invisible rim still writes depth and cuts into the record.
    photoRim.visible = photo.visible;
    photo.quaternion.copy(camera.quaternion);
    photoRim.quaternion.copy(camera.quaternion);

    const pulse = reduced ? 0 : Math.sin(time * 2.1) * 0.12 * s.sun;
    glow.scale.setScalar((4.2 + s.sun * 4.5 + pulse) * Math.max(0.2, s.glow));
    glowMat.color.copy(cBlue).lerp(cSolar, s.sun);
    glowMat.opacity = Math.min(1, 0.55 * s.glow + s.sun * 0.5) * (1 - s.flat * 0.6) * space;
    glow.visible = glowMat.opacity > 0.01;

    moonG.visible = s.moons > 0.01;
    placed = [];
    moons.forEach((m, i) => {
      const u = m.userData;
      const a = u.phase + time * u.speed * (reduced ? 0.2 : 1);
      const r = u.r * (0.6 + 0.4 * s.moons);
      m.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
      m.scale.setScalar(Math.max(0.001, u.size * s.moons));
      project(m, moonLabels[i]!, u.name ? s.moons : 0, true);
    });

    barG.visible = s.bars > 0.01;
    trackMat.opacity = s.bars * 0.025;
    bars.forEach((b, i) => {
      // Sweeps in like a clock hand, January first.
      const g = THREE.MathUtils.clamp(s.bars * 1.9 - i * 0.075, 0, 1);
      setWedge(b, Math.max(0.002, b.userData.h * (1 - (1 - g) ** 3)));
      b.material.opacity = Math.min(1, s.bars * 1.5) * (b.userData.peak ? 1 : 0.1 + 0.3 * b.userData.v);
      const r = R0 + b.userData.h + 0.32;
      b.userData.tip.position.set(Math.cos(b.userData.a) * r, Math.sin(b.userData.a) * r, 0);
      project(b.userData.tip, barLabels[i]!, b.userData.name ? THREE.MathUtils.clamp(g * 1.6 - 0.6, 0, 1) : 0);
    });

    const speed = reduced ? 0 : 1.5 + s.warp * 140;
    const len = s.warp * 7;
    for (let i = 0; i < N; i++) {
      let z = starPos[i * 3 + 2]! + speed * dt;
      if (z > 8) z -= DEPTH;
      starPos[i * 3 + 2] = z;
      const j = i * 6;
      streakPos[j] = streakPos[j + 3] = starPos[i * 3]!;
      streakPos[j + 1] = streakPos[j + 4] = starPos[i * 3 + 1]!;
      streakPos[j + 2] = z;
      streakPos[j + 5] = z - len;
    }
    starGeo.attributes.position!.needsUpdate = true;
    streakGeo.attributes.position!.needsUpdate = true;
    streakMat.opacity = Math.min(0.85, s.warp * 0.9) * space;
    starMat.opacity = (0.9 - s.warp * 0.4) * space * space;

    renderer.render(scene, camera);
    frameHook?.(s);
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin("anonymous");
  const sc = new THREE.Vector3();

  return {
    state,
    // Where the planet core sits on screen in CSS pixels, for the yellow field's clip.
    planetScreen() {
      root.getWorldPosition(sc);
      const dist = camera.position.distanceTo(sc);
      sc.project(camera);
      const halfH = Math.tan(THREE.MathUtils.degToRad(20)) * dist;
      return { x: ((sc.x + 1) / 2) * w, y: ((1 - sc.y) / 2) * h, r: (state.scale / halfH) * (h / 2) };
    },
    setTarget(t: Keyframe) {
      Object.assign(target, t);
    },
    onFrame(fn: (s: SceneState) => void) {
      frameHook = fn;
    },
    setMoons(artists: { name: string; count: number }[]) {
      const max = Math.max(...artists.map((a) => a.count), 1);
      moons.forEach((m, i) => {
        const a = artists[i];
        m.userData.name = a?.name;
        m.userData.size = a ? 0.07 + 0.17 * Math.sqrt(a.count / max) : 0;
        moonLabels[i]!.textContent = a?.name ?? "";
      });
    },
    setMonths(months: { label: string; count: number }[]) {
      const max = Math.max(...months.map((m) => m.count), 1);
      bars.forEach((b, i) => {
        const m = months[i];
        b.userData.name = m?.label;
        b.userData.v = m ? m.count / max : 0;
        b.userData.h = m ? 0.1 + 1.25 * b.userData.v : 0.002;
        b.userData.peak = !!m && m.count === max;
        b.material.color.set(b.userData.peak ? SUN : PAPER);
        barLabels[i]!.textContent = m?.label ?? "";
        barLabels[i]!.classList.toggle("peak", b.userData.peak);
      });
    },
    setPhoto(url: string) {
      return new Promise<boolean>((resolve) => {
        loader.load(
          url,
          (tex) => {
            tex.colorSpace = THREE.SRGBColorSpace;
            const { width: iw, height: ih } = tex.image as HTMLImageElement;
            // Cover-crop into the circle, biased toward the top for faces.
            if (iw > ih) {
              tex.repeat.set(ih / iw, 1);
              tex.offset.set((1 - ih / iw) / 2, 0);
            } else {
              tex.repeat.set(1, iw / ih);
              tex.offset.set(0, (1 - iw / ih) * 0.78);
            }
            photoMat.map = tex;
            photoMat.needsUpdate = true;
            resolve(true);
          },
          undefined,
          () => resolve(false)
        );
      });
    },
    dispose() {
      cancelAnimationFrame(raf);
      removeEventListener("pointermove", onPointer);
      removeEventListener("resize", resize);
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        for (const mat of mats) {
          for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
          mat.dispose();
        }
      });
      renderer.dispose();
      labelLayer.replaceChildren();
    },
  };
}
