"""The one lighting rig, fixed to the camera: large soft key from the upper left, cool rim from the right and behind,
a long top strip that draws a highlight along the barrel axis, weak fill. The world is a dark studio gradient, so
metal has something to reflect. No HDRIs."""



import bpy
from mathutils import Vector


def _area(scene, name, loc, target, size, size_y, power, color):
    """`loc` / `target` in game camera space (x right, y up, z forward)."""
    d = bpy.data.lights.new(name, "AREA")
    d.shape = "RECTANGLE"
    d.size, d.size_y = size, size_y
    d.energy = power
    d.color = color
    o = bpy.data.objects.new(name, d)
    p = Vector((loc[0], loc[2], loc[1]))
    t = Vector((target[0], target[2], target[1]))
    o.location = p
    o.rotation_euler = (t - p).to_track_quat("-Z", "Y").to_euler()
    o.visible_camera = False
    scene.collection.objects.link(o)
    return o


def setup(scene, centre, scale: float = 1.0, gain: float = 1.0):
    """`centre`: middle of the asset in camera space; `scale`: its rough radius relative to a gun (about 1.2 units)."""
    cx, cy, cz = centre
    s = scale

    def at(x, y, z):
        return (cx + x * s, cy + y * s, cz + z * s)

    k = gain * s * s
    aim = (cx, cy, cz)
    # Key: big softbox, upper left, a little behind the camera so it also lights rear plates.
    _area(scene, "key", at(-2.6, 3.4, -2.6), aim, 2.6 * s, 2.6 * s, 330 * k, (1.0, 0.975, 0.94))
    # Top strip along the barrel: the long machined highlight.
    _area(scene, "strip", at(0.5, 3.2, 1.6), aim, 0.7 * s, 4.5 * s, 120 * k, (0.95, 0.98, 1.0))
    # Card far ahead and above: what the top planes mirror at this shallow view angle, as a soft gradient.
    _area(scene, "ahead", at(-0.6, 2.7, 5.6), aim, 4.5 * s, 1.5 * s, 150 * k, (0.96, 0.98, 1.0))
    # Cool rim from the right / far side: separates the silhouette from dark clothing.
    _area(scene, "rim", at(3.4, 1.0, 1.6), aim, 1.0 * s, 3.0 * s, 210 * k, (0.80, 0.91, 1.0))
    # Low fill from the left: keeps the visible left flank readable.
    _area(scene, "fill", at(-3.4, -0.6, 0.2), aim, 2.6 * s, 2.2 * s, 50 * k, (0.90, 0.95, 1.0))
    # Small frontal card: a soft sheen on the rear plate.
    _area(scene, "card", at(0.9, 0.3, -3.2), aim, 0.9 * s, 1.6 * s, 26 * k, (1.0, 0.98, 0.95))

    world = bpy.data.worlds.new("studio")
    scene.world = world
    world.use_nodes = True
    n, link = world.node_tree.nodes, world.node_tree.links.new
    n.clear()
    out = n.new("ShaderNodeOutputWorld")
    bg = n.new("ShaderNodeBackground")
    geo = n.new("ShaderNodeTexCoord")
    sep = n.new("ShaderNodeSeparateXYZ")
    ramp = n.new("ShaderNodeValToRGB")
    link(geo.outputs["Generated"], sep.inputs[0])
    mr = n.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = -1
    link(sep.outputs[2], mr.inputs["Value"])
    link(mr.outputs[0], ramp.inputs[0])
    e = ramp.color_ramp.elements
    e[0].position, e[0].color = 0.25, (0.012, 0.012, 0.013, 1)
    e[1].position, e[1].color = 1.0, (0.34, 0.37, 0.40, 1)
    mid = e.new(0.52)
    mid.color = (0.075, 0.082, 0.09, 1)
    link(ramp.outputs[0], bg.inputs[0])
    bg.inputs[1].default_value = 0.9 * gain
    link(bg.outputs[0], out.inputs[0])

