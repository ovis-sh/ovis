"""
Renders one picture of the home page's meadow (ovis-site/assets/world/), in Blender 4.5:

    blender -b -t 16 --python scripts/site/wool.py -- <out> <sheep|cloud|pompom|fence|far|mid|near|front>

Each picture is lit by five lamps in five light groups and written as one EXR per lamp, to <out>/<picture>/, for
scripts/site/pack.py to pack: the page mixes the lamps itself (ovis-site/assets/world.js). All eight take about two
minutes side by side on 80 threads.
"""
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

out, name = sys.argv[sys.argv.index("--") + 1:][:2]
W, OVER = 20.0, 1.2  # a ridge repeats after W units; OVER more are drawn, to blend the seam away
# hills: centre x, centre y, half width, half depth, height; ppu: pixels a unit
RIDGES = {
    "far": dict(high=3.0, tilt=9, hair=(.050, .0040), n=2600, kids=60, ppu=62, hills=[(1.2, 0, 3.4, 2.4, 1.25), (6.4, .3, 2.6, 2.4, .85), (10.8, 0, 3.6, 2.4, 1.6), (15.2, .2, 2.7, 2.4, 1.0), (18.6, .4, 2.2, 2.4, .8)]),
    "mid": dict(high=3.6, tilt=11, hair=(.075, .0048), n=3600, kids=64, ppu=72, hills=[(3.6, 0, 3.8, 2.6, 1.55), (9.4, .3, 2.7, 2.4, .95), (13.7, 0, 3.5, 2.6, 1.75), (18.7, .3, 2.6, 2.4, 1.05)]),
    "near": dict(high=4.2, tilt=13, hair=(.105, .0056), n=5200, kids=70, ppu=92, hills=[(.8, 0, 3.6, 2.8, 1.35), (7.2, .1, 4.2, 2.8, 2.0), (13.3, .4, 2.8, 2.6, 1.0), (17.0, .1, 3.0, 2.8, 1.45)]),
    "front": dict(high=4.6, tilt=15, hair=(.140, .0062), n=7600, kids=76, ppu=112, hills=[(4.4, 0, 5.0, 3.0, 1.55), (10.9, .3, 3.4, 2.8, .95), (16.0, 0, 4.6, 3.0, 1.75)]),
}
SIZE = {"sheep": (1024, 72), "cloud": (512, 64), "pompom": (320, 48), "fence": (384, 48)}  # pixels a side, samples

bpy.ops.wm.read_factory_settings(use_empty=True)
scene, layer = bpy.context.scene, bpy.context.view_layer
scene.render.engine, scene.cycles.device = "CYCLES", "CPU"
scene.cycles.use_adaptive_sampling = scene.cycles.use_denoising = False
scene.cycles.max_bounces, scene.cycles.diffuse_bounces, scene.cycles.transmission_bounces = 6, 4, 4
scene.render.film_transparent = True
scene.view_settings.view_transform = "Raw"
scene.cycles_curves.shape = "RIBBONS"


def material(translucent, mask=None):
    """White wool: light passes through it a little. `mask` names the part it is, in a pass of its own."""
    made = bpy.data.materials.new(mask or "wool")
    made.use_nodes = True
    tree = made.node_tree
    tree.nodes.clear()
    end, mix = tree.nodes.new("ShaderNodeOutputMaterial"), tree.nodes.new("ShaderNodeMixShader")
    mix.inputs[0].default_value = translucent
    for slot, kind in ((1, "ShaderNodeBsdfDiffuse"), (2, "ShaderNodeBsdfTranslucent")):
        part = tree.nodes.new(kind)
        part.inputs[0].default_value = (.82, .82, .82, 1)
        tree.links.new(part.outputs[0], mix.inputs[slot])
    tree.links.new(mix.outputs[0], end.inputs[0])
    for part in ("face", "ear") if name == "sheep" else ():
        value = tree.nodes.new("ShaderNodeOutputAOV")
        value.aov_name = part
        value.inputs["Value"].default_value = float(part == mask)
    return made


def fur(thing, look, parents, children, length, radius, curl=None, rough=.02, seed=1):
    thing.data.materials.clear()
    thing.data.materials.append(look)
    bpy.context.view_layer.objects.active = thing
    thing.modifiers.new("fur", "PARTICLE_SYSTEM")
    system = thing.particle_systems[-1]
    system.seed, hair = seed, system.settings
    hair.type, hair.use_advanced_hair, hair.distribution, hair.use_even_distribution = "HAIR", True, "RAND", True
    hair.count, hair.hair_length, hair.hair_step, hair.render_step = parents, length, 4, 5
    hair.brownian_factor, hair.factor_random = 0, .03 if curl else .01
    hair.child_type, hair.rendered_child_count, hair.child_percent = "INTERPOLATED", children, 0
    hair.child_length, hair.child_length_threshold = 1, .4
    hair.clump_factor, hair.clump_shape = .55 if curl else .1, .15
    hair.roughness_1, hair.roughness_1_size, hair.roughness_2, hair.roughness_2_size, hair.roughness_endpoint = rough, .4, rough * .8, .3, rough * .7
    if curl:
        hair.kink, hair.kink_shape, hair.kink_amplitude_clump = "CURL", .1, .4
        hair.kink_amplitude, hair.kink_frequency = curl
    hair.root_radius, hair.tip_radius, hair.radius_scale, hair.shape = 1, .35, radius, 0
    hair.material = 1
    return hair


def at(x, y, depth=0.0):
    """A point of the owner's drawing (640 units a side, y down); 100 of its units are one here."""
    return Vector(((x - 320) / 100, depth, (320 - y) / 100))


def ball(place, scale, turn=0.0, detail=5):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=detail, radius=1, location=place)
    made = bpy.context.object
    made.scale, made.rotation_euler = scale, (0, turn, 0)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    bpy.ops.object.shade_smooth()
    return made


def one(balls, voxel):
    bpy.ops.object.select_all(action="DESELECT")
    for each in balls:
        each.select_set(True)
    bpy.context.view_layer.objects.active = balls[0]
    bpy.ops.object.join()
    made = bpy.context.object
    remesh, smooth = made.modifiers.new("remesh", "REMESH"), made.modifiers.new("smooth", "SMOOTH")
    remesh.mode, remesh.voxel_size, smooth.factor, smooth.iterations = "VOXEL", voxel, .5, 1
    bpy.ops.object.convert(target="MESH")
    bpy.ops.object.shade_smooth()
    return bpy.context.object


def animal():
    """The sheep on its drawn outline: eight lobes, a forelock of curls, the face and the ears. Its eyes the page draws."""
    lobes = [((322, 201), 111), ((196, 232), 86), ((445, 232), 86), ((158, 334), 89), ((483, 334), 89), ((197, 425), 84), ((444, 425), 84), ((321, 437), 115)]
    body = one([ball(at(x, y, .05 * abs(x - 320) / 100), [r / 100 - .062] * 3) for (x, y), r in lobes] + [ball(at(320, 322, .35), (1.80, .62, 1.45))], .03)
    curls = [(229, 238, .40, -1.22), (325, 224, .52, -1.30), (415, 238, .40, -1.22), (262, 188, .42, -.98), (384, 188, .42, -.98)]
    lock = one([ball(at(x, y, depth), (r * 1.08, r * .8, r)) for x, y, r, depth in curls], .028)
    face = ball(at(320.5, 324, -.98), (1.20, .60, 1.04), detail=6)
    ears = [ball(at(320.5 + side * 158, 303, -1.16), (.49, .20, .295), turn=side * math.radians(43)) for side in (-1, 1)]
    wool = material(.34)
    fur(body, wool, 8200, 46, .105, .0054, (.036, 2.2), .016, 3)
    fur(lock, wool, 2600, 46, .098, .0052, (.034, 2.2), .016, 7)
    fur(face, material(.18, "face"), 5600, 38, .022, .0038, None, .007, 5)
    skin = material(.22, "ear")
    for i, each in enumerate(ears):
        fur(each, skin, 1500, 34, .036, .0038, None, .010, 9 + i)


def puff():
    """A drift of the same wool for a cloud, or one round ball of it for the sun and the moon."""
    if name == "pompom":
        balls = [ball(at(320, 320), (2, 1.8, 2)), ball(at(320, 320, .2), (1.9, 1, 1.9))]
    else:
        drift = [(112, 372, 52, 0), (196, 330, 74, .1), (300, 292, 92, 0), (400, 318, 80, .15), (486, 352, 62, 0), (556, 386, 42, .1), (250, 384, 66, -.3), (352, 388, 72, -.35), (440, 392, 58, -.3), (160, 396, 46, -.2)]
        balls = [ball(at(x, y, depth), (r / 100, r / 100 * .9, r / 100)) for x, y, r, depth in drift] + [ball(at(320, 372, .2), (2, .5, .42))]
    fur(one(balls, .03), material(.34), 5740 if name == "pompom" else 6560, 46, .105, .0054, (.036, 2.2), .016, 3)


def fence():
    wood = bpy.data.materials.new("wood")
    wood.use_nodes = True
    tree, paint = wood.node_tree, wood.node_tree.nodes["Principled BSDF"]
    paint.inputs["Base Color"].default_value, paint.inputs["Roughness"].default_value = (.82, .82, .82, 1), .75
    where, stretch, grain, bump = (tree.nodes.new(kind) for kind in ("ShaderNodeTexCoord", "ShaderNodeMapping", "ShaderNodeTexNoise", "ShaderNodeBump"))
    stretch.inputs["Scale"].default_value = (9, 9, .6)
    grain.inputs["Scale"].default_value, grain.inputs["Detail"].default_value = 3, 6
    bump.inputs["Strength"].default_value, bump.inputs["Distance"].default_value = .35, .03
    for a, b in ((where.outputs["Object"], stretch.inputs[0]), (stretch.outputs[0], grain.inputs["Vector"]), (grain.outputs[0], bump.inputs["Height"]), (bump.outputs[0], paint.inputs["Normal"])):
        tree.links.new(a, b)
    right = math.radians(90)
    for place, length, radius, turn in (((-.78, 0, 0), 2.5, .15, .03), ((.78, 0, 0), 2.5, .15, -.04), ((0, -.17, .52), 2.55, .105, right + .035), ((0, -.17, -.12), 2.55, .105, right - .025)):
        bpy.ops.mesh.primitive_cylinder_add(vertices=40, radius=radius, depth=length, location=place, rotation=(0, turn, 0))
        bar = bpy.context.object
        edge = bar.modifiers.new("edge", "BEVEL")
        edge.width, edge.segments, edge.limit_method = radius * .75, 6, "ANGLE"
        bpy.ops.object.shade_smooth()
        bar.data.materials.append(wood)


def ridge(shape):
    """Hills that repeat after W units, seen from a little above."""
    def height(x, y):
        total = np.zeros_like(x)
        for cx, cy, ax, ay, high in shape["hills"]:
            total += (high * np.exp(-(((x - cx + W / 2) % W - W / 2) / ax) ** 2 - ((y - cy) / ay) ** 2) + 1e-4) ** 6
        z = total ** (1 / 6)
        for waves, size, phase in ((3, .05, .4), (5, .035, 1.9), (9, .018, 4.1)):
            z += size * np.sin(2 * math.pi * waves * x / W + phase + y * .9)
        return z - .10 * np.maximum(-y - 1, 0) ** 1.35

    wide, nx, ny = W + OVER, 1100, 150
    x, y = np.meshgrid(np.linspace(-1.5, wide + 1.5, nx), np.linspace(-7.5, 3, ny))
    i = np.arange(nx * ny).reshape(ny, nx)
    mesh = bpy.data.meshes.new("ridge")
    mesh.from_pydata(np.stack([x, y, height(x, y)], -1).reshape(-1, 3).tolist(), [], np.stack([i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]], -1).reshape(-1, 4).tolist())
    for face in mesh.polygons:
        face.use_smooth = True
    thing = bpy.data.objects.new("ridge", mesh)
    scene.collection.objects.link(thing)
    long, radius = shape["hair"]
    hair = fur(thing, material(.30), shape["n"], shape["kids"], long, radius, (long * .32, 2.2), .035, 11)
    hair.hair_step, hair.render_step, hair.factor_random, hair.child_length_threshold = 3, 4, .022, 0
    hair.clump_factor, hair.clump_shape, hair.kink_shape, hair.kink_amplitude_clump, hair.tip_radius = .35, .2, 0, .5, .3
    hair.roughness_1_size, hair.roughness_2, hair.roughness_2_size, hair.roughness_endpoint = .5, .045, .25, .035
    tilt, high = math.radians(shape["tilt"]), shape["high"]
    crest = max(hill[-1] for hill in shape["hills"]) + .32
    up, back = Vector((0, math.sin(tilt), math.cos(tilt))), Vector((0, -math.cos(tilt), math.sin(tilt)))
    return Vector((wide / 2, 0, 0)) + up * (crest * math.cos(tilt) - high / 2) + back * 60, tilt, wide


def lamp(group, azimuth, elevation, strength, softness):
    """`azimuth`: 0 is behind the viewer, 90 the right, 180 behind the wool."""
    light = bpy.data.lights.new(group, "SUN")
    light.energy, light.angle = strength, math.radians(softness)
    thing = bpy.data.objects.new(group, light)
    a, e = math.radians(azimuth), math.radians(elevation)
    thing.rotation_euler = Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e))).to_track_quat("Z", "Y").to_euler()
    scene.collection.objects.link(thing)
    layer.lightgroups.add(name=group)
    thing.lightgroup = group


hill = RIDGES.get(name)
if hill:
    place, tilt, across = ridge(hill)
    scene.render.resolution_x, scene.render.resolution_y = round(across * hill["ppu"]), round(hill["high"] * hill["ppu"])
    scene.cycles.samples = 48 if hill["ppu"] < 80 else 56
else:
    {"sheep": animal, "fence": fence}.get(name, puff)()
    place, tilt, across = Vector((0, -20, 0)), 0.0, 2.9 if name == "fence" else 6.4
    scene.render.resolution_x = scene.render.resolution_y = SIZE[name][0]
    scene.cycles.samples = SIZE[name][1]
eye = bpy.data.cameras.new("eye")
eye.type, eye.sensor_fit, eye.ortho_scale, eye.clip_end = "ORTHO", "HORIZONTAL", across, 200
camera = bpy.data.objects.new("eye", eye)
camera.location, camera.rotation_euler = place, (math.radians(90) - tilt, 0, 0)
scene.collection.objects.link(camera)
scene.camera = camera

lamp("L", -78, 24, 3.2, 9)
lamp("T", *((-14, 62, 3.2, 14) if hill else (-20, 44, 3.2, 16)))
lamp("R", 78, 24, 3.2, 9)
lamp("B", 172, 34, 4.2, 10)
sky = bpy.data.worlds.new("sky")
scene.world, sky.use_nodes = sky, True
sky.node_tree.nodes["Background"].inputs[0].default_value = (1, 1, 1, 1)
layer.lightgroups.add(name="A")
sky.lightgroup = "A"

passes = ["Combined_L", "Combined_T", "Combined_R", "Combined_B", "Combined_A", "Alpha"]
for part in ("face", "ear") if name == "sheep" else ():
    value = layer.aovs.add()
    value.name, value.type = part, "VALUE"
    passes.append(part)
layer.cycles.denoising_store_passes = True
scene.use_nodes = True
tree = scene.node_tree
tree.nodes.clear()
drawn, files, whole = tree.nodes.new("CompositorNodeRLayers"), tree.nodes.new("CompositorNodeOutputFile"), tree.nodes.new("CompositorNodeComposite")
tree.links.new(drawn.outputs["Image"], whole.inputs[0])
files.base_path = str(Path(out).resolve() / name)
files.format.file_format, files.format.color_depth, files.format.color_mode = "OPEN_EXR", "16", "RGBA"
files.file_slots.clear()
for each in passes:
    files.file_slots.new(each.removeprefix("Combined_") + "_")
    source = drawn.outputs[each]
    if each.startswith("Combined"):
        clean = tree.nodes.new("CompositorNodeDenoise")
        for a, b in ((source, "Image"), (drawn.outputs["Denoising Normal"], "Normal"), (drawn.outputs["Denoising Albedo"], "Albedo")):
            tree.links.new(a, clean.inputs[b])
        source = clean.outputs[0]
    tree.links.new(source, files.inputs[-1])
scene.render.filepath = str(Path(out).resolve() / name / "whole.png")
bpy.ops.render.render(write_still=True)
