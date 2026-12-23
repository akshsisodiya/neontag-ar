"""Camera maths: the one place that defines the first-person projection. The client only gets its results
(positions in the manifests).

Game space is the authoring space of every helper: x = right, y = up, z = forward (barrel direction), units of about
10 cm. It is left-handed; Blender is right-handed with z up, so game (x, y, z) is stored as Blender (x, z, y).

The Blender camera sits at the origin and looks along game +z. The model is moved in front of it by the placement, so
the lighting rig (fixed to the camera) is the same for every asset.
"""

import math
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Placement:
    """Rotation (radians; yaw about y, then pitch about x, then roll about z) and translation in camera space."""

    yaw: float = 0.0
    pitch: float = 0.0
    roll: float = 0.0
    tx: float = 0.0
    ty: float = 0.0
    tz: float = 0.0


def rotation(pl: Placement) -> np.ndarray:
    """3x3 rotation in game space."""
    c, s = math.cos(pl.yaw), math.sin(pl.yaw)
    yaw = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
    c, s = math.cos(pl.pitch), math.sin(pl.pitch)
    pitch = np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
    c, s = math.cos(pl.roll), math.sin(pl.roll)
    roll = np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])
    return roll @ pitch @ yaw


def place(points, pl: Placement) -> np.ndarray:
    """Model space -> camera space. Accepts one point or an (n, 3) array."""
    return np.asarray(points, float) @ rotation(pl).T + np.array([pl.tx, pl.ty, pl.tz])


def project(points, pl: Placement, focal: float) -> np.ndarray:
    """Model space -> screen, relative to the projection centre, y down; same unit as `focal`."""
    c = np.atleast_2d(place(points, pl))
    z = np.maximum(c[:, 2], 1e-3)
    out = np.stack([focal * c[:, 0] / z, -focal * c[:, 1] / z], axis=1)
    return out[0] if np.ndim(points) == 1 else out


SWAP = np.array([[1, 0, 0], [0, 0, 1], [0, 1, 0]], float)


def blender_matrix(pl: Placement):
    """4x4 placement as a Blender world matrix for objects whose vertices are stored as (x, z, y)."""
    from mathutils import Matrix

    m = np.eye(4)
    m[:3, :3] = SWAP @ rotation(pl) @ SWAP
    m[:3, 3] = SWAP @ np.array([pl.tx, pl.ty, pl.tz])
    return Matrix(m.tolist())


def setup_camera(scene, focal_px: float, width: int, height: int, ppx: float, ppy: float, percent: int = 100):
    """Pin-hole camera whose projection centre is at pixel (ppx, ppy) of a width x height image."""
    import bpy

    data = bpy.data.cameras.new("cam")
    data.sensor_fit = "HORIZONTAL"
    data.sensor_width = 36.0
    data.lens = 36.0 * focal_px / width
    data.shift_x = (width / 2 - ppx) / width
    data.shift_y = (ppy - height / 2) / width
    data.clip_start = 0.01
    data.clip_end = 200
    cam = bpy.data.objects.new("cam", data)
    cam.rotation_euler = (math.pi / 2, 0, 0)  # looks along Blender +y = game +z
    scene.collection.objects.link(cam)
    scene.camera = cam
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = percent
    return cam
