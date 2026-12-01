import type * as T from 'three';

/** The named parts of the watch; each has its own material, so a brand's options can recolour them one by one. */
export const WATCH_PARTS = ['case', 'bezel', 'crystal', 'dial', 'indices', 'hands', 'crown', 'strap'] as const;
export type WatchPart = typeof WATCH_PARTS[number];
export type PartFinish = { color?: string; metalness?: number; roughness?: number; visible?: boolean };

/**
 * Case finishes a brand can offer, ready for the `parts.case` (and `parts.crown`) option.
 * Each is a metal: the colour of the metal, how much it reflects, and how brushed it is.
 */
export const CASE_FINISHES = {
  steel: { color: '#c9ccd1', metalness: 1, roughness: 0.22 },
  brushed: { color: '#bfc3c8', metalness: 1, roughness: 0.45 },
  gold: { color: '#e3bd6a', metalness: 1, roughness: 0.2 },
  rose: { color: '#e0a48a', metalness: 1, roughness: 0.22 },
  black: { color: '#2b2d31', metalness: 0.9, roughness: 0.35 },
} as const satisfies Record<string, PartFinish>;

/** The out-of-the-box look: polished steel, a lacquered navy dial, sapphire glass and a brown leather strap. */
const LOOK: Record<WatchPart, T.MeshPhysicalMaterialParameters> = {
  case: { ...CASE_FINISHES.steel, clearcoat: 0.35, clearcoatRoughness: 0.1 },
  bezel: { color: '#1d2330', metalness: 0.6, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.05 },
  crystal: { color: '#ffffff', metalness: 0, roughness: 0.02, transmission: 1, thickness: 0.12, ior: 1.77, specularIntensity: 1 },
  dial: { color: '#1b3f6e', metalness: 0.3, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.06 },
  indices: { color: '#eeeeea', metalness: 1, roughness: 0.16 },
  hands: { color: '#f2f2ee', metalness: 1, roughness: 0.14 },
  crown: { ...CASE_FINISHES.steel, roughness: 0.28 },
  strap: { color: '#5a3520', metalness: 0, roughness: 0.72, sheen: 0.6, sheenRoughness: 0.8, sheenColor: '#8a6448' },
};

// Sizes in centimetres. The dial faces +Z, 12 o'clock is +Y and 3 o'clock (the crown) is +X.
const CASE_R = 2.0, CASE_BACK = -0.55, CASE_TOP = 0.32, BEZEL_IN = 1.7, BEZEL_TOP = 0.52;
const STRAP_T = 0.16;
/** The lugs: centred this far either side of 12 and 6 o'clock, tilted back towards the wrist by `tilt` radians. */
export const LUG = { x: 1.02, y: 2.03, z: -0.12, width: 0.3, length: 0.95, depth: 0.42, tilt: 0.18 } as const;
/** The strap fills the space between the lugs, a hair narrower so its edges never show through them. */
export const STRAP_W = 2 * (LUG.x - LUG.width / 2) - 0.02;
/** Where the case flank stands, so the strap can start inside it. */
export const CASE_RADIUS = 2.0;

/**
 * The centre line of the top strap half in the (y, z) plane, 12 o'clock up, the dial facing +z.
 * It starts inside the case flank, runs straight out between the lugs along their tilt, then bends back
 * in one smooth sweep and curls under, like a watch resting on a stand. The bottom half is its mirror.
 * Built from straight runs and arcs that share their direction at every joint, so it never kinks.
 */
export function strapPath(): [number, number][] {
  const along = (y: number) => LUG.z - Math.tan(LUG.tilt) * (y - LUG.y);
  let y = 1.75, z = along(y), heading = LUG.tilt;
  const points: [number, number][] = [[y, z]];
  // [length, curvature]: out between the lugs, bend back, fall behind the case, curl under.
  const runs: [number, number][] = [[0.8, 0], [0.6 * (Math.PI / 2 - LUG.tilt), 1 / 0.6], [1.3, 0], [1.4 * 1.1, 1 / 1.4]];
  for (const [length, curvature] of runs) {
    const steps = Math.max(2, Math.ceil(length / 0.05)), step = length / steps;
    for (let i = 0; i < steps; i += 1) {
      const middle = heading + (curvature * step) / 2;
      y += Math.cos(middle) * step; z -= Math.sin(middle) * step; heading += curvature * step;
      points.push([y, z]);
    }
  }
  return points;
}
const TIME = { hour: 10, minute: 10, second: 35 };

export type WatchModel = {
  root: T.Group;
  /** Puts every part back to its own look, then applies the brand's choices. */
  apply: (parts?: Partial<Record<WatchPart, PartFinish>>) => void;
  /** Engraves up to three lines on the case back; an empty text leaves the back plain. */
  engrave: (text: string, fontFamily: string) => void;
  dispose: () => void;
};

/** Builds the watch from shapes, in code: no model file to download. */
export function buildWatch(THREE: typeof import('three')): WatchModel {
  const root = new THREE.Group();
  root.name = 'watch';
  const materials = {} as Record<WatchPart, T.MeshPhysicalMaterial>;
  const groups = {} as Record<WatchPart, T.Group>;
  for (const part of WATCH_PARTS) {
    materials[part] = new THREE.MeshPhysicalMaterial({ ...LOOK[part], side: THREE.DoubleSide });
    materials[part].name = part;
    groups[part] = new THREE.Group();
    groups[part].name = part;
    root.add(groups[part]);
  }
  const add = (part: WatchPart, geometry: T.BufferGeometry, material: T.Material = materials[part]) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = part;
    groups[part].add(mesh);
    return mesh;
  };
  /** Spins an (r, z) profile around the dial's axis. */
  const lathe = (profile: [number, number][], segments = 128) =>
    new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), segments).rotateX(Math.PI / 2);

  // Case: a turned middle with a rounded flank, four lugs and the crown at 3 o'clock.
  add('case', lathe([[0, CASE_BACK], [1.6, CASE_BACK], [1.85, CASE_BACK + 0.05], [1.98, -0.3], [CASE_R, 0], [1.99, 0.25], [1.9, CASE_TOP], [BEZEL_IN, CASE_TOP], [BEZEL_IN, 0.19]]));
  for (const x of [-1, 1]) for (const y of [-1, 1]) {
    const lug = new THREE.BoxGeometry(LUG.width, LUG.length, LUG.depth).rotateX(-y * LUG.tilt).translate(x * LUG.x, y * LUG.y, LUG.z);
    add('case', lug);
  }
  add('bezel', lathe([[BEZEL_IN, CASE_TOP], [2.03, CASE_TOP], [2.04, 0.44], [1.96, BEZEL_TOP], [1.72, BEZEL_TOP], [BEZEL_IN, 0.5], [BEZEL_IN, CASE_TOP]]));
  add('crown', new THREE.CylinderGeometry(0.24, 0.24, 0.4, 36).rotateZ(Math.PI / 2).translate(2.2, 0, -0.1));
  add('crown', new THREE.CylinderGeometry(0.1, 0.1, 0.2, 16).rotateZ(Math.PI / 2).translate(2.0, 0, -0.1));

  // Dial: gently rising to the edge, with a minute track and twelve applied hour markers (double at 12).
  add('dial', lathe([[0, 0.15], [1.0, 0.155], [1.6, 0.17], [1.72, 0.19], [1.72, 0.1]]));
  const ticks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.018, 0.09, 0.012), materials.indices, 60);
  const place = new THREE.Object3D();
  for (let minute = 0; minute < 60; minute += 1) {
    const a = (Math.PI * 2 * minute) / 60;
    place.position.set(1.62 * Math.sin(a), 1.62 * Math.cos(a), 0.18);
    place.rotation.set(0, 0, -a);
    place.updateMatrix();
    ticks.setMatrixAt(minute, place.matrix);
  }
  ticks.name = 'indices';
  groups.indices.add(ticks);
  for (let hour = 0; hour < 12; hour += 1) {
    const a = (Math.PI * 2 * hour) / 12, major = hour % 3 === 0, length = major ? 0.36 : 0.26, r = 1.48 - length / 2;
    for (const offset of hour === 0 ? [-0.075, 0.075] : [0]) {
      add('indices', new THREE.BoxGeometry(major ? 0.1 : 0.08, length, 0.06).translate(offset, r, 0).rotateZ(-a).translate(0, 0, 0.2));
    }
  }

  // Hands: dauphine hour and minute hands, a slim seconds hand with a counterweight, and a centre cap.
  const hand = (angle: number, length: number, width: number, z: number) => {
    const shape = new THREE.Shape().moveTo(0, -0.18).lineTo(width / 2, 0).lineTo(0, length).lineTo(-width / 2, 0).closePath();
    return new THREE.ExtrudeGeometry(shape, { depth: 0.025, bevelEnabled: false }).rotateZ(-angle).translate(0, 0, z);
  };
  const turn = (fraction: number) => Math.PI * 2 * fraction;
  add('hands', hand(turn((TIME.hour + TIME.minute / 60) / 12), 0.95, 0.16, 0.22));
  add('hands', hand(turn(TIME.minute / 60), 1.42, 0.12, 0.27));
  const seconds = new THREE.Shape().moveTo(-0.012, -0.42).lineTo(0.012, -0.42).lineTo(0.012, 1.52).lineTo(-0.012, 1.52).closePath();
  add('hands', new THREE.ExtrudeGeometry(seconds, { depth: 0.015, bevelEnabled: false }).rotateZ(-turn(TIME.second / 60)).translate(0, 0, 0.31));
  add('hands', new THREE.CylinderGeometry(0.08, 0.08, 0.06, 32).rotateX(Math.PI / 2).translate(0, 0, 0.33));

  // Sapphire crystal: a shallow dome that lets the light through.
  add('crystal', lathe([[0, 0.58], [0.6, 0.575], [1.2, 0.555], [1.6, 0.53], [BEZEL_IN, 0.5]]));

  // Strap: two leather halves that start inside the case between the lugs and curl round behind it, open at the bottom
  // like a watch on a stand (see strapPath). The rounded band is swept along the path; its width runs along x.
  const band = new THREE.Shape();
  const w = STRAP_W / 2, t = STRAP_T / 2, round = 0.06;
  band.moveTo(-w + round, -t).lineTo(w - round, -t).quadraticCurveTo(w, -t, w, -t + round).lineTo(w, t - round).quadraticCurveTo(w, t, w - round, t)
    .lineTo(-w + round, t).quadraticCurveTo(-w, t, -w, t - round).lineTo(-w, -t + round).quadraticCurveTo(-w, -t, -w + round, -t);
  const path = strapPath();
  for (const side of [1, -1]) {
    const curve = new THREE.CatmullRomCurve3(path.map(([y, z]) => new THREE.Vector3(0, side * y, z)));
    add('strap', new THREE.ExtrudeGeometry(band, { steps: 160, bevelEnabled: false, extrudePath: curve }));
  }

  // Engraving: a circle on the case back whose letters are cut into the metal.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const letters = new THREE.CanvasTexture(canvas);
  const etched = new THREE.MeshPhysicalMaterial({ metalness: 1, roughness: 0.6, transparent: true, alphaMap: letters, depthWrite: false, side: THREE.DoubleSide });
  const engraving = add('case', new THREE.CircleGeometry(1.35, 96).rotateY(Math.PI).translate(0, 0, CASE_BACK - 0.005), etched);
  engraving.visible = false;

  return {
    root,
    apply(parts) {
      for (const part of WATCH_PARTS) {
        const finish = parts?.[part];
        materials[part].setValues(LOOK[part]);
        if (finish?.color) materials[part].color.set(finish.color);
        if (finish?.metalness != null) materials[part].metalness = finish.metalness;
        if (finish?.roughness != null) materials[part].roughness = finish.roughness;
        groups[part].visible = finish?.visible !== false;
      }
      etched.color.copy(materials.case.color).multiplyScalar(0.5);
    },
    engrave(text, fontFamily) {
      const lines = text.split('\n').map(line => line.trim()).filter(Boolean).slice(0, 3);
      engraving.visible = lines.length > 0;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.fillStyle = '#000';
      context.fillRect(0, 0, 512, 512);
      if (!lines.length) { letters.needsUpdate = true; return; }
      context.fillStyle = '#fff';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.direction = /[\u0590-\u08ff]/.test(text) ? 'rtl' : 'ltr';
      let size = 72;
      do {
        context.font = `600 ${size}px ${fontFamily}`;
        size -= 4;
      } while (size > 20 && Math.max(...lines.map(line => context.measureText(line).width)) > 360);
      const height = size * 1.35;
      lines.forEach((line, i) => context.fillText(line, 256, 256 + (i - (lines.length - 1) / 2) * height));
      letters.needsUpdate = true;
    },
    dispose() {
      root.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose(); });
      for (const part of WATCH_PARTS) materials[part].dispose();
      etched.dispose();
      letters.dispose();
    },
  };
}
