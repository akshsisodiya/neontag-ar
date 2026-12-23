"""Declares an asset: its camera, layers and animation. Converted to the client manifest by render.py.

All distances in the manifest are fractions of the reference size ("ref units"): 1 = gunReferenceSize() for guns, or
the size the caller passes for props. Screen y points down; the origin is the projection centre for guns (drawn at the
screen centre) and the model origin for props."""

from dataclasses import dataclass, field

import numpy as np

from .view import Placement, place, project


@dataclass
class Key:
    at: float
    move: tuple = (0, 0, 0)
    screen: tuple = (0, 0)
    rot: float = 0.0
    alpha: float = 1.0
    ease: str = "linear"


def key(at, move=(0, 0, 0), screen=(0, 0), rot=0.0, alpha=1.0, ease="linear") -> Key:
    """One animation key.

    at      fire / idle tracks: milliseconds; reload track: progress 0..1
    move    movement in model units (projected through the camera: gives the screen offset and the perspective scale)
    screen  extra screen offset in ref units (x right, y down)
    rot     rotation about the layer pivot (radians, clockwise positive as in canvas)
    ease    how to arrive at this key: linear | in | out | inout | hold (jump to this key when it is reached)
    """
    return Key(at, tuple(move), tuple(screen), rot, alpha, ease)


@dataclass
class Layer:
    """A sprite layer. Order in Asset.layers = draw order (first = bottom)."""

    name: str
    # Rotation / scale centre in model space (defaults to the asset's grip / origin).
    pivot: tuple | None = None
    # Opacity when no track is active; 0 for parts that only appear in an animation.
    rest: float = 1.0
    fire: list = field(default_factory=list)
    reload: list = field(default_factory=list)
    # Loop: played continuously (not with reduced motion); its last key is the period.
    idle: list = field(default_factory=list)
    # True: rendered alone, not cut by other layers and absent from their renders (free-flying copies).
    standalone: bool = False
    # False: this part throws no shadow / occlusion on the other layers (use it when lifting it off must not leave a
    # black hole, e.g. a cell that leaves a lit bay).
    shadow: bool = True
    # Not drawn in the left-handed (mirrored) layout: readable text.
    hide_mirrored: bool = False
    # Prop only: number of frames; the asset's pose(kit, layer, frame) is called before each one. Exported as a sheet.
    frames: int = 1
    # `rot` turns the part about its own barrel-parallel axis (a disc facing the player stays a foreshortened disc)
    # instead of about the line of sight.
    disc: bool = False


@dataclass
class Pose:
    """How the whole gun moves at the bottom of the reload (fractions of the reference size, radians)."""

    dip_x: float = 0.06
    dip_y: float = 0.34
    rot: float = -0.42


@dataclass
class Swap:
    """The loose energy cell of a reload, for the engine's smoke and sparks. `layer` = where it sits (its pivot); `out` /
    `into` = reload progress at which the old one leaves (None: the model shows that itself, no smoke) and the new one
    locks in."""

    layer: str
    out: float | None
    into: float


@dataclass
class Asset:
    id: str
    accent: str
    placement: Placement
    focal: float
    layers: list
    points: dict
    kind: str = "gun"
    pose: Pose | None = None
    swap: Swap | None = None
    ref_px: int = 640
    quality: int = 93
    seed: int = 1
    light_scale: float = 1.0
    light_gain: float = 1.0
    light_centre: tuple | None = None

    def to_ref(self, p) -> np.ndarray:
        return project(np.asarray(p, float), self.placement, self.focal)

    def track(self, layer: Layer, keys) -> list:
        """Keys -> [at, dx, dy, rot, scale, alpha, ease] rows."""
        pivot = np.asarray(self.pivot(layer), float)
        p0 = self.to_ref(pivot)
        z0 = place(pivot, self.placement)[2]
        rows = []
        for k in keys:
            q = pivot + np.asarray(k.move, float)
            d = self.to_ref(q) - p0
            scale = z0 / place(q, self.placement)[2]
            rows.append([k.at, round(float(d[0] + k.screen[0]), 4), round(float(d[1] + k.screen[1]), 4), round(k.rot, 4), round(float(scale), 4), k.alpha, k.ease])
        return rows

    def disc_plane(self, layer: Layer) -> list:
        """[a, b, c, d]: how the model's x / y plane at the pivot appears on the screen, scaled to area 1."""
        p = np.asarray(self.pivot(layer), float)
        e = 1e-4
        u = (self.to_ref(p + (e, 0, 0)) - self.to_ref(p - (e, 0, 0))) / (2 * e)
        v = (self.to_ref(p - (0, e, 0)) - self.to_ref(p + (0, e, 0))) / (2 * e)
        k = abs(u[0] * v[1] - u[1] * v[0]) ** 0.5
        return [round(float(x / k), 5) for x in (*u, *v)]

    def pivot(self, layer: Layer):
        return layer.pivot if layer.pivot is not None else self.points.get("grip", (0, 0, 0))


def Gun(id, accent, muzzle, grip, layers, placement=None, focal=1.7, pose=None, swap=None, **kw) -> Asset:
    """First-person weapon. `muzzle` (tracer origin) and `grip` (recoil pivot) in model space."""
    placement = placement or Placement(-0.12, 0.06, 0.06, 0.78, -1.02, 2.5)
    points = {"muzzle": muzzle, "grip": grip, **kw.pop("points", {})}
    return Asset(id, accent, placement, focal, layers, points, "gun", pose or Pose(), swap, **kw)


def Prop(id, accent, layers, units=2.0, distance=9.0, yaw=0.0, pitch=0.0, roll=0.0, points=None, **kw) -> Asset:
    """World object (drone, crystal, effect), drawn centred on its model origin. `units`: model units per reference
    size (e.g. the full width of the drone); `distance`: camera distance in model units (larger = flatter)."""
    pl = Placement(yaw, pitch, roll, 0, 0, distance)
    kw.setdefault("ref_px", 256)
    return Asset(id, accent, pl, distance / units, layers, points or {}, "prop", **kw)
