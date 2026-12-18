# -*- coding: utf-8 -*-
"""PrimerLab —— 引物查找、设计与核对（本地单机版）"""

import csv
import io
import json
import os
import sys
import threading
import time
import urllib.parse
import uuid
import webbrowser

# 便携版用的是嵌入式 Python（带 ._pth），它不会把脚本目录加进 sys.path，
# 这里手动补上，否则 import core 会失败。
BASE = os.path.dirname(os.path.abspath(__file__))
if BASE not in sys.path:
    sys.path.insert(0, BASE)

from flask import Flask, jsonify, render_template, request, Response

from core import design as design_mod
from core import export as export_mod
from core import ncbi, thermo, verify as verify_mod

DATA_DIR = os.path.join(BASE, "data")
LIB_FILE = os.path.join(DATA_DIR, "library.json")
os.makedirs(DATA_DIR, exist_ok=True)

app = Flask(__name__, static_folder="static", template_folder="templates")
app.config["JSON_AS_ASCII"] = False
_lib_lock = threading.Lock()


# ---------------------------------------------------------------- 引物库
def _load_lib() -> list:
    if not os.path.exists(LIB_FILE):
        return []
    try:
        with open(LIB_FILE, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return []


def _save_lib(rows: list):
    with open(LIB_FILE, "w", encoding="utf-8") as fh:
        json.dump(rows, fh, ensure_ascii=False, indent=1)


# ---------------------------------------------------------------- 页面
@app.route("/")
def index():
    return render_template("index.html")


@app.get("/api/meta")
def meta():
    return jsonify({
        "organisms": ncbi.ORGANISMS,
        "defaults": design_mod.DEFAULTS,
    })


# ---------------------------------------------------------------- 检索
@app.post("/api/search")
def search():
    data = request.get_json(force=True, silent=True) or {}
    gene = (data.get("gene") or "").strip()
    # organism 传空字符串 = 在下拉框选了「其他」但没填名字 → 检索列表之外的物种
    org_raw = data.get("organism")
    organism = "Homo sapiens" if org_raw is None else str(org_raw).strip()
    exclude = None if organism else [o["value"] for o in ncbi.ORGANISMS]
    try:
        rows = ncbi.search_transcripts(gene, organism, exclude)
        return jsonify({"ok": True, "results": rows, "exclude_list": bool(exclude)})
    except ncbi.NCBIError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 502
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": False, "error": "检索失败：%s" % exc}), 500


@app.post("/api/transcript")
def transcript():
    data = request.get_json(force=True, silent=True) or {}
    acc = (data.get("accession") or "").strip()
    if not acc:
        return jsonify({"ok": False, "error": "缺少登录号"}), 400
    try:
        t = ncbi.fetch_transcript(acc)
        return jsonify({"ok": True, "transcript": t, "summary": ncbi.summarize(t)})
    except ncbi.NCBIError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 502
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": False, "error": "解析失败：%s" % exc}), 500


@app.post("/api/taxid")
def taxid_lookup():
    """把手动输入的自定义物种名解析成 NCBI taxid（给 Primer-BLAST 用）"""
    data = request.get_json(force=True, silent=True) or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"ok": True, "taxid": None})
    try:
        return jsonify({"ok": True, "taxid": ncbi.resolve_taxid(name)})
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": True, "taxid": None, "warn": str(exc)})


@app.post("/api/search-detail")
def search_detail():
    """检索并同时抓取每条转录本的 CDS / 外显子信息"""
    data = request.get_json(force=True, silent=True) or {}
    gene = (data.get("gene") or "").strip()
    # organism 传空字符串 = 在下拉框选了「其他」但没填名字 → 检索列表之外的物种
    org_raw = data.get("organism")
    organism = "Homo sapiens" if org_raw is None else str(org_raw).strip()
    exclude = None if organism else [o["value"] for o in ncbi.ORGANISMS]
    try:
        rows = ncbi.search_transcripts(gene, organism, exclude)[:8]
        accs = [r["accession"] for r in rows]
        details = ncbi.fetch_many(accs)
        out = []
        for d in details:
            if d.get("error"):
                out.append({"accession": d["accession"], "error": d["error"]})
            else:
                s = ncbi.summarize(d)
                s["cds"] = d.get("cds")
                out.append(s)
        for row in out:  # 补标题
            for r in rows:
                if r["accession"] == row["accession"]:
                    row.setdefault("title", r["title"])
                    row.setdefault("db_len", r["length"])
        return jsonify({"ok": True, "results": out})
    except ncbi.NCBIError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 502
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": False, "error": "检索失败：%s" % exc}), 500


# ---------------------------------------------------------------- 设计
@app.post("/api/design")
def design():
    data = request.get_json(force=True, silent=True) or {}
    acc = (data.get("accession") or "").strip()
    params = data.get("params") or {}
    try:
        t = ncbi.fetch_transcript(acc)
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": False, "error": "获取转录本失败：%s" % exc}), 502

    try:
        res = design_mod.design(t["seq"], t.get("cds"), t.get("exons") or [], params)
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": False, "error": "设计失败：%s" % exc}), 500

    res.update({
        "ok": True,
        "accession": t["accession"],
        "gene": t.get("gene", ""),
        "organism": t.get("organism", ""),
        "cds": t.get("cds"),
        "exons": len(t.get("exons") or []),
        "seq_len": t["length"],
    })
    return jsonify(res)


@app.post("/api/qc")
def qc():
    """仅对一对引物做参数体检（不比对模板）"""
    data = request.get_json(force=True, silent=True) or {}
    f = verify_mod.clean_primer(data.get("fwd", ""))
    r = verify_mod.clean_primer(data.get("rev", ""))
    if len(f) < 10 or len(r) < 10:
        return jsonify({"ok": False, "error": "请输入两条引物序列"}), 400
    pm = thermo.pair_metrics(f, r)
    return jsonify({
        "ok": True,
        "fwd": {"seq": f, **thermo.primer_metrics(f)},
        "rev": {"seq": r, **thermo.primer_metrics(r)},
        "tm_diff": pm["tm_diff"],
        "hetero_dimer": pm["hetero_dimer"],
        "warnings": pm["warnings"],
    })


@app.post("/api/verify")
def verify():
    data = request.get_json(force=True, silent=True) or {}
    f = data.get("fwd", "")
    r = data.get("rev", "")
    acc = (data.get("accession") or "").strip()
    template = data.get("sequence") or ""
    cds = data.get("cds")
    exons = data.get("exons")

    if acc:
        try:
            t = ncbi.fetch_transcript(acc)
            template = t["seq"]
            cds = t.get("cds")
            exons = t.get("exons")
        except Exception as exc:  # noqa: BLE001
            return jsonify({"ok": False, "error": "获取模板失败：%s" % exc}), 502

    res = verify_mod.run_pcr(template, f, r, cds, exons)
    if res.get("error"):
        return jsonify({"ok": False, "error": res["error"]}), 400
    res["verdict"] = res.pop("pass", True)
    res["ok"] = True
    res["template_len"] = len(verify_mod.clean_primer(template))
    res["accession"] = acc
    return jsonify(res)


@app.post("/api/blast")
def blast():
    """序列检索：把模板序列和两条引物交给 NCBI Primer-BLAST，返回结果页链接"""
    data = request.get_json(force=True, silent=True) or {}
    f = verify_mod.clean_primer(data.get("fwd", ""))
    r = verify_mod.clean_primer(data.get("rev", ""))
    if len(f) < 15 or len(r) < 15:
        return jsonify({"ok": False, "error": "正向和反向引物都要填，且长度 ≥15 nt"}), 400

    org_raw = data.get("organism")
    organism = "Homo sapiens" if org_raw is None else str(org_raw).strip()
    taxid = data.get("taxid")
    if not organism and not taxid:
        return jsonify({"ok": False, "error": "请先选择物种，Primer-BLAST 需要限定物种范围"}), 400

    seq = verify_mod.clean_primer(data.get("sequence") or "")
    acc = (data.get("accession") or "").strip()
    gene = (data.get("gene") or "").strip()
    title = ""

    # 全库反查：只给引物，不给模板，让 Primer-BLAST 在物种全部 mRNA 里找靶标
    whole = bool(data.get("whole"))
    if whole:
        seq = ""
        acc = gene = ""

    if not whole and len(seq) < 30:  # 前端没带序列（只填了基因名/登录号）时自己取一次
        try:
            if not acc:
                if not gene:
                    return jsonify({"ok": False, "error": "请先按基因查到转录本，或粘贴模板序列"}), 400
                exclude = None if organism else [o["value"] for o in ncbi.ORGANISMS]
                rows = ncbi.search_transcripts(gene, organism, exclude)
                if not rows:
                    return jsonify({"ok": False, "error": "没有找到 %s 的转录本" % gene}), 404
                acc = rows[0]["accession"]
            t = ncbi.fetch_transcript(acc)
            seq = verify_mod.clean_primer(t["seq"])
            acc = t["accession"]
            title = (t.get("definition") or "")[:90]
        except ncbi.NCBIError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 502
        except Exception as exc:  # noqa: BLE001
            return jsonify({"ok": False, "error": "获取模板序列失败：%s" % exc}), 502

    try:
        res = ncbi.primer_blast_link(f, r, organism, taxid, seq)
    except ncbi.NCBIError as exc:
        return jsonify({"ok": False, "error": "提交 Primer-BLAST 失败：" + str(exc)}), 502
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": False, "error": "提交 Primer-BLAST 失败：%s" % exc}), 502

    res.update({"ok": True, "accession": acc, "title": title,
                "template_len": len(seq), "organism": organism, "whole": whole})
    return jsonify(res)


# ---------------------------------------------------------------- 引物库
@app.get("/api/library")
def library_list():
    with _lib_lock:
        rows = _load_lib()
    return jsonify({"ok": True, "items": rows})


@app.post("/api/library")
def library_add():
    data = request.get_json(force=True, silent=True) or {}
    f = verify_mod.clean_primer(data.get("fwd", ""))
    r = verify_mod.clean_primer(data.get("rev", "") or "")
    if not f:
        return jsonify({"ok": False, "error": "引物序列不能为空"}), 400

    def _num(key, default=None):
        v = data.get(key)
        if v is None or v == "":
            return default
        try:
            return float(v)
        except (TypeError, ValueError):
            return default

    item = {
        "id": uuid.uuid4().hex[:10],
        "created": time.strftime("%Y-%m-%d %H:%M"),
        "name": (data.get("name") or "").strip() or "未命名引物",
        "gene": (data.get("gene") or "").strip(),
        "organism": (data.get("organism") or "").strip(),
        "transcript": (data.get("transcript") or "").strip(),
        "fwd": f,
        "rev": r,
        "product": _num("product"),
        "tm_f": round(_num("tm_f", thermo.tm(f)) or thermo.tm(f), 2),
        "tm_r": round(_num("tm_r", thermo.tm(r)) or thermo.tm(r), 2) if r else None,
        "gc_f": round(thermo.gc_percent(f), 1),
        "gc_r": round(thermo.gc_percent(r), 1) if r else None,
        "note": (data.get("note") or "").strip(),
        "source": data.get("source") or "design",
    }
    with _lib_lock:
        rows = _load_lib()
        rows.insert(0, item)
        _save_lib(rows)
    return jsonify({"ok": True, "item": item})


@app.delete("/api/library/<item_id>")
def library_delete(item_id):
    with _lib_lock:
        rows = _load_lib()
        rows = [x for x in rows if x["id"] != item_id]
        _save_lib(rows)
    return jsonify({"ok": True})


@app.get("/api/library/export")
def library_export():
    with _lib_lock:
        rows = _load_lib()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["名称", "基因", "物种", "转录本", "正向引物(5'-3')", "反向引物(5'-3')",
                     "产物长度(bp)", "Tm_F", "Tm_R", "GC%_F", "GC%_R", "备注", "创建时间"])
    for x in rows:
        writer.writerow([x.get("name"), x.get("gene"), x.get("organism"), x.get("transcript"),
                         x.get("fwd"), x.get("rev"), x.get("product"), x.get("tm_f"),
                         x.get("tm_r"), x.get("gc_f"), x.get("gc_r"), x.get("note"),
                         x.get("created")])
    data = "\ufeff" + buf.getvalue()
    return Response(data, mimetype="text/csv",
                    headers={"Content-Disposition": "attachment; filename=primer_order.csv"})


def _xlsx_response(rows, filename):
    data = export_mod.build_xlsx(rows)
    quoted = urllib.parse.quote(filename)
    return Response(
        data,
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=primers.xlsx; filename*=UTF-8''" + quoted},
    )


@app.get("/api/library/export.xlsx")
def library_export_xlsx():
    with _lib_lock:
        rows = _load_lib()
    if not rows:
        return jsonify({"ok": False, "error": "引物库是空的"}), 400
    payload = export_mod.rows_from_library(rows)
    name = "引物表_%s.xlsx" % time.strftime("%Y%m%d")
    return _xlsx_response(payload, name)


@app.post("/api/export.xlsx")
def export_xlsx():
    """把前端当前的候选结果按标准引物表导出"""
    data = request.get_json(force=True, silent=True) or {}
    rows = data.get("rows") or []
    if not rows:
        return jsonify({"ok": False, "error": "没有可导出的引物"}), 400
    clean = []
    for r in rows:
        seq = verify_mod.clean_primer(r.get("seq", ""))
        if not seq:
            continue
        clean.append({
            "name": (r.get("name") or "引物").strip(),
            "seq": seq,
            "tm": r.get("tm"),
            "product": r.get("product"),
        })
    if not clean:
        return jsonify({"ok": False, "error": "没有可导出的引物"}), 400
    label = (data.get("label") or "").strip()
    name = (label or time.strftime("引物表_%Y%m%d")) + ".xlsx"
    return _xlsx_response(clean, name)


def _pick_port(start=8765, end=8800):
    """挑一个真正空闲的端口（Windows 下 SO_REUSEADDR 会掩盖端口占用，必须显式试绑）"""
    import socket
    for port in range(start, end):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            s.bind(("127.0.0.1", port))
            s.close()
            return port
        except OSError:
            s.close()
    return start


def _open_browser(port):
    time.sleep(1.2)
    webbrowser.open("http://127.0.0.1:%d/" % port)


if __name__ == "__main__":
    import sys

    wanted = None
    for arg in sys.argv[1:]:
        if arg.startswith("--port="):
            try:
                wanted = int(arg.split("=", 1)[1])
            except ValueError:
                wanted = None
    port = wanted or _pick_port()

    if "--no-browser" not in sys.argv:
        threading.Thread(target=_open_browser, args=(port,), daemon=True).start()
    # 控制台编码不一定是 GBK，中文有时会抛 UnicodeEncodeError 导致服务起不来
    try:
        print("PrimerLab ready: http://127.0.0.1:%d/" % port, flush=True)
    except Exception:
        pass
    app.run(host="127.0.0.1", port=port, debug=False, threaded=True)
