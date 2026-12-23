"""Procedural Graphite material set (ADR-0035): matte, muted, no neon. Everything is generated from noise.

Every opaque material shares one builder: fine roughness variation, slight colour mottling, soft edge highlights from
the Cycles bevel node (which also rounds the shading of boolean cuts), subtle edge wear and dirt in recesses.
"""

import bpy


def srgb(hex_or_rgb) -> tuple:
    """'#RRGGBB' (sRGB) -> linear RGB tuple."""
    if not isinstance(hex_or_rgb, str):
        return tuple(hex_or_rgb)
    h = hex_or_rgb.lstrip("#")
    v = [int(h[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in v)


# name: base colour, metallic, roughness, roughness variation, wear 0..1, bump, extra
SPECS = {
    # Bead-blasted graphite polymer: frames, handguards.
    "polymer": dict(color="#282C30", metallic=0.0, rough=0.58, vary=0.10, wear=0.10, grain=0.25, specular=0.5),
    # Darker polymer for recesses and secondary shells.
    "polymer_dark": dict(color="#1D2023", metallic=0.0, rough=0.64, vary=0.08, wear=0.07, grain=0.25, specular=0.45),
    # Anodised gunmetal: slides, receivers, housings.
    "gunmetal": dict(color="#757D83", metallic=0.85, rough=0.38, vary=0.10, wear=0.35, grain=0.10),
    "gunmetal_dark": dict(color="#373C41", metallic=0.85, rough=0.42, vary=0.10, wear=0.35, grain=0.10),
    # Bare machined metal: screws, barrels, pins, rails.
    "steel": dict(color="#9BA3A9", metallic=1.0, rough=0.30, vary=0.10, wear=0.1, grain=0.05),
    "steel_dark": dict(color="#4B5156", metallic=1.0, rough=0.33, vary=0.10, wear=0.3, grain=0.05),
    # Ceramic-grey armour plates.
    "ceramic": dict(color="#A6ABAD", metallic=0.0, rough=0.42, vary=0.08, wear=0.12, grain=0.05, specular=0.55, coat=0.15),
    "ceramic_dark": dict(color="#7D8387", metallic=0.0, rough=0.44, vary=0.08, wear=0.12, grain=0.05, specular=0.55, coat=0.15),
    # Dark rubber: grips, pads, eyecups. `pattern` adds a moulded texture.
    "rubber": dict(color="#17191B", metallic=0.0, rough=0.78, vary=0.05, wear=0.05, grain=0.5, specular=0.35),
    "grip": dict(color="#1B1E20", metallic=0.0, rough=0.72, vary=0.05, wear=0.06, grain=0.3, specular=0.4, pattern=135.0),
    # Inside of bores, vents and bays.
    "void": dict(color="#08090A", metallic=0.0, rough=0.9, vary=0.0, wear=0.0, grain=0.0, specular=0.2),
    # Printed markings (use sparingly).
    "print": dict(color="#B9C0C4", metallic=0.0, rough=0.6, vary=0.0, wear=0.0, grain=0.0, edge=0.0),
    "print_dark": dict(color="#6F777C", metallic=0.0, rough=0.6, vary=0.0, wear=0.0, grain=0.0, edge=0.0),
}


class Materials:
    def __init__(self, accent: str, seed: int = 0):
        self.accent = accent
        self.seed = seed
        self._cache: dict = {}

    def get(self, name: str):
        """A named material, or 'enamel' / 'lamp' / 'glass' / 'lens' (accent-coloured or optical ones)."""
        if name in self._cache:
            return self._cache[name]
        if name == "enamel":  # painted accent detail, matte
            m = self.custom("enamel", color=self.accent, metallic=0.0, rough=0.45, vary=0.05, wear=0.05, grain=0.0)
        elif name == "lamp":  # small lit status element: reads as lit, never blooms
            m = self.custom("lamp", color=self.accent, metallic=0.0, rough=0.35, vary=0.0, wear=0.0, grain=0.0, emit=0.75)
        elif name == "glass":
            m = self._glass("glass", "#20282B", 0.06)
        elif name == "lens":  # coated optic: dark, with a faint accent reflection
            m = self._glass("lens", self.accent, 0.12)
        else:
            m = self.custom(name, **SPECS[name])
        self._cache[name] = m
        return m

    def custom(self, name, color, metallic=0.0, rough=0.5, vary=0.08, wear=0.1, grain=0.1, specular=0.5, coat=0.0, emit=0.0, pattern=0.0, edge=0.011):
        """Builds a material; asset scripts may use it for one-off variants (keep them muted)."""
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        nt = mat.node_tree
        n, link = nt.nodes, nt.links.new
        n.clear()
        out = n.new("ShaderNodeOutputMaterial")
        bsdf = n.new("ShaderNodeBsdfPrincipled")
        link(bsdf.outputs[0], out.inputs[0])
        base = srgb(color)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Specular IOR Level"].default_value = specular
        if coat:
            bsdf.inputs["Coat Weight"].default_value = coat
            bsdf.inputs["Coat Roughness"].default_value = 0.25
        if emit:
            bsdf.inputs["Emission Color"].default_value = (*base, 1)
            bsdf.inputs["Emission Strength"].default_value = emit

        def math(op, a, b=None, clamp=False):
            m = n.new("ShaderNodeMath")
            m.operation = op
            m.use_clamp = clamp
            for i, v in enumerate((a, b)):
                if v is None:
                    continue
                if isinstance(v, (int, float)):
                    m.inputs[i].default_value = v
                else:
                    link(v, m.inputs[i])
            return m.outputs[0]

        def noise(scale, detail=4.0, w=0.0):
            t = n.new("ShaderNodeTexNoise")
            t.noise_dimensions = "4D"
            t.inputs["Scale"].default_value = scale
            t.inputs["Detail"].default_value = detail
            t.inputs["W"].default_value = w + self.seed
            link(coord, t.inputs["Vector"])
            return t.outputs[0]

        coord = n.new("ShaderNodeTexCoord").outputs["Object"]
        # Rounded shading normal at every hard edge (edge=0 for prints: they are thinner than the radius).
        if edge > 0:
            bev = n.new("ShaderNodeBevel")
            bev.samples = 6
            bev.inputs["Radius"].default_value = edge
        else:
            bev = n.new("ShaderNodeNewGeometry")
        rounded = bev.outputs["Normal"]
        normal = rounded
        if grain or pattern:
            height = noise(130, 2, 3.0)
            if pattern:
                # Moulded diamond texture from two crossed waves.
                sep = n.new("ShaderNodeSeparateXYZ")
                link(coord, sep.inputs[0])
                # Around the part (|x| + depth) against height, so it wraps a rounded grip centred on x = 0.
                around = math("ADD", math("ABSOLUTE", sep.outputs[0]), sep.outputs[1])
                a = math("SINE", math("MULTIPLY", math("ADD", around, sep.outputs[2]), pattern))
                b = math("SINE", math("MULTIPLY", math("SUBTRACT", around, sep.outputs[2]), pattern))
                height = math("ADD", math("MULTIPLY", height, 0.15), math("MULTIPLY", math("MULTIPLY", a, b), 0.8))
            bump = n.new("ShaderNodeBump")
            bump.inputs["Strength"].default_value = 0.55 if pattern else grain * 0.35
            bump.inputs["Distance"].default_value = 0.006 if pattern else 0.004
            link(height, bump.inputs["Height"])
            link(rounded, bump.inputs["Normal"])
            normal = bump.outputs[0]
        link(normal, bsdf.inputs["Normal"])

        blotch = noise(3.2, 5, 7.0)
        fine = noise(22, 4, 1.0)
        var = math("SUBTRACT", math("ADD", math("MULTIPLY", blotch, 0.65), math("MULTIPLY", fine, 0.35)), 0.5)
        link(math("ADD", math("MULTIPLY", var, vary * 3.2), rough, clamp=True), bsdf.inputs["Roughness"])

        mix = n.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.inputs["A"].default_value = (*[c * 0.86 for c in base], 1)
        mix.inputs["B"].default_value = (*[min(1, c * 1.14) for c in base], 1)
        link(math("ADD", math("MULTIPLY", var, 2.0), 0.5, clamp=True), mix.inputs["Factor"])
        colour = mix.outputs["Result"]
        if wear > 0:
            # Edge mask: where the rounded normal leaves the face normal, broken up by noise.
            geo = n.new("ShaderNodeNewGeometry")
            dot = n.new("ShaderNodeVectorMath")
            dot.operation = "DOT_PRODUCT"
            link(rounded, dot.inputs[0])
            link(geo.outputs["Normal"], dot.inputs[1])
            edge_mask = math("MULTIPLY", math("SUBTRACT", 0.985, dot.outputs["Value"]), 14.0, clamp=True)
            broken = math("MULTIPLY", math("SUBTRACT", noise(9, 6, 11.0), 0.36), 3.4, clamp=True)
            mask = math("MULTIPLY", math("MULTIPLY", edge_mask, broken), wear)
            worn = n.new("ShaderNodeMix")
            worn.data_type = "RGBA"
            worn.inputs["B"].default_value = (*srgb("#A9B0B5"), 1)
            link(colour, worn.inputs["A"])
            link(mask, worn.inputs["Factor"])
            colour = worn.outputs["Result"]
            # Dirt gathers in recesses.
            ao = n.new("ShaderNodeAmbientOcclusion")
            ao.samples = 6
            ao.inputs["Distance"].default_value = 0.09
            dirt = n.new("ShaderNodeMix")
            dirt.data_type = "RGBA"
            dirt.blend_type = "MULTIPLY"
            dirt.inputs["Factor"].default_value = 1.0
            k = math("ADD", math("MULTIPLY", math("POWER", ao.outputs["AO"], 1.6), 0.62), 0.38)
            comb = n.new("ShaderNodeCombineColor")
            for i in range(3):
                link(k, comb.inputs[i])
            link(colour, dirt.inputs["A"])
            link(comb.outputs[0], dirt.inputs["B"])
            colour = dirt.outputs["Result"]
        link(colour, bsdf.inputs["Base Color"])
        return mat

    def _glass(self, name, tint, amount):
        """Opaque-looking dark glass (never transparent: the sprite must not show the camera through it)."""
        c = srgb(tint)
        dark = tuple(0.012 + amount * 0.35 * v for v in c)
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        b = next(x for x in mat.node_tree.nodes if x.type == "BSDF_PRINCIPLED")
        b.inputs["Base Color"].default_value = (*dark, 1)
        b.inputs["Roughness"].default_value = 0.08
        b.inputs["Specular IOR Level"].default_value = 0.8
        b.inputs["Coat Weight"].default_value = 1.0
        b.inputs["Coat Roughness"].default_value = 0.03
        b.inputs["Coat Tint"].default_value = (*[0.5 + 0.5 * v for v in c], 1)
        return mat
