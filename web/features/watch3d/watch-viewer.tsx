'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Watch } from 'lucide-react';
import { Button, ImageFrame } from '@beirut-time/ui/foundation';
import { buildWatch, type PartFinish, type WatchModel, type WatchPart } from './watch-model';
import { useLocale } from '@/shell/locale-context';
import type { Locale } from '@beirut-time/i18n';
import './styles.css';

export { CASE_FINISHES, WATCH_PARTS, type PartFinish, type WatchPart } from './watch-model';
export type WatchAngle = 'front' | 'three-quarter' | 'back';

const ANGLES: Record<WatchAngle, { x: number; y: number }> = { front: { x: 0, y: 0 }, 'three-quarter': { x: 0.33, y: -0.55 }, back: { x: 0, y: Math.PI } };
/** Arrow keys turn the watch a fixed step: [tilt, turn] in radians. */
const STEPS: Record<string, [number, number]> = { ArrowLeft: [0, -0.2], ArrowRight: [0, 0.2], ArrowUp: [-0.2, 0], ArrowDown: [0.2, 0] };
const TILT = 0.9;
const clampTilt = (x: number) => Math.max(-TILT, Math.min(TILT, x));

/** A slow connection or a data-saving browser keeps the still picture. */
function lightweight() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType ?? '');
}
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = () => matchMedia('(pointer: coarse) and (max-width: 640px)').matches;
/** On a phone or under reduced motion the watch moves only when a person or a choice moves it. */
const calm = () => phone() || reducedMotion();
/** This many idle frames in a row, each slower than this, mean the machine cannot turn the watch smoothly. */
const SLOW_FRAME_MS = 50, SLOW_FRAMES = 5;

/** Renderer names of WebGL drawn on the processor rather than a graphics chip. */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software/i;
/**
 * True where WebGL runs on a real graphics chip. A software renderer usually reports a major performance caveat,
 * but not where the browser was told to use one, so its name is checked as well.
 */
function fastGraphics() {
  const context = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
  if (!context) return false;
  const debug = context.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(context.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : context.RENDERER));
  context.getExtension('WEBGL_lose_context')?.loseContext();
  return !SOFTWARE_RENDERER.test(renderer);
}

const subscribe = () => () => {};
/** Phones and reduced motion keep the still until the person asks for the live model or makes a choice it cannot show. */
function startMode(interactive: boolean): 'still' | 'ask' | 'live' {
  if (lightweight()) return 'still';
  return interactive && calm() ? 'ask' : 'live';
}

/** The live watch's spoken name with its turning hint, joined with the comma of the page's language. */
export function spokenLabel(label: string, hint: string | undefined, locale: Locale) {
  return hint ? `${label}${locale === 'ar' ? '، ' : ', '}${hint}` : label;
}

/**
 * The 3D watch, built in code: polished metal, sapphire glass and leather under studio light, with no model file to fetch.
 * It starts as a still picture and turns into the live model where it can: a drag (with a gentle glide when let go)
 * or the arrow keys turn it, a slow idle turn stops at the first touch, and a new `angle` turns it there smoothly.
 * Phones and reduced motion load the model when asked, or at the first choice the still cannot show,
 * and never idle-turn or glide. A machine too slow to turn it smoothly rests the idle turn.
 * A machine that can only draw it in software keeps the still and offers the live model, as a phone does:
 * starting it unasked there would hold up the rest of the page for seconds.
 * Without WebGL or on a slow connection the still stays.
 */
export function WatchViewer({ label, turnLabel, turnHint, parts, engraving = '', still = '/watch3d/watch-three-quarter.png', angle = 'three-quarter', interactive = true, className }: {
  /** What the picture shows, for screen readers and the still's alt text. */
  label: string;
  /** The phone button that loads the live model, for example "Turn the watch". */
  turnLabel?: string;
  /** How to turn the live watch from the keyboard, read after the label, for example "use the arrow keys to turn it". */
  turnHint?: string;
  /** Per-part colour and finish (see CASE_FINISHES for the case); a part with visible false is hidden. Changes apply live. */
  parts?: Partial<Record<WatchPart, PartFinish>>;
  /** Text engraved on the case back, up to three lines; show it with angle "back". Changes apply live. */
  engraving?: string;
  still?: string;
  /** The view; changing it turns the live watch there. Fixed when interactive is false (used for the rendered stills). */
  angle?: WatchAngle;
  interactive?: boolean;
  className?: string;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const locale = useLocale();
  const start = useSyncExternalStore(subscribe, () => startMode(interactive), () => 'still' as const);
  const [asked, setAsked] = useState(false), [failed, setFailed] = useState(false), [software, setSoftware] = useState(false);
  const begin = software && start === 'live' ? 'ask' : start;
  // The still is the watch as built, seen from three quarters. Anything else needs the model, which then stays.
  const chosen = Object.keys(parts ?? {}).length > 0 || engraving !== '' || angle !== 'three-quarter';
  if (begin === 'ask' && chosen && !asked) setAsked(true);
  const mode = failed ? 'still' : asked ? 'live' : begin;
  // Started without being asked: only a renderer with no major performance caveat may take over the page.
  const unasked = interactive && mode === 'live' && !asked;
  const [ready, setReady] = useState(false);
  const live = useRef<{ model: WatchModel; turnTo: (angle: WatchAngle) => void; redraw: () => void } | null>(null);
  const latest = useRef({ parts, engraving, angle });
  // The newest choices, for a model that finishes loading after they change.
  useEffect(() => { latest.current = { parts, engraving, angle }; });

  useEffect(() => { if (live.current) { live.current.model.apply(parts); live.current.redraw(); } }, [parts]);
  useEffect(() => {
    if (live.current && host.current) { live.current.model.engrave(engraving, getComputedStyle(host.current).fontFamily); live.current.redraw(); }
  }, [engraving]);
  useEffect(() => { live.current?.turnTo(angle); }, [angle]);

  useEffect(() => {
    if (mode !== 'live' || !host.current) return;
    const element = host.current;
    let disposed = false, cleanup = () => {};
    void (async () => {
      if (unasked && !fastGraphics()) { setSoftware(true); return; }
      const THREE = await import('three');
      const { RoomEnvironment } = await import('three/examples/jsm/environments/RoomEnvironment.js');
      if (disposed) return;
      let renderer: InstanceType<typeof THREE.WebGLRenderer>;
      try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: !interactive }); }
      catch { setFailed(true); return; }
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NeutralToneMapping;
      // Studio light made in code: a soft room for reflections and one key light for the highlights on the hands.
      const scene = new THREE.Scene();
      const environment = new THREE.PMREMGenerator(renderer);
      scene.environment = environment.fromScene(new RoomEnvironment(), 0.04).texture;
      const key = new THREE.DirectionalLight(0xffffff, 1.2);
      key.position.set(-4, 6, 10);
      scene.add(key);
      const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 100);
      camera.position.set(0, 0, 17);
      const model = buildWatch(THREE);
      const turn = new THREE.Group();
      turn.add(model.root);
      scene.add(turn);
      const first = ANGLES[latest.current.angle];
      turn.rotation.set(first.x, first.y, 0);
      model.apply(latest.current.parts);
      model.engrave(latest.current.engraving, getComputedStyle(element).fontFamily);

      let frame = 0;
      const draw = () => { frame = 0; renderer.render(scene, camera); };
      const request = () => { if (!frame) frame = requestAnimationFrame(draw); };
      const resize = () => {
        const { width, height } = element.getBoundingClientRect();
        if (!width || !height) return;
        renderer.setSize(width, height, false); camera.aspect = width / height; camera.updateProjectionMatrix(); request();
      };
      const observer = new ResizeObserver(resize);
      observer.observe(element);
      element.append(renderer.domElement);
      renderer.domElement.className = 'bt-watch3d-canvas';

      // One motion loop: an idle turn, a glide after a drag, or an eased turn to a new angle. Any touch stops it.
      let idle = interactive && !calm(), loop = 0, last = 0, slow = 0;
      let glide = { x: 0, y: 0 }, toward: { from: { x: number; y: number }; to: { x: number; y: number }; at: number } | null = null;
      const tick = (now: number) => {
        loop = 0;
        const gap = now - (last || now), step = Math.min(gap, 50); last = now;
        let moving = false;
        if (toward) {
          const progress = Math.min((now - toward.at) / 700, 1), eased = 1 - Math.pow(1 - progress, 4);
          turn.rotation.x = toward.from.x + (toward.to.x - toward.from.x) * eased;
          turn.rotation.y = toward.from.y + (toward.to.y - toward.from.y) * eased;
          if (progress < 1) moving = true; else toward = null;
        } else if (Math.abs(glide.x) + Math.abs(glide.y) > 0.00002) {
          turn.rotation.y += glide.y * step; turn.rotation.x = clampTilt(turn.rotation.x + glide.x * step);
          const decay = Math.pow(0.994, step); glide = { x: glide.x * decay, y: glide.y * decay }; moving = true;
        } else if (idle) {
          // Redrawing without end on such a machine leaves the rest of the page waiting, so the watch rests.
          slow = gap > SLOW_FRAME_MS ? slow + 1 : 0;
          if (slow >= SLOW_FRAMES) idle = false;
          else { turn.rotation.y += step * 0.00025; moving = true; }
        }
        draw();
        if (moving && !disposed) loop = requestAnimationFrame(tick); else last = 0;
      };
      const run = () => { if (!loop && !disposed) loop = requestAnimationFrame(tick); };
      const halt = () => { idle = false; toward = null; glide = { x: 0, y: 0 }; cancelAnimationFrame(loop); loop = 0; last = 0; };
      const turnTo = (next: WatchAngle) => {
        const to = ANGLES[next];
        if (!interactive || reducedMotion()) { halt(); turn.rotation.set(to.x, to.y, 0); request(); return; }
        // Take the short way round from wherever the watch has turned to.
        const y = turn.rotation.y + ((((to.y - turn.rotation.y) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2) - Math.PI);
        halt(); toward = { from: { x: turn.rotation.x, y: turn.rotation.y }, to: { x: to.x, y }, at: performance.now() }; run();
      };

      let drag: { x: number; y: number; at: number } | null = null;
      const down = (event: PointerEvent) => { halt(); drag = { x: event.clientX, y: event.clientY, at: event.timeStamp }; renderer.domElement.setPointerCapture(event.pointerId); };
      const move = (event: PointerEvent) => {
        if (!drag) return;
        const dx = (event.clientX - drag.x) * 0.01, dy = (event.clientY - drag.y) * 0.01, dt = Math.max(event.timeStamp - drag.at, 1);
        turn.rotation.y += dx; turn.rotation.x = clampTilt(turn.rotation.x + dy);
        glide = { x: dy / dt, y: dx / dt };
        drag = { x: event.clientX, y: event.clientY, at: event.timeStamp }; request();
      };
      const up = (event: PointerEvent) => {
        // A drag that ended at rest, on a phone or under reduced motion, stops where it is.
        if (!drag || event.timeStamp - drag.at > 80 || calm()) glide = { x: 0, y: 0 };
        drag = null; run();
      };
      const keydown = (event: KeyboardEvent) => {
        const step = STEPS[event.key];
        if (!step) return;
        event.preventDefault(); halt();
        turn.rotation.x = clampTilt(turn.rotation.x + step[0]); turn.rotation.y += step[1]; request();
      };
      if (interactive) {
        renderer.domElement.addEventListener('pointerdown', down);
        renderer.domElement.addEventListener('pointermove', move);
        renderer.domElement.addEventListener('pointerup', up);
        renderer.domElement.addEventListener('pointercancel', up);
        element.addEventListener('keydown', keydown);
      }
      live.current = { model, turnTo, redraw: request };
      cleanup = () => {
        halt(); cancelAnimationFrame(frame); observer.disconnect(); element.removeEventListener('keydown', keydown);
        live.current = null;
        model.dispose(); scene.environment?.dispose(); environment.dispose(); renderer.dispose(); renderer.domElement.remove();
      };
      resize();
      // The first frame is drawn before the box says ready, so a picture taken at ready shows the watch.
      cancelAnimationFrame(frame); draw(); setReady(true);
      run();
    })();
    return () => { disposed = true; cleanup(); setReady(false); };
  }, [mode, interactive, unasked]);

  return <div className={['bt-watch3d', className].filter(Boolean).join(' ')} data-ready={ready ? 'true' : undefined}>
    <div className="bt-watch3d-view" ref={host} role="img" aria-label={mode === 'live' && interactive ? spokenLabel(label, turnHint, locale) : label} tabIndex={mode === 'live' && interactive ? 0 : undefined}>
      {!ready && <div className="bt-watch3d-still"><ImageFrame src={still} alt="" width={1024} height={1024} priority
        placeholder={<Watch className="bt-media-glyph" aria-hidden="true" />} /></div>}
    </div>
    {mode === 'ask' && turnLabel && <div className="bt-watch3d-turn"><Button type="button" variant="outline" raised onClick={() => setAsked(true)}>{turnLabel}</Button></div>}
  </div>;
}
