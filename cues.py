"""Lightweight appearance cues derived only from the 224x224 image encoder crop.

Scores use normalized square-root histograms. Smooth hue and value bins avoid
a hard discontinuity at 0 / 360 degrees and dark colors lose saturation smoothly.
"""
import numpy as np
from PIL import Image

SIDE=96
UV=np.linspace(-1.,1.,SIDE,dtype=np.float32)
X,Y=np.meshgrid(UV,UV)
WINDOW=np.exp(-2.4*(X*X+Y*Y))
HUES=18
GRAYS=8
PALETTE=HUES*2 + GRAYS
EDGES=8
CUE_SIZE=PALETTE*3+EDGES*4

def soft(values,weights,bins,circular=False):
    pos=values*bins if circular else np.clip(values*(bins-1),0,bins-1)
    low=np.floor(pos).astype(np.int32)
    f=pos-low
    return (np.bincount((low%bins).ravel(),weights=(weights*(1.-f)).ravel(),minlength=bins)
            +np.bincount(((low+1)%bins).ravel(),weights=(weights*f).ravel(),minlength=bins))

def root(values):
    return np.sqrt(values/max(values.sum(),1e-8))

def describe(crop):
    img=crop.resize((SIDE,SIDE),Image.Resampling.BILINEAR)
    h,s,v=np.asarray(img.convert('HSV'),dtype=np.float32).transpose(2,0,1)/255.
    sat=np.clip((s-.08)/.24,0.,1.)*np.clip((v-.11)/.18,0.,1.)
    high=np.clip((s-.32)/.50,0.,1.)
    def histogram(w):
        return root(np.r_[soft(h,w*sat*(1.-high),HUES,True),
                          soft(h,w*sat*high,HUES,True),
                          soft(v,w*(1.-sat),GRAYS)])
    # Emphasize the middle. Upper & lower bands reduce sensitivity to side views.
    hist=[histogram(WINDOW)*np.sqrt(.60),
          histogram(WINDOW*(Y<0))*np.sqrt(.20),
          histogram(WINDOW*(Y>=0))*np.sqrt(.20)]
    gray=np.asarray(img.convert('L'),dtype=np.float32)
    gy,gx=np.gradient(gray)
    energy=np.maximum(np.hypot(gx,gy)-2.,0.)
    # Absolute gradient direction is invariant under horizontal reflection.
    angle=np.arctan2(np.abs(gy),np.abs(gx))/(np.pi/2.)
    tiles=[]
    for area in (WINDOW,WINDOW*(Y<-.18),WINDOW*(Y>=-.18)*(Y<.42),WINDOW*(Y>=.42)):
        vector=soft(angle,area*energy,EDGES)
        tiles.append(root(vector+1e-5)*.50)
    signature=np.concatenate(hist+tiles).astype(np.float32)
    assert signature.shape==(CUE_SIZE,)
    return signature

