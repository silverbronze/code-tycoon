import * as THREE from 'three';
import type { City } from '../api';
import type { Stage } from './scene';

// ---- building material: lit windows on the facades, activity glow -------------
// Per-instance attributes: aEm (emissive rgb), aSeed (window pattern), aStyle
// (0 file, 1 warehouse, 2 module block, 3 tower). uRise scales heights for the
// zoom-level transition.
function buildingMaterial(rise: { value: number }) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.35 });
  m.onBeforeCompile = sh => {
    sh.uniforms.uRise = rise;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 aEm; attribute float aSeed; attribute float aStyle; uniform float uRise;
        varying vec3 vEm; varying vec3 vWPos; varying vec3 vObjN; varying float vSeed; varying float vStyle; varying float vH;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed.y *= uRise;
        vEm = aEm; vSeed = aSeed; vStyle = aStyle; vObjN = normal;
        vec4 wp = modelMatrix * instanceMatrix * vec4(transformed, 1.0); vWPos = wp.xyz;
        vH = transformed.y;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vEm; varying vec3 vWPos; varying vec3 vObjN; varying float vSeed; varying float vStyle; varying float vH;
        float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float side = 1.0 - step(0.5, abs(vObjN.y));
        float roof = 1.0 - side;
        vec2 g = vec2((abs(vObjN.x) > 0.5 ? vWPos.z : vWPos.x) * 4.0, vWPos.y * 3.2);
        vec2 f = fract(g); vec2 id = floor(g);
        float win = step(0.22, f.x) * step(f.x, 0.78) * step(0.28, f.y) * step(f.y, 0.78);
        float lit = step(0.66, h21(id + vSeed * 17.3));
        float stripes = step(0.55, fract(vWPos.y * 2.2));
        vec3 warm = vec3(1.0, 0.78, 0.48);
        // district colour on the roofs, so neighbourhoods read at a glance
        #ifdef USE_INSTANCING_COLOR
          vec3 tint = vColor / max(max(vColor.r, vColor.g), max(vColor.b, 0.001)) * 0.32; // pure hue, fixed brightness
        #else
          vec3 tint = vec3(0.1);
        #endif
        if (vStyle < 0.5) {
          totalEmissiveRadiance += side * win * lit * warm * 0.22;
          totalEmissiveRadiance += roof * tint * 0.55;
          totalEmissiveRadiance += vEm * (side * win * 2.2 + roof * 1.3 + 0.18);
        } else if (vStyle < 1.5) {
          totalEmissiveRadiance += side * stripes * vec3(0.95, 0.62, 0.25) * 0.10;
          totalEmissiveRadiance += vEm * (side * stripes * 1.8 + roof * 0.9 + 0.15);
        } else if (vStyle < 2.5) {
          totalEmissiveRadiance += side * win * lit * warm * 0.16;
          totalEmissiveRadiance += roof * tint * 0.5;
          totalEmissiveRadiance += vEm * (side * win * 1.6 + roof * 1.1 + 0.15);
        } else {
          totalEmissiveRadiance += vEm * (0.6 + roof);
          totalEmissiveRadiance += side * step(0.85, fract(vWPos.y * 1.5)) * vec3(0.5, 0.7, 1.0) * 0.25;
        }`);
  };
  return m;
}

interface Inst {
  mesh: THREE.InstancedMesh; em: THREE.InstancedBufferAttribute; count: number;
  pos: Float32Array; heights: Float32Array; w: Float32Array; d: Float32Array;
  rise: Float32Array; riseTo: Float32Array; flash: Float32Array; warm: Float32Array; col: Float32Array; dirty: boolean;
}

const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3();
const tmpC = new THREE.Color();

function makeInst(n: number, rise: { value: number }, castShadow = true): Inst {
  const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const em = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
  em.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aEm', em);
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(Float32Array.from({ length: n }, () => Math.random()), 1));
  geo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(new Float32Array(n), 1));
  const mesh = new THREE.InstancedMesh(geo, buildingMaterial(rise), Math.max(n, 1));
  mesh.count = n;
  mesh.castShadow = castShadow; mesh.receiveShadow = true;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  return { mesh, em, count: n, pos: new Float32Array(n * 3), heights: new Float32Array(n), w: new Float32Array(n), d: new Float32Array(n),
    rise: new Float32Array(n).fill(1), riseTo: new Float32Array(n).fill(1), flash: new Float32Array(n), warm: new Float32Array(n),
    col: new Float32Array(n * 3).fill(1), dirty: true };
}

function setMatrix(I: Inst, i: number) {
  const r = I.rise[i];
  tmpP.set(I.pos[i * 3], 0, I.pos[i * 3 + 2]);
  tmpS.set(I.w[i] * (0.4 + 0.6 * Math.min(1, r * 1.5)), Math.max(0.0001, I.heights[i] * r), I.d[i] * (0.4 + 0.6 * Math.min(1, r * 1.5)));
  tmpM.compose(tmpP, tmpQ, tmpS);
  I.mesh.setMatrixAt(i, tmpM);
}

const KIND_TINT: Record<string, [number, number, number]> = {
  // hue offset, saturation, lightness
  code: [0, 0.42, 0.24], style: [40, 0.5, 0.26], markup: [25, 0.35, 0.22], doc: [0, 0.08, 0.34], config: [0, 0.06, 0.17],
  asset: [-60, 0.3, 0.2], data: [150, 0.4, 0.2], other: [0, 0.05, 0.15],
};

export type Target = { x: number; y: number; z: number };

export class World {
  group = new THREE.Group();
  files: Inst; modules: Inst; warehouses: Inst; towers: Inst;
  fileRise = { value: 1 }; modRise = { value: 0 }; constRise = { value: 1 };
  lod: 'files' | 'modules' = 'files';
  modOfWarehouse: number[] = [];   // warehouse instance -> module index
  whOfModule = new Map<number, number>();
  modInstOf = new Map<number, number>(); // module index -> module-building instance
  modInstToModule: number[] = [];
  born: Float64Array;
  depLines: THREE.LineSegments | null = null;
  selLines: THREE.LineSegments | null = null;
  beacons: THREE.InstancedMesh;
  beaconFlash: Float32Array;
  labels: HTMLDivElement;
  private labelEls: { el: HTMLDivElement; v: THREE.Vector3; min: number; max: number; pri: number }[] = [];

  constructor(public stage: Stage, public city: City, overlay: HTMLElement) {
    const c = city;
    stage.scene.add(this.group);
    stage.fitShadow(c.project.w + 30, c.project.h + 30);

    // ground: faint grid that fades into the fog
    const span = Math.max(c.project.w, c.project.h) + 120;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(span * 3, span * 3), new THREE.MeshStandardMaterial({ color: '#070910', roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.05; ground.receiveShadow = true;
    const grid = new THREE.GridHelper(span * 2, Math.round(span * 2 / 4), '#1a2236', '#0e1320');
    (grid.material as THREE.Material).transparent = true; (grid.material as THREE.Material).opacity = 0.55;
    grid.position.y = -0.03;
    this.group.add(ground, grid);

    // district plates with neon edges, module sidewalks
    const plateGeo = new THREE.BoxGeometry(1, 1, 1).translate(0.5, -0.5, 0.5);
    for (const d of c.districts) {
      const plate = new THREE.Mesh(plateGeo, new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(d.hue / 360, 0.35, 0.06), roughness: 0.9 }));
      plate.scale.set(d.w, 0.18, d.h); plate.position.set(d.x, 0.18, d.z); plate.receiveShadow = true;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(d.w, 0.01, d.h)),
        new THREE.LineBasicMaterial({ color: new THREE.Color().setHSL(d.hue / 360, 0.85, 0.55), transparent: true, opacity: 0.5 }));
      edges.position.set(d.x + d.w / 2, 0.19, d.z + d.h / 2);
      this.group.add(plate, edges);
    }
    for (const m of c.modules) {
      if (m.warehouse) continue;
      const d = c.districts[m.district];
      const walk = new THREE.Mesh(plateGeo, new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(d.hue / 360, 0.22, 0.1), roughness: 0.8 }));
      walk.scale.set(m.w - 0.2, 0.1, m.h - 0.2); walk.position.set(m.x + 0.1, 0.28, m.z + 0.1); walk.receiveShadow = true;
      this.group.add(walk);
    }

    // file buildings
    const nF = c.files.length;
    this.files = makeInst(nF, this.fileRise);
    this.born = new Float64Array(nF);
    c.files.forEach((f, i) => {
      const d = c.districts[c.modules[f.m].district];
      const h = 0.35 + Math.log2(1 + f.size / 1500) * 0.5 + Math.min(f.churn, 40) * 0.05 + Math.min(f.w, 60) * 0.03;
      this.files.pos[i * 3] = f.x; this.files.pos[i * 3 + 2] = f.z; this.files.pos[i * 3 + 1] = 0.38;
      this.files.heights[i] = Math.min(h, 9); this.files.w[i] = 0.72; this.files.d[i] = 0.72;
      const [ho, s, l] = KIND_TINT[f.kind] || KIND_TINT.other;
      tmpC.setHSL(((d.hue + ho) % 360 + 360) % 360 / 360, s, l);
      this.files.mesh.setColorAt(i, tmpC);
      this.born[i] = f.born ?? -Infinity;
    });
    this.files.mesh.position.y = 0.38;

    // module blocks (zoomed-out level) and warehouses (always)
    const codeMods = c.modules.map((m, i) => ({ m, i })).filter(x => !x.m.warehouse);
    const whMods = c.modules.map((m, i) => ({ m, i })).filter(x => x.m.warehouse);
    this.modules = makeInst(codeMods.length, this.modRise);
    const modSize = new Map<number, number>();
    for (const f of c.files) modSize.set(f.m, (modSize.get(f.m) || 0) + f.size);
    codeMods.forEach(({ m, i }, k) => {
      const d = c.districts[m.district];
      this.modInstOf.set(i, k); this.modInstToModule[k] = i;
      this.modules.pos[k * 3] = m.x + m.w / 2; this.modules.pos[k * 3 + 2] = m.z + m.h / 2;
      this.modules.w[k] = m.w - 1.0; this.modules.d[k] = m.h - 1.0;
      this.modules.heights[k] = 1 + Math.log2(1 + (modSize.get(i) || 0) / 20000) * 0.9;
      tmpC.setHSL(d.hue / 360, 0.38, 0.2);
      this.modules.mesh.setColorAt(k, tmpC);
      (this.modules.mesh.geometry.getAttribute('aStyle') as THREE.BufferAttribute).setX(k, 2);
    });
    this.modules.mesh.position.y = 0.38;
    this.warehouses = makeInst(whMods.length, this.constRise);
    whMods.forEach(({ m, i }, k) => {
      this.modOfWarehouse[k] = i; this.whOfModule.set(i, k);
      this.warehouses.pos[k * 3] = m.x + m.w / 2; this.warehouses.pos[k * 3 + 2] = m.z + m.h / 2;
      this.warehouses.w[k] = m.w - 0.6; this.warehouses.d[k] = m.h - 0.6;
      this.warehouses.heights[k] = 0.9 + Math.log10(Math.max(10, m.files)) * 0.55;
      tmpC.setHSL(0.09, 0.35, 0.17);
      this.warehouses.mesh.setColorAt(k, tmpC);
      (this.warehouses.mesh.geometry.getAttribute('aStyle') as THREE.BufferAttribute).setX(k, 1);
    });
    this.warehouses.mesh.position.y = 0.19;

    // harbor: radio towers for remote systems, depots for local areas
    const ex = c.externals;
    this.towers = makeInst(ex.length, this.constRise);
    this.beacons = new THREE.InstancedMesh(new THREE.SphereGeometry(0.42, 12, 8), new THREE.MeshBasicMaterial({ color: '#ffffff' }), Math.max(1, ex.length));
    this.beacons.count = ex.length;
    this.beaconFlash = new Float32Array(ex.length);
    ex.forEach((e, k) => {
      const local = e.type === 'local';
      const h = local ? 1.2 + Math.log10(e.n + 1) * 0.7 : 2 + Math.log10(e.n + 1) * 2.6;
      this.towers.pos[k * 3] = e.x; this.towers.pos[k * 3 + 2] = e.z;
      this.towers.w[k] = local ? 2.6 : 1.1; this.towers.d[k] = local ? 2.6 : 1.1; this.towers.heights[k] = h;
      tmpC.set(local ? '#20242e' : e.type === 'host' ? '#1d2a3a' : '#271f3a');
      this.towers.mesh.setColorAt(k, tmpC);
      (this.towers.mesh.geometry.getAttribute('aStyle') as THREE.BufferAttribute).setX(k, 3);
      tmpM.compose(tmpP.set(e.x, h + 0.6, e.z), tmpQ, tmpS.set(1, 1, 1));
      this.beacons.setMatrixAt(k, tmpM);
      this.beacons.setColorAt(k, tmpC.set(local ? '#4a5368' : e.type === 'host' ? '#3a6d9a' : '#7a55c8'));
    });
    // piers under the harbor
    for (const e of ex) {
      const pier = new THREE.Mesh(plateGeo, new THREE.MeshStandardMaterial({ color: '#0d111b', roughness: 0.9 }));
      pier.scale.set(3.4, 0.12, 3.4); pier.position.set(e.x - 1.7, 0.12, e.z - 1.7); pier.receiveShadow = true;
      this.group.add(pier);
    }

    for (const I of [this.files, this.modules, this.warehouses, this.towers]) {
      for (let i = 0; i < I.count; i++) setMatrix(I, i);
      I.mesh.instanceMatrix.needsUpdate = true;
      if (I.mesh.instanceColor) I.mesh.instanceColor.needsUpdate = true;
      this.group.add(I.mesh);
    }
    this.group.add(this.beacons);
    this.modules.mesh.visible = false;

    // labels
    this.labels = document.createElement('div');
    this.labels.className = 'labels';
    overlay.appendChild(this.labels);
    for (const d of c.districts) this.addLabel(d.name, new THREE.Vector3(d.x + 0.6, 0.3, d.z + d.h - 0.4), 'lb-district', 0, 1e9, 3, `hsl(${d.hue} 85% 68%)`);
    c.modules.forEach(m => {
      if (m.warehouse) this.addLabel(m.label.split('/').slice(-2).join('/'), new THREE.Vector3(m.x + m.w / 2, 1.8, m.z + m.h / 2), 'lb-warehouse', 0, 140, 1);
      else if (m.id && m.id.includes('/')) this.addLabel(m.title || m.id.split('/').slice(1).join('/'), new THREE.Vector3(m.x + m.w / 2, 0.4, m.z + m.h), 'lb-module', 0, 75, 1);
    });
    ex.forEach((e, k) => this.addLabel(e.label, new THREE.Vector3(e.x, this.towers.heights[k] + 1.6, e.z), e.type === 'local' ? 'lb-local' : 'lb-ext', 0, 200, 2));

    this.buildDeps();
    stage.onFrame(this.frame);
  }

  addLabel(text: string, v: THREE.Vector3, cls: string, min: number, max: number, pri: number, color?: string) {
    const el = document.createElement('div');
    el.className = 'lb ' + cls;
    el.textContent = text;
    if (color) el.style.color = color;
    this.labels.appendChild(el);
    this.labelEls.push({ el, v, min, max, pri });
  }

  private buildDeps() {
    const c = this.city;
    const pts: number[] = [];
    const center = (i: number) => { const m = c.modules[i]; return new THREE.Vector3(m.x + m.w / 2, 0.6, m.z + m.h / 2); };
    for (const [a, b, w] of c.modEdges) {
      const p0 = center(a), p1 = center(b);
      const mid = p0.clone().add(p1).multiplyScalar(0.5); mid.y = 3 + p0.distanceTo(p1) * 0.25 + Math.min(w, 20) * 0.1;
      const curve = new THREE.QuadraticBezierCurve3(p0, mid, p1);
      const ps = curve.getPoints(24);
      for (let i = 0; i < ps.length - 1; i++) pts.push(ps[i].x, ps[i].y, ps[i].z, ps[i + 1].x, ps[i + 1].y, ps[i + 1].z);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.depLines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#58c8ff', transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.depLines.visible = false;
    this.group.add(this.depLines);
  }

  showDeps(on: boolean) {
    if (!this.depLines) return;
    this.depLines.visible = true;
    const m = this.depLines.material as THREE.LineBasicMaterial;
    const to = on ? 0.32 : 0;
    const step = () => { m.opacity += (to - m.opacity) * 0.15; if (Math.abs(to - m.opacity) > 0.01) requestAnimationFrame(step); else { m.opacity = to; this.depLines!.visible = on; } };
    step();
  }

  // dependency arcs of one file, in/out
  showFileDeps(fi: number | null) {
    if (this.selLines) { this.group.remove(this.selLines); this.selLines.geometry.dispose(); this.selLines = null; }
    if (fi == null) return;
    const c = this.city;
    const pts: number[] = [], cols: number[] = [];
    const top = (i: number) => new THREE.Vector3(c.files[i].x, this.files.heights[i] * this.files.rise[i] + 0.4, c.files[i].z);
    for (const [a, b] of c.fileEdges) {
      if (a !== fi && b !== fi) continue;
      const p0 = top(a), p1 = top(b);
      const mid = p0.clone().add(p1).multiplyScalar(0.5); mid.y = Math.max(p0.y, p1.y) + 1.5 + p0.distanceTo(p1) * 0.3;
      const ps = new THREE.QuadraticBezierCurve3(p0, mid, p1).getPoints(20);
      const col = a === fi ? new THREE.Color('#ffb547') : new THREE.Color('#5ee6ff'); // amber: imports, cyan: imported by
      for (let i = 0; i < ps.length - 1; i++) { pts.push(ps[i].x, ps[i].y, ps[i].z, ps[i + 1].x, ps[i + 1].y, ps[i + 1].z); cols.push(col.r, col.g, col.b, col.r, col.g, col.b); }
    }
    if (!pts.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    this.selLines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.group.add(this.selLines);
  }

  setLod(z: number) {
    const want = this.lod === 'files' ? (z > 120 ? 'modules' : 'files') : (z < 100 ? 'files' : 'modules');
    if (want !== this.lod) { this.lod = want; this.files.mesh.visible = true; this.modules.mesh.visible = true; }
  }

  // Where an actor should go for a target. y is the roof height.
  position(tt: number, ti: number): Target | null {
    const c = this.city;
    if (tt === 0) {
      const f = c.files[ti]; if (!f) return null;
      const fileY = this.files.heights[ti] * Math.max(this.files.rise[ti], 0.05) * this.fileRise.value + 0.38;
      const mk = this.modInstOf.get(f.m);
      const modY = mk != null ? this.modules.heights[mk] * this.modRise.value + 0.38 : 0;
      return { x: f.x, y: Math.max(fileY, modY), z: f.z };
    }
    if (tt === 1) {
      const m = c.modules[ti]; if (!m) return null;
      const wk = this.whOfModule.get(ti);
      if (wk != null) return { x: m.x + m.w / 2, y: this.warehouses.heights[wk] + 0.2, z: m.z + m.h / 2 };
      const mk = this.modInstOf.get(ti);
      return { x: m.x + m.w / 2, y: mk != null ? Math.max(this.modules.heights[mk] * this.modRise.value, 1.5) + 0.4 : 1, z: m.z + m.h / 2 };
    }
    if (tt === 2) { const d = c.districts[ti]; return d ? { x: d.x + d.w / 2, y: 1, z: d.z + d.h / 2 } : null; }
    if (tt === 3) { const e = c.externals[ti]; return e ? { x: e.x, y: this.towers.heights[ti] + 0.6, z: e.z } : null; }
    return null;
  }

  // Light a place up. kind: 'write' | 'read' | 'remote' ...
  pulse(tt: number, ti: number, color: THREE.Color, strength: number) {
    let I: Inst | null = null, i = -1;
    if (tt === 0) {
      if (this.lod === 'modules') { const mk = this.modInstOf.get(this.city.files[ti]?.m); if (mk != null) this.hit(this.modules, mk, color, strength * 0.7); }
      I = this.files; i = ti;
    } else if (tt === 1) {
      const wk = this.whOfModule.get(ti);
      if (wk != null) { I = this.warehouses; i = wk; }
      else { const mk = this.modInstOf.get(ti); if (mk != null) { I = this.modules; i = mk; } }
    } else if (tt === 3) { I = this.towers; i = ti; this.beaconFlash[ti] = 1; }
    if (I && i >= 0) this.hit(I, i, color, strength);
  }

  private hit(I: Inst, i: number, color: THREE.Color, s: number) {
    I.flash[i] = Math.min(1, I.flash[i] + s);
    I.warm[i] = Math.min(1, I.warm[i] + s * 0.25);
    const k = 0.6;
    I.col[i * 3] = I.col[i * 3] * (1 - k) + color.r * k; I.col[i * 3 + 1] = I.col[i * 3 + 1] * (1 - k) + color.g * k; I.col[i * 3 + 2] = I.col[i * 3 + 2] * (1 - k) + color.b * k;
    I.dirty = true;
  }

  // Seed slow "warmth" from history (replay seek).
  setWarmth(tt: number, ti: number, warm: number, color: THREE.Color) {
    let I: Inst | null = null, i = ti;
    if (tt === 0) I = this.files;
    else if (tt === 1) { const wk = this.whOfModule.get(ti); if (wk != null) { I = this.warehouses; i = wk; } else { const mk = this.modInstOf.get(ti); if (mk == null) return; I = this.modules; i = mk; } }
    else if (tt === 3) I = this.towers;
    if (!I) return;
    I.warm[i] = Math.min(1, warm);
    I.col[i * 3] = color.r; I.col[i * 3 + 1] = color.g; I.col[i * 3 + 2] = color.b;
    I.dirty = true;
  }
  decayWarm(k: number) {
    for (const I of [this.files, this.modules, this.warehouses, this.towers]) {
      for (let i = 0; i < I.count; i++) if (I.warm[i] > 0.001) I.warm[i] *= k; else I.warm[i] = 0;
    }
  }
  clearHeat() {
    for (const I of [this.files, this.modules, this.warehouses, this.towers]) { I.flash.fill(0); I.warm.fill(0); I.dirty = true; }
  }

  // Buildings that do not exist yet at time t sink into the ground.
  setTime(t: number, animate: boolean) {
    const I = this.files;
    for (let i = 0; i < I.count; i++) {
      const to = this.born[i] <= t ? 1 : 0;
      if (I.riseTo[i] !== to) { I.riseTo[i] = to; if (!animate) { I.rise[i] = to; setMatrix(I, i); } I.dirty = true; }
    }
    I.mesh.instanceMatrix.needsUpdate = true;
  }
  growOnWrite(fi: number) { // a new or edited file bumps up a little
    const I = this.files;
    if (I.riseTo[fi] === 0) { I.riseTo[fi] = 1; }
    I.rise[fi] = Math.max(0.0, I.rise[fi]) * 0.92;
  }

  pick(clientX: number, clientY: number): { tt: number; ti: number } | null {
    const r = this.stage.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, this.stage.camera);
    const meshes = [this.towers.mesh, this.warehouses.mesh, this.lod === 'files' ? this.files.mesh : this.modules.mesh];
    const hits = ray.intersectObjects(meshes, false);
    for (const h of hits) {
      if (h.instanceId == null) continue;
      if (h.object === this.files.mesh) return { tt: 0, ti: h.instanceId };
      if (h.object === this.modules.mesh) return { tt: 1, ti: this.modInstToModule[h.instanceId] };
      if (h.object === this.warehouses.mesh) return { tt: 1, ti: this.modOfWarehouse[h.instanceId] };
      if (h.object === this.towers.mesh) return { tt: 3, ti: h.instanceId };
    }
    return null;
  }

  private labelTick = 0;
  private frame = (dt: number, t: number) => {
    // LOD crossfade: heights of the two building sets swap
    const fTo = this.lod === 'files' ? 1 : 0, mTo = 1 - fTo;
    this.fileRise.value += (fTo - this.fileRise.value) * Math.min(1, dt * 6);
    this.modRise.value += (mTo - this.modRise.value) * Math.min(1, dt * 6);
    this.files.mesh.visible = this.fileRise.value > 0.01;
    this.modules.mesh.visible = this.modRise.value > 0.01;

    for (const I of [this.files, this.modules, this.warehouses, this.towers]) {
      let matrices = false;
      if (I === this.files) {
        for (let i = 0; i < I.count; i++) {
          if (I.rise[i] !== I.riseTo[i]) {
            const d = I.riseTo[i] - I.rise[i];
            I.rise[i] = Math.abs(d) < 0.01 ? I.riseTo[i] : I.rise[i] + d * Math.min(1, dt * 5);
            setMatrix(I, i); matrices = true;
          }
        }
      }
      if (matrices) I.mesh.instanceMatrix.needsUpdate = true;
      const em = I.em.array as Float32Array;
      let any = false;
      for (let i = 0; i < I.count; i++) {
        const f = I.flash[i], w = I.warm[i];
        if (f > 0.001) I.flash[i] = f * Math.exp(-dt * 2.2);
        const e = Math.min(1.3, f * 1.3 + w * 0.4); // capped: a busy building glows, it does not blow out the frame
        if (e > 0.002 || em[i * 3] + em[i * 3 + 1] + em[i * 3 + 2] > 0) {
          em[i * 3] = I.col[i * 3] * e; em[i * 3 + 1] = I.col[i * 3 + 1] * e; em[i * 3 + 2] = I.col[i * 3 + 2] * e;
          if (e <= 0.002) em[i * 3] = em[i * 3 + 1] = em[i * 3 + 2] = 0;
          any = true;
        }
      }
      if (any || I.dirty) { I.em.needsUpdate = true; I.dirty = false; }
    }
    // beacons blink: slow idle pulse + flash on traffic
    const bc = this.beacons.instanceColor;
    if (bc) {
      const ex = this.city.externals;
      for (let k = 0; k < ex.length; k++) {
        this.beaconFlash[k] *= Math.exp(-dt * 2.5);
        const base = ex[k].type === 'local' ? tmpC.set('#3a4458') : ex[k].type === 'host' ? tmpC.set('#3d8fd6') : tmpC.set('#9a6cff');
        const blink = 0.35 + 0.25 * Math.max(0, Math.sin(t * 2 + k * 1.7)) + this.beaconFlash[k] * 3;
        this.beacons.setColorAt(k, base.multiplyScalar(blink));
      }
      bc.needsUpdate = true;
    }
    if ((this.labelTick++ & 1) === 0) this.placeLabels();
  };

  private placeLabels() {
    const z = this.stage.viewSize;
    const o = { x: 0, y: 0, visible: false };
    const taken: { x: number; y: number; w: number }[] = [];
    const sorted = this.labelEls;
    for (const L of sorted) {
      const show = z >= L.min && z <= L.max;
      if (!show) { if (L.el.style.display !== 'none') L.el.style.display = 'none'; continue; }
      this.stage.project(L.v, o);
      if (!o.visible) { if (L.el.style.display !== 'none') L.el.style.display = 'none'; continue; }
      const w = L.el.textContent!.length * (L.pri === 3 ? 7.5 : 6.2) + 8;
      const clash = L.pri < 3 && taken.some(t => Math.abs(t.x - o.x) < (t.w + w) / 2 && Math.abs(t.y - o.y) < 15);
      if (clash) { if (L.el.style.display !== 'none') L.el.style.display = 'none'; continue; }
      taken.push({ x: o.x, y: o.y, w });
      if (L.el.style.display === 'none') L.el.style.display = '';
      L.el.style.transform = `translate(${o.x.toFixed(1)}px, ${o.y.toFixed(1)}px) translate(-50%, -50%)`;
    }
  }

  dispose() {
    this.labels.remove();
    this.stage.scene.remove(this.group);
    this.group.traverse(o => { const m = o as THREE.Mesh; m.geometry?.dispose?.(); const mat = m.material as THREE.Material | THREE.Material[]; if (Array.isArray(mat)) mat.forEach(x => x.dispose()); else mat?.dispose?.(); });
  }
}
