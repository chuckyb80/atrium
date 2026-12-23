import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Project, Vec2 } from '../model/types';
import { buildModel } from '../three/build';
import { WATER } from '../drawing/site';
import { azVec } from '../site/bearings';
import { sunVector } from '../site/sun';
import { studySun, SunPanel } from './SunPanel';
import { useStore } from './store';

export let currentModelGroup: THREE.Group | null = null;

const SKY = { day: new THREE.Color(0xf3f1ec), low: new THREE.Color(0xf4dcc2), night: new THREE.Color(0x39424f) };
const DAYLIGHT = new THREE.Color(0xfff4e0), LOW = new THREE.Color(0xffb273);
const FADED = new THREE.LineBasicMaterial({ color: 0xb3261e }), WET = new THREE.LineBasicMaterial({ color: 0x3f7fbf }), DRY = new THREE.LineBasicMaterial({ color: 0x8b877e });
const GROUND = -0.27;

/** Lot line, brooks and a north arrow, drawn flat on the ground. */
function siteLines(project: Project): THREE.Group {
  const g = new THREE.Group(), { site } = project;
  const loop = (pts: Vec2[], closed: boolean, m: THREE.LineBasicMaterial) => {
    const geo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p[0], GROUND + 0.02, -p[1])));
    g.add(closed ? new THREE.LineLoop(geo, m) : new THREE.Line(geo, m));
  };
  if (site.surveyed) loop(site.boundary, true, FADED);
  for (const f of site.features ?? []) if (f.kind !== 'point') loop(f.points, f.kind === 'area', WATER.test(f.name) ? WET : DRY);
  return g;
}

export function Model3D() {
  const project = useStore((s) => s.project);
  const mount = useRef<HTMLDivElement>(null);
  const ctx = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; sun: THREE.DirectionalLight; sky: THREE.HemisphereLight; model?: THREE.Group; site?: THREE.Group } | null>(null);
  const dirty = useRef(true);
  const north = useRef<Vec2>([0, 1]);
  const compass = useRef<SVGGElement>(null);
  const sunState = useStore((s) => s.sun);
  const levels = useMemo(() => [...project.levels].sort((a, b) => a.elevation - b.elevation), [project.levels]);
  const [upTo, setUpTo] = useState<string | undefined>(undefined);
  const framed = useRef('');

  useEffect(() => {
    const el = mount.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = SKY.day.clone();
    scene.fog = new THREE.Fog(0xf3f1ec, 80, 220);
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000);
    camera.position.set(25, 18, 25);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI * 0.495;
    const sky = new THREE.HemisphereLight(0xffffff, 0xc8c2b4, 1.4);
    scene.add(sky);
    const sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.bias = -0.0005;
    scene.add(sun, sun.target);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(900, 64), new THREE.MeshStandardMaterial({ color: 0xe4e1d8, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = GROUND;
    ground.receiveShadow = true;
    scene.add(ground);
    ctx.current = { renderer, scene, camera, controls, sun, sky };
    // Draw only when something changed: an idle 3D view costs no graphics power.
    controls.addEventListener('change', () => { dirty.current = true; });
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      dirty.current = true;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    let raf = 0;
    const loop = () => { controls.update(); if (dirty.current) {
        dirty.current = false;
        renderer.render(scene, camera);
        // Where true north points on screen: its direction across and into the picture.
        const e = camera.matrixWorld.elements, [nx, ny] = north.current;
        const right = nx * e[0] - ny * e[2], ahead = -(nx * e[8] - ny * e[10]);
        compass.current?.setAttribute('transform', `rotate(${((Math.atan2(right, ahead) * 180) / Math.PI).toFixed(1)})`);
      } raf = requestAnimationFrame(loop); };
    loop();
    return () => { cancelAnimationFrame(raf); ro.disconnect(); renderer.dispose(); el.removeChild(renderer.domElement); ctx.current = null; };
  }, []);

  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    if (c.model) {
      c.scene.remove(c.model);
      c.model.traverse((o) => { if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose(); });
    }
    const model = buildModel(project, { upToLevel: upTo });
    c.scene.add(model);
    c.model = model;
    currentModelGroup = buildModel(project);
    if (c.site) { c.scene.remove(c.site); c.site.traverse((o) => { if ((o as THREE.Line).geometry) (o as THREE.Line).geometry.dispose(); }); }
    c.site = siteLines(project);
    c.scene.add(c.site);
    dirty.current = true;
    if (framed.current !== project.id) {
      framed.current = project.id;
      const box = new THREE.Box3().setFromObject(model);
      if (!box.isEmpty()) {
        const center = box.getCenter(new THREE.Vector3());
        const r = box.getSize(new THREE.Vector3()).length();
        c.controls.target.copy(center);
        c.camera.position.copy(center.clone().add(new THREE.Vector3(0.9, 0.7, 1.1).multiplyScalar(r)));
      }
    }
  }, [project, upTo]);

  useEffect(() => {
    const c = ctx.current;
    if (!c?.model) return;
    const box = new THREE.Box3().setFromObject(c.model);
    const center = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    const r = box.isEmpty() ? 10 : Math.max(3, box.getSize(new THREE.Vector3()).length() / 2);
    const s = studySun(project, sunState);
    // Without a study, a fixed light that shows the form well.
    const dir = s ? new THREE.Vector3(...sunVector(s, project.site.north)) : new THREE.Vector3(-20, 35, 25).normalize();
    const up = s ? s.elevation : 45;
    c.sun.visible = up > 0;
    c.sun.target.position.copy(center);
    c.sun.position.copy(center).addScaledVector(dir, r + 5);
    // The shadow lies straight behind the building as the sun sees it, so the view only needs to be as wide
    // as the building, but long enough to reach the end of a low-sun shadow.
    const reach = Math.min(1500, (box.max.y - GROUND) / Math.sin(Math.max(up, 0.8) * (Math.PI / 180)));
    Object.assign(c.sun.shadow.camera, { left: -r - 1, right: r + 1, top: r + 1, bottom: -r - 1, near: 0.5, far: 2 * r + 10 + (Number.isFinite(reach) ? reach : 100) });
    c.sun.shadow.camera.updateProjectionMatrix();
    const warm = Math.min(1, Math.max(0, up / 18));
    c.sun.color.copy(LOW).lerp(DAYLIGHT, warm);
    c.sun.intensity = s ? 0.7 + 2.1 * warm : 2.2;
    const light = Math.min(1, Math.max(0, (up + 6) / 14));
    c.sky.intensity = s ? 0.35 + 0.95 * light : 1.4;
    const bg = up > 0 ? SKY.low.clone().lerp(SKY.day, warm) : SKY.night.clone().lerp(SKY.low, light);
    (c.scene.background as THREE.Color).copy(bg);
    (c.scene.fog as THREE.Fog).color.copy(bg);
    north.current = azVec(project.site.north);
    dirty.current = true;
  }, [project, upTo, sunState]);

  return (
    <div className="model3d">
      <div ref={mount} className="model3d-canvas" />
      <div className="model3d-controls">
        <span>Show</span>
        <select value={upTo ?? ''} onChange={(e) => setUpTo(e.target.value || undefined)}>
          <option value="">Whole building</option>
          {levels.map((l) => <option key={l.id} value={l.id}>Up to {l.name} (cut away above)</option>)}
        </select>
      </div>
      <svg className="compass low" viewBox="-14 -14 28 28" width="52" height="52" role="img" aria-label="Compass"><circle r="13" fill="#fff" fillOpacity="0.85" stroke="#d9d5cb" /><g ref={compass}><path d="M0-8L3.4 5L0 2.6L-3.4 5Z" fill="#232323" /><text y="-8.6" textAnchor="middle" fontSize="4.6" fontWeight="700" fill="#d1492e">N</text></g></svg>
      <SunPanel />
    </div>
  );
}
