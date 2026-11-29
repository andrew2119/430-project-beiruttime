"""Builds the Beirut Time watch model: web/public/watch3d/watch.glb, with one named node, mesh and
material per part (case, bezel, crystal, dial, indices, hands, crown, strap) so each part can take
its own colour and finish. Plain Python, no packages; the output is the same on every run.
Units are centimetres; the dial faces +Z and 12 o'clock is +Y.

    python3 web/scripts/build-watch-model.py web/public/watch3d
"""
import json, math, struct, sys, zlib, os
OUT = sys.argv[1]
TAU = math.tau

# ---------- part sizes ----------
CASE_R, CASE_BACK, CASE_TOP = 2.0, -0.55, 0.32
BEZEL_IN, BEZEL_OUT, BEZEL_TOP = 1.70, 2.04, 0.50
DIAL_R, DIAL_Z = 1.74, 0.18
CRYSTAL_R, CRYSTAL_Z, CRYSTAL_DOME = 1.70, 0.50, 0.08
LUG_X, LUG_W, LUG_Y0, LUG_Y1 = 1.02, 0.30, 1.65, 2.55
CROWN_R, CROWN_X0, CROWN_X1 = 0.24, 1.95, 2.42
STRAP_W, STRAP_T, STRAP_C, STRAP_R = 1.76, 0.16, -1.25, 2.62
HOUR, MINUTE = 10, 10
FINISH = {
  'case':    dict(name='Case steel',    color=(0.80, 0.81, 0.83, 1), metal=1.0, rough=0.28),
  'bezel':   dict(name='Bezel',         color=(0.12, 0.13, 0.16, 1), metal=0.7, rough=0.35),
  'crystal': dict(name='Crystal',       color=(0.92, 0.95, 1.00, 0.14), metal=0.0, rough=0.04),
  'dial':    dict(name='Dial',          color=(0.06, 0.14, 0.27, 1), metal=0.2, rough=0.55),
  'indices': dict(name='Indices',       color=(0.93, 0.91, 0.86, 1), metal=1.0, rough=0.2),
  'hands':   dict(name='Hands',         color=(0.93, 0.91, 0.86, 1), metal=1.0, rough=0.2),
  'crown':   dict(name='Crown steel',   color=(0.80, 0.81, 0.83, 1), metal=1.0, rough=0.3),
  'strap':   dict(name='Strap leather', color=(0.36, 0.22, 0.13, 1), metal=0.0, rough=0.78),
}

# ---------- mesh helpers ----------
class Mesh:
  def __init__(s): s.p, s.n, s.i = [], [], []
  def vert(s, p, n):
    s.p.append(p); s.n.append(n); return len(s.p) - 1
  def tri(s, a, b, c): s.i += [a, b, c]
  def quad(s, a, b, c, d): s.i += [a, b, c, a, c, d]
  def flat_quad(s, pts):
    a, b, c = pts[0], pts[1], pts[2]
    u = [b[k] - a[k] for k in range(3)]; v = [c[k] - a[k] for k in range(3)]
    n = norm([u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]])
    ids = [s.vert(p, n) for p in pts]; s.quad(*ids)

def norm(v):
  l = math.sqrt(sum(x*x for x in v)) or 1; return [x / l for x in v]

def lathe(m, prof, seg=96):
  """prof: (radius, z) points; spun around Z with smooth normals along the profile."""
  rings = []
  for j, (r, z) in enumerate(prof):
    a = prof[max(j-1, 0)]; b = prof[min(j+1, len(prof)-1)]
    dr, dz = b[0]-a[0], b[1]-a[1]
    nr, nz = dz, -dr  # outward normal of the profile tangent
    ring = []
    for k in range(seg + 1):
      t = TAU * k / seg; c, sn = math.cos(t), math.sin(t)
      ring.append(m.vert([r*c, r*sn, z], norm([nr*c, nr*sn, nz])))
    rings.append(ring)
  for j in range(len(rings) - 1):
    for k in range(seg):
      m.quad(rings[j][k], rings[j][k+1], rings[j+1][k+1], rings[j+1][k])

def box(m, cx, cy, cz, sx, sy, sz, rot=0.0):
  c, s = math.cos(rot), math.sin(rot)
  def P(x, y, z):
    x, y = x*sx/2, y*sy/2
    return [cx + x*c - y*s, cy + x*s + y*c, cz + z*sz/2]
  F = [((-1,-1,1),(1,-1,1),(1,1,1),(-1,1,1)), ((-1,1,-1),(1,1,-1),(1,-1,-1),(-1,-1,-1)),
       ((-1,-1,-1),(1,-1,-1),(1,-1,1),(-1,-1,1)), ((1,1,-1),(-1,1,-1),(-1,1,1),(1,1,1)),
       ((1,-1,-1),(1,1,-1),(1,1,1),(1,-1,1)), ((-1,1,-1),(-1,-1,-1),(-1,-1,1),(-1,1,1))]
  for f in F: m.flat_quad([P(*v) for v in f])

def disc(m, r, z, seg=96, up=True):
  c = m.vert([0, 0, z], [0, 0, 1 if up else -1]); ring = []
  for k in range(seg + 1):
    t = TAU * k / seg; ring.append(m.vert([r*math.cos(t), r*math.sin(t), z], [0, 0, 1 if up else -1]))
  for k in range(seg):
    if up: m.tri(c, ring[k], ring[k+1])
    else: m.tri(c, ring[k+1], ring[k])

# ---------- parts ----------
parts = {k: Mesh() for k in FINISH}
lathe(parts['case'], [(0, CASE_BACK), (1.55, CASE_BACK), (1.85, CASE_BACK + 0.08), (CASE_R, -0.3),
                      (CASE_R + 0.02, 0.0), (CASE_R, 0.2), (1.98, CASE_TOP), (1.6, CASE_TOP)])
for sx in (-1, 1):
  for sy in (-1, 1):
    box(parts['case'], sx*LUG_X, sy*(LUG_Y0+LUG_Y1)/2, -0.12, LUG_W, LUG_Y1-LUG_Y0, 0.42)
lathe(parts['bezel'], [(BEZEL_OUT - 0.02, CASE_TOP - 0.01), (BEZEL_OUT, CASE_TOP + 0.06), (BEZEL_OUT - 0.04, BEZEL_TOP),
                       (BEZEL_IN + 0.06, BEZEL_TOP + 0.01), (BEZEL_IN, BEZEL_TOP - 0.06), (BEZEL_IN, DIAL_Z)])
disc(parts['dial'], DIAL_R, DIAL_Z)
lathe(parts['crystal'], [(0, CRYSTAL_Z + CRYSTAL_DOME), (CRYSTAL_R*0.5, CRYSTAL_Z + CRYSTAL_DOME*0.78),
                         (CRYSTAL_R*0.85, CRYSTAL_Z + CRYSTAL_DOME*0.3), (CRYSTAL_R, CRYSTAL_Z)], 72)
for h in range(12):
  a = TAU * h / 12; w = 0.15 if h % 3 == 0 else 0.08; L = 0.36 if h % 3 == 0 else 0.26
  rr = 1.42 if h % 3 == 0 else 1.47
  box(parts['indices'], rr*math.sin(a), rr*math.cos(a), DIAL_Z + 0.025, w, L, 0.05, -a)
def hand(angle, length, width, z, tail=0.25):
  c = (length - tail) / 2
  box(parts['hands'], c*math.sin(angle), c*math.cos(angle), z, width, length + tail, 0.025, -angle)
hand(TAU * (HOUR + MINUTE/60) / 12, 0.95, 0.12, DIAL_Z + 0.09)
hand(TAU * MINUTE / 60, 1.42, 0.08, DIAL_Z + 0.13)
hand(TAU * 35 / 60, 1.55, 0.03, DIAL_Z + 0.17, 0.4)
lathe(parts['hands'], [(0, DIAL_Z + 0.2), (0.09, DIAL_Z + 0.2), (0.09, DIAL_Z + 0.06)], 32)
# Crown along +X: a fluted cylinder.
cm = parts['crown']; seg = 36
for k in range(seg):
  t0, t1 = TAU*k/seg, TAU*(k+1)/seg
  r0 = CROWN_R * (1 if k % 2 else 0.93); r1 = r0
  p = lambda x, t, r: [x, r*math.cos(t), r*math.sin(t) - 0.1]
  cm.flat_quad([p(CROWN_X0, t0, r0), p(CROWN_X0, t1, r1), p(CROWN_X1, t1, r1), p(CROWN_X1, t0, r0)])
disc_c = cm.vert([CROWN_X1, 0, -0.1], [1, 0, 0]); ring = []
for k in range(seg + 1):
  t = TAU*k/seg; ring.append(cm.vert([CROWN_X1, CROWN_R*math.cos(t), CROWN_R*math.sin(t) - 0.1], [1, 0, 0]))
for k in range(seg): cm.tri(disc_c, ring[k], ring[k+1])
# Strap: two bands following a circle in the YZ plane, as worn on a wrist.
sm = parts['strap']
def strap(t0, t1, steps=28):
  for j in range(steps):
    a, b = t0 + (t1-t0)*j/steps, t0 + (t1-t0)*(j+1)/steps
    for (r, out) in ((STRAP_R + STRAP_T, 1), (STRAP_R, -1)):
      P = lambda t, x: [x, r*math.sin(t), STRAP_C + r*math.cos(t)]
      q = [P(a, -STRAP_W/2), P(a, STRAP_W/2), P(b, STRAP_W/2), P(b, -STRAP_W/2)]
      if (out > 0) != (t1 > t0): q.reverse()
      sm.flat_quad(q)
    for x in (-STRAP_W/2, STRAP_W/2):
      q = [[x, r*math.sin(t), STRAP_C + r*math.cos(t)] for (r, t) in ((STRAP_R, a), (STRAP_R+STRAP_T, a), (STRAP_R+STRAP_T, b), (STRAP_R, b))]
      if (x > 0) == (t1 > t0): q.reverse()
      sm.flat_quad(q)
strap(math.radians(62), math.radians(165)); strap(math.radians(-62), math.radians(-160))

# ---------- GLB ----------
blob = bytearray(); views, accessors, meshes, nodes, materials = [], [], [], [], []
def add_view(data, target):
  while len(blob) % 4: blob.append(0)
  views.append(dict(buffer=0, byteOffset=len(blob), byteLength=len(data), target=target)); blob.extend(data)
  return len(views) - 1
for idx, (key, m) in enumerate(parts.items()):
  f = FINISH[key]
  mat = dict(name=f['name'], pbrMetallicRoughness=dict(baseColorFactor=list(f['color']), metallicFactor=f['metal'], roughnessFactor=f['rough']))
  if f['color'][3] < 1: mat.update(alphaMode='BLEND', doubleSided=True)
  materials.append(mat)
  pos = b''.join(struct.pack('<3f', *p) for p in m.p); nor = b''.join(struct.pack('<3f', *n) for n in m.n)
  ind = struct.pack('<%dH' % len(m.i), *m.i) if len(m.p) < 65535 else struct.pack('<%dI' % len(m.i), *m.i)
  lo = [min(p[k] for p in m.p) for k in range(3)]; hi = [max(p[k] for p in m.p) for k in range(3)]
  accessors.append(dict(bufferView=add_view(pos, 34962), componentType=5126, count=len(m.p), type='VEC3', min=lo, max=hi))
  accessors.append(dict(bufferView=add_view(nor, 34962), componentType=5126, count=len(m.n), type='VEC3'))
  accessors.append(dict(bufferView=add_view(ind, 34963), componentType=5123 if len(m.p) < 65535 else 5125, count=len(m.i), type='SCALAR'))
  meshes.append(dict(name=key, primitives=[dict(attributes=dict(POSITION=3*idx, NORMAL=3*idx+1), indices=3*idx+2, material=idx)]))
  nodes.append(dict(name=key, mesh=idx))
# Rotate the watch so the dial faces the viewer in glTF's Y-up frame (dial normal +Z stays +Z).
nodes.append(dict(name='watch', children=list(range(len(parts)))))
while len(blob) % 4: blob.append(0)
gltf = dict(asset=dict(version='2.0', generator='Beirut Time watch builder'), scene=0, scenes=[dict(name='Watch', nodes=[len(nodes)-1])],
            nodes=nodes, meshes=meshes, materials=materials, accessors=accessors, bufferViews=views, buffers=[dict(byteLength=len(blob))])
js = json.dumps(gltf, separators=(',', ':')).encode()
js += b' ' * (-len(js) % 4)
glb = struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + 8 + len(blob)) + struct.pack('<I4s', len(js), b'JSON') + js + struct.pack('<I4s', len(blob), b'BIN\0') + bytes(blob)
open(os.path.join(OUT, 'watch.glb'), 'wb').write(glb)
print('glb', len(glb), 'bytes', sum(len(m.i)//3 for m in parts.values()), 'triangles')
