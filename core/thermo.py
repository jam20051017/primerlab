# -*- coding: utf-8 -*-
"""引物热力学参数与二级结构评估（纯 Python，依赖 Biopython 的 Tm_NN 表）"""

from Bio.SeqUtils import MeltingTemp as mt

_COMP = str.maketrans(
    "ACGTUNRYKMSWBDHVacgtunrykmswbdhv",
    "TGCAANYRMKSWVHDBtgcaanyrmkswvhdb",
)


def revcomp(seq: str) -> str:
    return seq.translate(_COMP)[::-1]


def gc_percent(seq: str) -> float:
    s = seq.upper()
    if not s:
        return 0.0
    return 100.0 * (s.count("G") + s.count("C")) / len(s)


# 50 mM Na+ / 1.5 mM Mg2+ / 0.2 mM dNTP / 250 nM 引物，与常规 qPCR 体系接近
TM_SETTINGS = dict(Na=50, K=0, Tris=0, Mg=1.5, dNTPs=0.2, dnac1=250, dnac2=250, saltcorr=5)


def tm(seq: str) -> float:
    """最近邻法 Tm（SantaLucia 1998 统一参数 + Owczarzy 盐校正）"""
    s = seq.upper()
    try:
        return mt.Tm_NN(s, nn_table=mt.DNA_NN3, **TM_SETTINGS)
    except Exception:
        n = len(s)
        if n == 0:
            return 0.0
        return 64.9 + 41 * (s.count("G") + s.count("C") - 16.4) / n


def _runs(a: str, b: str):
    """在所有相对位移上找 a 与 b 的连续相同片段，返回 (长度, a起点, b起点) 列表"""
    la, lb = len(a), len(b)
    out = []
    for shift in range(-lb + 1, la):
        run = 0
        run_a = run_b = 0
        for i in range(lb):
            j = i + shift
            if 0 <= j < la and a[j] == b[i]:
                if run == 0:
                    run_a, run_b = j, i
                run += 1
                if run >= 3:
                    out.append((run, run_a, run_b))
            else:
                run = 0
    return out


def dimer(p1: str, p2: str = None):
    """二聚体评估。返回 (最长互补连续碱基数, 是否涉及 3' 端)"""
    a = p1.upper()
    if p2 is None or p2 == p1:
        b = revcomp(a)
    else:
        b = revcomp(p2.upper())
    runs = _runs(a, b)
    if not runs:
        return 0, False
    length, a_start, b_start = max(runs, key=lambda x: (x[0], -x[1]))
    if length < 4:
        return length, False
    # b 的 5' 端对应 p2 的 3' 端；a 的 3' 端对应 p1 的 3' 端
    three = (a_start + length >= len(a)) or (b_start == 0)
    return length, three


def hairpin(p: str, min_loop: int = 3):
    """发夹结构评估，返回 (茎长, 折叠位置)"""
    s = p.upper()
    n = len(s)
    for stem in range(min(6, n // 2), 2, -1):
        for i in range(0, n - 2 * stem - min_loop + 1):
            head = s[i:i + stem]
            target = revcomp(head)
            for k in range(i + stem + min_loop, n - stem + 1):
                if s[k:k + stem] == target:
                    return stem, (i, k)
    return 0, None


def end_stability(p: str, window: int = 5) -> float:
    """3' 端 5 个碱基的 GC 数，用于评估错配延伸风险"""
    s = p.upper()[-window:]
    return float(s.count("G") + s.count("C"))


def primer_metrics(seq: str) -> dict:
    d_len, d_three = dimer(seq)
    h_stem, _ = hairpin(seq)
    return {
        "tm": round(tm(seq), 2),
        "gc": round(gc_percent(seq), 1),
        "len": len(seq),
        "hairpin": h_stem,
        "self_dimer": d_len,
        "self_dimer_3p": d_three,
        "end_gc": end_stability(seq),
    }


def pair_metrics(fwd: str, rev: str) -> dict:
    h_len, h_three = dimer(fwd, rev)
    warns = []
    if h_len >= 7:
        warns.append("引物间二聚体较强（互补 %d bp）" % h_len)
    elif h_len >= 5 and h_three:
        warns.append("引物 3' 端存在互补，可能形成二聚体")
    tm_f, tm_r = tm(fwd), tm(rev)
    dt = abs(tm_f - tm_r)
    if dt > 2.0:
        warns.append("两条引物 Tm 相差 %.1f ℃" % dt)
    return {
        "tm_diff": round(dt, 2),
        "hetero_dimer": h_len,
        "hetero_dimer_3p": h_three,
        "warnings": warns,
    }
