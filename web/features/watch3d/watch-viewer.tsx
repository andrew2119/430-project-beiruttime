'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Watch } from 'lucide-react';
import { Button, ImageFrame } from '@beirut-time/ui/foundation';
import './styles.css';

/** The named parts of the watch model; each has its own material. */
export const WATCH_PARTS = ['case', 'bezel', 'crystal', 'dial', 'indices', 'hands', 'crown', 'strap'] as const;
export type WatchPart = typeof WATCH_PARTS[number];
export type PartFinish = { color?: string; metalness?: number; roughness?: number; visible?: boolean };
export type WatchAngle = 'front' | 'three-quarter';

const ANGLES: Record<WatchAngle, { x: number; y: number }> = { front: { x: 0, y: 0 }, 'three-quarter': { x: 0.33, y: -0.55 } };
/** Arrow keys turn the watch a fixed step: [tilt, turn] in radians. */
const STEPS: Record<string, [number, number]> = { ArrowLeft: [0, -0.2], ArrowRight: [0, 0.2], ArrowUp: [-0.2, 0], ArrowDown: [0.2, 0] };

/** A slow connection or a data-saving browser keeps the still picture. */
function lightweight() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType ?? '');
}

const subscribe = () => () => {};
/** Phones and reduced motion keep the still until the person asks for the live model. */
function startMode(interactive: boolean): 'still' | 'ask' | 'live' {
  if (lightweight()) return 'still';
  const ask = interactive && (matchMedia('(pointer: coarse) and (max-width: 640px)').matches || matchMedia('(prefers-reduced-motion: reduce)').matches);
  return ask ? 'ask' : 'live';
}

/**
 * The 3D watch. It starts as a still picture and turns into the live model where it can:
 * a drag (or the arrow keys) turns it, and a slow idle turn stops at the first touch.
 * Phones and reduced motion load the model only when asked (and never idle-turn).
 * Without WebGL, on a slow connection, or if the model fails, the still stays.
 */
export function WatchViewer({ label, turnLabel, parts, src = '/watch3d/watch.glb', still = '/watch3d/watch-three-quarter.png', angle = 'three-quarter', interactive = true, className }: {
  /** What the picture shows, for screen readers and the still's alt text. */
  label: string;
  /** The phone button that loads the live model, for example "Turn the watch". */
  turnLabel?: string;
  /** Per-part colour and finish; a part with visible false is hidden. */
  parts?: Partial<Record<WatchPart, PartFinish>>;
  src?: string;
  still?: string;
  /** The starting view; fixed when interactive is false (used for the rendered stills). */
  angle?: WatchAngle;
  interactive?: boolean;
  className?: string;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const start = useSyncExternalStore(subscribe, () => startMode(interactive), () => 'still' as const);
  const [asked, setAsked] = useState(false), [failed, setFailed] = useState(false);
  const mode = failed ? 'still' : asked ? 'live' : start;
  const setMode = (next: 'still' | 'live') => next === 'live' ? setAsked(true) : setFailed(true);
  const [ready, setReady] = useState(false);
  const apply = useRef<((parts?: Partial<Record<WatchPart, PartFinish>>) => void) | null>(null);

  useEffect(() => { apply.current?.(parts); }, [parts]);

  useEffect(() => {
    if (mode !== 'live' || !host.current) return;
    const element = host.current;
    let disposed = false, cleanup = () => {};
    void (async () => {
      const THREE = await import('three');
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const { RoomEnvironment } = await import('three/examples/jsm/environments/RoomEnvironment.js');
      if (disposed) return;
      let renderer: InstanceType<typeof THREE.WebGLRenderer>;
      try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: !interactive }); }
      catch { setMode('still'); return; }
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      const scene = new THREE.Scene();
      const environment = new THREE.PMREMGenerator(renderer);
      scene.environment = environment.fromScene(new RoomEnvironment(), 0.04).texture;
      const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 100);
      camera.position.set(0, 0, 17);
      const turn = new THREE.Group(); scene.add(turn);
      const start = ANGLES[angle]; turn.rotation.set(start.x, start.y, 0);
      const originals = new Map<string, InstanceType<typeof THREE.MeshStandardMaterial>>();
      let frame = 0;
      const draw = () => { frame = 0; renderer.render(scene, camera); };
      const request = () => { if (!frame) frame = requestAnimationFrame(draw); };
      apply.current = next => {
        turn.traverse(node => {
          if (!(node instanceof THREE.Mesh) || !(WATCH_PARTS as readonly string[]).includes(node.name)) return;
          const base = originals.get(node.name) ?? (node.material as InstanceType<typeof THREE.MeshStandardMaterial>);
          originals.set(node.name, base);
          const finish = next?.[node.name as WatchPart];
          node.visible = finish?.visible !== false;
          const material = base.clone();
          if (finish?.color) material.color.set(finish.color);
          if (finish?.metalness != null) material.metalness = finish.metalness;
          if (finish?.roughness != null) material.roughness = finish.roughness;
          if (node.material !== base) (node.material as InstanceType<typeof THREE.Material>).dispose();
          node.material = material;
        });
        request();
      };
      const resize = () => {
        const { width, height } = element.getBoundingClientRect();
        if (!width || !height) return;
        renderer.setSize(width, height, false); camera.aspect = width / height; camera.updateProjectionMatrix(); request();
      };
      const observer = new ResizeObserver(resize); observer.observe(element);
      element.append(renderer.domElement);
      renderer.domElement.className = 'bt-watch3d-canvas';
      // Turning: a drag or the arrow keys; an idle turn only where motion is welcome, and it stops at the first touch.
      let spinning = interactive && !matchMedia('(prefers-reduced-motion: reduce)').matches, drag: { x: number; y: number } | null = null;
      let last = performance.now(), loop = 0;
      const spin = (now: number) => {
        if (!spinning || disposed) return;
        turn.rotation.y += (now - last) * 0.00025; last = now; draw(); loop = requestAnimationFrame(spin);
      };
      const stop = () => { spinning = false; cancelAnimationFrame(loop); };
      const down = (event: PointerEvent) => { stop(); drag = { x: event.clientX, y: event.clientY }; renderer.domElement.setPointerCapture(event.pointerId); };
      const move = (event: PointerEvent) => {
        if (!drag) return;
        turn.rotation.y += (event.clientX - drag.x) * 0.01;
        turn.rotation.x = Math.max(-0.9, Math.min(0.9, turn.rotation.x + (event.clientY - drag.y) * 0.01));
        drag = { x: event.clientX, y: event.clientY }; request();
      };
      const up = () => { drag = null; };
      const key = (event: KeyboardEvent) => {
        const step = STEPS[event.key];
        if (!step) return;
        event.preventDefault(); stop();
        turn.rotation.x = Math.max(-0.9, Math.min(0.9, turn.rotation.x + step[0])); turn.rotation.y += step[1]; request();
      };
      if (interactive) {
        renderer.domElement.addEventListener('pointerdown', down);
        renderer.domElement.addEventListener('pointermove', move);
        renderer.domElement.addEventListener('pointerup', up);
        renderer.domElement.addEventListener('pointercancel', up);
        element.addEventListener('keydown', key);
      }
      cleanup = () => {
        stop(); cancelAnimationFrame(frame); observer.disconnect(); element.removeEventListener('keydown', key);
        apply.current = null;
        turn.traverse(node => { if (node instanceof THREE.Mesh) { node.geometry.dispose(); (node.material as InstanceType<typeof THREE.Material>).dispose(); } });
        originals.forEach(material => material.dispose());
        scene.environment?.dispose(); environment.dispose(); renderer.dispose(); renderer.domElement.remove();
      };
      try {
        const model = await new GLTFLoader().loadAsync(src);
        if (disposed) { model.scene.traverse(node => { if (node instanceof THREE.Mesh) { node.geometry.dispose(); (node.material as InstanceType<typeof THREE.Material>).dispose(); } }); return; }
        turn.add(model.scene); apply.current?.(parts); resize();
        // The first frame is drawn before the box says ready, so a picture taken at ready shows the model.
        cancelAnimationFrame(frame); draw(); setReady(true);
        last = performance.now(); if (spinning) loop = requestAnimationFrame(spin);
      } catch { setMode('still'); }
    })();
    return () => { disposed = true; cleanup(); setReady(false); };
    // parts is applied through apply.current; reloading the model for a colour change would flash.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, src, angle, interactive]);

  return <div className={['bt-watch3d', className].filter(Boolean).join(' ')} data-ready={ready ? 'true' : undefined}>
    <div className="bt-watch3d-view" ref={host} role="img" aria-label={label} tabIndex={mode === 'live' && interactive ? 0 : undefined}>
      {!ready && <div className="bt-watch3d-still"><ImageFrame src={still} alt="" width={1024} height={1024} priority
        placeholder={<Watch className="bt-media-glyph" aria-hidden="true" />} /></div>}
    </div>
    {mode === 'ask' && turnLabel && <div className="bt-watch3d-turn"><Button type="button" variant="outline" onClick={() => setMode('live')}>{turnLabel}</Button></div>}
  </div>;
}
