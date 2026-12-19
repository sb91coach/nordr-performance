# Builds the homepage scroll frames (assets/cinematic/the-walk-v1/{lg,sm}/NNN.webp)
# from the raw "The Walk" footage (two 768x1344 24fps clips, part 2 starts on
# part 1's last frame). Part 1's last 30 frames push in to match part 2's framing,
# then 12 frames crossfade into part 2. Every 2nd frame is kept (12 per second).
#
#   mkdir -p /tmp/w/a /tmp/w/b
#   ffmpeg -i the-walk-away-part1.mp4 -q:v 2 /tmp/w/a/%04d.jpg
#   ffmpeg -i the-walk-away-part2.mp4 -q:v 2 /tmp/w/b/%04d.jpg
#   python3 scripts/build-cinematic-frames.py 2 720 52 assets/cinematic/the-walk-v1/lg
#   python3 scripts/build-cinematic-frames.py 2 540 52 assets/cinematic/the-walk-v1/sm
#
# If the frame count changes, update FRAMES and KEYS in assets/cinematic.js.
import sys, os
from PIL import Image
W,H=768,1344
CX,CY,ZMAX=434,404,1.8
ZN=30; XF=12
a=sorted(os.listdir('/tmp/w/a')); b=sorted(os.listdir('/tmp/w/b'))
def ease(t): return t*t*(3-2*t)
def zoom(im,z):
    if z<=1.0001: return im
    w,h=W/z,H/z; x=CX-CX/z; y=CY-CY/z
    return im.resize((W,H),Image.LANCZOS,box=(x,y,x+w,y+h))
na=len(a)
# output frames
out=[]
for i in range(na-XF):
    out.append(('a',i,None))
for j in range(len(b)):
    if j<XF: out.append(('x',na-XF+j,j))
    else: out.append(('b',j,None))
step=int(sys.argv[1]); outw=int(sys.argv[2]); q=int(sys.argv[3]); dst=sys.argv[4]
os.makedirs(dst,exist_ok=True)
def A(i):
    im=Image.open('/tmp/w/a/'+a[i]).convert('RGB')
    k=i-(na-ZN)
    if k>=0: im=zoom(im,1+(ZMAX-1)*ease((k+1)/ZN))
    return im
def B(j): return Image.open('/tmp/w/b/'+b[j]).convert('RGB')
sel=out[::step]
print(len(out),len(sel))
outh=round(outw*H/W/2)*2
for n,(k,i,j) in enumerate(sel):
    if k=='a': im=A(i)
    elif k=='b': im=B(i)
    else: im=Image.blend(A(i),B(j),(j+1)/(XF+1))
    im.resize((outw,outh),Image.LANCZOS).save(f'{dst}/{n:03d}.webp',quality=q,method=4)
