"""Original bobblehead figures, sculpted as signed distance fields in numpy, meshed with surface nets, rendered in Cycles.
Head space: centre of the head = origin, -y = front, z up, head half height .5. Body space: feet at z 0."""
import bpy,sys,math,os,time,json
import numpy as np
from mathutils import Vector
HERE=os.path.dirname(os.path.abspath(__file__)); HZ=1.37; H=.5
F=np.float32
# ---------- sdf kit
def smin(a,b,k): h=np.clip(.5+.5*(b-a)/k,0,1); return b*(1-h)+a*h-k*h*(1-h)
def smax(a,b,k): return -smin(-a,-b,k)
def ell(P,c,r):
    x,y,z=P; return (np.sqrt(((x-c[0])/r[0])**2+((y-c[1])/r[1])**2+((z-c[2])/r[2])**2)-1)*min(r)
def cap(P,a,b,ra,rb=None,sy=1):
    rb=ra if rb is None else rb; a=np.array(a,F);b=np.array(b,F);d=b-a
    t=np.clip(((P[0]-a[0])*d[0]+(P[1]-a[1])*d[1]+(P[2]-a[2])*d[2])/max(float(d@d),1e-9),0,1)
    return np.sqrt((P[0]-a[0]-t*d[0])**2+((P[1]-a[1]-t*d[1])/sy)**2+(P[2]-a[2]-t*d[2])**2)-(ra+(rb-ra)*t)
def rbox(P,c,h,r):
    q=[np.abs(P[i]-c[i])-(h[i]-r) for i in range(3)]
    return np.sqrt(sum(np.maximum(v,0)**2 for v in q))+np.minimum(np.maximum(np.maximum(q[0],q[1]),q[2]),0)-r
def ss(a,b,x): t=np.clip((x-a)/(b-a),0,1); return t*t*(3-2*t)
def grid(lo,hi,h):
    ax=[np.arange(l,u+h,h,dtype=F) for l,u in zip(lo,hi)]; return np.meshgrid(*ax,indexing='ij',sparse=False),ax
def mesh(name,fn,lo,hi,h,mat,col=None,parent=None):
    P,ax=grid(lo,hi,h); f=np.asarray(fn(P),F); s=f<0
    n=[len(a) for a in ax]; c=np.zeros([k-1 for k in n],np.uint8)
    for i in (0,1):
        for j in (0,1):
            for k in (0,1): c+=s[i:n[0]-1+i,j:n[1]-1+j,k:n[2]-1+k]
    act=np.argwhere((c>0)&(c<8)); 
    if not len(act): return None
    idx=np.full(c.shape,-1,np.int64); idx[tuple(act.T)]=np.arange(len(act))
    acc=np.zeros((len(act),3));cnt=np.zeros(len(act))
    for d in range(3):
        o=[e for e in range(3) if e!=d]
        for u in (0,1):
            for v in (0,1):
                a=act.copy();a[:,o[0]]+=u;a[:,o[1]]+=v;b=a.copy();b[:,d]+=1
                fa=f[tuple(a.T)];fb=f[tuple(b.T)];m=(fa<0)!=(fb<0);t=np.where(m,fa/np.where(m,fa-fb,1),0)
                p=a.astype(float);p[:,d]+=t;acc+=p*m[:,None];cnt+=m
    V=acc/cnt[:,None]*h+np.array([a[0] for a in ax])
    Q=[]
    for d in range(3):
        o=[(d+1)%3,(d+2)%3]; A=[slice(None)]*3;B=[slice(None)]*3;A[d]=slice(0,-1);B[d]=slice(1,None)
        e=np.argwhere(s[tuple(A)]!=s[tuple(B)]); e=e[(e[:,o[0]]>0)&(e[:,o[1]]>0)&(e[:,o[0]]<n[o[0]]-1)&(e[:,o[1]]<n[o[1]]-1)]
        ins=s[tuple(e.T)]; q=[]
        for u,v in ((0,0),(-1,0),(-1,-1),(0,-1)):
            w=e.copy();w[:,o[0]]+=u;w[:,o[1]]+=v;q.append(idx[tuple(w.T)])
        q=np.stack(q,1); q[~ins]=q[~ins][:,::-1]; Q.append(q)
    Q=np.concatenate(Q); G=np.gradient(f,h); ii=np.clip(((V-np.array([a[0] for a in ax]))/h),0,np.array(n)-1.001)
    def tri(g):
        i0=ii.astype(int);t=ii-i0;r=0
        for i in (0,1):
            for j in (0,1):
                for k in (0,1):
                    r=r+g[i0[:,0]+i,i0[:,1]+j,i0[:,2]+k]*np.abs(1-i-t[:,0])*np.abs(1-j-t[:,1])*np.abs(1-k-t[:,2])
        return r
    N=np.stack([tri(g) for g in G],1);N/=np.linalg.norm(N,axis=1,keepdims=True)+1e-9
    # settle the vertices on the true surface
    fv=tri(f); g2=np.stack([tri(g) for g in G],1); V-=np.clip(fv/(np.sum(g2*g2,1)+1e-6),-h,h)[:,None]*g2
    return raw(name,V,Q,mat,col(V.T) if col else None,N,parent)
def raw(name,V,Q,mat,C=None,N=None,parent=None):
    me=bpy.data.meshes.new(name); me.from_pydata(V.tolist(),[],Q.tolist()); me.polygons.foreach_set('use_smooth',[True]*len(me.polygons))
    if C is not None:
        a=me.color_attributes.new('C','FLOAT_COLOR','POINT'); a.data.foreach_set('color',np.concatenate([C,np.ones((len(C),1))],1).astype(F).ravel())
    if N is not None: me.normals_split_custom_set_from_vertices(N.tolist())
    me.materials.append(mat); o=bpy.data.objects.new(name,me); bpy.context.collection.objects.link(o); o.parent=parent or ROOT; return o
def tube(name,pts,rad,mat,parent=None,cyc=False,flat=None):
    cu=bpy.data.curves.new(name,'CURVE');cu.dimensions='3D';cu.bevel_depth=1;cu.bevel_resolution=6;cu.resolution_u=8;cu.use_fill_caps=True
    sp=cu.splines.new('NURBS');sp.points.add(len(pts)-1);sp.order_u=4;sp.use_endpoint_u=not cyc;sp.use_cyclic_u=cyc
    for p,q,r in zip(sp.points,pts,rad if hasattr(rad,'__len__') else [rad]*len(pts)): p.co=(*q,1);p.radius=float(r)
    cu.materials.append(mat);o=bpy.data.objects.new(name,cu);bpy.context.collection.objects.link(o);o.parent=parent or ROOT;return o
# ---------- colour + materials
def lin(hx):
    v=np.array([int(hx[i:i+2],16)/255 for i in (1,3,5)]); return np.where(v<=.04045,v/12.92,((v+.055)/1.055)**2.4)
def mat(name,c=None,rough=.5,sss=0,coat=0,metal=0,vc=False,emit=0,spec=None):
    m=bpy.data.materials.new(name);m.use_nodes=True;b=m.node_tree.nodes['Principled BSDF']
    if c is not None: b.inputs['Base Color'].default_value=(*(lin(c) if isinstance(c,str) else c),1)
    b.inputs['Roughness'].default_value=rough;b.inputs['Metallic'].default_value=metal;b.inputs['Coat Weight'].default_value=coat;b.inputs['Coat Roughness'].default_value=.25
    if spec is not None: b.inputs['Specular IOR Level'].default_value=spec
    if sss: b.inputs['Subsurface Weight'].default_value=sss;b.inputs['Subsurface Radius'].default_value=(1,.35,.2);b.inputs['Subsurface Scale'].default_value=.05
    if vc:
        a=m.node_tree.nodes.new('ShaderNodeVertexColor');a.layer_name='C';m.node_tree.links.new(a.outputs['Color'],b.inputs['Base Color'])
    return m
mixc=lambda a,b,t:a*(1-t[:,None])+b*t[:,None]
# ---------- the looks

def build(L,pose,q):
    """L look, pose 'idle' | 'ready' | 'grey'"""
    global ROOT
    grey=pose.startswith('grey'); h=.0085 if q else .013
    ROOT=bpy.data.objects.new('root',None);bpy.context.collection.objects.link(ROOT)
    HD=bpy.data.objects.new('head',None);bpy.context.collection.objects.link(HD);HD.parent=ROOT;HD.location=(0,-.02,.862+(L.get('hlow',.53) if not grey else .53));HD.rotation_euler=(math.radians(L.get('nod',-9)),math.radians(-2 if pose!='ready' else 5),math.radians(-2))
    G='#8b9297'
    skin=lin(G if grey else L['skin']); lip=lin(L['lip']); hc=L['hair']; hairM=mat('hair',hc,L.get('hr',.7),spec=L.get('hs',.3)); browM=mat('brow',L.get('brow',hc),.75,spec=.2)
    skM=mat('skin',vc=True,rough=.52,sss=0 if grey else .12); W0=L.get('w',.455);tp=L.get('taper',.1);p=L.get('p',2.35);pl=L.get('pl',2.4);D0=.45;HH=.5;HL=L.get('hlow',.53)
    if grey: W0,tp,p,pl,HL=.445,.10,2.35,2.35,.53
    # --- head
    def base(P):
        x,y,z=P; hh=np.where(z>0,HH,HL); t=np.clip(-z/HL,0,1.15); lo=ss(.1,1,t)
        W=W0*(1-tp*t**1.5); D=D0*(1-.12*lo); e=p+(pl-p)*ss(0,.45,t)
        yy=y+.03*lo
        r=((np.abs(x)/W)**e+(np.abs(yy)/D)**2.35+(np.abs(z)/hh)**e)
        r=np.maximum(r,1e-6)**(1/(e*.6+2.35*.4))
        return (r-1)*.44
    ys0=np.linspace(-.75,0,1500,dtype=F)
    def sy(x,z,fn=base):
        x,z=np.atleast_1d(np.asarray(x,F)),np.atleast_1d(np.asarray(z,F));o=[]
        for a,b in zip(x,z):
            v=fn((np.full_like(ys0,a),ys0,np.full_like(ys0,b)));i=np.argmax(v<0);o.append(ys0[i] if v.min()<0 else 0)
        return np.array(o)
    ex,ez=L.get('ex',.176),.012; ea=L.get('ea',.108);hu=L.get('hu',.080);hl=L.get('hl',.058);pk=L.get('peak',0);tilt=L.get('tilt',.12); sm=pose=='ready'
    if sm: hl*=.62;hu*=.96
    def eyeq(x,z):   # <0 inside the lid opening
        u=(np.abs(x)-ex)/ea; u=u+pk*(1-np.clip(u*u,0,1)); c=np.clip(np.abs(u),0,1.4); zz=z-ez-tilt*(np.abs(x)-ex)*.6
        top=hu*(1-c**2.3);bot=hl*(1-c**2.3); return np.maximum(zz-top,-bot-zz)*.8
    ny=float(sy(0,-.1)[0]); ns=L.get('nose',1.); nw=L.get('nosew',1.); MZ=-.268-.33*(HL-.5)+L.get('mz',0);NL=.35*(HL-.5)+L.get('nlen',0);CZH=-(HL-.115);mw=L.get('mouth',.145)*(1.08 if sm else 1);lt=L.get('lips',1.);cv=L.get('smile',1.)
    def nose(P):
        ax=(np.abs(P[0]),P[1],P[2])
        a=cap(P,(0,ny+.045,.07),(0,ny-.03*ns,-.10-NL),L.get('bridge',.026),.036*nw**.7); b=ell(P,(0,ny-.035*ns,-.115-NL),(.050*nw**.8,.056*ns,.043)); c=ell(ax,(.044*nw,ny-.005,-.125-NL),(.028*nw,.036,.026))
        return smin(smin(a,b,.03),c,.022)
    def lipz(x): return MZ+(.30*cv if not sm else .40)*(x**2)/mw*1.15+L.get('smirk',.0)*x*(0 if sm else 1)
    def mouthopen(x,z): # crescent for the ready smile
        u=np.clip(np.abs(x)/mw,0,1.3); top=lipz(x)-.004; bot=MZ-.075*(1-u**2.2)+(.30+.10)*(x**2)/mw*1.15*u**2; return np.maximum(z-top,bot-z)*.8
    def headf(P,cut=True):
        x,y,z=P; f=base(P); X=(np.abs(x),y,z)
        if grey:
            f=f
        else:
            f=smin(f,nose(P),.05)
            ck=L.get('cheek',.7); f=smin(f,ell(X,(.232,ny+.10+.018*(1-ck)*3,-.10),(.085*ck+.012,.060,.050*ck+.01)),.06)               # cheeks
            f=smin(f,ell(P,(0,ny+.094,CZH-.004),(.125*L.get('chin',1),.085,.075)),.13) # chin
            f=smin(f,ell(X,(ex,ny+.10,ez+.115),(.125,.055,.035)),.06)             # brow ridge
            u=np.clip(np.abs(x)/mw,0,1.2)
            if not sm:
                f=smin(f,ell(P,(0,ny+.030,MZ-.031*lt),(mw*.78,.044,.027*lt)),.03); f=smin(f,ell(P,(0,ny+.030,MZ+.024*lt),(mw*.78,.041,.020*lt)),.025)
                g=np.sqrt((np.maximum(z-lipz(x),0)**2+np.minimum(z-lipz(x),0)**2)+np.maximum(np.abs(x)-mw*.97,0)**2)-.0085*np.clip(1-u**6,.25,1)
                f=smax(f,-np.maximum(g,(y-(ny+.11))),.012)
            else:
                f=smin(f,ell(P,(0,ny+.035,MZ-.095),(.075,.035,.022)),.03)
                f=smax(f,-np.maximum(mouthopen(x,z),y-(ny+.13)),.012)
            if cut: f=smax(f,-np.maximum(eyeq(x,z),y-(ny+.24)),.016)
        e=ell((np.abs(x)-W0+.012,y-.03,z+.03),(0,0,0),(.055,.085,.115) if not grey else (.045,.08,.10))
        if not grey: e=smax(e,-ell((np.abs(x)-W0-.045,y-.0,z+.03),(0,0,0),(.035,.055,.078)),.02)
        return smin(f,e,.03)
    pc=lambda f:(lambda V:f(V))
    mub=L.get('blush',.25)
    def skincol(V):
        x,y,z=V; C=np.repeat(skin[None],len(x),0)
        if grey: return C
        front=ss(.15,-.1,y)
        red=lin(L['lip'])*.55+skin*.45
        C=mixc(C,red,mub*np.exp(-(((np.abs(x)-.245)/.085)**2+((z+.115)/.06)**2))*front)
        C=mixc(C,red,mub*.55*np.exp(-((x/.05)**2+((z+.12+NL)/.04)**2))*front)
        C=mixc(C,skin*.62,.75*ss(.013,.0,eyeq(x,z))*front)
        C=mixc(C,skin*.58,.55*np.exp(-((eyeq(x,z)-.027)/.0065)**2)*ss(ez+.012,ez+.035,z)*front)
        u=np.clip(np.abs(x)/mw,0,1.4)
        if not sm:
            up=lipz(x)+.037*lt*(1-u**2)*(1-.28*np.exp(-(x/.018)**2));lo=lipz(x)-.052*lt*(1-u**2)
        else: up=lipz(x)+.026*(1-u**2);lo=MZ-.108*(1-u**2.2)+.46*(x**2)/mw*u**2
        m=ss(.006,-.006,np.maximum(z-up,lo-z))*front*(u<1.02); C=mixc(C,lin(L['lip']),m*L.get('lipk',.88))
        if L.get('bpaint'): C=mixc(C,lin(L['hair'])*1.0,ss(MZ+.062,MZ+.045,z-.30*x*x/mw)*ss(MZ+.082,MZ+.064,z)*ss(mw*1.30,mw*1.12,np.abs(x))*(1-m)*front)
        for k,(pp,wd,am) in enumerate(L.get('lines',[])):
            d=np.full(len(x),9.);ax=np.abs(x)
            for (x0,z0),(x1,z1) in zip(pp[:-1],pp[1:]):
                tt=np.clip(((ax-x0)*(x1-x0)+(z-z0)*(z1-z0))/((x1-x0)**2+(z1-z0)**2),0,1); d=np.minimum(d,np.hypot(ax-x0-tt*(x1-x0),z-z0-tt*(z1-z0)))
            C=mixc(C,skin*np.array([.55,.42,.38]),am*np.exp(-(d/wd)**2)*front)
        if L.get('stub'):
            s=ss(-.12,-.24,z-.10*np.clip(np.abs(x)/.4,0,1)-.06*(np.exp(-((np.abs(x)-.0)/.12)**2)))*(1-m); C=mixc(C,lin(L['stubc']),s*L['stub']*ss(.2,.0,y))
        if L.get('freckles'):
            r=np.random.RandomState(4)
            for _ in range(26):
                fx=r.choice([-1,1])*r.uniform(.03,.33);fz=-.085+r.uniform(-.055,.045);d=np.sqrt((x-fx)**2+(z-fz)**2);C=mixc(C,skin*np.array([.62,.42,.33]),ss(.011,.005,d)*front*.55)
        return C
    mesh('head',headf,(-.62,-.66,-.6),(.62,.55,.6),h*.82,skM,skincol,HD)
    dark=mat('lash',L.get('lash','#100b0a'),.6,spec=.2)
    if not grey:
        # --- eyes
        for s in (-1,1):
            c=np.array([s*ex,0,ez]); gx,gz=c[0]-.012-.009*s,c[2]+.010; R=.17
            n=170;u,v=np.meshgrid(np.linspace(-.138,.138,n),np.linspace(-.105,.105,n),indexing='ij');u,v=u.ravel(),v.ravel()
            yf=sy([c[0]-.03,c[0]+.03],[c[2]]*2); sl=(yf[1]-yf[0])/.06; y0=yf.mean()+.020
            Y=y0+sl*u*.75+(R-np.sqrt(R*R-u*u-v*v)); V=np.stack([u+c[0],Y,v+c[2]],1)
            i=np.arange(n*n).reshape(n,n);Q=np.stack([i[:-1,:-1],i[1:,:-1],i[1:,1:],i[:-1,1:]],-1).reshape(-1,4)
            x,z=V[:,0],V[:,2]; r=np.hypot(x-gx,z-gz); IR=L.get('iris',.063); ic=lin(L['eye'])
            C=np.repeat(lin('#f4efe9')[None],len(x),0); C=mixc(C,C*.42,ss(.03,.085,v)); C=mixc(C,lin('#d9a596'),ss(.07,.11,np.abs(u))*.4)
            C=mixc(C,ic*.22,ss(IR+.0025,IR-.0015,r)); g=np.clip((gz-z)/IR*.5+.5,0,1)[:,None]; C=np.where((r<IR-.006)[:,None],ic*(.55+1.0*g),C)
            C=mixc(C,lin('#0b0908'),ss(.029,.026,r)); C=mixc(C,np.array([1.,1,1])*1.0,ss(.0165,.0135,np.hypot(x-gx+.021,z-gz-.022))); C=mixc(C,ic*2.2+.1,.8*ss(.009,.006,np.hypot(x-gx-.022,z-gz+.024)))
            raw('eye',V,Q,EYE,C,None,HD)
            # lash line on the upper lid, brow
            t=np.linspace(-1,1,15); lx=c[0]+t*ea*1.0; tu=t*s; tq=np.clip(np.abs(tu+pk*(1-tu*tu)),0,1); lz=ez+tilt*(np.abs(lx)-ex)*.6+hu*(1-tq**2.3); lz=lz+.004*np.sin(np.pi*(t+1)/2); ly=sy(lx,lz,lambda P:headf(P,False))
            lk=L.get('lashk',1.); outer=(t*s+1)/2; tube('lash',np.stack([lx,ly-.001,lz],1),(.0075+.0070*outer)*lk*(.35+.65*(1-np.abs(t)**4)),dark,HD)
            bw=L.get('browk',1.); t=np.linspace(-1,1,11); o=(t*s+1)/2; bx=c[0]+s*.012+t*L.get('browl',.122); bz=ez+L.get('browz',.150)+(.012 if sm else 0)+L.get('browa',.030)*np.sin(o*math.pi*.82+.1)+.002*(1-o)+(.012 if s>0 and not sm else 0)
            by=sy(bx,bz,headf); tube('brow',np.stack([bx,by-.001,bz],1),bw*.0235*(np.interp(o,[0,.12,.45,1],[.55,.95,1,.28])),browM,HD)
        if sm:
            wm=mat('teeth','#f3eee6',.3,coat=.3); dm=mat('in','#5a1c1f',.6)
            tz=lambda x:lipz(x)-.004
            mesh('teeth',lambda P:np.maximum(np.maximum(headf0(P)+.030,-(headf0(P)+.06)),np.maximum(P[2]-tz(P[0])-.02,np.maximum(tz(P[0])-.036-P[2],np.abs(P[0])-mw*.93))),(-.25,-.62,MZ-.16),(.25,-.2,MZ+.17),.006,wm,None,HD) if False else None
            f0=lambda P:smin(base(P),ell(P,(0,ny+.094,CZH-.004),(.125*L.get('chin',1),.085,.075)),.13)
            mesh('teeth',lambda P:smax(np.maximum(f0(P)+.022,-(f0(P)+.05)),np.maximum(P[2]-tz(P[0])-.02,np.maximum(tz(P[0])-.036-P[2],np.abs(P[0])-mw*.95)),.006),(-.25,-.62,MZ-.16),(.25,-.2,MZ+.17),.006,wm,None,HD)
            mesh('mouthin',lambda P:np.maximum(np.maximum(f0(P)+.052,-(f0(P)+.08)),np.maximum(np.abs(P[0])-.21,np.abs(P[2]-MZ+.008)-.13)),(-.25,-.62,MZ-.18),(.25,-.2,MZ+.17),.009,dm,None,HD)
            mesh('tongue',lambda P:ell(P,(0,ny+.075,MZ-.085),(.06,.05,.032)),(-.1,-.6,MZ-.19),(.1,-.2,MZ+.01),.008,mat('tg','#c96a66',.4),None,HD)
        elif L.get('beard') is None or True:
            t=np.linspace(-1,1,17);x=t*mw;z=lipz(x);tube('mouth',np.stack([x,(sy(x,z+.017,headf)+sy(x,z-.017,headf))/2+.002,z],1),.0080*(1-.5*np.abs(t)**3),mat('ml',lin(L['lip'])*.14,.6),HD)
        L['_h'](dict(base=base,chinf=lambda P:smin(base(P),ell(P,(0,ny+.094,CZH-.004),(.125*L.get('chin',1),.085,.075)),.13),headf=headf,sy=sy,hairM=hairM,HD=HD,h=h,mw=mw,MZ=MZ,lipz=lipz,ny=ny,ex=ex,ez=ez,W0=W0,sm=sm,L=L,mouthopen=mouthopen,HH=HH,HL=HL,NL=NL))
    # --- body
    top=mat('TOP','#b9b9b9',.62); trou=mat('trou',G if grey else L.get('trousers','#4a525c'),.65); shoe=mat('shoe',G if grey else L.get('shoes','#d9d6cf'),.5); sole=mat('sole',G if grey else '#f1efe9' ,.6)
    ph=mat('phone','#4b5358' if grey else '#343b42',.36,coat=.4); phl=mat('phl','#3a4146' if grey else '#0e1012',.25,coat=.6); led=mat('led','#59626a' if grey else '#8fd3ca',.4)
    if grey: top=mat('TOP',G,.55)
    hk=.011 if not q else .0075
    X=lambda P:(np.abs(P[0]),P[1],P[2])
    mesh('legs',lambda P:smin(smin(cap(X(P),(.118,.0,.12),(.100,0,.38),.083,.084),ell(P,(0,0,.395),(.165,.112,.10)),.05),smin(cap(X(P),(.119,-.012,.105),(.119,-.012,.112),.088),1e3+0*P[0],.01),.02)+.003*np.sin(P[2]*60)*ss(.24,.12,P[2]),(-.3,-.25,0),(.3,.25,.52),hk,trou)
    mesh('shoes',lambda P:smax(smin(ell(X(P),(.13,-.075,.055),(.088,.125,.068)),cap(X(P),(.122,.02,.07),(.122,.02,.10),.080),.05),.022-P[2],.01),(-.3,-.3,0),(.3,.2,.2),hk,shoe)
    mesh('sole',lambda P:np.maximum(ell((np.abs(P[0])-.13,P[1]+.045,P[2]-.02),(0,0,0),(.096,.160,.10)),np.abs(P[2]-.018)-.016)-.004,(-.3,-.3,-.02),(.3,.2,.1),hk,sole)
    nk=lambda P:cap(P,(0,.0,.78),(0,-.0,HZ-.35),.088)
    mesh('neck',nk,(-.2,-.2,.72),(.2,.2,1.1),hk,skM,lambda V:np.repeat((skin*.97)[None],len(V[0]),0))
    rd=pose in('ready','greyr')
    PHC=(0,-.375,.62) if not rd else (.10,-.375,.61)
    if rd:  # viewer-left arm up with a thumbs up, the other hand keeps the phone
        AL=[(-.205,.0,.778),(-.385,.02,.555),(-.400,-.20,.640)]; HLc=np.array([-.402,-.262,.728])
    else: AL=[(-.205,.0,.778),(-.372,.035,.548),(-.290,-.262,.580)]
    AR=[(.205,.0,.778),(.372,.035,.548),(PHC[0]+.290,-.262,PHC[2]-.035)] if not rd else [(.205,.0,.778),(.392,.03,.560),(PHC[0]+.292,-.262,PHC[2]-.03)]
    def arms(P,r=1,ends=False):
        f=None
        for A in (AL,AR):
            g=smin(cap(P,A[0],A[1],.084*r,.064*r),cap(P,A[1],A[2],.066*r,.054*r),.012); f=g if f is None else np.minimum(f,g)
        return f
    def torso(P):
        x,y,z=P; t=(z-.575)/.275; w=.206+.029*ss(-.8,.6,t); d=.150
        r=((np.abs(x)/w)**2.6+(np.abs(y)/d)**2.6+(np.abs(t)/1.02)**4)**(1/2.8); return (r-1)*.15
    def cuffs(P):
        f=None
        for A in (AL,AR):
            a,b=np.array(A[1]),np.array(A[2]);d=(b-a)/np.linalg.norm(b-a); g=cap(P,b-d*.012,b+d*.012,.056)-.004; f=g if f is None else np.minimum(f,g)
        return f
    def topf(P):
        x,y,z=P; f=smin(torso(P),arms(P),.045)
        fold=.0045*np.sin((z*1.0+.35*np.abs(x)-.25*y)*62)*ss(.60,.46,z)*ss(.24,.1,np.abs(x))+.0065*np.sin((np.abs(x)*.9+z*.5-y*.4)*78)*np.exp(-((np.abs(x)-.345)/.05)**2-((z-.585)/.055)**2)
        f=f+fold
        hem=np.maximum(((np.abs(x)/.203)**2.6+(np.abs(y)/.157)**2.6)**(1/2.6)*.16-.16,np.abs(z-.385)-.030); hem=hem+.0022*np.sin(np.arctan2(x,-y)*70)
        f=smin(f,hem-.006,.012); f=smin(f,cuffs(P),.010)
        f=smax(f,-(np.sqrt(x**2+(y+.0)**2+((z-.86)*1.0)**2)-.105),.012)
        q=np.sqrt(x**2+(y*1.0)**2); col=np.sqrt((q-.102)**2+((z-.822-.16*(y+.05)*0-.10*y)*.75)**2)-.0245
        if L.get('hood') and not grey: # hood lying on the shoulders
            q=np.sqrt((x/1.55)**2+((y-.03)/1.15)**2); col=smin(col,np.sqrt(((q-.115))**2+((z-.835-.22*y)*.8)**2)-.042-.02*ss(-.05,.12,y),.03)
        f=smin(f,col,.010)
        return smax(f,.357-z,.012)
    mesh('TOPMESH',topf,(-.52,-.42,.32),(.52,.24,1.0),hk,top)
    if L.get('hood') and not grey:
        st=mat('string','#e8e4da',.6)
        for s in (-1,1): pass
    # phone, landscape, back towards us
    def rot(P): x,y,z=P; a=.07 if rd else 0; X0,Z0=x-PHC[0],z-PHC[2]; return (X0*math.cos(a)+Z0*math.sin(a),y-PHC[1],-X0*math.sin(a)+Z0*math.cos(a))
    mesh('phone',lambda P:rbox(rot(P),(0,0,0),(.232,.019,.116),.018),(-.4,-.45,.4),(.4,-.3,.8),.006,ph)
    mesh('island',lambda P:rbox(rot(P),(-.125,-.022,.052),(.062,.008,.040),.008),(-.4,-.45,.4),(.4,-.3,.8),.005,phl)
    for dx in (-.152,-.098): mesh('lens',lambda P:cap(rot(P),(dx,-.034,.052),(dx,-.026,.052),.019),(-.4,-.46,.5),(.4,-.3,.8),.0045,mat('ln',G if grey else '#39424a',.08,coat=1,metal=.3))
    mesh('led',lambda P:cap(rot(P),(-.03,-.021,-.066),(.05,-.021,-.066),.0065),(-.4,-.46,.4),(.4,-.3,.8),.0045,led)
    # hands: palm outside the end of the phone, four fingers over its back
    def grip(P,s,A,v=0):
        x,y,z=rot(P); x=x*s
        w=np.array(A[2]);q=(P[0]*s,P[1],P[2]); w[0]*=s
        f=ell((x,y,z),(.244,.022,-.012),(.044,.058,.074)); f=smin(f,cap(q,w,(w[0]-.022,w[1]-.055,w[2]+.012),.043,.046),.022)   # palm, wrist
        ln=[(.128,.116,.122,.142),(.176,.158,.166,.186)][v]; dz=[(.012,.006,.000,-.004),(-.012,-.008,-.004,.002)][v]
        for i in range(4):
            zz=.048-i*.0345-.006*v; g=smin(cap((x,y,z),(.262,-.006,zz-.006),(.226,-.041,zz),.0205,.0205),cap((x,y,z),(.226,-.041,zz),(ln[i],-.037,zz+dz[i]),.0205,.0170),.007); f=smin(f,g,.006)
        # thumb: base joint at the end of the phone, tip resting on its upper edge
        T=[((.262,.012,.050),(.222,.006,.122),(.146,-.002,.137)),((.264,.012,.046),(.238,.004,.118),(.186,-.004,.140))][v]
        t=smin(cap((x,y,z),T[0],T[1],.030,.0245),cap((x,y,z),T[1],T[2],.0245,.0200),.008); return smin(f,t,.010)
    def thumb(P):
        x,y,z=(P[0]-HLc[0],P[1]-HLc[1],P[2]-HLc[2]); x=x
        f=smin(ell((x,y,z),(0,.012,0),(.056,.056,.060)),cap(P,AL[2],HLc+np.array([0,.02,-.03]),.042,.045),.02)
        for i in range(4):
            zz=.040-i*.031; g=cap((x,y,z),(-.042,-.030,zz),(.030,-.046,zz),.0195,.0185); f=smin(f,g,.007)
        t=smin(cap((x,y,z),(-.028,.0,.03),(-.030,-.004,.088),.030,.0265),cap((x,y,z),(-.030,-.004,.088),(-.040,.002,.128),.0265,.0215),.01); return smin(f,t,.018)
    hcol=lambda V:np.repeat(skin[None],len(V[0]),0)
    mesh('handR',lambda P:grip(P,1,AR,0),(PHC[0]+.08,-.5,.45),(PHC[0]+.40,-.18,.84),.0055,skM,hcol)
    if rd: mesh('handL',thumb,(-.52,-.40,.58),(-.29,-.17,.90),.0055,skM,hcol)
    else: mesh('handL',lambda P:grip(P,-1,AL,1),(-.40,-.5,.45),(-.08,-.18,.84),.0055,skM,hcol)
    ROOT.rotation_euler=(0,0,math.radians(11))
    return top
# ---------- studio
def studio(w,h,samples):
    sc=bpy.context.scene;sc.render.engine='CYCLES';sc.cycles.samples=samples;sc.cycles.use_denoising=True;sc.cycles.max_bounces=5;sc.cycles.seed=7
    sc.render.film_transparent=True;sc.render.resolution_x=w;sc.render.resolution_y=h;sc.render.image_settings.file_format='PNG';sc.render.image_settings.color_mode='RGBA';sc.render.image_settings.color_depth='16'
    sc.view_settings.view_transform='Standard';sc.render.threads_mode='FIXED';sc.render.threads=4;sc.render.use_persistent_data=True
    wd=bpy.data.worlds.new('w');sc.world=wd;wd.use_nodes=True;wd.node_tree.nodes['Background'].inputs[0].default_value=(.80,.88,1,1);wd.node_tree.nodes['Background'].inputs[1].default_value=.30
    def area(loc,to,e,size,c=(1,1,1),sy=None):
        l=bpy.data.lights.new('a','AREA');l.energy=e;l.size=size;l.color=c
        if sy:l.shape='RECTANGLE';l.size_y=sy
        o=bpy.data.objects.new('a',l);bpy.context.collection.objects.link(o);o.location=loc;o.rotation_euler=(Vector(to)-Vector(loc)).to_track_quat('-Z','Y').to_euler()
    area((-.55,-4.2,4.3),(0,0,1.0),215,2.2,(1,.968,.93)); area((-3.2,-2.4,1.4),(0,0,1),30,2.6,(.93,.95,1)); area((3.2,-2.4,1.4),(0,0,1),24,2.6,(.93,.95,1))
    area((2.3,2.1,2.7),(0,0,1.2),120,1.1,(.80,.92,1),2.2); area((-2.3,2.1,2.7),(0,0,1.2),120,1.1,(.80,.92,1),2.2)
    cam=bpy.data.cameras.new('c');cam.type='PERSP';cam.lens=120;cam.sensor_width=36;cam.sensor_fit='VERTICAL';cam.sensor_height=36
    o=bpy.data.objects.new('c',cam);bpy.context.collection.objects.link(o);d=7.4;PT=math.radians(float(os.environ.get('PITCH','18')));o.location=(0,-d*math.cos(PT),CZ+d*math.sin(PT));o.rotation_euler=(Vector((0,0,CZ))-o.location).to_track_quat('-Z','Y').to_euler();cam.lens=36*d/CH;sc.camera=o
CZ,CH=tuple(map(float,os.environ["Z"].split(","))) if os.environ.get("Z") else (1.10,2.42)
def main():
    global EYE;from looks import LOOKS
    ids=sys.argv[1].split(',');poses=sys.argv[2].split(',');q=len(sys.argv)>3 and sys.argv[3]=='final'; out=os.environ.get('OUT') or HERE+('/raw/' if q else ("/zoom/" if os.environ.get("Z") else "/prev/"));os.makedirs(out,exist_ok=True)
    w,h=(640,800) if q else ((640,640) if os.environ.get("Z") else (320,400))
    for i in ids:
        for pose in poses:
            t=time.time();bpy.ops.wm.read_factory_settings(use_empty=True)
            EYE=mat('eyeM',vc=True,rough=.3);EYE.node_tree.nodes['Principled BSDF'].inputs['Specular IOR Level'].default_value=.18
            L=dict(LOOKS[int(i)]);top=build(L,pose,q);studio(w,h,64 if q else (40 if os.environ.get("Z") else 24));sc=bpy.context.scene;t1=time.time()
            def go(n): sc.render.filepath=f'{out}{pose if pose.startswith("grey") else i+"-"+pose}{n}.png';bpy.ops.render.render(write_still=True)
            b=top.node_tree.nodes['Principled BSDF'].inputs['Base Color']
            if os.environ.get('SH'):
                for o in bpy.data.objects:
                    if o.type in('MESH','CURVE'): o.visible_camera=False
                bpy.ops.mesh.primitive_plane_add(size=40);bpy.context.object.is_shadow_catcher=True;sc.render.resolution_x=int(w*1.5);sc.cycles.samples=256
                sc.render.filepath=f'{out}shadow.png';bpy.ops.render.render(write_still=True);continue
            if pose.startswith('grey') or not q: 
                if not pose.startswith('grey'): b.default_value=(*lin(L.get('demo','#4d6a8c')),1)
                go('')
            else:
                if os.environ.get('TOPONLY'): # the shared shirt layer: everything else only casts light and shadow
                    for o in bpy.data.objects:
                        if o.type in('MESH','CURVE') and not o.name.startswith('TOPMESH'): o.visible_camera=False
                    i0,i=i,'top'; b.default_value=(.8,.8,.8,1);go('-w');b.default_value=(.012,.012,.012,1);go('-k'); i=i0; continue
                b.default_value=(.8,.8,.8,1);go('-w');b.default_value=(.012,.012,.012,1);go('-k')
                # coverage of the top: everything else holds out
                sc.cycles.use_denoising=False;sc.cycles.samples=48;em=mat('em');nt=em.node_tree;e=nt.nodes.new('ShaderNodeEmission');nt.links.new(e.outputs[0],nt.nodes['Material Output'].inputs[0])
                for o in bpy.data.objects:
                    if o.type in('MESH','CURVE'):
                        if o.name.startswith('TOPMESH'): o.data.materials[0]=em
                        else:o.is_holdout=True
                go('-m')
            print(i,pose,'build %.1f render %.1f'%(t1-t,time.time()-t1),flush=True)
if __name__=='__main__': main()
