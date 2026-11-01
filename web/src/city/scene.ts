import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import gsap from 'gsap';

export type FrameFn = (dt: number, t: number) => void;

// Isometric stage: orthographic camera orbiting a ground target in 90° steps.
export class Stage {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.OrthographicCamera;
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  target = new THREE.Vector3();
  azimuth = Math.PI / 4;
  elevation = Math.atan(1 / Math.SQRT2) * 1.08;
  viewSize = 60;
  private frames: FrameFn[] = [];
  private last = performance.now();
  private raf = 0;
  private ro: ResizeObserver;
  readonly el: HTMLElement;
  fps = 60;
  onZoom: ((z: number) => void) | null = null;

  constructor(el: HTMLElement) {
    this.el = el;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    el.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color('#05070d');
    this.scene.fog = new THREE.Fog('#05070d', 260, 520);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1000, 2000);

    const hemi = new THREE.HemisphereLight('#6d7fb8', '#0b0d14', 0.55);
    const moon = new THREE.DirectionalLight('#9fb6ee', 0.75);
    moon.position.set(-60, 120, 40);
    moon.castShadow = true;
    moon.shadow.mapSize.set(2048, 2048);
    moon.shadow.bias = -0.0006;
    this.scene.add(hemi, moon, moon.target);
    (this as any).moon = moon;

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.95, 0.55, 0.62);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(el);
    this.resize();
    this.bindControls();
    this.loop();
  }

  fitShadow(w: number, h: number) {
    const moon = (this as any).moon as THREE.DirectionalLight;
    const s = Math.max(w, h) * 0.75 + 20;
    Object.assign(moon.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: 600 });
    moon.shadow.camera.updateProjectionMatrix();
  }

  onFrame(fn: FrameFn) { this.frames.push(fn); return () => { this.frames = this.frames.filter(f => f !== fn); }; }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w / 2, h / 2);
    this.updateCamera();
  }

  updateCamera() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    const a = w / h, v = this.viewSize;
    Object.assign(this.camera, { left: -v * a / 2, right: v * a / 2, top: v / 2, bottom: -v / 2 });
    const d = 300;
    this.camera.position.set(
      this.target.x + d * Math.cos(this.elevation) * Math.cos(this.azimuth),
      this.target.y + d * Math.sin(this.elevation),
      this.target.z + d * Math.cos(this.elevation) * Math.sin(this.azimuth));
    this.camera.lookAt(this.target);
    this.camera.updateProjectionMatrix();
    this.onZoom?.(this.viewSize);
  }

  rotate(steps: number) {
    const to = this.azimuth + steps * Math.PI / 2;
    gsap.to(this, { azimuth: to, duration: 0.7, ease: 'power3.inOut', onUpdate: () => this.updateCamera() });
  }

  flyTo(x: number, z: number, viewSize?: number, duration = 1.1) {
    gsap.to(this.target, { x, z, duration, ease: 'power3.inOut', onUpdate: () => this.updateCamera() });
    if (viewSize) gsap.to(this, { viewSize, duration, ease: 'power3.inOut', onUpdate: () => this.updateCamera() });
  }

  // Ground point under a screen position.
  groundAt(clientX: number, clientY: number, y = 0): THREE.Vector3 | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const p = new THREE.Vector3();
    return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), p) ? p : null;
  }

  project(v: THREE.Vector3, out = { x: 0, y: 0, visible: false }) {
    const p = v.clone().project(this.camera);
    out.x = (p.x + 1) / 2 * this.el.clientWidth;
    out.y = (1 - p.y) / 2 * this.el.clientHeight;
    out.visible = p.z > -1 && p.z < 1 && out.x > -50 && out.y > -30 && out.x < this.el.clientWidth + 50 && out.y < this.el.clientHeight + 30;
    return out;
  }

  private bindControls() {
    const c = this.renderer.domElement;
    let drag: { x: number; y: number; t: THREE.Vector3; moved: boolean } | null = null;
    c.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.button !== 1) return;
      drag = { x: e.clientX, y: e.clientY, t: this.target.clone(), moved: false };
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (!drag.moved) return;
      gsap.killTweensOf(this.target);
      const unit = this.viewSize / c.clientHeight;
      const right = new THREE.Vector3(Math.sin(this.azimuth), 0, -Math.cos(this.azimuth));
      const fwd = new THREE.Vector3(-Math.cos(this.azimuth), 0, -Math.sin(this.azimuth));
      this.target.copy(drag.t).addScaledVector(right, -dx * unit).addScaledVector(fwd, dy * unit / Math.sin(this.elevation));
      this.updateCamera();
    });
    c.addEventListener('pointerup', e => {
      const wasDrag = drag?.moved;
      drag = null;
      if (!wasDrag) c.dispatchEvent(new CustomEvent('stage-click', { detail: { x: e.clientX, y: e.clientY } }));
    });
    c.addEventListener('wheel', e => {
      e.preventDefault();
      gsap.killTweensOf(this);
      const before = this.groundAt(e.clientX, e.clientY);
      const f = Math.exp(e.deltaY * 0.0012);
      this.viewSize = THREE.MathUtils.clamp(this.viewSize * f, 8, 420);
      this.updateCamera();
      const after = this.groundAt(e.clientX, e.clientY);
      if (before && after) { this.target.add(before.sub(after)); this.updateCamera(); }
    }, { passive: false });
    window.addEventListener('keydown', this.onKey);
  }

  private onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.closest('input,textarea')) return;
    if (e.key === 'q' || e.key === 'Q') this.rotate(-1);
    if (e.key === 'e' || e.key === 'E') this.rotate(1);
  };

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    this.fps = this.fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
    for (const f of this.frames) f(dt, now / 1000);
    this.composer.render(dt);
  };

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    window.removeEventListener('keydown', this.onKey);
    this.renderer.dispose();
    this.el.innerHTML = '';
  }
}
