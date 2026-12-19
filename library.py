"""Local gallery, immutable automatic ranking and separate human decisions."""
from __future__ import annotations
import base64
import binascii
import contextlib
import datetime as dt
import io
import json
import math
import re
import secrets
import sqlite3
from triage import partition
from engine import MODEL
import threading
from pathlib import Path
from engine import (ROOT, SHA, MAX_BYTES, Encoder, Feature, clock, ms, file_hash,
                    decode, clip, raster, digest, dump, compare, rank)

MEDIA = ROOT/"samples"
WEB = ROOT/"web"
POLICY = json.loads((ROOT/"policy.json").read_text(encoding="utf-8"))
MANIFEST_HASH = "025c8f7ec07ead9febfe8709b42950c91f7ee524165a39a5f82f159f15687a0b"
POINTS = {"A":"北站口", "B":"书店街", "C":"滨河廊", "D":"西广场"}
ID_PATTERN = re.compile("[a-f0-9]{64}")
SCHEMA = """
CREATE TABLE IF NOT EXISTS images (
  id TEXT PRIMARY KEY, meta TEXT NOT NULL, pixels BLOB, clip BLOB NOT NULL,
  palette BLOB NOT NULL, full_sig BLOB NOT NULL, crop_sig BLOB NOT NULL, model TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY, created INTEGER NOT NULL, query TEXT NOT NULL, encoded BLOB NOT NULL,
  ranking TEXT NOT NULL, edits TEXT NOT NULL, latency TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
"""


def epoch():
    return int(dt.datetime.now().timestamp()*1000)


def check_timestamp(value):
    if value is not None and (type(value) is not int or not 0<=value<=253402271999999):
        raise ValueError("时间必须是统一时基的非负整数毫秒或留空")
    return value


def verify_policy():
    if POLICY!={'version': 2, 'weight': 0.25, 'texture': 0.15, 'power': 5, 'threshold': 0.82, 'gap': 0.12, 'limit': 10, 'dark_mass': 0.45, 'dark': {'weight': 0.18, 'texture': 0.0, 'power': 1, 'threshold': 0.72, 'gap': 0.14, 'limit': 10}}:
        raise RuntimeError("评分参数与锁定记录不一致")


def valid_manifest():
    verify_policy()
    if file_hash(MEDIA/"manifest.json")!=MANIFEST_HASH:
        raise RuntimeError("模拟图库清单被修改，请解压原始交付包")
    src=json.loads((MEDIA/"manifest.json").read_text(encoding="utf-8"))
    seen=set()
    for row in src["queries"]+src["gallery"]:
        key=row["id"]
        if not ID_PATTERN.fullmatch(key) or key in seen or file_hash(MEDIA/(key+".jpg"))!=key:
            raise RuntimeError("样例图片重复或校验失败")
        seen.add(key)
    return src


def route(rows):
    """Order by time only. Equal times share one instant, null times are excluded."""
    timed=[{k:r[k] for k in ("id","point","ts_ms")} for r in rows if r["ts_ms"] is not None]
    timed.sort(key=lambda r:r["ts_ms"])
    return timed


def topublic(rows):
    return [{k:v for k,v in row.items() if k!="source_hash"} for row in rows]


class Archive:
    def __init__(self, runtime, empty=False):
        t=clock()
        self.lock=threading.RLock()
        self.folder=Path(runtime).resolve()
        self.folder.mkdir(exist_ok=True,parents=True)
        empty=empty or not (MEDIA/"manifest.json").is_file()
        self.empty=empty
        self.dbfile=self.folder/("import-only.sqlite" if empty else "gallery.sqlite")
        if empty:
            verify_policy()
            self.data={"queries":[], "gallery":[]}
        else:
            self.data=valid_manifest()
        self.samples={q["id"]:q for q in self.data["queries"]}
        self.configured={} if empty else {g["id"]:dict(g,source="synthetic") for g in self.data["gallery"]}
        self.encoder=Encoder()
        self.bank={}
        self.items={}
        self.ready_since=epoch()
        self.query_count=0
        self.reindex()
        self.startup_cached=len(self.bank)-self.index_added
        self.startup_ms=ms(t)

    @contextlib.contextmanager
    def db(self):
        with contextlib.closing(sqlite3.connect(self.dbfile, timeout=8)) as conn:
            with conn:
                yield conn

    def reindex(self):
        t=clock()
        added=0
        with self.db() as c:
            c.executescript(SCHEMA)
            known=dict(c.execute("SELECT k,v FROM settings"))
            expected="empty" if self.empty else MANIFEST_HASH
            if known and (known.get("manifest")!=expected or known.get("model")!=SHA or known.get("cues")!="hsv-hog-v2"):
                raise RuntimeError("运行目录属于其他版本，请另选 --runtime")
            c.executemany("INSERT OR REPLACE INTO settings(k,v) VALUES(?,?)",[("manifest",expected),("model",SHA),("cues","hsv-hog-v2")])
            for key,meta,a,b,u,v,m in c.execute("SELECT id,meta,clip,palette,full_sig,crop_sig,model FROM images ORDER BY rowid"):
                record=json.loads(meta)
                if m!=SHA or record["id"]!=key or (record["source"]=="synthetic" and record!=self.configured.get(key)):
                    raise RuntimeError("索引信息不符，请为 --runtime 选择新的空目录")
                self.bank[key]=Feature.unpack(a,b,u,v)
                self.items[key]=record
            for key,row in self.configured.items():
                if key in self.bank:
                    continue
                im=decode((MEDIA/(key+".jpg")).read_bytes())
                vector=self.encoder.encode(im,clip(im,row["box"]))[0]
                self.insert(c,row,None,vector)
                self.bank[key]=vector
                self.items[key]=row
                added+=1
            self.index_ms=ms(t)
            self.index_added=added
            if added or not known:
                c.execute("INSERT OR REPLACE INTO settings(k,v) VALUES(?,?)",("initial_ms",str(self.index_ms)))
            self.initial_ms=float(known.get("initial_ms",self.index_ms))

    @staticmethod
    def insert(c,row,pixels,vector):
        c.execute("INSERT INTO images VALUES(?,?,?,?,?,?,?,?)",(row["id"],dump(row),pixels,*vector.pack(),SHA))

    def state(self):
        with self.lock,self.db() as c:
            history=[]
            for key,created,q,lat,revision in c.execute("SELECT id,created,query,latency,revision FROM records ORDER BY rowid DESC LIMIT 20"):
                query=json.loads(q)
                history.append(dict(id=key,created=created,query_id=query["id"],mode=query["mode"],
                                    revision=revision,elapsed_ms=json.loads(lat).get("elapsed_ms")))
            return dict(ok=True,version="1.2.0",points=POINTS,policy=POLICY,history=history,
                        samples=list(self.samples.values()),total=len(self.bank),builtins=len(self.configured),
                        point_counts={p:sum(x["point"]==p for x in self.items.values()) for p in POINTS},
                        unknown=sum(x["ts_ms"] is None for x in self.items.values()),
                        empty_mode=self.empty,index_ms=self.index_ms,index_added=self.index_added,
                        initial_ms=self.initial_ms,startup_ms=self.startup_ms,model_ms=self.encoder.load_ms,
                        provider=self.encoder.provider,sha256=SHA,model="Chinese-CLIP ViT-B/16 · INT8")

    def media(self,key):
        if not ID_PATTERN.fullmatch(key):
            raise KeyError
        if key in self.samples or key in self.configured:
            return (MEDIA/(key+".jpg")).read_bytes()
        with self.db() as c:
            item=c.execute("SELECT pixels FROM images WHERE id=?",(key,)).fetchone()
        if not item or not item[0]:
            raise KeyError
        return item[0]

    def focus(self,key):
        with self.db() as c:
            row=c.execute("SELECT encoded FROM records WHERE id=?",(key,)).fetchone()
            if not row:
                raise KeyError
            return row[0]

    def receive(self,req,ingest=False):
        if req.get("consent") is not True:
            raise ValueError("请确认图片来源合规、没有人脸且不含真实监控")
        key=req.get("sample")
        if key:
            if not isinstance(key,str) or key not in self.samples or req.get("image"):
                raise ValueError("样例不存在或输入有冲突")
            sample=self.samples[key]
            raw=self.media(key)
            box=req.get("box",sample["box"])
            mode=req.get("mode",sample["mode"])
        else:
            encoded=req.get("image")
            if not isinstance(encoded,str) or not encoded:
                raise ValueError("请选一张新图")
            if encoded.startswith("data:"):
                encoded=encoded.partition(",")[2]
            if len(encoded)>4*((MAX_BYTES+2)//3):
                raise ValueError("图片超过 10 MB")
            try:
                raw=base64.b64decode(encoded,validate=True)
            except (ValueError,binascii.Error) as exc:
                raise ValueError("图片传输不完整，请重试") from exc
            key=digest(raw)
            sample=self.samples.get(key)
            box=req.get("box",[0,0,1,1])
            mode=req.get("mode","object")
        if mode not in ("object","garment"):
            raise ValueError("仅支持物品或内置合成衣装")
        if mode=="garment" and (not sample or sample["mode"]!="garment"):
            raise ValueError("衣装输入仅限已核验的无头合成样例，禁用外部人员图")
        if sample and sample["mode"]=="garment" and mode!="garment":
            raise ValueError("合成衣装需按衣装模式框选")
        im=decode(raw)
        region=clip(im,box)
        if mode=="garment":
            a,b,c,d=sample["box"]
            x,y,r,v=box
            if x<a-1e-5 or y<b-1e-5 or r>c+1e-5 or v>d+1e-5:
                raise ValueError("衣装选区须在已核验的合成衣装范围内，点复位选框可恢复")
        return key,mode,box,im,region

    def add(self,req):
        point=req.get("point")
        if not isinstance(point,str) or point not in POINTS:
            raise ValueError("请选择 A、B、C 或 D")
        stamp=check_timestamp(req.get("ts_ms"))
        t=clock()
        key,mode,box,im,region=self.receive(req,True)
        if mode!="object":
            raise ValueError("外部入库仅接受物品图")
        # Keep only the user's selected region with EXIF and filename removed.
        region.thumbnail((1600,1600))
        pixels=raster(region,"JPEG")
        public_id=digest(pixels)
        saved=decode(pixels)
        feature,_,times=self.encoder.encode(im,saved)
        with self.lock:
            if len(self.bank)-len(self.configured)>=500:
                raise ValueError("本目录已新增 500 张，请另选独立运行目录")
            for other,vec in self.bank.items():
                if (other in (key,public_id) or self.items[other].get("source_hash")==key or
                        feature.same(vec)):
                    raise ValueError("图库已有同图或重编码副本，未重复建库")
            meta=dict(id=public_id,source_hash=key,source="import",box=[0,0,1,1],point=point,ts_ms=stamp)
            with self.db() as c:
                self.insert(c,meta,pixels,feature)
            self.items[public_id]=meta
            self.bank[public_id]=feature
        return dict(ok=True,id=public_id,point=point,ts_ms=stamp,total=len(self.bank),time_ms=ms(t),**times)

    def search(self,req):
        start=clock()
        threshold=req.get("threshold",POLICY["threshold"])
        if type(threshold) not in (int,float) or not math.isfinite(threshold) or not 0<=threshold<=1:
            raise ValueError("相似度下限须在 0 和 1 之间")
        key,mode,box,im,region=self.receive(req)
        decoded=ms(start)
        feature,encoded,timing=self.encoder.encode(im,region)
        dark=feature.dark_mass>=POLICY["dark_mass"]
        active=POLICY["dark"] if dark else POLICY
        adaptive="threshold" not in req
        if adaptive:
            threshold=active["threshold"]
        config={k:active[k] for k in ("weight","texture","power","gap","limit")}
        t=clock()
        with self.lock:
            omitted={key}|{k for k,v in self.items.items() if v.get("source_hash")==key}
            ranking,effective=rank(compare(feature,self.bank,omitted),active["weight"],threshold,
                                   active["gap"],active["limit"],active["texture"],active["power"])
            screen=partition(ranking)
            self.query_count+=1
            rid=secrets.token_hex(16)
            trace=dict(model="Chinese-CLIP ViT-B/16 INT8", weights=MODEL, sha256=SHA,
                       provider=self.encoder.provider, ort=self.encoder.ort_version, device="CPU",
                       model_load_ms=self.encoder.load_ms, startup_ms=self.startup_ms,
                       index_ms=self.index_ms, index_added=self.index_added,
                       index_cached=self.startup_cached,
                       serial=self.query_count, input_shape=[1,3,224,224], output_dim=512,
                       cache_hit=False, request_id=rid, screen=screen,
                       best=ranking[0]["score"] if ranking else None)
            query=dict(id=key,mode=mode,box=box,width=im.width,height=im.height,
                       trace=trace,profile="dark" if dark else "standard",parameters=config,adaptive=adaptive,dark_mass=feature.dark_mass,
                       threshold=threshold,effective=effective,total=len(self.bank),skipped=len(self.bank)-len(ranking))
            timing.update(decode_ms=decoded,postprocess_ms=ms(t))
            encoded_bytes=raster(encoded)
            with self.db() as c:
                c.execute("INSERT INTO records VALUES(?,?,?,?,?,?,?,?)",
                          (rid,epoch(),dump(query),encoded_bytes,dump(ranking),"[]",dump(timing),0))
                timing["backend_ms"]=ms(start)
                c.execute("UPDATE records SET latency=? WHERE id=?",(dump(timing),rid))
            return self.read(rid)

    @staticmethod
    def readrow(c,rid):
        if not isinstance(rid,str) or not re.fullmatch("[a-f0-9]{32}",rid):
            raise KeyError
        row=c.execute("SELECT created,query,ranking,edits,latency,revision FROM records WHERE id=?",(rid,)).fetchone()
        if not row:
            raise KeyError
        return (row[0],*(json.loads(v) for v in row[1:5]),row[5])

    def read(self,rid,extra=False):
        with self.lock,self.db() as c:
            created,q,ranking,edits,timing,rev=self.readrow(c,rid)
            decisions={}
            for e in edits:
                if e["action"]=="reset":
                    decisions.clear()
                elif e["action"]=="undo":
                    decisions.pop(e["id"],None)
                else:
                    decisions[e["id"]]=e["action"]
            merged=[]
            for rankrow in ranking:
                key=rankrow["id"]
                decision=decisions.get(key)
                merged.append(dict(self.items[key],**rankrow,decision=decision,
                                   active=decision=="include" or (rankrow.get("priority",False) and decision!="exclude")))
            actual=[x for x in merged if x["active"]]
            automatic=[x for x in merged if x["auto"]]
            priority=[x for x in automatic if x.get("priority")]
            confirmed=[x for x in merged if x["decision"]=="include"]
            visible=merged if extra else [x for x in merged if x["auto"] or x["decision"]]
            return dict(ok=True,id=rid,created=created,query=q,timings=timing,cached=False,
                        revision=rev,edits=edits,ranking=topublic(visible),extra_count=len(merged)-len(visible),
                        suggested_ids=[x["id"] for x in sorted(merged,key=lambda x:x.get("supplement",999)) if x.get("supplement")],
                        priority_ids=[x["id"] for x in priority],priority_route=route(priority),
                        result_ids=[x["id"] for x in automatic],route=route(automatic),
                        reviewed_ids=[x["id"] for x in actual],reviewed_route=route(actual),
                        confirmed_ids=[x["id"] for x in confirmed],confirmed_route=route(confirmed),
                        untimed=[x["id"] for x in actual if x["ts_ms"] is None],
                        pending=sum(x["decision"] is None for x in automatic))

    def review(self,req):
        rid=req.get("record")
        with self.lock:
            with self.db() as c:
                c.execute("BEGIN IMMEDIATE")
                _,_,ranking,edits,_,rev=self.readrow(c,rid)
                if type(req.get("revision")) is not int or req["revision"]<0:
                    raise ValueError("复核需要有效版本号，请重新读取记录")
                if req["revision"]!=rev:
                    raise ValueError("复核内容已在另一窗口变更，请从历史重新打开")
                action=req.get("action")
                if action not in ("include","exclude","undo","reset"):
                    raise ValueError("未知复核动作")
                key=req.get("id") if action!="reset" else None
                if action!="reset" and key not in {x["id"] for x in ranking}:
                    raise ValueError("该图片不在本次检索内")
                if action!="reset":
                    old=None
                    for e in reversed(edits):
                        if e["action"]=="reset":break
                        if e["id"]==key:
                            old=None if e["action"]=="undo" else e["action"]
                            break
                    if old==action or (action=="undo" and old is None):
                        raise ValueError("复核状态未变化，无需重复写入")
                edits.append(dict(id=key,action=action,at=epoch(),revision=rev+1))
                c.execute("UPDATE records SET edits=?,revision=? WHERE id=?",(dump(edits),rev+1,rid))
            return self.read(rid,req.get("extra") is True)

    def record_latency(self,req):
        rid=req.get("record")
        with self.lock,self.db() as c:
            _,_,_,_,times,_=self.readrow(c,rid)
            if "elapsed_ms" in times:
                return dict(ok=True,timings=times)
            fields=("elapsed_ms","render_ms","transfer_ms")
            for x in fields:
                v=req.get(x)
                if type(v) not in (float,int) or not math.isfinite(v) or not 0<=v<=3_600_000:
                    raise ValueError("浏览器测时数据无效")
            if req["elapsed_ms"]<times["backend_ms"] or req["render_ms"]>req["elapsed_ms"]:
                raise ValueError("端到端耗时不能短于实际处理耗时")
            times.update({x:round(req[x],3) for x in fields})
            c.execute("UPDATE records SET latency=? WHERE id=?",(dump(times),rid))
            return dict(ok=True,timings=times)

    def predict(self,rid):
        result=self.read(rid)
        return dict(fixture=False,query_id=result["query"]["id"],result_ids=result["result_ids"],
                    route=result["route"],elapsed_ms=result["timings"].get("elapsed_ms"),cached=False)

    def export(self,rid):
        r=self.read(rid)
        ids=list(dict.fromkeys([r["query"]["id"]]+[row["id"] for row in r["ranking"]]+
                    [e["id"] for e in r["edits"] if e["id"]]))
        aliases={key:f"图片{i:03d}" for i,key in enumerate(ids)}
        def events(steps):
            return [dict(point=x["point"],id=aliases[x["id"]],ts_ms=x["ts_ms"]) for x in steps]
        return dict(scope="仅外观候选，模拟点位与模拟时间，须人工复核，非身份结论。无原图、姓名、路径与向量。",
                    version="1.2.0",query_id=aliases[r["query"]["id"]],threshold=r["query"]["threshold"],
                    timings=r["timings"],revision=r["revision"],pending=r["pending"],
                    candidates=[dict(id=aliases[x["id"]],score=x["score"],point=x["point"],ts_ms=x["ts_ms"],
                                     automatic=x["auto"],priority=x.get("priority",False),reason=x.get("reason","历史版本"),decision=x["decision"]) for x in r["ranking"]],
                    automatic_route=events(r["route"]),priority_route=events(r["priority_route"]),reviewed_route=events(r["reviewed_route"]),
                    confirmed_route=events(r["confirmed_route"]),profile=r["query"]["profile"],
                    untimed=[aliases[k] for k in r["untimed"]],
                    edits=[dict(action=e["action"],id=aliases.get(e["id"]),revision=i+1,at=e["at"]) for i,e in enumerate(r["edits"])])

    def clear(self,req):
        if req.get("confirm") is not True:
            raise ValueError("删除本地记录需要确认")
        with self.lock:
            imported=[k for k in self.items if k not in self.configured] if req.get("imports") is True else []
            with self.db() as c:
                c.execute("PRAGMA secure_delete=ON")
                c.execute("DELETE FROM records")
                c.executemany("DELETE FROM images WHERE id=?",[(k,) for k in imported])
            for k in imported:
                del self.bank[k], self.items[k]
        return dict(ok=True,removed_imports=len(imported))

