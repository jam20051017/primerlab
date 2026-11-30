# -*- coding: utf-8 -*-
"""按实验室通用格式导出 Excel 引物表：

    引物名称 | 引物序列（5'→3'）| 退火温度℃ | 产物长度

每条引物一行（正向补 -F，反向补 -R），产物长度写在该引物所属的那一对引物上。
"""

import io
import re

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, Side
from openpyxl.utils import get_column_letter

HEADERS = [
    "引物名称",
    "引物序列（5'→3'）",
    "退火温度℃",
    "产物长度",
]
COL_WIDTHS = [24, 44, 11, 14]
HEADER_HEIGHT = 30

_THIN = Side(style="thin", color="A9B2BC")
BORDER = Border(left=_THIN, right=_THIN, top=_THIN, bottom=_THIN)


def _clean_tm(tm):
    if tm is None or tm == "":
        return ""
    try:
        return int(round(float(tm)))
    except (TypeError, ValueError):
        return tm


def _clean_prod(p):
    if p is None or p == "":
        return ""
    try:
        return int(round(float(p)))
    except (TypeError, ValueError):
        return p


def build_xlsx(rows, sheet_title="引物表"):
    """rows: [{"name": str, "seq": str, "tm": float, "product": int|None}, ...]"""
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_title

    ws.append(HEADERS)
    for cell in ws[1]:
        cell.font = Font(bold=True, size=11)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = BORDER
    ws.row_dimensions[1].height = HEADER_HEIGHT

    for r in rows:
        ws.append([
            r.get("name", ""),
            (r.get("seq") or "").upper(),
            _clean_tm(r.get("tm")),
            _clean_prod(r.get("product")),
        ])

    for row in ws.iter_rows(min_row=2, max_row=max(2, ws.max_row), max_col=4):
        for cell in row:
            cell.border = BORDER
            cell.alignment = Alignment(
                horizontal="left" if cell.column == 2 else "center",
                vertical="center",
                wrap_text=False,
            )
        row[1].font = Font(name="Consolas", size=11)
        row[0].font = Font(size=11)
        ws.row_dimensions[row[0].row].height = 20

    for i, w in enumerate(COL_WIDTHS, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w

    ws.freeze_panes = "A2"

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def rows_from_pairs(pairs, gene="", prefix=None):
    """从设计结果生成两行（F/R）"""
    out = []
    for i, p in enumerate(pairs, start=1):
        base = prefix or (f"{gene}-{i}" if gene else f"引物-{i}")
        out.append({
            "name": f"{base}-F",
            "seq": p["fwd"]["seq"],
            "tm": p["fwd"]["tm"],
            "product": p.get("product"),
        })
        out.append({
            "name": f"{base}-R",
            "seq": p["rev"]["seq"],
            "tm": p["rev"]["tm"],
            "product": p.get("product"),
        })
    return out


def _suffix(name, tag):
    """名称已带 -F / -R 就不再重复添加"""
    return name if re.search(r"[-_]%s$" % tag, name, re.I) else "%s-%s" % (name, tag)


def rows_from_library(items):
    """每条引物一行；只有正向引物的（如 miRNA）就只出一行"""
    out = []
    for it in items:
        base = (it.get("name") or "引物").strip()
        prod = it.get("product")
        fwd = it.get("fwd", "")
        rev = it.get("rev", "")
        if fwd:
            out.append({
                "name": _suffix(base, "F"),
                "seq": fwd,
                "tm": it.get("tm_f"),
                "product": prod,
            })
        if rev:
            out.append({
                "name": _suffix(base, "R") if fwd else base,
                "seq": rev,
                "tm": it.get("tm_r"),
                "product": prod,
            })
    return out
