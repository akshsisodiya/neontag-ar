"""One quiet arena scene -> arena.png : round stage, low broken wall and hazy depth behind it. Same camera idea as the figures."""
import bpy,math,sys,random
from mathutils import Vector
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
def mat(n,c,r=.7,e=0,ec=(1,1,1)):
    m=bpy.data.materials.new(n);m.use_nodes=True;b=m.node_tree.nodes['Principled BSDF'];b.inputs['Base Color'].default_value=(*c,1);b.inputs['Roughness'].default_value=r
    if e:b.inputs['Emission Color'].default_value=(*ec,1);b.inputs['Emission Strength'].default_value=e
    return m
def noise(m,s,lo,hi,rl=.35,rh=.7):
    nt=m.node_tree;b=nt.nodes['Principled BSDF'];n=nt.nodes.new('ShaderNodeTexNoise');n.inputs['Scale'].default_value=s;n.inputs['Detail'].default_value=8
    co=nt.nodes.new('ShaderNodeNewGeometry');nt.links.new(co.outputs['Position'],n.inputs['Vector'])
    r=nt.nodes.new('ShaderNodeValToRGB');r.color_ramp.elements[0].position=.35;r.color_ramp.elements[1].position=.7;r.color_ramp.elements[0].color=(*lo,1);r.color_ramp.elements[1].color=(*hi,1)
    nt.links.new(n.outputs['Fac'],r.inputs[0]);nt.links.new(r.outputs[0],b.inputs['Base Color'])
    mr=nt.nodes.new('ShaderNodeMapRange');mr.inputs[3].default_value=rl;mr.inputs[4].default_value=rh;nt.links.new(n.outputs['Fac'],mr.inputs[0]);nt.links.new(mr.outputs[0],b.inputs['Roughness'])
def bev(o,w=.03):
    m=o.modifiers.new('b','BEVEL');m.width=w;m.segments=3
g=mat('ground',(.05,.055,.06),.9);noise(g,.7,(.030,.033,.036),(.060,.066,.071),.7,.95)
d=mat('disc',(.1,.1,.1),.5);noise(d,1.1,(.085,.094,.100),(.125,.137,.145),.42,.62)
seam=mat('seam',(.02,.022,.024),.8);rim=mat('rim',(.16,.175,.185),.45);w=mat('wall',(.09,.1,.108),.8);noise(w,1.5,(.06,.067,.073),(.105,.115,.122),.6,.9)
bpy.ops.mesh.primitive_plane_add(size=80);bpy.context.object.data.materials.append(g)
R=5.2
def cyl(r,z,h,m,v=160,b=.025):
    bpy.ops.mesh.primitive_cylinder_add(radius=r,depth=h,location=(0,0,z-h/2),vertices=v);o=bpy.context.object;o.data.materials.append(m);bev(o,b)
    return o
cyl(R+.55,-.16+.12,.2,w);cyl(R,.0+.12,.2,rim);cyl(R-.13,.004+.12,.2,d)
Z=.125
def ring(r,t,m,z=Z):
    bpy.ops.mesh.primitive_torus_add(major_radius=r,minor_radius=t,major_segments=200,minor_segments=6,location=(0,0,z));o=bpy.context.object;o.scale=(1,1,.12);o.data.materials.append(m)
ring(2.6,.016,seam);ring(4.3,.016,seam)
for i in range(12):   # quiet joints between the plates, none under the front player
    a=math.radians(15+30*i);r0,r1=2.6,5.07
    bpy.ops.mesh.primitive_cube_add(size=1,location=((r0+r1)/2*math.cos(a),(r0+r1)/2*math.sin(a),Z));o=bpy.context.object;o.scale=(r1-r0,.022,.004);o.rotation_euler=(0,0,a);o.data.materials.append(seam)
random.seed(4)
def box(x,y,sx,sy,h,rot=0):
    bpy.ops.mesh.primitive_cube_add(size=1,location=(x,y,h/2-.1));o=bpy.context.object;o.scale=(sx,sy,h);o.rotation_euler=(0,0,rot);bpy.ops.object.transform_apply(scale=True);o.data.materials.append(w);bev(o,.05)
# low cover walls round the stage, far apart, and darker masses behind
for a,l,h in((118,3.2,1.25),(66,2.6,1.0),(92,2.2,.75),(146,2.4,.95),(35,2.6,1.35)):
    t=math.radians(a);box(8.4*math.cos(t),8.4*math.sin(t),l,.55,h,t+math.pi/2)
sky=mat('sky',(.05,.056,.062),.9)
def bld(x,y,sx,h,sy=4):
    bpy.ops.mesh.primitive_cube_add(size=1,location=(x,y,h/2-.1));o=bpy.context.object;o.scale=(sx,sy,h);o.data.materials.append(sky)
for x,y,sx,h in((-26,34,7,9),(-17.5,30,5,6),(-11.5,38,6,12),(-4.6,33,4,5),(2.2,40,5,9),(8.6,32,4.5,6),(14.5,36,5,11),(21,31,6,7),(29,36,6,10),(-34,38,7,8),(-9,52,5,14),(6,55,6,13),(18,54,6,15),(-22,55,7,13)): bld(x,y,sx,h)
lamp=mat('lamp',(1,1,1),.4,2.6,(.86,.94,1));pole=mat('pole',(.10,.11,.12),.5)
for x,y,h in((-10.6,13.5,2.2),(-5.4,18.5,2.2),(5.4,18.5,2.2),(10.6,13.5,2.2)):   # slim light masts round the square
    bpy.ops.mesh.primitive_cylinder_add(radius=.045,depth=h,location=(x,y,h/2));bpy.context.object.data.materials.append(pole)
    bpy.ops.mesh.primitive_cube_add(size=1,location=(x,y-.05,h+.03));o=bpy.context.object;o.scale=(.62,.16,.09);o.data.materials.append(pole)
    bpy.ops.mesh.primitive_cube_add(size=1,location=(x,y-.12,h-.02));o=bpy.context.object;o.scale=(.52,.12,.05);o.data.materials.append(lamp)
wd=bpy.data.worlds.new('w');sc.world=wd;wd.use_nodes=True;bg=wd.node_tree.nodes['Background'];bg.inputs[0].default_value=(.42,.52,.60,1);bg.inputs[1].default_value=.10
def area(loc,to,e,size,c=(1,1,1),sy=None):
    l=bpy.data.lights.new('a','AREA');l.energy=e;l.size=size;l.color=c
    if sy:l.shape='RECTANGLE';l.size_y=sy
    o=bpy.data.objects.new('a',l);bpy.context.collection.objects.link(o);o.location=loc;o.rotation_euler=(Vector(to)-Vector(loc)).to_track_quat('-Z','Y').to_euler()
area((-.6,-3.5,9),(0,.6,0),620,3.2,(1,.97,.94)); area((0,12.5,7.5),(0,1,0),1500,9,(.80,.90,1),2)
area((-5,24,6),(0,40,3),0,1)
# mist
bpy.context.view_layer.use_pass_mist=True;wd.mist_settings.start=11;wd.mist_settings.depth=22
fpx=742.;W,H=844,390;th=math.radians(17)
cam=bpy.data.cameras.new('c');cam.sensor_fit='HORIZONTAL';cam.sensor_width=36;cam.lens=36*fpx/W
OV=1.12; cam.lens=36*fpx/(W*OV)
hc=3.0+.12;o=bpy.data.objects.new('c',cam);bpy.context.collection.objects.link(o)
HZ=36;D=7.6 # stage centre lies a little behind the front player
o.location=(0,-(D+.6),hc);o.rotation_euler=(math.pi/2,0,0);sc.camera=o;cam.shift_y=-(195-HZ)/(W*OV);cam.clip_end=300
sc.render.engine='CYCLES';sc.cycles.samples=int(sys.argv[1]);sc.cycles.use_denoising=True;sc.view_settings.view_transform='Standard'
sc.render.resolution_x=int(W*OV*float(sys.argv[2]));sc.render.resolution_y=int(H*OV*float(sys.argv[2]))
sc.render.image_settings.file_format='OPEN_EXR_MULTILAYER' if 0 else 'PNG'
# mix mist in the compositor-free way: a volume is slow, so save the mist as its own picture through a depth-coloured override
sc.render.filepath=sys.argv[3]+'.png';bpy.ops.render.render(write_still=True)
m=bpy.data.materials.new('mist');m.use_nodes=True;nt=m.node_tree;c=nt.nodes.new('ShaderNodeCameraData');mr=nt.nodes.new('ShaderNodeMapRange');mr.inputs[1].default_value=10;mr.inputs[2].default_value=62;e=nt.nodes.new('ShaderNodeEmission')
nt.links.new(c.outputs['View Z Depth'],mr.inputs[0]);nt.links.new(mr.outputs[0],e.inputs[0]);nt.links.new(e.outputs[0],nt.nodes['Material Output'].inputs[0])
bg.inputs[0].default_value=(1,1,1,1);bg.inputs[1].default_value=1
for x in bpy.data.objects:
    if x.type=='MESH': x.data.materials.clear();x.data.materials.append(m)
sc.cycles.samples=16;sc.view_settings.view_transform='Raw';sc.render.filepath=sys.argv[3]+'-mist.png';bpy.ops.render.render(write_still=True)
