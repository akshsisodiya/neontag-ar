import numpy as np, math
import toy as K
smin,smax,ell,cap,ss,mesh,tube,mat,lin=K.smin,K.smax,K.ell,K.cap,K.ss,K.mesh,K.tube,K.mat,K.lin
def az(P): return np.degrees(np.arctan2(np.abs(P[0]),-P[1]))
SHORT=([0,30,50,62,74,86,100,116,140,180],[.262,.27,.235,.10,-.07,.03,.10,-.12,-.30,-.33])
def line(P,t=SHORT,dz=0): return (np.interp(az(P),t[0],t[1])+dz-P[2]).astype(np.float32)
def cur(P,f=46): # small sculpted curls
    x,y,z=P; return np.sin(f*x+1.3*np.sin(f*.5*z))*np.sin(f*y+1.1*np.sin(f*.5*x))*np.sin(f*z+1.2*np.sin(f*.5*y))
def ridge(a): return 1-np.abs(np.sin(a))   # sharp valley between two locks
LO=(-.72,-.78,-.66);HI=(.72,.72,.80)
def add(c,f,m=None,lo=LO,hi=HI,name='hair',h=None): return mesh(name,f,lo,hi,h or c['h'],m or c['hairM'],None,c['HD'])
def glasses(c,shape,col,r=.105,w=.0125):
    m=mat('gl',col,.3,coat=.6);ex,ez,sy=c['ex'],c['ez'],c['sy'];ny=c['ny']
    for s in (-1,1):
        t=np.linspace(0,2*math.pi,33)[:-1]; e=shape
        X=np.sign(np.cos(t))*np.abs(np.cos(t))**(2/e)*r*1.18; Z=np.sign(np.sin(t))*np.abs(np.sin(t))**(2/e)*r*(1.02 if e<3 else .88)
        yc=ny-.050; pts=np.stack([s*(ex+.008)+X,yc+.16*(np.abs(s*(ex+.008)+X))**2*2.2,ez-.008+Z],1); tube('rim',pts,w,m,c['HD'],cyc=True)
        xo=ex+.008+r*1.18; yo=yc+.16*xo*xo*2.2; W=c['W0']
        tube('arm',np.array([(s*xo,yo,ez+.035),(s*(xo+.05),yo+.03,ez+.04),(s*(W+.012),-.20,ez+.04),(s*(W+.022),-.05,ez+.035),(s*(W+.0),.06,ez+.02)]),w*.9,m,c['HD'])
    xi=ex+.008-r*1.18; tube('bridge',np.array([(-xi-.004,ny-.049,ez+.02),(-xi*.5,ny-.062,ez+.037),(xi*.5,ny-.062,ez+.037),(xi+.004,ny-.049,ez+.02)]),w*.95,m,c['HD'])
def beard(c,th=.05,m=None,tex=1):
    b,mw,MZ,lz,sm,HL=c['chinf'],c['mw'],c['MZ'],c['lipz'],c['sm'],c['HL']
    cz=MZ-(.030 if sm else .010); ax,az_=mw*1.12,(.070 if sm else .046)
    def f(P):
        x,y,z=P;a=np.abs(x)
        up=np.interp(a,[0,.09,.17,.25,.33,.40,.6],[MZ+.03,MZ+.05,MZ+.035,MZ+.055,-.165,-.06,-.03]).astype(np.float32)
        q=np.sqrt((x/ax)**2+((z-cz-(.36 if sm else .38)*x*x/mw)/az_)**2)
        t=th*(1.0-.35*ss(.20,.42,a))*(1-.55*ss(-.24,-.04,z))*(.30+.70*ss(1.0,2.3,q))+.35*th*ss(-HL+.16,-HL+.02,z)
        g=b(P)-t+tex*.0032*np.sin(46*a+10*z)*ss(1.2,2,q)
        g=smax(g,(z-up)*.8,.022); g=smax(g,y-.02,.03)
        return smax(g,-np.maximum((q-1)*.05,y+.2),.012)
    add(c,f,m,(-.6,-.74,-.72),(.6,.2,.12),'beard',c['h']*.85)
    moust(c,m,.0225,mw*1.10,-.004 if not sm else .012,True)
def moust(c,m=None,r=.026,w=.125,drop=.045,low=False):
    MZ,sy=c['MZ'],c['sy'];sm0=c['sm'] or not low;up=.010 if c['sm'] else 0
    ys=lambda x,z:float(sy(x,z,c['chinf'])[0])-.020*(1-(x/w)**2)-.006
    zt=MZ+(.060 if not low else .070)+up
    A=[(.014,zt+.004),(w*.55,zt-.006),(w,zt-drop)]
    pts=[(x,ys(x,z)-.006,z) for x,z in A]
    def f(P):
        X=(np.abs(P[0]),P[1],P[2]); g=smin(cap(X,pts[0],pts[1],r*.95,r*1.05),cap(X,pts[1],pts[2],r*1.05,r*.6),.012); return g+.0020*np.sin(80*X[0]+34*P[2])
    add(c,f,m,(-.26,-.62,MZ-.10),(.26,-.3,MZ+.16),'moust',.006)
# ---------- the ten heads of hair
def h_waves(c):   # chin-long wavy hair, side parting
    def f(P):
        x,y,z=P; wv=.020*np.sin(17*z+2.2*np.sign(x)+5*y)*ss(.25,-.1,z)
        o=ell((x-.0,y,z),(0,.045,.02),(.555,.53,.565)); o=smin(o,ell((np.abs(x),y,z),(.40,.02,-.27),(.155,.30,.20)),.10)
        an=np.arctan2(y+.1,x-.10); lk=.016*ridge(5.2*an+5*z)**3*ss(-.45,.1,z)+.018*ridge(9*np.arctan2(x,-y-.0)+4*np.sin(5*z))**3*ss(.3,.0,z)
        o=o+lk+wv
        # face opening, higher on the parting side
        cx=.03; top=.31-.065*np.clip(-(x-.10)/.35,-1,1)*1.0-1.3*np.clip(np.abs(x-.10)-.12,0,1)**2
        side=.345+.035*np.sin(12*z+1)+.04*ss(-.2,-.4,z)
        q=np.maximum(np.abs(x)-side,(z-top)*.8); o=smax(o,-np.maximum(q,(y+.12)),.03)
        return smax(o,-ell(P,(0,-.02,-.62),(.20,.30,.26)),.03)
    add(c,f)
def curls(c,f,n,size,keep,seed=3):
    '''small regular spiral curls set on the surface f (one shared mesh)'''
    import bpy; from mathutils import Matrix,Vector
    th=np.linspace(.6,2*math.pi*1.55,18); rr=np.interp(th,[th[0],th[-1]],[.22,.78])*size
    o=tube('curl0',np.stack([rr*np.cos(th),rr*np.sin(th),size*(.42-.55*rr/size)],1),size*np.interp(np.linspace(0,1,18),[0,.5,1],[.36,.36,.26]),c['hairM'],c['HD'])
    o.data.bevel_resolution=2;o.data.resolution_u=3; bpy.context.view_layer.update(); me=bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get())); bpy.data.objects.remove(o)
    me.polygons.foreach_set('use_smooth',[True]*len(me.polygons))
    if not me.materials: me.materials.append(c['hairM'])
    i=np.arange(n)+.5; zz=1-2*i/n; a=math.pi*(1+5**.5)*i; q=np.sqrt(1-zz*zz); D=np.stack([q*np.cos(a),q*np.sin(a),zz],1); rng=np.random.RandomState(seed)
    T=np.linspace(.25,1.05,220); P=D[:,None]*T[None,:,None]; v=f((P[...,0],P[...,1],P[...,2])); k=219-np.argmax((v<0)[:,::-1],1); X=D*T[k][:,None]
    e=.012; g=np.stack([f(tuple((X+np.eye(3)[j]*e).T))-f(tuple((X-np.eye(3)[j]*e).T)) for j in range(3)],1); g/=np.linalg.norm(g,axis=1,keepdims=True)+1e-9
    m=keep(tuple(X.T))&(k>5)&(k<218)
    for x,nn in zip(X[m],g[m]):
        ob=bpy.data.objects.new('curl',me); bpy.context.collection.objects.link(ob); ob.parent=c['HD']; R=Vector(nn).to_track_quat('Z','Y').to_matrix().to_4x4()
        ob.matrix_local=Matrix.Translation(Vector(x-nn*size*.10))@R@Matrix.Rotation(rng.uniform(0,6.28),4,'Z')@Matrix.Scale(rng.uniform(.92,1.08),4)
def h_coils(c):  # short coils, faded sides
    def f(P): return smax(c['base'](P)-.060*ss(.05,.40,P[2])-.014,line(P,dz=-.012),.018)
    add(c,f,h=c['h']*.85); curls(c,f,1500,.0265,lambda P:(line(P)<-.010)&(P[2]>-.02)); glasses(c,2.05,'#c9a45a',.114,.0115)
def h_scarf(c):
    sc=mat('scarf','#7b6f97',.72); un=mat('scarf2','#4a4460',.7)
    def op(P,k=0): return (np.sqrt((np.abs(P[0])/(.335-k))**2.4+(np.abs(P[2]+.075)/(.395-k))**2.2+1e-6)-1)*.33
    def f(P):
        x,y,z=P; o=smin(c['base'](P)-.052,ell(P,(0,.10,.06),(.50,.50,.53)),.05)
        o=smin(o,ell(P,(0,-.05,-.50),(.30,.31,.115)),.10)
        r=np.sqrt(x*x+((z+.07)*.92)**2)
        o=o+.009*np.sin(26*r+4.5*x+1.5)*ss(.36,.44,r)*(.5+.9*ss(.3,-.1,z))+.013*np.sin(24*(z+.55*x)+1)*ss(-.38,-.48,z)
        return smax(o,-np.maximum(op(P),y+.02),.030)
    add(c,f,sc)
    def g(P): # inner band
        return smax(smax(c['base'](P)-.028,-np.maximum(op(P,.022),y0(P)),.012),np.maximum(op(P,-.05),-(P[2]-.10)),.01)
    y0=lambda P:P[1]+.02
    add(c,g,un,(-.5,-.6,.05),(.5,0,.5))
def h_bald(c): beard(c,.066)
def h_quiff(c):
    b=c['base']
    def f(P):
        x,y,z=P; t=.020+.055*ss(.10,.40,z); g=smax(b(P)-t,line(P),.02)
        A=[(-.26,-.33,.30,-.10,-.44,.47),(-.17,-.36,.31,.04,-.45,.50),(-.06,-.37,.31,.18,-.40,.50),(.06,-.36,.31,.30,-.30,.46),(-.30,-.20,.36,-.02,-.24,.57),(-.20,-.05,.42,.16,-.08,.58),(-.1,.12,.44,.24,.12,.52),(.18,-.33,.32,.36,-.18,.40)]
        for a in A: g=smin(g,cap(P,a[:3],a[3:],.082,.070),.018)
        return g+.0035*np.sin(75*(z*.7-x*.6))*ss(.27,.36,z)
    add(c,f)
def h_cap(c):
    cm=mat('cap','#d9a441',.66);b=c['base'];cb=mat('capb','#2f3a44',.6)
    def f(P): # hair below the cap, tied back over one shoulder
        x,y,z=P; g=smax(b(P)-.034+.007*ridge(14*np.arctan2(x,-y)+3*z)**2,line(P,([0,40,58,70,80,92,104,118,140,180],[.3,.3,.13,-.10,-.30,-.18,.05,-.16,-.34,-.38])),.03)
        X=(np.abs(x),y,z); t=smin(ell(X,(.36,.13,-.12),(.145,.26,.34)),ell(X,(.375,.05,-.36),(.115,.17,.14)),.09)+.014*ridge(10*np.arctan2(y-.05,.25)+4*np.sin(5*z+.5*np.sign(x)))**2+.010*np.sin(16*z+1.2*np.sign(x)); return smin(g,t,.04)
    add(c,f,hi=(.74,.72,.6),lo=(-.72,-.78,-.68))
    def d(P):
        x,y,z=P; g=smax(smin(b(P)-.058,ell(P,(0,.02,.22),(.485,.485,.375)),.04),(.215-.15*np.maximum(-y,0)-.0*y-z+.30*np.maximum(-y,0)),.018); an=np.arctan2(x,-y+.02)
        return g+.007*np.maximum(0,1-np.abs(np.sin(3*an+math.pi/2)/.06))*ss(.62,.5,z)
    add(c,d,cm); add(c,lambda P:ell(P,(0,.02,.605),(.045,.045,.022)),cm,(-.1,-.1,.55),(.1,.12,.68),h=.007)
    def br(P):
        x,y,z=P; s=.262+.13*(-y-.40)-.46*x*x; q=np.sqrt((np.abs(x)/.375)**2.5+((y+.36)/.345)**2)-1
        return smax(np.abs(z-s)-.019,np.maximum(q*.32,y+.30),.012)
    add(c,br,cb,(-.5,-.78,.12),(.5,-.2,.5),h=.0075)
def h_fringe(c):
    def f(P):
        x,y,z=P; q=np.sqrt((x/(.535+.03*ss(.1,-.4,z)))**2+((y-.045)/.515)**2); o=((q**3.2+(np.abs(z-.0)/.585)**3.2)**(1/3.2)-1)*.5
        lk=.012*ridge(11*np.arctan2(x,-y))**3*ss(.55,.3,z); o=o+lk
        q=np.maximum(np.abs(x)-.352,z-.182-.05*x*x); o=smax(o,-np.maximum(q,y+.14),.02)
        o=smax(o,-ell(P,(0,-.02,-.62),(.22,.34,.26)),.02); return smax(o,-(z+.43),.03)
    add(c,f); 
def h_silver(c):
    b=c['base']
    def f(P):
        x,y,z=P; t=.030+.050*ss(.05,.42,z); g=smax(b(P)-t,line(P,([0,20,38,54,66,76,86,100,116,140,180],[.285,.29,.36,.27,.08,-.10,.02,.10,-.12,-.30,-.33])),.022)
        for i in range(7):
            u=-.27+.095*i; g=smin(g,cap(P,(u,-.30+.35*abs(u),.33-.15*abs(u)),(u*1.05+.03,.10,.525-.75*u*u),.060,.060),.030)
        return g
    add(c,f); moust(c,None,.031,.150,.034); glasses(c,4.2,'#2c3238',.112,.0140)
def h_afro(c):
    def f(P):
        x,y,z=P; o=ell(P,(0,.07,.20),(.655,.56,.55)); o=smax(o,line(P,([0,30,48,62,76,95,180],[.235,.245,.20,.05,-.16,-.22,-.28])),.05); return o
    add(c,f,hi=(.74,.74,.84),lo=(-.74,-.78,-.5)); curls(c,f,1500,.0365,lambda P:(np.where(P[1]<-.1,line(P,([0,30,48,62,76,95,180],[.235,.245,.20,.05,-.16,-.22,-.28])),-1)<-.004)&(P[2]>-.27)); m=mat('gold','#d8b25c',.25,metal=.9)
    for s in (-1,1):
        t=np.linspace(0,2*math.pi,17)[:-1]; tube('hoop',np.stack([s*(c['W0']+.030)+.02*np.cos(t)*s,-.03+.045*np.cos(t),-.185+.058*np.sin(t)],1),.0095,m,c['HD'],cyc=True)
def h_knot(c):
    b=c['base']
    def f(P):
        x,y,z=P; an=np.arctan2(x,-(y-.15)); g=smax(b(P)-.034+.013*ridge(9*an+1.57)**3,line(P,([0,30,46,60,74,88,100,116,140,180],[.315,.305,.25,.10,-.05,.03,.10,-.10,-.24,-.27])),.02)
        k=ell(P,(0,.10,.60),(.155,.150,.125))+.010*np.sin(26*(z+.6*x)+3*np.sin(6*x)); return smin(g,k,.02)
    add(c,f,hi=(.72,.72,.84)); beard(c,.024,tex=.5); m=mat('tie','#8c4a3e',.6)
    add(c,lambda P:np.sqrt((np.sqrt(P[0]**2+(P[1]-.09)**2)-.115)**2+(P[2]-.525)**2)-.022,m,(-.2,-.1,.4),(.2,.3,.65),h=.007)
_l=lambda *p:list(p)
# head shapes: narrow chin | square jaw | long oval | round. Eyes, nose, brows and mouth are set per look.
LOOKS=[
 dict(id='waves',skin='#f0c3a6',lip='#bd5a5f',hair='#a8492a',brow='#7d3820',eye='#4f7d64',freckles=1,w=.448,taper=.27,pl=2.15,hlow=.535,chin=.75, nose=.80,nosew=.78,bridge=.020, ex=.180,ea=.112,hu=.090,hl=.062,tilt=.08,lashk=1.15,browk=.75,browa=.036,browz=.150, mouth=.128,lips=1.0,smile=1.15,cheek=.75,demo='#4d6a8c',_h=h_waves,trousers='#59636e'),
 dict(id='coils',skin='#7d4f35',lip='#7a3a34',hair='#1d1512',hr=.92,hs=.12,eye='#4a2b18',w=.452,taper=.05,pl=3.0,hlow=.55,chin=1.35, nose=1.0,nosew=1.42,bridge=.032, ex=.186,ea=.106,hu=.076,hl=.056,tilt=.06,browk=1.2,browa=.018,browz=.152, mouth=.172,mz=-.012,lips=1.12,smile=.85,lipk=.75,blush=.15,cheek=.6,demo='#a8443f',_h=h_coils,trousers='#4b5358'),
 dict(id='scarf',skin='#d09a72',lip='#a34648',hair='#241813',eye='#5b3a20',w=.420,taper=.20,pl=2.25,hlow=.555,chin=.85, nose=1.12,nosew=.86,bridge=.026,nlen=.010, ex=.172,ea=.116,hu=.082,hl=.056,tilt=.20,peak=-.10,lashk=1.35,browk=1.15,browa=.030,browz=.146, mouth=.138,lips=1.15,smile=.95,cheek=.65,demo='#3f7a55',_h=h_scarf,trousers='#5b5661'),
 dict(id='beard',bpaint=1,skin='#c98f68',lip='#c07a72',hair='#33221a',hr=.9,hs=.12,eye='#3c5a72',w=.472,taper=.02,pl=2.5,hlow=.52, nose=1.25,nosew=1.32,bridge=.034, ex=.176,ea=.098,hu=.066,hl=.050,tilt=-.04,browk=1.55,browa=.010,browz=.128,browl=.128, mouth=.138,lips=1.0,smile=1.1,cheek=.7,demo='#c7a13f',_h=h_bald,trousers='#54524d'),
 dict(id='quiff',skin='#e5b18e',lip='#b0625a',hair='#5b3a24',hr=.62,eye='#5a7f9c',w=.432,taper=.03,p=2.45,pl=3.1,hlow=.550,chin=1.25, nose=1.12,nosew=1.0,bridge=.027,nlen=.008, ex=.168,ea=.100,hu=.066,hl=.050,tilt=.05,stub=.62,stubc='#7a5a49',browk=1.35,browa=.016,browz=.130, mouth=.150,lips=.78,smile=.8,smirk=.06,cheek=.45,demo='#5a4b8a',_h=h_quiff,trousers='#4c5763'),
 dict(id='cap',skin='#eebd98',lip='#b95f5e',hair='#c89a58',brow='#8a6232',eye='#5f7a92',w=.462,taper=.05,p=2.25,pl=2.15,hlow=.500, nose=.80,nosew=1.05,bridge=.020,nlen=-.012, ex=.194,ea=.106,hu=.080,hl=.052,tilt=.0,lashk=1.0,browk=.9,browz=.140,browa=.024, mouth=.165,lips=.85,smile=1.2,cheek=.95,blush=.38,demo='#d8d4cb',_h=h_cap,trousers='#5a6470'),
 dict(id='fringe',skin='#e8b98f',lip='#ab4650',hair='#26242c',hr=.5,hs=.45,eye='#3a2417',w=.442,taper=.24,p=2.25,pl=2.3,hlow=.53,chin=.8, nose=.78,nosew=.95,bridge=.022, ex=.178,ea=.112,hu=.062,hl=.046,tilt=.24,peak=.10,lashk=1.35,browk=.85,browz=.126,browa=.018, mouth=.118,lips=1.2,smile=.8,cheek=.6,demo='#2f3f55',_h=h_fringe,trousers='#6a7178'),
 dict(id='silver',skin='#e2ab8a',lip='#aa635b',hair='#c9cccd',brow='#a4aaac',eye='#5d86a0',w=.415,taper=.09,p=2.45,pl=2.6,hlow=.590,chin=1.1, nose=1.38,nosew=1.22,bridge=.032,nlen=.012, ex=.170,ea=.096,hu=.060,hl=.048,tilt=-.08,browk=1.4,browz=.150,browa=.014,blush=.35,cheek=.55, mouth=.150,lips=.75,smile=.9,demo='#8a5a3a',_h=h_silver,trousers='#565b5e',
   lines=[(_l((.060,-.150),(.105,-.185),(.165,-.245),(.185,-.30)),.008,.8),(_l((.292,.045),(.345,.075)),.006,.75),(_l((.297,.018),(.352,.022)),.006,.75),(_l((.290,-.010),(.340,-.034)),.006,.7),(_l((.0,.246),(.10,.252),(.20,.240)),.007,.7),(_l((.0,.286),(.09,.291),(.16,.282)),.007,.55),(_l((.100,-.082),(.165,-.098),(.235,-.080)),.0065,.42)]),
 dict(id='afro',skin='#5f3b2a',lip='#7d3336',hair='#231813',hr=.92,hs=.12,eye='#3a2114',w=.436,taper=.17,pl=2.2,hlow=.54,chin=.95, nose=.92,nosew=1.35,bridge=.027, ex=.182,ea=.116,hu=.088,hl=.060,tilt=.14,lashk=1.35,browk=.9,browa=.038,browz=.158, mouth=.156,lips=1.28,lipk=.85,smile=1.05,cheek=.8,demo='#c4577a',_h=h_afro,trousers='#59606a'),
 dict(id='knot',bpaint=1,skin='#a96f49',lip='#ab6a5f',hair='#1f1a1b',hr=.7,hs=.3,eye='#42291b',w=.418,taper=.13,pl=2.8,hlow=.575, nose=1.22,nosew=1.12,bridge=.031,nlen=.014, ex=.166,ea=.106,hu=.068,hl=.050,tilt=.12,browk=1.4,browa=.024,browz=.132, mouth=.132,lips=1.0,smile=1.1,cheek=.45,demo='#dd8a3a',_h=h_knot,trousers='#4f555d'),
]
