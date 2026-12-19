"""Offline appearance features. Only pixels enter the ranker."""
from __future__ import annotations
import os
os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
import base64
import contextlib
from dataclasses import dataclass
import hashlib
import io
import json
import math
from pathlib import Path
import threading
import time
import warnings
import numpy as np
from cues import describe,PALETTE,CUE_SIZE
from PIL import Image, ImageOps, UnidentifiedImageError

ROOT = Path(__file__).resolve().parent
SHA = "a2c2849329eafb24100acec5a9421a39f8cb445296444c5c98855b69e5e7a751"
MODEL = "chinese-clip-vit-base-patch16/model_quantized.onnx"
MEAN = np.array([0.48145466, 0.4578275, 0.40821073], dtype=np.float32)
STD = np.array([0.26862954, 0.26130258, 0.27577711], dtype=np.float32)
MAX_BYTES = 10 * 1024 * 1024
MAX_PIXELS = 16_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
clock = time.perf_counter


def locate(env: str, subdir: str, marker: str) -> Path:
    if v := os.getenv(env):
        return Path(v).resolve()
    return ROOT/subdir


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_hash(p: Path):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def ms(now):
    return round((clock()-now)*1000, 3)


def dump(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def raster(im: Image.Image, fmt="PNG") -> bytes:
    buf = io.BytesIO()
    im.save(buf, format=fmt, **({"quality":94,"subsampling":0} if fmt=="JPEG" else {}))
    return buf.getvalue()


def decode(data: bytes) -> Image.Image:
    if not data or len(data) > MAX_BYTES:
        raise ValueError("图片为空或超过 10 MB")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data), formats=["JPEG", "PNG", "WEBP"]) as f:
                if f.width*f.height > MAX_PIXELS or getattr(f,"n_frames",1)!=1:
                    raise ValueError("只接收单帧图片，最大 1600 万像素")
                if min(f.size) < 28:
                    raise ValueError("图片短边不足 28 像素，请换图")
                im = ImageOps.exif_transpose(f)
                if "A" in im.getbands() or "transparency" in im.info:
                    tmp = im.convert("RGBA")
                    im = Image.new("RGB", tmp.size, "white")
                    im.paste(tmp, mask=tmp.getchannel("A"))
                im = im.convert("RGB")
                im.info.clear()
                return im
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError,
            Image.DecompressionBombWarning) as exc:
        raise ValueError("无法解码，需完整的 JPG、PNG 或 WebP 单图") from exc


def clip(im: Image.Image, box) -> Image.Image:
    if (type(box) is not list or len(box)!=4 or
        any(type(x) not in (int,float) or not math.isfinite(x) or not (0<=x<=1) for x in box)):
        raise ValueError("选框必须是 4 个归一化坐标")
    x,y,r,b = (round(s*t) for s,t in zip(box, im.size*2))
    if min(r-x, b-y)<28:
        raise ValueError("选区过小或方向错误，请框住完整物品，短边至少 28 像素")
    return im.crop((x,y,r,b))


def sig(im: Image.Image) -> bytes:
    """Low-resolution RGB signature used solely to discard re-encodes."""
    return im.resize((24,24), Image.Resampling.BILINEAR).tobytes()


def copy_of(a: bytes, b: bytes) -> bool:
    if a==b:
        return True
    diff=np.abs(np.frombuffer(a,np.uint8).astype(np.int16)-np.frombuffer(b,np.uint8))
    return bool(diff.mean()<=1.9 and diff.max()<=24 and np.count_nonzero(diff>9)<=17)


def transform(im: Image.Image):
    crop = im.resize((224,224), Image.Resampling.BICUBIC)
    arr = np.asarray(crop, dtype=np.float32) / 255.
    return crop, np.ascontiguousarray(((arr-MEAN)/STD).transpose(2,0,1),dtype=np.float32)


@dataclass(frozen=True)
class Feature:
    clip: np.ndarray
    cues: np.ndarray
    full_sig: bytes
    crop_sig: bytes

    @property
    def color(self):
        return self.cues[:3*PALETTE]

    @property
    def edge(self):
        return self.cues[3*PALETTE:]

    @property
    def dark_mass(self):
        # Fraction of the weighted image in the first 3 of 8 achromatic luminance bins.
        return round(float(np.square(self.color.reshape(3,PALETTE)[:,-8:-5]).sum()),6)

    def pack(self):
        return self.clip.tobytes(),self.cues.tobytes(),self.full_sig,self.crop_sig

    @classmethod
    def unpack(cls, a,b,c,d):
        if len(a)!=512*4 or len(b)!=CUE_SIZE*4 or len(c)!=1728 or len(d)!=1728:
            raise ValueError("图库索引损坏，请重建索引")
        obj=cls(np.frombuffer(a,dtype=np.float32),np.frombuffer(b,dtype=np.float32),c,d)
        if any(not np.isfinite(x).all() or abs(float(np.linalg.norm(x))-1.)>1e-3 for x in (obj.clip,obj.color,obj.edge)):
            raise ValueError("图库向量校验失败，请选择新运行目录")
        return obj

    def same(self, obj):
        return (copy_of(self.full_sig,obj.full_sig) or copy_of(self.crop_sig,obj.crop_sig)
                or copy_of(self.full_sig,obj.crop_sig) or copy_of(self.crop_sig,obj.full_sig))


class Encoder:
    def __init__(self, n=3):
        start = clock()
        import onnxruntime as ort
        ort.disable_telemetry_events()
        model=locate("SAIG_MODEL_ROOT","saig-models",MODEL)/MODEL
        if not model.is_file():
            raise RuntimeError("缺少 Chinese-CLIP 权重，请把 SAIG_MODEL_ROOT 设为 saig-models 所在位置")
        if file_hash(model)!=SHA:
            raise RuntimeError("Chinese-CLIP 权重 SHA-256 不符，已停止加载")
        opts=ort.SessionOptions()
        opts.intra_op_num_threads=max(1,min(3,n))
        opts.inter_op_num_threads=1
        opts.add_session_config_entry("session.intra_op.allow_spinning","0")
        self.net=ort.InferenceSession(str(model),sess_options=opts,providers=["CPUExecutionProvider"])
        self.opt=ort.RunOptions()
        self.opt.only_execute_path_to_fetches=True
        self.lock=threading.Lock()
        self.load_ms=ms(start)
        self.inputs=[(x.name,x.type,x.shape) for x in self.net.get_inputs()]
        self.outputs=[(x.name,x.type,x.shape) for x in self.net.get_outputs()]
        self.provider=self.net.get_providers()[0]
        self.model_path=model
        self.ort_version=ort.__version__
        self.calls=0

    def encode(self, full: Image.Image, region: Image.Image):
        start=clock()
        crop,tensor=transform(region)
        color=describe(crop)
        # Image output only. ONNX's joint graph also declares two unused text tensors.
        batch={"pixel_values":tensor[None], "input_ids":np.array([[101,102]],np.int64),
               "attention_mask":np.ones((1,2),np.int64)}
        prep=ms(start)
        with self.lock:
            t=clock()
            v=self.net.run(["image_embeds"],batch,self.opt)[0][0]
            latency=ms(t)
            self.calls+=1
            call=self.calls
        norm=np.linalg.norm(v)
        if v.shape!=(512,) or not np.isfinite(v).all() or norm<1e-7:
            raise RuntimeError("图像编码器未返回有效向量")
        return (Feature((v/norm).astype("float32"),color,sig(full),sig(region)),
                crop, {"preprocess_ms":prep,"model_ms":latency,"encoder_call":call})


def compare(query: Feature, bank: dict[str, Feature], omitted=()):
    """No point, time, SKU, filename, semantic label or preferred route available here."""
    scored=[]
    for key,item in bank.items():
        if key in omitted or query.same(item):
            continue
        visual=float(query.clip@item.clip)
        tone=float(query.color@item.color)
        texture=float(query.edge@item.edge)
        scored.append({"id":key,"cos":round(visual,6),"tone":round(tone,6),"texture":round(texture,6)})
    return scored


def rank(scored, color_weight, threshold, gap, limit, edge_weight=0.,power=1):
    out=[dict(row,score=round(min(1.,(1-color_weight-edge_weight)*row["cos"]+color_weight*row["tone"]+edge_weight*row.get("texture",0.)**power),6)) for row in scored]
    out.sort(key=lambda x:-x["score"])
    cutoff=max(threshold,out[0]["score"]-gap) if out else threshold
    for i,x in enumerate(out):
        x["auto"]=bool(x["score"]+1e-8>=cutoff and i<limit)
    return out,round(cutoff,6)

