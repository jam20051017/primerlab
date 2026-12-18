# -*- coding: utf-8 -*-
"""引物核对：模板序列上做电子 PCR，检查结合位点、产物长度与各项参数"""

from . import thermo

_CLEAN = set("ACGTUNRYKMSWBDHV")


def clean_primer(text: str) -> str:
    """只保留碱基字符。

    粘贴 FASTA 时把 ">" 开头的标题行整行丢掉，否则标题里的字母（N、T、M…）
    会被当成碱基混进来，导致模板坐标整体错位。
    """
    if not text:
        return ""
    body = "\n".join(
        ln for ln in str(text).splitlines() if not ln.lstrip().startswith((">", ";"))
    )
    return "".join(c for c in body.upper() if c in _CLEAN)


def _find_all(haystack: str, needle: str) -> list:
    out = []
    i = haystack.find(needle)
    while i >= 0:
        out.append(i)
        i = haystack.find(needle, i + 1)
    return out


def _resolve(template: str, primer: str, allow_trim: int = 8, reverse: bool = False):
    """返回 (实际匹配片段, 位点列表, 5' 端被裁掉的碱基数)。

    允许引物 5' 端带酶切位点等额外碱基：从 5' 端逐个裁掉再匹配。
    反向引物需先裁 5' 端（即其自身书写方向的开头），再取反向互补去比对。
    """
    for trim in range(0, min(allow_trim, max(0, len(primer) - 15)) + 1):
        core = primer[trim:]
        sub = thermo.revcomp(core) if reverse else core
        hits = _find_all(template, sub)
        if hits:
            return sub, hits, trim
    return None, [], 0


def run_pcr(template: str, fwd: str, rev: str, cds=None, exons=None):
    tpl = clean_primer(template)
    f = clean_primer(fwd)
    r = clean_primer(rev)
    if len(tpl) < 30:
        return {"error": "模板序列过短"}
    if len(f) < 15 or len(r) < 15:
        return {"error": "引物长度异常（需 ≥15 nt）"}

    f_seq, f_hits, f_trim = _resolve(tpl, f)
    r_seq, r_hits, r_trim = _resolve(tpl, r, reverse=True)

    boundaries = [e[1] for e in exons[:-1]] if exons and len(exons) > 1 else []
    has_exon = bool(boundaries)
    has_cds = bool(cds)
    matches = []
    if f_seq and r_seq:
        for fp in f_hits:
            for rp in r_hits:
                end = rp + len(r_seq)
                if end <= fp:
                    continue
                product = end - fp
                matches.append({
                    "product": product,
                    "start": fp + 1,
                    "end": end,
                    "span_junction": len([b for b in boundaries if fp < b < end]),
                    "in_cds": bool(cds) and fp >= cds[0] and end <= cds[1],
                })
    matches.sort(key=lambda m: m["product"])

    pm = thermo.pair_metrics(f, r) if len(f) > 5 and len(r) > 5 else {"warnings": [], "tm_diff": 0}
    fm = thermo.primer_metrics(f)
    rm = thermo.primer_metrics(r)

    issues, ok = [], True
    if not f_hits:
        issues.append({"level": "error", "text": "正向引物在模板上找不到完全匹配位点（检查序列或种属/转录本是否选错）"})
        ok = False
    if not r_hits:
        issues.append({"level": "error", "text": "反向引物在模板上找不到完全匹配位点（注意应输入反向引物的 5'→3' 序列）"})
        ok = False
    if not matches:
        if f_hits and r_hits:
            issues.append({"level": "error", "text": "两条引物都有结合位点，但方向不构成扩增（反向引物可能填反了）"})
            ok = False
    else:
        best = matches[0]
        if len(matches) > 1:
            issues.append({"level": "warn",
                           "text": "该模板上存在 %d 种扩增组合（正/反向结合位点分别为 %d / %d 处），需 BLAST 确认特异性"
                                   % (len(matches), len(f_hits), len(r_hits))})
        if best["product"] > 300:
            issues.append({"level": "warn", "text": "最小产物 %d bp，偏长，qPCR 效率可能下降" % best["product"]})
        if not best["span_junction"] and boundaries:
            issues.append({"level": "warn", "text": "产物未跨外显子连接，可能同时扩增基因组 DNA"})
        if not best["in_cds"] and cds:
            issues.append({"level": "warn", "text": "产物不完全位于 CDS 内（可能是 UTR 区域）"})
    for w in pm.get("warnings", []):
        issues.append({"level": "warn", "text": w})
    if fm["hairpin"] >= 5:
        issues.append({"level": "warn", "text": "正向引物存在 %d bp 发夹结构" % fm["hairpin"]})
    if rm["hairpin"] >= 5:
        issues.append({"level": "warn", "text": "反向引物存在 %d bp 发夹结构" % rm["hairpin"]})

    return {
        "pass": ok and not any(i["level"] == "error" for i in issues),
        "has_exon": has_exon,
        "has_cds": has_cds,
        "fwd": {"seq": f, **fm, "sites": len(f_hits), "trim": f_trim},
        "rev": {"seq": r, **rm, "sites": len(r_hits), "trim": r_trim},
        "matches": matches[:10],
        "best": matches[0] if matches else None,
        "issues": issues,
        "tm_diff": pm.get("tm_diff", 0),
        "hetero_dimer": pm.get("hetero_dimer", 0),
        "exon_count": len(exons or []),
    }
