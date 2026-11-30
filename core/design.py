# -*- coding: utf-8 -*-
"""引物设计核心：在目标区域滑动筛选候选引物，配对后打分排序"""

from . import thermo

DEFAULTS = {
    "region": "cds",
    "len_min": 18,
    "len_max": 22,
    "tm_opt": 60.0,
    "tm_tol": 2.0,
    "gc_min": 40.0,
    "gc_max": 60.0,
    "prod_min": 80,
    "prod_max": 200,
    "require_exon": False,
    "num_return": 8,
}


def _max_homopolymer(seq: str) -> int:
    best = run = 1
    for i in range(1, len(seq)):
        run = run + 1 if seq[i] == seq[i - 1] else 1
        best = max(best, run)
    return best


def _junction_inside(pos: int, length: int, boundaries, min_flank: int = 4):
    """引物内部（3' 端与 5' 端各留 min_flank）是否跨越外显子连接"""
    for b in boundaries:
        if pos + min_flank <= b <= pos + length - min_flank:
            return b
    return None


def _candidates(seq, start, end, p, boundaries):
    out = []
    for pos in range(max(0, start), min(len(seq), end) - p["len_min"] + 1):
        for length in range(p["len_min"], p["len_max"] + 1):
            stop = pos + length
            if stop > end:
                break
            sub = seq[pos:stop]
            gc = thermo.gc_percent(sub)
            if not (p["gc_min"] <= gc <= p["gc_max"]):
                continue
            if _max_homopolymer(sub) > 4:
                continue
            if sub[-1] not in "GC":
                continue
            if sum(1 for c in sub[-5:] if c in "GC") > 3:
                continue
            t = thermo.tm(sub)
            if not (p["tm_opt"] - p["tm_tol"] <= t <= p["tm_opt"] + p["tm_tol"]):
                continue
            h_stem, _ = thermo.hairpin(sub)
            if h_stem >= 5:
                continue
            d_len, d_three = thermo.dimer(sub)
            if d_len >= 7 or (d_len >= 5 and d_three):
                continue
            score = abs(t - p["tm_opt"]) * 2.5 + abs(gc - 50) * 0.30
            score += (length - 20) ** 2 * 0.05
            score += h_stem * 1.2 + d_len * 0.8 + max(0, _max_homopolymer(sub) - 3) * 1.5
            out.append({
                "pos": pos,
                "len": length,
                "seq": sub,
                "tm": t,
                "gc": gc,
                "score": score,
                "hairpin": h_stem,
                "self_dimer": d_len,
                "junction": _junction_inside(pos, length, boundaries),
            })
    out.sort(key=lambda c: c["score"])
    keep = out[:220]
    extra = [c for c in out[220:] if c["junction"] is not None][:120]
    keep.extend(extra)
    return keep


def _finalize(cand, seq, direction, boundaries):
    """把候选转换为 5'->3' 引物信息"""
    if direction == "F":
        primer = cand["seq"]
        start = cand["pos"]
    else:
        primer = thermo.revcomp(cand["seq"])
        start = cand["pos"]
    return {
        "seq": primer,
        "start": start,
        "end": start + cand["len"],
        "len": cand["len"],
        "tm": round(cand["tm"], 2),
        "gc": round(cand["gc"], 1),
        "hairpin": cand["hairpin"],
        "self_dimer": cand["self_dimer"],
        "junction": cand["junction"],
    }


def _design_once(seq, region, p, boundaries):
    forw = _candidates(seq, region[0], region[1], p, boundaries)
    rev = _candidates(seq, region[0], region[1], p, boundaries)
    pairs = []
    for f in forw:
        f_info = _finalize(f, seq, "F", boundaries)
        for r in rev:
            r_info = _finalize(r, seq, "R", boundaries)
            product = r_info["end"] - f_info["start"]
            if product < p["prod_min"] or product > p["prod_max"]:
                continue
            if f_info["end"] >= r_info["start"]:
                continue
            span_b = [b for b in boundaries if f_info["start"] < b < r_info["end"]]
            if p["require_exon"] and not span_b:
                continue
            cost = 15 + f["score"] + r["score"] + abs(f_info["tm"] - r_info["tm"]) * 3.5
            cost += abs(product - (p["prod_min"] + p["prod_max"]) / 2) * 0.06
            if span_b:
                cost -= 12
            if f_info["junction"] is not None or r_info["junction"] is not None:
                cost -= 8
            pairs.append({
                "cost": cost,
                "fwd": f_info,
                "rev": r_info,
                "product": product,
                "span_junction": len(span_b),
            })
    pairs.sort(key=lambda x: x["cost"])

    # 对靠前的候选补算引物间二聚体，并据此重新排序
    for pr in pairs[:220]:
        h_len, h_three = thermo.dimer(pr["fwd"]["seq"], pr["rev"]["seq"])
        pr["hetero"] = h_len
        pr["hetero_3p"] = h_three
        if h_len >= 5:
            pr["cost"] += (h_len - 4) * 2.5
            if h_three:
                pr["cost"] += 6
    pairs.sort(key=lambda x: x["cost"])
    return pairs


def design(seq: str, cds, exons, params: dict):
    p = dict(DEFAULTS)
    p.update({k: v for k, v in (params or {}).items() if v is not None})

    boundaries = [e[1] for e in exons[:-1]] if exons and len(exons) > 1 else []
    cds = tuple(cds) if cds else None
    full = (0, len(seq))

    if p.get("region") == "cds" and cds:
        region = cds
    elif p.get("region") == "custom" and p.get("custom_start") and p.get("custom_end"):
        region = (int(p["custom_start"]) - 1, int(p["custom_end"]))
        region = (max(0, region[0]), min(len(seq), region[1]))
        if region[1] <= region[0]:
            region = full
    else:
        region = full

    attempts = [
        (region, p, ""),
        (region, {**p, "gc_min": max(20, p["gc_min"] - 12), "gc_max": min(80, p["gc_max"] + 12),
                  "tm_tol": p["tm_tol"] + 1.5}, "已放宽 GC 与 Tm 限制"),
        (full, {**p, "gc_min": 25, "gc_max": 75, "tm_tol": p["tm_tol"] + 3,
                "require_exon": False}, "已扩大到全序列并放宽条件"),
    ]

    chosen, note = [], ""
    for reg, pp, msg in attempts:
        pairs = _design_once(seq, reg, pp, boundaries)
        if pairs:
            chosen, note = pairs, msg
            break
    if not chosen:
        return {"pairs": [], "note": "未找到满足条件的引物对，请放宽 Tm / GC / 产物长度条件"}

    results, used = [], []
    for pr in chosen:
        amp = (pr["fwd"]["start"], pr["rev"]["end"])
        # 产物区间高度重叠的只保留一条，保证结果多样性
        if any(min(amp[1], u[1]) - max(amp[0], u[0]) > 0.5 * (amp[1] - amp[0]) for u in used):
            continue
        pm = thermo.pair_metrics(pr["fwd"]["seq"], pr["rev"]["seq"])
        warns = list(pm["warnings"])
        if not pr["span_junction"]:
            warns.append("未跨外显子连接，可能扩增基因组 DNA")
        if pr["fwd"]["junction"] is not None or pr["rev"]["junction"] is not None:
            warns = [w for w in warns if "未跨外显子" not in w]
        results.append({
            "fwd": pr["fwd"],
            "rev": pr["rev"],
            "product": pr["product"],
            "product_start": amp[0] + 1,
            "product_end": amp[1],
            "span_junction": pr["span_junction"],
            "junction_primer": "F" if pr["fwd"]["junction"] is not None else (
                "R" if pr["rev"]["junction"] is not None else ""),
            "tm_diff": pm["tm_diff"],
            "hetero_dimer": pm["hetero_dimer"],
            "warnings": warns,
            "score": round(min(100.0, max(0.0, 100 - pr["cost"])), 1),
        })
        used.append(amp)
        if len(results) >= int(p["num_return"]):
            break

    return {
        "pairs": results,
        "note": note,
        "region": [region[0] + 1, region[1]],
        "boundaries": [b + 1 for b in boundaries],
    }
