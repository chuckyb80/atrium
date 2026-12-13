import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { buildModel } from '../three/build';
import { useStore } from './store';

export let currentModelGroup: THREE.Group | null = null;

export function Model3D() {
  const project = useStore((s) => s.project);
  const mount = useRef<HTMLDivElement>(null);
  const ctx = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; model?: THREE.Group } | null>(null);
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
    scene.background = new THREE.Color(0xf3f1ec);
    scene.fog = new THREE.Fog(0xf3f1ec, 80, 220);
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000);
    camera.position.set(25, 18, 25);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI * 0.495;
    scene.add(new THREE.HemisphereLight(0xffffff, 0xc8c2b4, 1.4));
    const sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
    sun.position.set(-20, 35, 25);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 1, far: 120 });
    sun.shadow.bias = -0.0005;
    scene.add(sun);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(200, 64), new THREE.MeshStandardMaterial({ color: 0xe4e1d8, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.27;
    ground.receiveShadow = true;
    scene.add(ground);
    ctx.current = { renderer, scene, camera, controls };
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    let raf = 0;
    const loop = () => { controls.update(); renderer.render(scene, camera); raf = requestAnimationFrame(loop); };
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
    </div>
  );
}
