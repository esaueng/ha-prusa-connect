# Writes the two models the preview fixtures are sliced from:
#   python3 make-models.py cube cube.stl
#   python3 make-models.py tee tee.stl
import struct, sys
def box(x0,y0,z0,x1,y1,z1):
    v=[(x0,y0,z0),(x1,y0,z0),(x1,y1,z0),(x0,y1,z0),(x0,y0,z1),(x1,y0,z1),(x1,y1,z1),(x0,y1,z1)]
    f=[(0,2,1),(0,3,2),(4,5,6),(4,6,7),(0,1,5),(0,5,4),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,0,4),(3,4,7)]
    return [(v[a],v[b],v[c]) for a,b,c in f]
def cyl(cx,cy,r,z0,z1,n=48):
    import math
    t=[]
    for i in range(n):
        a=2*math.pi*i/n; b=2*math.pi*(i+1)/n
        p=(cx+r*math.cos(a),cy+r*math.sin(a)); q=(cx+r*math.cos(b),cy+r*math.sin(b))
        t+= [((cx,cy,z0),(q[0],q[1],z0),(p[0],p[1],z0)), ((cx,cy,z1),(p[0],p[1],z1),(q[0],q[1],z1)),
             ((p[0],p[1],z0),(q[0],q[1],z0),(q[0],q[1],z1)), ((p[0],p[1],z0),(q[0],q[1],z1),(p[0],p[1],z1))]
    return t
def write(name, tris):
    with open(name,'wb') as f:
        f.write(b'\0'*80); f.write(struct.pack('<I',len(tris)))
        for t in tris:
            f.write(struct.pack('<3f',0,0,0))
            for p in t: f.write(struct.pack('<3f',*p))
            f.write(b'\0\0')
kind=sys.argv[1]; out=sys.argv[2]
if kind=='cube': write(out, cyl(0,0,6,0,1.2,32)+box(-4,-4,1.2,4,4,2.0))
elif kind=='tee':
    # a mushroom: a thin stem under a wide cap, so the cap needs support
    write(out, cyl(0,0,5,0,18,48)+box(-22,-22,18,22,22,24))
