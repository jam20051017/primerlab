# -*- coding: utf-8 -*-
"""NCBI E-utilities 检索：基因 -> RefSeq mRNA -> 序列 / CDS / 外显子结构"""

import io
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from Bio import SeqIO

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(BASE, "data", "cache")
os.makedirs(CACHE_DIR, exist_ok=True)

EUTILS = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/"
_UA = "PrimerLab/1.0 (local primer design helper)"
_lock = threading.Lock()
_last_call = [0.0]


def _build_opener():
    """默认直连，不走系统代理。

    Windows 的代理设置（注册表里的 ProxyServer）经常是代理软件关掉之后的残留，
    urllib 会照读不误，结果所有请求都 ConnectionRefused——而浏览器/curl 却是好的，
    表现就是「明明能上网，工具却提示连不上 NCBI」。
    确实需要代理的话，启动前设环境变量 PRIMERLAB_PROXY=http://127.0.0.1:端口。
    """
    proxy = os.environ.get("PRIMERLAB_PROXY", "").strip()
    handler = urllib.request.ProxyHandler({"http": proxy, "https": proxy} if proxy else {})
    return urllib.request.build_opener(handler)


_OPENER = _build_opener()


class NCBIError(RuntimeError):
    pass


def _friendly_error(exc) -> str:
    """把底层异常翻译成人话，方便直接显示给用户"""
    if isinstance(exc, NCBIError):  # 已经是人话了，别再包一层
        return str(exc)
    if isinstance(exc, urllib.error.HTTPError):
        if exc.code == 429:
            return "NCBI 限流（请求太频繁），等几秒再试"
        if exc.code in (502, 503, 504):
            return "NCBI 服务暂时不可用（HTTP %d），稍后重试" % exc.code
        if exc.code == 404:
            return "NCBI 找不到这条记录（HTTP 404）"
        if exc.code == 400:
            return "NCBI 不接受这个请求（HTTP 400），登录号可能不存在"
        return "NCBI 返回错误 HTTP %d" % exc.code
    text = str(exc)
    low = text.lower()
    if "timed out" in low or "timeout" in low:
        return "连接 NCBI 超时，请检查网络后重试"
    if "getaddrinfo" in low or "name or service" in low or "temporary failure" in low:
        return "无法解析 NCBI 域名，请检查网络或 DNS"
    if "connection" in low or "network" in low or "10061" in text or "10060" in text:
        return "连不上 NCBI，请检查网络（是否开了代理/防火墙）"
    return "网络错误：%s" % text[:80]


def _fetch(url: str) -> str:
    """带限速与重试的 GET（NCBI 未授权密钥限 3 请求/秒）"""
    last_err = None
    for attempt in range(5):
        with _lock:
            gap = time.time() - _last_call[0]
            if gap < 0.36:
                time.sleep(0.36 - gap)
            _last_call[0] = time.time()
        try:
            req = urllib.request.Request(url, headers={"User-Agent": _UA})
            with _OPENER.open(req, timeout=45) as resp:
                return resp.read().decode("utf-8", "ignore")
        except urllib.error.HTTPError as exc:  # 限流/服务端错误才有必要重试
            last_err = exc
            if exc.code in (429, 502, 503, 504):
                wait = 2.0 + attempt * 2
                try:
                    ra = exc.headers.get("Retry-After")
                    if ra:
                        wait = max(wait, float(ra))
                except Exception:
                    pass
                time.sleep(min(wait, 15))
                continue
            break
        except Exception as exc:  # 网络抖动重试
            last_err = exc
            time.sleep(1.2 + attempt)
    raise NCBIError(_friendly_error(last_err))


def _eutil(endpoint: str, params: dict) -> str:
    params = dict(params)
    params.setdefault("tool", "primerlab")
    return _fetch(EUTILS + endpoint + "?" + urllib.parse.urlencode(params))


ORGANISMS = [
    {"value": "Homo sapiens", "label": "人 Homo sapiens", "taxid": 9606},
    {"value": "Mus musculus", "label": "小鼠 Mus musculus", "taxid": 10090},
    {"value": "Rattus norvegicus", "label": "大鼠 Rattus norvegicus", "taxid": 10116},
    {"value": "Macaca mulatta", "label": "猕猴 Macaca mulatta", "taxid": 9544},
    {"value": "Sus scrofa", "label": "猪 Sus scrofa", "taxid": 9823},
    {"value": "Bos taurus", "label": "牛 Bos taurus", "taxid": 9913},
    {"value": "Gallus gallus", "label": "鸡 Gallus gallus", "taxid": 9031},
    {"value": "Danio rerio", "label": "斑马鱼 Danio rerio", "taxid": 7955},
    {"value": "Xenopus laevis", "label": "非洲爪蟾 Xenopus laevis", "taxid": 8355},
    {"value": "Drosophila melanogaster", "label": "果蝇 Drosophila melanogaster", "taxid": 7227},
    {"value": "Saccharomyces cerevisiae", "label": "酿酒酵母 S. cerevisiae", "taxid": 559292},
    {"value": "Arabidopsis thaliana", "label": "拟南芥 Arabidopsis thaliana", "taxid": 3702},
    {"value": "Oryza sativa", "label": "水稻 Oryza sativa", "taxid": 39947},
    {"value": "Escherichia coli", "label": "大肠杆菌 E. coli", "taxid": 511145},
]

_ACC_RE = re.compile(r"^(NM_|NR_|XM_|XR_|NC_|NG_)\d+(\.\d+)?$", re.I)

_TAX_CACHE = os.path.join(CACHE_DIR, "taxonomy.json")
_tax_lock = threading.Lock()


def _load_tax_cache() -> dict:
    try:
        with open(_TAX_CACHE, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return {}


def resolve_taxid(name: str):
    """按学名或俗名查 NCBI Taxonomy 的 taxid；查不到返回 None。

    用于「其他物种」手动输入时给 Primer-BLAST 拼链接。
    """
    name = (name or "").strip()
    if not name:
        return None
    key = name.lower()
    with _tax_lock:
        cache = _load_tax_cache()
        if key in cache:
            return cache[key]

    taxid = None
    for term in ("%s[Scientific Name]" % name, "%s[All Names]" % name):
        try:
            ids = _esearch(term, db="taxonomy", retmax=1)
        except NCBIError:
            ids = []
        if ids:
            taxid = int(ids[0])
            break

    with _tax_lock:
        cache = _load_tax_cache()
        cache[key] = taxid
        try:
            with open(_TAX_CACHE, "w", encoding="utf-8") as fh:
                json.dump(cache, fh, ensure_ascii=False, indent=1)
        except Exception:
            pass
    return taxid


def _esearch(term: str, db: str = "nuccore", retmax: int = 15) -> list:
    txt = _eutil("esearch.fcgi", {"db": db, "retmode": "json", "retmax": retmax, "term": term})
    try:
        return json.loads(txt)["esearchresult"].get("idlist", [])
    except Exception as exc:
        raise NCBIError("检索结果解析失败：%s" % exc)


def _esummary(ids: list) -> list:
    if not ids:
        return []
    txt = _eutil("esummary.fcgi", {"db": "nuccore", "retmode": "json", "id": ",".join(ids)})
    data = json.loads(txt).get("result", {})
    out = []
    for uid in data.get("uids", []):
        rec = data.get(uid, {})
        acc = rec.get("accessionversion") or rec.get("caption")
        if not acc:
            continue
        out.append({
            "uid": uid,
            "accession": acc,
            "title": rec.get("title", ""),
            "organism": rec.get("organism", ""),
            "length": int(rec.get("slen") or 0),
            "moltype": rec.get("moltype", ""),
        })
    return out


def search_transcripts(gene: str, organism: str = "Homo sapiens", exclude: list = None) -> list:
    """按基因名（或直接给 RefSeq 登录号）检索转录本列表。

    organism 传空字符串表示不限物种；此时若给了 exclude（下拉框里的物种名列表），
    则把它们排除掉 —— 也就是「检索列表之外的物种」。
    """
    gene = (gene or "").strip()
    org = (organism or "").strip()
    if not gene:
        raise NCBIError("请输入基因名称")

    if _ACC_RE.match(gene):
        rows = _esummary(_esearch("%s[accn]" % gene, retmax=5)) or []
        if not rows:  # 直接按 accession 抓取
            return [{"accession": gene.upper(), "title": "", "length": 0, "moltype": "mRNA"}]
    else:
        if org:
            terms = [
                '%s[gene] AND "%s"[orgn] AND srcdb_refseq[prop]' % (gene, org),
                '%s[gene] AND "%s"[orgn]' % (gene, org),
                '%s AND "%s"[orgn] AND srcdb_refseq[prop]' % (gene, org),
            ]
            retmax = 15
        else:
            excl = "".join(' NOT "%s"[orgn]' % o for o in (exclude or []))
            terms = [
                "%s[gene] AND srcdb_refseq[prop]%s" % (gene, excl),
                "%s[gene]%s" % (gene, excl),
                "%s AND srcdb_refseq[prop]%s" % (gene, excl),
            ]
            retmax = 60
        rows = []
        for term in terms:
            rows = _esummary(_esearch(term, retmax=retmax))
            if rows:
                break
        if not rows:
            return []

    def rank(r):
        title = r.get("title", "")
        acc = r["accession"]
        m = re.search(r"\(([A-Za-z0-9\-\.]+)\)", title)
        sym = m.group(1).upper() if m else ""
        # 基因名精确匹配 > RefSeq NM_ > variant 1 > 长度
        exact = 0 if sym == gene.upper() else 1
        order = 0 if acc.startswith("NM_") else (1 if acc.startswith("XM_") else 2)
        variant = 0 if "variant 1" in title or "transcript variant" not in title else 1
        return (exact, order, variant, r["length"] or 10 ** 9)

    rows.sort(key=rank)
    # 只保留转录本类 RefSeq（排除染色体 / RefSeqGene 记录）
    mrna = [r for r in rows if r["accession"][:3] in ("NM_", "XM_", "NR_", "XR_")]
    return (mrna or rows)[:12]


def _parse_genbank(txt: str):
    rec = SeqIO.read(io.StringIO(txt), "genbank")
    seq = str(rec.seq).upper()
    cds = None
    exons = []
    gene_name = ""
    organism = ""
    for feat in rec.features:
        if feat.type == "CDS" and cds is None:
            try:
                cds = (int(feat.location.start), int(feat.location.end))
            except Exception:
                pass
            if not gene_name:
                g = feat.qualifiers.get("gene") or feat.qualifiers.get("locus_tag")
                if g:
                    gene_name = g[0]
        elif feat.type == "exon":
            try:
                exons.append((int(feat.location.start), int(feat.location.end)))
            except Exception:
                pass
        elif feat.type == "source" and not organism:
            o = feat.qualifiers.get("organism")
            if o:
                organism = o[0]
    if not gene_name:
        g = rec.annotations.get("gene")
        gene_name = g if isinstance(g, str) else ""
    exons.sort()
    if not exons:
        exons = [(0, len(seq))]
    return {
        "accession": rec.id,
        "definition": rec.description,
        "gene": gene_name,
        "organism": organism,
        "seq": seq,
        "cds": list(cds) if cds else None,
        "exons": [list(e) for e in exons],
        "length": len(seq),
    }


def fetch_transcript(accession: str, use_cache: bool = True) -> dict:
    """抓取单条转录本的序列、CDS 与外显子结构（本地缓存）"""
    acc = accession.strip()
    cache_file = os.path.join(CACHE_DIR, acc.replace("/", "_") + ".json")
    if use_cache and os.path.exists(cache_file):
        try:
            with open(cache_file, encoding="utf-8") as fh:
                return json.load(fh)
        except Exception:
            pass
    txt = ""
    for rettype in ("gb", "gbwithparts"):  # 少数记录 gb 拿不到，换 gbwithparts 再试
        txt = _eutil("efetch.fcgi", {"db": "nuccore", "id": acc, "rettype": rettype, "retmode": "text"})
        if "LOCUS" in txt[:300]:
            break
    else:
        snippet = " ".join(txt.split())[:120] or "（空响应）"
        raise NCBIError("NCBI 没有返回 %s 的序列：%s" % (acc, snippet))
    data = _parse_genbank(txt)
    with open(cache_file, "w", encoding="utf-8") as fh:
        json.dump(data, fh)
    return data


def fetch_many(accessions: list, workers: int = 2) -> list:
    """并发抓取（限速在 _fetch 内部保证）"""
    out = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(fetch_transcript, a): a for a in accessions}
        for fut, acc in futures.items():
            try:
                out.append(fut.result())
            except Exception as exc:  # noqa: BLE001
                out.append({"accession": acc, "error": _friendly_error(exc)})
    order = {a: i for i, a in enumerate(accessions)}
    out.sort(key=lambda r: order.get(r["accession"], 99))
    return out


PB_CGI = "https://www.ncbi.nlm.nih.gov/tools/primer-blast/primertool.cgi"


def primer_blast_link(fwd: str, rev: str, organism: str, taxid, sequence: str = "") -> dict:
    """把「两条引物 + 物种」交给 NCBI Primer-BLAST，返回结果页链接。

    两种检索方式：
    - 给了 sequence：在这条模板序列上核对该对引物，报告产物位置与大小；
    - sequence 为空：不带 INPUT_SEQUENCE，Primer-BLAST 直接在 ORGANISM 指定的
      RefSeq mRNA 全库里找这对引物能扩增出的所有模板（引物 → 产物，反查）。

    NCBI 收到 GET 请求后会先返回一个 20 秒自动刷新的 Submitted 页，里面带 job_key；
    那个短链接就是可以反复打开的结果页。解析不到时退回到长链接本身（浏览器打开同样会提交）。
    """
    org = ("%s (taxid:%s)" % (organism, taxid)) if taxid else (organism or "")
    params = {
        "CMD": "request",
        "PAGE_TYPE": "Search",
        "PROGRAM": "blastn",
        "MEGABLAST": "on",
        "PRIMER_SPECIFICITY_DATABASE": "refseq_mrna",
        "ORGANISM": org,
        "PRIMER_TASK": "generic",
        "PRIMER_PICK_LEFT_PRIMER": "2",      # 2 = 用我给的引物，不重新设计
        "PRIMER_PICK_INTERNAL_OLIGO": "3",
        "PRIMER_PICK_RIGHT_PRIMER": "2",
        "PRIMER_LEFT_INPUT": fwd,
        "PRIMER_RIGHT_INPUT": rev,
        "SEARCH_SPECIFIC_PRIMER": "on",      # 打开特异性检查，才会出 Products on target templates
        "NUM_TARGETS_WITH_PRIMERS": "10",
        "MAX_TARGET_PER_TEMPLATE": "5000",
    }
    if sequence:
        params["INPUT_SEQUENCE"] = sequence
    long_url = PB_CGI + "?" + urllib.parse.urlencode(params)
    html = _fetch(long_url)

    m = re.search(r"""URL=(https?://[^"'>\s]*job_key=[A-Za-z0-9_-]+)""", html)
    if m:
        return {"url": m.group(1), "cached": False}
    m = re.search(r"job_key=([A-Za-z0-9_-]+)", html)
    if m:
        return {"url": PB_CGI + "?CMD=Get&job_key=" + m.group(1), "cached": False}
    return {"url": long_url, "cached": False}


def summarize(t: dict) -> dict:
    cds = t.get("cds")
    return {
        "accession": t["accession"],
        "definition": t.get("definition", "")[:120],
        "gene": t.get("gene", ""),
        "organism": t.get("organism", ""),
        "length": t["length"],
        "cds": cds,
        "cds_len": (cds[1] - cds[0]) if cds else 0,
        "exons": len(t.get("exons") or []),
        "error": t.get("error"),
    }
