"""Second-pass screening. Input is limited to appearance scores, never metadata."""
RULE = dict(floor=.80, distance=.065, visual=.78, tone=.73, density=5, break_gap=.020)

def partition(rows):
    """Annotate original results in place. Leave scores, order and auto flags intact."""
    peak = rows[0]['score'] if rows else 0.
    cutoff = round(max(RULE['floor'],peak-RULE['distance']),6)
    pool=[]
    for row in rows:
        reason = ('未达原始下限或超出候选上限' if not row['auto'] else
                  '低于优先复核线' if row['score']<cutoff else
                  '图像余弦偏低' if row['cos']<RULE['visual'] else
                  '颜色差异较大' if row['tone']<RULE['tone'] else '')
        row.update(priority=False, reason=reason)
        if not reason:
            pool.append(row)
    count=len(pool)
    keep=count
    if count>RULE['density']:
        # Dense, ambiguous result. Admit only a distinctly separated leading group.
        gaps=[round(pool[i]['score']-pool[i+1]['score'],6) for i in range(RULE['density'])]
        keep=gaps.index(max(gaps))+1 if max(gaps)>=RULE['break_gap'] else 0
    for i,row in enumerate(pool):
        row.update(priority=i<keep, reason='外观分数与颜色均达优先线' if i<keep else '近似物密集，逐图核对')
    # Separate, opt-in audit queue. Never enlarge raw or priority results.
    by_visual = sorted(rows, key=lambda x:-x["cos"])
    min_cos = round(max(.78, by_visual[0]["cos"]-.15),6) if rows else .78
    extra = [x for x in by_visual if not x["auto"] and x["cos"]>=min_cos][:4]
    for i,x in enumerate(extra,1):
        x.update(supplement=i, reason="补查建议 · 视觉余弦达线，但未进原始候选")
    return dict(extra_floor=min_cos, supplements=len(extra), **RULE, cutoff=cutoff, before_density=count, kept=keep,
                automatic=sum(x['auto'] for x in rows), compared=len(rows))

