"""Opt-in, transient ordering for already retrieved and still-pending items.

The automatic result, original scores, review actions and timeline are immutable
inputs. Only the cached visual embeddings of gallery items are compared here.
This module never infers on a new image and never writes to a record.
"""
from __future__ import annotations
import numpy as np


def plan(row_states, vectors):
    """Return order permutations and the two nearest reviewed references.

    row_states is a sequence of (id, automatically_retrieved, decision) in the
    original score order. Explicitly included non-automatic images can serve
    as references. Unseen and unreviewed manual additions remain untouched.
    """
    pending=[k for k,automatic,d in row_states if automatic and d is None]
    positives=[k for k,_,d in row_states if d=="include"]
    negatives=[k for k,_,d in row_states if d=="exclude"]
    info={k:{} for k in pending}
    result=dict(pending=pending,positive_count=len(positives),negative_count=len(negatives),
                comparisons=info,orders={})
    if len(pending)<2 or not (positives or negatives):
        return result

    def stack(keys):
        values=np.stack([vectors[k] for k in keys])
        if (values.shape!=(len(keys),512) or not np.isfinite(values).all()
            or not np.allclose(np.linalg.norm(values,axis=1),1.,atol=1e-3)):
            raise ValueError("图库视觉向量异常，保留原排序")
        return values

    todo=stack(pending)
    for mode,refs in (("positive",positives),("negative",negatives)):
        if not refs:
            continue
        similarity=np.clip(todo@stack(refs).T,-1.,1.)
        nearest=np.argmax(similarity,axis=1)
        for i,(key,j) in enumerate(zip(pending,nearest)):
            info[key][mode]=dict(id=refs[j],cos=round(float(similarity[i,j]),6))
        # Python's stable sort preserves the original ranking for equal values.
        result["orders"][mode]=sorted(pending,key=lambda k:info[k][mode]["cos"],reverse=mode=="positive")
    if positives and negatives:
        for value in info.values():
            value["margin"]=round(value["positive"]["cos"]-value["negative"]["cos"],6)
        result["orders"]["both"]=sorted(pending,key=lambda k:-info[k]["margin"])
    return result


def review_order(archive,rid,revision):
    # Take one consistent, read-only snapshot across browser windows.
    with archive.lock:
        record=archive.read(rid)
        if record["revision"]!=revision:
            raise ValueError("复核已在另一窗口更新，请重新打开历史记录")
        states=[(r["id"],r["auto"],r["decision"]) for r in record["ranking"]]
        visual={k:archive.bank[k].clip for k,_,_ in states}
    return dict(ok=True,id=rid,revision=revision,**plan(states,visual))

