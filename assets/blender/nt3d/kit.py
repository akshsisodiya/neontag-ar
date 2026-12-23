"""Hard-surface modelling kit. All coordinates are game space (x right, y up, z forward; see view.py).

Every primitive returns a Blender object whose mesh is final (bevels are real geometry, made before any cut). Cuts are
applied at once with exact booleans; the shared materials round the shading of the cut edges, so a cut needs no bevel.

    k = Kit(asset)
    k.layer("slide")                       # following parts belong to this sprite layer
    body = k.box(-.2, .2, 0, .4, 0, 1.7, "gunmetal", bevel=.03)
    k.cut(body, k.box(-.3, -.18, .1, .2, .1, .5))      # a cutter needs no material
    k.screw((-.2, .3, .2), (-1, 0, 0), .02, into=body)
"""

import math

import bmesh
import bpy
import numpy as np

from .materials import Materials

SHARP = math.radians(38)


def _unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)


def _frame(normal, up=None):
    """Right-reading frame on a surface: columns U (viewer's right), V (up), N (outward normal)."""
    n = _unit(normal)
    if up is None:
        up = (0, 1, 0) if abs(n[1]) < 0.9 else (0, 0, 1)
    v = np.asarray(up, float)
    v = _unit(v - n * np.dot(v, n))
    u = np.cross(n, v)
    return np.stack([u, v, n], axis=1)


# --- 2D profiles -----------------------------------------------------------------------------------------------------


def chamfer_rect(x0, x1, y0, y1, c):
    """Rectangle with 45-degree corners. `c`: one size, or (bottom, top), or (bl, br, tr, tl)."""
    if isinstance(c, (int, float)):
        c = (c, c, c, c)
    elif len(c) == 2:
        c = (c[0], c[0], c[1], c[1])
    bl, br, tr, tl = c
    pts = [(x0 + bl, y0), (x1 - br, y0), (x1, y0 + br), (x1, y1 - tr), (x1 - tr, y1), (x0 + tl, y1), (x0, y1 - tl), (x0, y0 + bl)]
    out = []
    for p in pts:
        if not out or math.dist(p, out[-1]) > 1e-6:
            out.append(p)
    if math.dist(out[0], out[-1]) < 1e-6:
        out.pop()
    return out


def round_rect(x0, x1, y0, y1, r, seg=6):
    pts = []
    for cx, cy, a in ((x1 - r, y0 + r, -90), (x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180)):
        for i in range(seg + 1):
            t = math.radians(a + 90 * i / seg)
            pts.append((cx + r * math.cos(t), cy + r * math.sin(t)))
    return pts


def ngon(cx, cy, r, n, rot=0.0):
    return [(cx + r * math.cos(rot + 2 * math.pi * i / n), cy + r * math.sin(rot + 2 * math.pi * i / n)) for i in range(n)]


def mirror_x(half):
    """Closes a right-hand half profile (listed bottom to top, x >= 0) with its mirror image."""
    left = [(-x, y) for x, y in reversed(half) if x > 1e-6]
    return list(half) + left


# --- kit -------------------------------------------------------------------------------------------------------------


class Kit:
    def __init__(self, asset):
        self.asset = asset
        self.mats = Materials(asset.accent, asset.seed)
        self.current = asset.layers[0].name
        self.root = bpy.data.objects.new("root", None)
        bpy.context.scene.collection.objects.link(self.root)

    # -- layers

    def layer(self, name):
        """Parts created from here on belong to sprite layer `name`."""
        if name not in [l.name for l in self.asset.layers]:
            raise ValueError(f"unknown layer {name!r}")
        self.current = name

    def objects(self, layer=None):
        return [o for o in bpy.data.objects if o.get("nt_layer") and (layer is None or o["nt_layer"] == layer)]

    def copy_to(self, layer, objs):
        """Copies parts into another layer (e.g. the free-flying copy of a cell that also sits in the gun)."""
        out = []
        for o in objs:
            c = o.copy()
            c["nt_layer"] = layer
            bpy.context.scene.collection.objects.link(c)
            out.append(c)
        return out

    # -- mesh plumbing

    def _new(self, bm, mat, bevel=0.0, seg=3, name="part", sharp=SHARP):
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        if bevel > 0:
            edges = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(22)]
            bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=seg, profile=0.5, affect="EDGES", clamp_overlap=True)
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        o = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(o)
        o.parent = self.root
        o["nt_layer"] = self.current
        self._shade(o, sharp)
        self.paint(o, mat)
        return o

    @staticmethod
    def _shade(o, sharp=SHARP):
        me = o.data
        for p in me.polygons:
            p.use_smooth = True
        bm = bmesh.new()
        bm.from_mesh(me)
        for e in bm.edges:
            e.smooth = not (len(e.link_faces) == 2 and e.calc_face_angle(0) > sharp)
        bm.to_mesh(me)
        bm.free()
        if "wn" not in o.modifiers:
            m = o.modifiers.new("wn", "WEIGHTED_NORMAL")
            m.keep_sharp = True
            m.weight = 100

    def paint(self, o, mat):
        """Assigns a material by name (see materials.py) or a bpy material."""
        o.data.materials.clear()
        if mat is not None:
            o.data.materials.append(self.mats.get(mat) if isinstance(mat, str) else mat)
        return o

    @staticmethod
    def points(o):
        a = np.empty(len(o.data.vertices) * 3)
        o.data.vertices.foreach_get("co", a)
        return a.reshape(-1, 3)[:, [0, 2, 1]]

    @staticmethod
    def _set_points(o, p):
        o.data.vertices.foreach_set("co", np.asarray(p)[:, [0, 2, 1]].ravel())
        o.data.update()

    # -- transforms (baked into the mesh)

    def move(self, o, x=0.0, y=0.0, z=0.0):
        self._set_points(o, self.points(o) + np.array([x, y, z]))
        return o

    def turn(self, o, axis, degrees, about=(0, 0, 0)):
        """Rotates about a game axis through `about`. 'x' positive: the front tips down, the top goes forward."""
        a = math.radians(degrees)
        c, s = math.cos(a), math.sin(a)
        m = {"x": [[1, 0, 0], [0, c, -s], [0, s, c]], "y": [[c, 0, s], [0, 1, 0], [-s, 0, c]], "z": [[c, -s, 0], [s, c, 0], [0, 0, 1]]}[axis]
        q = np.asarray(about, float)
        self._set_points(o, (self.points(o) - q) @ np.array(m).T + q)
        return o

    def pose(self, objs, yaw=0.0, pitch=0.0, roll=0.0, move=(0, 0, 0)):
        """For a script's pose(kit, layer, frame): sets the rotation (degrees, about the model origin, same order as
        Placement) and offset of parts without touching their meshes. Absolute, not cumulative."""
        from mathutils import Matrix

        from .view import SWAP, Placement, rotation

        m = np.eye(4)
        m[:3, :3] = SWAP @ rotation(Placement(*(math.radians(a) for a in (yaw, pitch, roll)))) @ SWAP
        m[:3, 3] = SWAP @ np.asarray(move, float)
        for o in objs:
            o.matrix_basis = Matrix(m.tolist())

    def mirrored(self, o):
        """A copy mirrored in x (the other side of the gun)."""
        c = o.copy()
        c.data = o.data.copy()
        bpy.context.scene.collection.objects.link(c)
        self._set_points(c, self.points(o) * np.array([-1, 1, 1]))
        c.data.flip_normals()
        return c

    # -- primitives

    def prism(self, profile, z0, z1, mat=None, bevel=0.0, seg=3, scale1=1.0, shift1=(0, 0), axis="z"):
        """Extrudes any simple profile. axis 'z': profile (x, y); 'x': profile (z, y); 'y': profile (x, z)."""
        c = np.mean(np.asarray(profile, float), axis=0)
        far = [tuple(c + (np.asarray(p) - c) * scale1 + np.asarray(shift1)) for p in profile]
        return self.loft([(z0, profile), (z1, far)], mat, bevel, seg, axis)

    def loft(self, sections, mat=None, bevel=0.0, seg=3, axis="z"):
        """Skins profiles with equal point counts: [(position, profile), ...] along the axis."""
        pos = {"z": lambda a, p: (p[0], a, p[1]), "x": lambda a, p: (a, p[0], p[1]), "y": lambda a, p: (p[0], p[1], a)}[axis]
        bm = bmesh.new()
        rings = [[bm.verts.new(pos(a, p)) for p in prof] for a, prof in sections]
        n = len(rings[0])
        for r0, r1 in zip(rings, rings[1:]):
            for i in range(n):
                j = (i + 1) % n
                bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
        bm.faces.new(rings[0])
        bm.faces.new(rings[-1])
        return self._new(bm, mat, bevel, seg, "loft")

    def box(self, x0, x1, y0, y1, z0, z1, mat=None, bevel=0.0, seg=3, chamfer=0.0):
        """Box; `chamfer` cuts 45-degree corners along z (see chamfer_rect), `bevel` rounds every edge."""
        prof = chamfer_rect(x0, x1, y0, y1, chamfer) if chamfer else [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        return self.prism(prof, z0, z1, mat, bevel, seg)

    def lathe(self, profile, origin=(0, 0, 0), axis=(0, 0, 1), mat=None, sides=64, sharp=SHARP):
        """Revolves [(radius, height), ...] around `axis`; height runs along the axis from `origin`."""
        f = _frame(axis)
        o = np.asarray(origin, float)
        bm = bmesh.new()
        rings = []
        for r, h in profile:
            if r < 1e-6:
                p = o + f[:, 2] * h
                rings.append([bm.verts.new((p[0], p[2], p[1]))])
                continue
            ring = []
            for i in range(sides):
                a = 2 * math.pi * (i + 0.5) / sides
                p = o + f @ np.array([r * math.cos(a), r * math.sin(a), h])
                ring.append(bm.verts.new((p[0], p[2], p[1])))
            rings.append(ring)
        for r0, r1 in zip(rings, rings[1:]):
            for i in range(sides):
                j = (i + 1) % sides
                if len(r0) == 1 and len(r1) == 1:
                    continue
                if len(r0) == 1:
                    bm.faces.new((r0[0], r1[j], r1[i]))
                elif len(r1) == 1:
                    bm.faces.new((r0[i], r0[j], r1[0]))
                else:
                    bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
        for ring in (rings[0], rings[-1]):
            if len(ring) > 2:
                bm.faces.new(ring)
        return self._new(bm, mat, 0, name="lathe", sharp=sharp)

    def cyl(self, origin, axis, r, length, mat=None, bevel=0.0, sides=64, r1=None):
        """Solid cylinder / cone / low-poly prism (sides=6..12) from `origin` along `axis`."""
        r1 = r if r1 is None else r1
        b = min(bevel, length / 2.1, r * 0.9)
        prof = [(r - b, 0)]
        if b > 0:
            for i in range(1, 4):
                t = math.pi / 2 * i / 3
                prof.append((r - b + b * math.sin(t), b - b * math.cos(t)))
            for i in range(0, 4):
                t = math.pi / 2 * i / 3
                prof.append((r1 - b + b * math.cos(t), length - b + b * math.sin(t)))
        else:
            prof.append((r1, length))
        return self.lathe([(0, 0)] + prof + [(0, length)], origin, axis, mat, sides)

    def tube(self, origin, axis, r, r_in, length, mat=None, bevel=0.006, sides=64):
        """Hollow ring / barrel."""
        b = min(bevel, length / 2.1, (r - r_in) / 2.1)
        prof = [(r_in, b), (r_in + b, 0), (r - b, 0), (r, b), (r, length - b), (r - b, length), (r_in + b, length), (r_in, length - b), (r_in, b)]
        o = self.lathe(prof, origin, axis, mat, sides)
        # lathe() closes the ends with caps; a tube is already closed.
        bm = bmesh.new()
        bm.from_mesh(o.data)
        caps = [f for f in bm.faces if len(f.verts) > 4]
        bmesh.ops.delete(bm, geom=caps, context="FACES_ONLY")
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(o.data)
        bm.free()
        self._shade(o)
        return o

    def on(self, origin, normal, profile, height, mat=None, bevel=0.0, seg=2, up=None, sink=0.0):
        """Extrudes a 2D profile (viewer's right, up) out of a surface: raised pads, badges, labels, cutters."""
        f = _frame(normal, up)
        p0 = np.asarray(origin, float) - f[:, 2] * sink
        o = self.prism(profile, 0, height + sink, mat, bevel, seg)
        self._set_points(o, self.points(o) @ f.T + p0)
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(o.data)
        bm.free()
        return o

    # -- cuts

    def cut(self, target, *cutters, keep=False, op="DIFFERENCE"):
        """Subtracts cutters from the target (applied at once). Cut faces take the target's material, or the cutter's
        when it has one (e.g. a 'void' cutter gives dark insides)."""
        for c in cutters:
            m = target.modifiers.new("cut", "BOOLEAN")
            m.operation = op
            m.solver = "EXACT"
            m.object = c
            m.material_mode = "TRANSFER" if len(c.data.materials) else "INDEX"
            while target.modifiers[0].name != m.name:
                target.modifiers.move(len(target.modifiers) - 1, 0)
            for x in target.modifiers:
                x.show_viewport = x.name == m.name
            dg = bpy.context.evaluated_depsgraph_get()
            me = bpy.data.meshes.new_from_object(target.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
            if len(me.polygons) == 0:
                raise RuntimeError(f"cut removed everything from {target.name}")
            target.modifiers.remove(m)
            for x in target.modifiers:
                x.show_viewport = True
            target.data = me
            if not keep:
                bpy.data.objects.remove(c)
        self._shade(target)
        return target

    def groove(self, target, points, normal, width=0.012, depth=0.012, mat=None, closed=False):
        """Inset panel line along a polyline lying on the target's surface."""
        n = _unit(normal)
        pts = [np.asarray(p, float) for p in points]
        if closed:
            pts.append(pts[0])
        for a, b in zip(pts, pts[1:]):
            d = _unit(b - a)
            side = np.cross(n, d)
            L = np.linalg.norm(b - a) + width
            f = np.stack([d, side, n], axis=1)
            c = self.box(-width / 2, L - width / 2, -width / 2, width / 2, -depth, depth + 0.01, mat)
            self._set_points(c, self.points(c) @ f.T + a)
            self._fix(c)
            self.cut(target, c)
        return target

    def _fix(self, o):
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(o.data)
        bm.free()

    def slots(self, target, origin, normal, count, step, size, depth, mat="void", up=None, slant=0.0, r=None):
        """A row of rounded vent slots. `step`: game-space vector between slots; `size`: (width, height) on the
        surface; `slant`: skew of the slot (width shift per height)."""
        w, h = size
        r = min(w, h) * 0.45 if r is None else r
        prof = [(x + slant * y, y) for x, y in round_rect(-w / 2, w / 2, -h / 2, h / 2, r, 4)]
        for i in range(count):
            p = np.asarray(origin, float) + np.asarray(step, float) * i
            self.cut(target, self.on(p, normal, prof, 0.05, mat, up=up, sink=depth))
        return target

    # -- details

    def screw(self, origin, normal, r=0.02, into=None, mat="steel_dark", socket="hex", spin=0.0):
        """Countersunk screw, flush with the surface; `into` gets a matching recess."""
        n = _unit(normal)
        o = np.asarray(origin, float)
        if into is not None:
            self.cut(into, self.cyl(o - n * r * 0.9, n, r * 1.3, r * 2, "void", sides=32))
        head = self.lathe([(0, 0), (r * 0.98, 0), (r, r * 0.55), (r * 0.82, r * 0.75), (0, r * 0.75)], o - n * r * 0.85, n, mat, 32)
        rot = math.radians(spin)
        hole = ngon(0, 0, r * 0.5, 6, rot) if socket == "hex" else [(x * math.cos(rot) - y * math.sin(rot), x * math.sin(rot) + y * math.cos(rot)) for x, y in ((-r, -r * 0.13), (r, -r * 0.13), (r, r * 0.13), (-r, r * 0.13))]
        self.cut(head, self.on(o - n * r * 0.1, n, hole, r, "void", sink=r * 0.3))
        return head

    def knurl(self, origin, axis, r, length, count=36, depth=0.008, mat="gunmetal_dark", bevel=0.006):
        """Cylinder with straight knurling (grip ribs) around it."""
        n = _unit(axis)
        o = self.cyl(origin, axis, r, length, mat, bevel, sides=count * 4)
        p = self.points(o)
        rel = p - np.asarray(origin, float)
        h = rel @ n
        rad = rel - np.outer(h, n)
        dist = np.linalg.norm(rad, axis=1)
        f = _frame(axis)
        ang = np.arctan2(rad @ f[:, 1], rad @ f[:, 0])
        low = (np.floor(ang / (2 * math.pi) * count * 4 + 1e-6).astype(int) % 4) >= 2
        side = (dist > r * 0.97) & (h > bevel * 0.9) & (h < length - bevel * 0.9)
        k = np.where(low & side, (r - depth) / np.maximum(dist, 1e-9), 1.0)
        self._set_points(o, np.asarray(origin, float) + np.outer(h, n) + rad * k[:, None])
        self._fix(o)
        self._shade(o)
        return o

    def text(self, string, origin, normal, size=0.06, mat="print", up=None, align="CENTER", height=0.0015, spacing=1.1):
        """Printed marking on a surface. Text is mirrored in the left-handed layout: put readable words on a layer
        with `hide_mirrored=True`, or use symbols only."""
        cu = bpy.data.curves.new("text", "FONT")
        cu.body = string
        cu.size = size
        cu.align_x = align
        cu.align_y = "CENTER"
        cu.space_character = spacing
        cu.extrude = height
        tmp = bpy.data.objects.new("text", cu)
        bpy.context.scene.collection.objects.link(tmp)
        dg = bpy.context.evaluated_depsgraph_get()
        me = bpy.data.meshes.new_from_object(tmp.evaluated_get(dg))
        bpy.data.objects.remove(tmp)
        f = _frame(normal, up)
        a = np.empty(len(me.vertices) * 3)
        me.vertices.foreach_get("co", a)
        p = a.reshape(-1, 3) @ f.T + np.asarray(origin, float)
        o = bpy.data.objects.new("text", me)
        bpy.context.scene.collection.objects.link(o)
        o.parent = self.root
        o["nt_layer"] = self.current
        self._set_points(o, p)
        self._fix(o)
        self.paint(o, mat)
        return o

    def wire(self, points, r, mat="rubber", res=8):
        """Round cable through control points (smooth curve)."""
        cu = bpy.data.curves.new("wire", "CURVE")
        cu.dimensions = "3D"
        cu.bevel_depth = r
        cu.bevel_resolution = 5
        cu.resolution_u = res
        s = cu.splines.new("NURBS")
        s.points.add(len(points) - 1)
        for sp, p in zip(s.points, points):
            sp.co = (p[0], p[2], p[1], 1)
        s.use_endpoint_u = True
        s.order_u = 3
        tmp = bpy.data.objects.new("wire", cu)
        bpy.context.scene.collection.objects.link(tmp)
        me = bpy.data.meshes.new_from_object(tmp.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        bpy.data.objects.remove(tmp)
        o = bpy.data.objects.new("wire", me)
        bpy.context.scene.collection.objects.link(o)
        o.parent = self.root
        o["nt_layer"] = self.current
        for p in me.polygons:
            p.use_smooth = True
        return self.paint(o, mat)
