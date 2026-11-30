/* PrimerLab 前端逻辑 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const CUSTOM_ORG = "__custom__";

const state = {
  meta: { organisms: [], defaults: {} },
  organism: "Homo sapiens",
  taxid: 9606,
  transcripts: [],
  selected: null,
  pairs: [],
  vTranscript: null,
  vCds: null,
  vExons: null,
  allSpecies: false,
};

/* ------------------------------------------------ 工具 */
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), 1800);
}

function setConn(kind, text) {
  const el = $("#conn");
  el.className = "conn" + (kind ? " " + kind : "");
  $("#conn-text").textContent = text;
}

async function api(url, body, method) {
  const verb = method || (body === undefined ? "GET" : "POST");
  const opt = { method: verb };
  if (body !== undefined && verb !== "GET") {
    opt.headers = { "Content-Type": "application/json" };
    opt.body = JSON.stringify(body);
  }
  const res = await fetch(url, opt);
  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error(
      res.status === 405 ? "接口不支持该操作（405）" : "服务返回异常（" + res.status + "）"
    );
  }
  if (!res.ok || data.ok === false) throw new Error(data.error || "请求失败");
  return data;
}

function colorSeq(seq) {
  return seq
    .toUpperCase()
    .split("")
    .map((c) => `<span class="b-${c}">${c}</span>`)
    .join("");
}

async function copyText(text, tip = "已复制") {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast(tip);
}

function blastUrl(f, r) {
  const p = new URLSearchParams({
    LINK_LOC: "BlastHome",
    PAGE_TYPE: "Search",
    PRIMER_LEFT_INPUT: f,
    PRIMER_RIGHT_INPUT: r,
    NUM_ORG: "1",
    SEARCHMODE: "0",
  });
  if (state.taxid) p.set("ORGANISM", String(state.taxid));
  return "https://www.ncbi.nlm.nih.gov/tools/primer-blast/primertool.cgi?" + p.toString();
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

/* 自定义物种：去 NCBI Taxonomy 查 taxid（查不到也能继续检索，只是 BLAST 链接不带物种） */
async function resolveTaxid(name) {
  state.taxName = name;
  try {
    const d = await api("/api/taxid", { name });
    if (state.taxName !== name) return; // 又改了输入，丢弃旧结果
    state.taxid = d.taxid || null;
    setConn("ok", d.taxid ? `物种已识别：${name}（taxid ${d.taxid}）` : `未识别 ${name}，仍可检索`);
  } catch (e) {
    if (state.taxName === name) state.taxid = null;
  }
}

/* 下载后端生成的 xlsx（POST 或 GET） */
async function downloadFile(url, method, body, fallbackName) {
  const opt =
    method === "POST"
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }
      : { method: "GET" };
  const res = await fetch(url, opt);
  if (!res.ok) {
    let msg = "导出失败";
    try {
      const j = await res.json();
      msg = j.error || msg;
    } catch (e) {
      /* ignore */
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const cd = res.headers.get("Content-Disposition") || "";
  const m = cd.match(/filename\*=UTF-8''([^;]+)/i);
  const name = m ? decodeURIComponent(m[1]) : fallbackName;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return name;
}

/* 按标准引物表整理：两条引物各占一行，产物长度写在所属的那一对上 */
function pairRows(pairs, gene) {
  const rows = [];
  pairs.forEach((p, i) => {
    const base = `${gene || "引物"}-${i + 1}`;
    rows.push({ name: `${base}-F`, seq: p.fwd.seq, tm: p.fwd.tm, product: p.product });
    rows.push({ name: `${base}-R`, seq: p.rev.seq, tm: p.rev.tm, product: p.product });
  });
  return rows;
}

/* ------------------------------------------------ 初始化 */
async function init() {
  try {
    state.meta = await api("/api/meta");
  } catch (e) {
    setConn("err", "服务未就绪");
    return;
  }
  const opts =
    state.meta.organisms
      .map((o) => `<option value="${o.value}" data-taxid="${o.taxid}">${o.label}</option>`)
      .join("") + `<option value="${CUSTOM_ORG}">其他（自己输入）…</option>`;
  $("#organism").innerHTML = opts;
  $("#v-organism").innerHTML = opts;

  // 两个页签的物种选择互相同步；选「其他」时露出输入框
  const pairs = [
    { sel: $("#organism"), input: $("#organism-custom"), other: $("#v-organism"), otherInput: $("#v-organism-custom") },
    { sel: $("#v-organism"), input: $("#v-organism-custom"), other: $("#organism"), otherInput: $("#organism-custom") },
  ];

  const applyCustom = (side, text) => {
    side.input.hidden = false;
    side.input.value = text;
    side.other.value = CUSTOM_ORG;
    side.otherInput.hidden = false;
    side.otherInput.value = text;
    state.organism = text;
    state.taxid = null;
  };

  const applyPreset = (side, value) => {
    const o = side.sel.selectedOptions[0];
    state.organism = value;
    state.taxid = o && o.dataset.taxid ? parseInt(o.dataset.taxid, 10) : null;
    side.other.value = value;
    side.input.hidden = true;
    side.otherInput.hidden = true;
  };

  pairs.forEach((side) => {
    side.sel.addEventListener("change", () => {
      const v = side.sel.value;
      if (v === CUSTOM_ORG) {
        applyCustom(side, side.input.value || "");
        setTimeout(() => side.input.focus(), 0);
      } else {
        applyPreset(side, v);
      }
    });
    side.input.addEventListener("input", () => {
      const text = side.input.value.trim();
      side.otherInput.value = side.input.value;
      state.organism = text;
      state.taxid = null;
      clearTimeout(side.input._t);
      if (text.length >= 3) {
        side.input._t = setTimeout(() => resolveTaxid(text), 600);
      }
    });
  });

  $("#organism-custom").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#btn-search").click();
  });
  $("#v-organism-custom").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#btn-vsearch").click();
  });

  bindTabs();
  bindDesign();
  bindVerify();
  bindLibrary();
  setConn("", "就绪");
}

function bindTabs() {
  $$(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$(".tab").forEach((b) => b.classList.toggle("active", b === btn));
      $$(".page").forEach((p) => (p.hidden = p.id !== "page-" + btn.dataset.tab));
      if (btn.dataset.tab === "library") loadLibrary();
    });
  });
}

/* ------------------------------------------------ 引物设计 */
function readParams() {
  const num = (id, d) => {
    const v = parseFloat($(id).value);
    return isNaN(v) ? d : v;
  };
  return {
    region: $("#region").value,
    custom_start: num("#cstart", 0),
    custom_end: num("#cend", 0),
    prod_min: Math.round(num("#prod_min", 80)),
    prod_max: Math.round(num("#prod_max", 200)),
    len_min: Math.round(num("#len_min", 18)),
    len_max: Math.round(num("#len_max", 22)),
    tm_opt: num("#tm_opt", 60),
    tm_tol: num("#tm_tol", 2),
    gc_min: num("#gc_min", 40),
    gc_max: num("#gc_max", 60),
    require_exon: $("#require_exon").checked,
    num_return: 8,
  };
}

function bindDesign() {
  $("#region").addEventListener("change", (e) => {
    $(".custom-range").hidden = e.target.value !== "custom";
  });

  $("#gene").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#btn-search").click();
  });

  $("#btn-search").addEventListener("click", async () => {
    const gene = $("#gene").value.trim();
    if (!gene) return toast("请先输入基因名称");
    // 物种留空 = 不限物种，检索全部物种
    state.allSpecies = !state.organism;
    const btn = $("#btn-search");
    btn.disabled = true;
    btn.textContent = "检索中…";
    setConn("busy", state.allSpecies ? "正在检索列表之外的物种" : "正在检索 NCBI");
    $("#tx-empty").hidden = true;
    $("#tx-list").innerHTML = `<div class="loading" style="grid-column:1/-1"><span class="spin"></span>${
      state.allSpecies ? "正在检索「其他」物种（不含列表里的物种）…" : "正在从 NCBI 获取转录本列表…"
    }</div>`;
    try {
      const data = await api("/api/search", { gene, organism: state.organism });
      state.transcripts = (data.results || []).slice(0, 8).map((t) => ({ ...t, _loaded: false }));
      renderTranscripts();
      if (!state.transcripts.length) {
        $("#tx-list").innerHTML = "";
        $("#tx-empty").hidden = false;
        $("#tx-empty").textContent = state.allSpecies
          ? "列表之外的物种里没有找到，可以换个基因名，或在「其他」里直接写物种名"
          : "没有找到匹配的转录本，换个基因名或种属再试";
      }
      setConn("ok", state.allSpecies ? `列表外物种，找到 ${state.transcripts.length} 条` : `找到 ${state.transcripts.length} 条转录本`);
      btn.disabled = false;
      btn.textContent = "检索转录本";
      enrichAll();
    } catch (e) {
      $("#tx-list").innerHTML = "";
      $("#tx-empty").hidden = false;
      $("#tx-empty").textContent = e.message;
      setConn("err", "检索失败");
      btn.disabled = false;
      btn.textContent = "检索转录本";
    }
  });

  $("#btn-design").addEventListener("click", async () => {
    if (!state.selected) return;
    const t = await ensureLoaded(state.selected);
    if (t) runDesign(t);
  });

  // BLAST 链接在点击时才拼地址，保证自定义物种的 taxid 已经异步查回来了
  $("#result-list").addEventListener("click", (e) => {
    const a = e.target.closest("a[data-blast]");
    if (!a) return;
    const p = state.pairs[parseInt(a.dataset.blast, 10)];
    if (!p) return;
    e.preventDefault();
    window.open(blastUrl(p.fwd.seq, p.rev.seq), "_blank", "noopener");
  });

  $("#btn-export-design").addEventListener("click", async () => {
    if (!state.pairs.length) return toast("还没有可以导出的结果");
    const gene = (state.selected && (state.selected.gene || state.selected.accession)) || "引物";
    const btn = $("#btn-export-design");
    btn.disabled = true;
    try {
      const name = await downloadFile(
        "/api/export.xlsx",
        "POST",
        { rows: pairRows(state.pairs, gene), label: `${gene}_引物表_${stamp()}` },
        `${gene}_引物表.xlsx`
      );
      toast("已导出 " + name);
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
    }
  });

  $("#result-list").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const idx = parseInt(btn.dataset.idx, 10);
    const pair = state.pairs[idx];
    if (!pair) return;
    const act = btn.dataset.act;
    const f = pair.fwd.seq;
    const r = pair.rev.seq;
    if (act === "copy") copyText(`F: ${f}\nR: ${r}`, "引物已复制");
    if (act === "copyf") copyText(f, "正向引物已复制");
    if (act === "copyr") copyText(r, "反向引物已复制");
    if (act === "verify") {
      openVerifyWith(f, r);
    }
    if (act === "save") {
      try {
        await api("/api/library", {
          name: `${state.selected.gene || "引物"}-${pair.product}bp`,
          gene: state.selected.gene,
          organism: state.selected.organism || state.organism,
          transcript: state.selected.accession,
          fwd: f,
          rev: r,
          product: pair.product,
          note: [
            pair.span_junction ? "跨外显子" : "",
            pair.junction_primer ? `引物${pair.junction_primer}跨连接点` : "",
          ]
            .filter(Boolean)
            .join("；"),
          source: "design",
        });
        toast("已存入引物库");
      } catch (err) {
        toast(err.message);
      }
    }
  });
}

function txMetaHtml(t) {
  if (t.error) return `<span>${t.error}</span>`;
  if (!t._loaded) return `<span class="tx-loading"><span class="spin"></span>读取 CDS 结构…</span>`;
  const cdsTxt = t.cds_len ? `CDS ${t.cds_len} bp` : "无 CDS";
  return `<span><b>${t.length}</b> bp</span><span>${cdsTxt}</span><span><b>${t.exons}</b> 外显子</span>`;
}

function renderTranscripts() {
  const list = $("#tx-list");
  list.innerHTML = state.transcripts
    .map(
      (t, i) => `<div class="tx-card${state.selected === t ? " active" : ""}" data-idx="${i}">
        <div class="tx-acc">${t.accession}${
        t.accession.startsWith("XM_") ? '<span class="tag-pred">预测</span>' : ""
      }</div>
        <div class="tx-title" title="${t.title || ""}">${t.title || ""}</div>
        ${state.allSpecies && t.organism ? `<div class="tx-org">${t.organism}</div>` : ""}
        <div class="tx-meta" data-meta="${i}">${txMetaHtml(t)}</div>
      </div>`
    )
    .join("");

  $$(".tx-card[data-idx]").forEach((card) => {
    card.addEventListener("click", () => onPickTranscript(parseInt(card.dataset.idx, 10), card));
  });
}

async function enrichAll() {
  for (let i = 0; i < state.transcripts.length; i++) {
    const t = state.transcripts[i];
    if (t._loaded || t.error) continue;
    await ensureLoaded(t);
    const cell = $(`[data-meta="${i}"]`);
    if (cell) cell.innerHTML = txMetaHtml(t);
  }
}

async function ensureLoaded(t) {
  if (t._loaded || t.error) return t;
  if (t._loading) {
    while (t._loading) await new Promise((r) => setTimeout(r, 150));
    return t._loaded ? t : null;
  }
  t._loading = true;
  try {
    const d = await api("/api/transcript", { accession: t.accession });
    const tr = d.transcript;
    Object.assign(t, {
      cds: tr.cds,
      cds_len: tr.cds ? tr.cds[1] - tr.cds[0] : 0,
      exons: (tr.exons || []).length,
      length: tr.length,
      title: tr.definition || t.title,
      gene: tr.gene,
      organism: tr.organism,
      _loaded: true,
    });
  } catch (e) {
    t.error = "获取失败";
  } finally {
    t._loading = false;
  }
  return t._loaded ? t : null;
}

async function onPickTranscript(idx, card) {
  const t = state.transcripts[idx];
  if (!t) return;
  $$(".tx-card").forEach((c) => c.classList.remove("active"));
  card.classList.add("active");
  state.selected = t;
  $("#panel-params").hidden = false;
  $("#panel-result").hidden = false;
  $("#sel-acc").textContent = t.accession;

  // 全物种检索时，用这条转录本自己的物种去补 taxid（给 Primer-BLAST 用）
  if (state.allSpecies && !state.taxid && t.organism) {
    resolveTaxid(t.organism);
  }

  if (!t._loaded) {
    $("#panel-result").hidden = true;
    $("#panel-params").hidden = true;
    setConn("busy", "读取转录本");
    const ok = await ensureLoaded(t);
    const cell = $(`[data-meta="${idx}"]`);
    if (cell) cell.innerHTML = txMetaHtml(t);
    $("#panel-params").hidden = false;
    $("#panel-result").hidden = false;
    if (!ok) {
      setConn("err", "获取失败");
      return toast("该转录本获取失败，换一条试试");
    }
  }

  $("#sel-meta").textContent = `${t.length} bp · ${
    t.cds ? `CDS ${t.cds[0] + 1}–${t.cds[1]}` : "无 CDS"
  } · ${t.exons} 外显子`;
  $("#cstart").value = t.cds ? t.cds[0] + 1 : 1;
  $("#cend").value = t.cds ? t.cds[1] : t.length;
  runDesign(t);
}

async function runDesign(t) {
  const box = $("#result-list");
  box.innerHTML = `<div class="loading"><span class="spin"></span>正在设计引物…</div>`;
  $("#result-note").textContent = "";
  setConn("busy", "设计中");
  try {
    const data = await api("/api/design", { accession: t.accession, params: readParams() });
    state.pairs = data.pairs || [];
    $("#result-note").textContent = [
      data.note,
      data.region ? `搜索区间 ${data.region[0]}–${data.region[1]}` : "",
      `${state.pairs.length} 对候选`,
    ]
      .filter(Boolean)
      .join(" · ");
    renderPairs(data);
    setConn("ok", "设计完成");
  } catch (e) {
    box.innerHTML = `<div class="empty">${e.message}</div>`;
    setConn("err", "设计失败");
  }
}

function renderPairs(data) {
  const box = $("#result-list");
  if (!state.pairs.length) {
    box.innerHTML = `<div class="empty">没有找到符合条件的引物对。<br>建议：放宽产物长度范围、取消「必须跨外显子连接」，或把目标区域改为全 mRNA。</div>`;
    return;
  }
  const t = state.selected;
  box.innerHTML = state.pairs
    .map((p, i) => {
      const jb = p.junction_primer
        ? `<span class="chip ok">引物 ${p.junction_primer} 跨连接点</span>`
        : p.span_junction
        ? `<span class="chip ok">产物跨 ${p.span_junction} 个连接点</span>`
        : `<span class="chip warn">未跨外显子</span>`;
      const pct = (a, b, len) => {
        const left = ((a - 1) / len) * 100;
        return `left:${left.toFixed(2)}%;width:${Math.max(0.6, ((b - a + 1) / len) * 100).toFixed(2)}%`;
      };
      const len = data.seq_len || 1;
      const cdsBar = data.cds
        ? `<div class="amp-cds" style="${pct(data.cds[0] + 1, data.cds[1], len)}"></div>`
        : "";
      const warnHtml = p.warnings.length
        ? `<div class="pair-warn"><span>⚠</span><span>${p.warnings.join("；")}</span></div>`
        : `<div class="pair-warn none"><span>✓</span><span>参数正常，未见明显二聚体或 Tm 失衡</span></div>`;
      return `<div class="pair">
        <div class="pair-top">
          <span class="pair-idx">${i + 1}</span>
          <span class="chip ${p.score > 80 ? "ok" : p.score > 60 ? "blue" : "warn"}">评分 ${p.score}</span>
          <span class="chip blue">产物 ${p.product} bp</span>
          ${jb}
          <span class="chip">位置 ${p.product_start}–${p.product_end}</span>
          <div class="pair-actions">
            <button class="btn tiny" data-act="copy" data-idx="${i}">复制一对</button>
            <button class="btn tiny" data-act="verify" data-idx="${i}">核对</button>
            <button class="btn tiny" data-act="save" data-idx="${i}">存入引物库</button>
            <a class="btn tiny" target="_blank" rel="noopener" data-blast="${i}"
               href="${blastUrl(p.fwd.seq, p.rev.seq)}">Primer-BLAST ↗</a>
          </div>
        </div>
        <div class="seq-row">
          <span class="seq-tag">F</span>
          <span class="seq-text">${colorSeq(p.fwd.seq)}</span>
          <span class="seq-metrics">Tm <b>${p.fwd.tm}</b> ℃ · GC <b>${p.fwd.gc}%</b> · ${p.fwd.len} nt · ${p.fwd.start + 1}–${p.fwd.end}</span>
        </div>
        <div class="seq-row">
          <span class="seq-tag">R</span>
          <span class="seq-text">${colorSeq(p.rev.seq)}</span>
          <span class="seq-metrics">Tm <b>${p.rev.tm}</b> ℃ · GC <b>${p.rev.gc}%</b> · ${p.rev.len} nt · ${p.rev.start + 1}–${p.rev.end}</span>
        </div>
        <div class="amp">
          <div class="amp-track">
            ${cdsBar}
            <div class="amp-prod" style="${pct(p.product_start, p.product_end, len)}"></div>
          </div>
          <span class="amp-cap">${len} bp 转录本 · 扩增区占 ${((p.product / len) * 100).toFixed(0)}%</span>
        </div>
        ${warnHtml}
      </div>`;
    })
    .join("");
}

/* ------------------------------------------------ 引物核对 */
function bindVerify() {
  $("#v-gene").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#btn-vsearch").click();
  });

  $("#btn-vsearch").addEventListener("click", async () => {
    const gene = $("#v-gene").value.trim();
    if (!gene) return toast("请先输入基因名或登录号");
    const btn = $("#btn-vsearch");
    btn.disabled = true;
    btn.textContent = "查找中…";
    setConn("busy", state.organism ? "检索中" : "检索列表外物种中");
    try {
      const data = await api("/api/search", { gene, organism: state.organism });
      const rows = data.results || [];
      if (!rows.length) throw new Error("没有找到转录本");
      $("#v-acc").hidden = false;
      $("#v-acc").innerHTML = rows
        .map((r) => `<option value="${r.accession}">${r.accession} · ${(r.title || "").slice(0, 60)}</option>`)
        .join("");
      loadVerifyTemplate(rows[0].accession);
      setConn("ok", "已载入");
    } catch (e) {
      toast(e.message);
      setConn("err", "检索失败");
    } finally {
      btn.disabled = false;
      btn.textContent = "查找";
    }
  });

  $("#v-acc").addEventListener("change", (e) => loadVerifyTemplate(e.target.value));

  // 用户手动改动模板序列后，原本的外显子 / CDS 注释不再可信
  $("#v-seq").addEventListener("input", () => {
    state.vCds = null;
    state.vExons = null;
  });

  $("#btn-verify").addEventListener("click", runVerify);

  ["#v-fwd", "#v-rev"].forEach((s) =>
    $(s).addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("#btn-verify").click();
    })
  );
}

async function loadVerifyTemplate(acc) {
  setConn("busy", "载入序列");
  try {
    const data = await api("/api/transcript", { accession: acc });
    const t = data.transcript;
    state.vTranscript = t;
    state.vCds = t.cds;
    state.vExons = t.exons;
    $("#v-seq").value = t.seq;
    $("#v-meta").textContent = `${t.definition || ""} · ${t.length} bp · ${
      t.cds ? `CDS ${t.cds[0] + 1}–${t.cds[1]}` : "无 CDS"
    } · ${(t.exons || []).length} 外显子`;
    setConn("ok", "已载入 " + t.accession);
    return true;
  } catch (e) {
    toast(e.message);
    setConn("err", "载入失败");
    return false;
  }
}

function openVerifyWith(f, r) {
  $$(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === "verify"));
  $$(".page").forEach((p) => (p.hidden = p.id !== "page-verify"));
  $("#v-fwd").value = f;
  $("#v-rev").value = r;
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (state.selected && state.selected.accession) {
    loadVerifyTemplate(state.selected.accession).then((ok) => {
      if (ok) runVerify();
    });
  }
}

async function runVerify() {
  const f = $("#v-fwd").value.trim();
  const r = $("#v-rev").value.trim();
  const tpl = $("#v-seq").value.trim();
  if (!f || !r) return toast("请填入正向和反向引物");
  if (!tpl || tpl.startsWith("（")) return toast("请先载入或粘贴模板序列");

  const box = $("#v-result");
  box.innerHTML = `<div class="panel"><div class="loading"><span class="spin"></span>正在比对…</div></div>`;
  setConn("busy", "核对中");
  try {
    const data = await api("/api/verify", {
      fwd: f,
      rev: r,
      sequence: tpl,
      cds: state.vCds,
      exons: state.vExons,
    });
    renderVerify(data);
    setConn("ok", "核对完成");
  } catch (e) {
    box.innerHTML = `<div class="panel"><div class="empty">${e.message}</div></div>`;
    setConn("err", "核对失败");
  }
}

function renderVerify(d) {
  const errors = d.issues.filter((i) => i.level === "error");
  const warns = d.issues.filter((i) => i.level === "warn");
  let kind = "ok";
  let title = "通过：可在该模板上扩增出目标产物";
  if (errors.length) {
    kind = "err";
    title = "不通过：" + errors[0].text;
  } else if (warns.length) {
    kind = "warn";
    title = "可用，但有 " + warns.length + " 项需要注意";
  }
  const best = d.best;
  const exonNote = !d.has_exon ? "" : best && best.span_junction ? "，跨外显子连接" : "，未跨外显子";
  const why = best
    ? `最小产物 ${best.product} bp，位于 ${best.start}–${best.end}${exonNote}`
    : "未检测到有效扩增组合";

  const chipOf = (n) => (n ? `<span class="chip ok">${n} 处</span>` : `<span class="chip err">0 处</span>`);
  const spanCell = (v) =>
    !d.has_exon ? `<span class="muted">—</span>` : v ? `<span class="chip ok">跨 ${v} 处</span>` : `<span class="chip warn">否</span>`;
  const cdsCell = (v) =>
    !d.has_cds ? `<span class="muted">—</span>` : v ? `<span class="chip ok">是</span>` : `<span class="chip">否</span>`;

  const rows = d.matches
    .map(
      (m, i) => `<tr>
        <td>${i === 0 ? '<span class="chip accent">主产物</span>' : "#" + (i + 1)}</td>
        <td><b>${m.product}</b> bp</td>
        <td>${m.start} – ${m.end}</td>
        <td>${spanCell(m.span_junction)}</td>
        <td>${cdsCell(m.in_cds)}</td>
      </tr>`
    )
    .join("");

  const issues = d.issues
    .map(
      (i) =>
        `<li class="${i.level}"><span class="mark">${i.level === "error" ? "✕" : "!"}</span><span>${i.text}</span></li>`
    )
    .join("");

  $("#v-result").innerHTML = `<div class="panel">
    <div class="verdict ${kind}">
      <div>
        <div class="big">${title}</div>
        <div class="why">${why}</div>
      </div>
      <div class="spacer"></div>
      <button class="btn ghost" id="btn-vexport">导出 Excel</button>
      <button class="btn ghost" id="btn-vsave">存入引物库</button>
    </div>

    <div class="metric-grid">
      <div class="metric"><div class="k">产物长度</div><div class="v">${best ? best.product : "—"}<span class="u">bp</span></div></div>
      <div class="metric"><div class="k">Tm（F / R）</div><div class="v" style="font-size:14px">${d.fwd.tm} / ${d.rev.tm}<span class="u">℃</span></div></div>
      <div class="metric"><div class="k">Tm 差</div><div class="v">${d.tm_diff}<span class="u">℃</span></div></div>
      <div class="metric"><div class="k">GC（F / R）</div><div class="v" style="font-size:14px">${d.fwd.gc}% / ${d.rev.gc}%</div></div>
      <div class="metric"><div class="k">结合位点 F / R</div><div class="v" style="font-size:14px">${chipOf(d.fwd.sites)} ${chipOf(d.rev.sites)}</div></div>
      <div class="metric"><div class="k">引物间二聚体</div><div class="v">${d.hetero_dimer}<span class="u">bp</span></div></div>
    </div>

    <table class="data">
      <thead><tr><th>组合</th><th>产物</th><th>位置</th><th>跨外显子</th><th>在 CDS 内</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" style="color:#78838f">无扩增组合</td></tr>'}</tbody>
    </table>

    ${issues ? `<ul class="issue-list" style="margin-top:14px">${issues}</ul>` : ""}

    <div style="margin-top:14px;display:flex;gap:8px;align-items:center">
      <a class="btn ghost" target="_blank" rel="noopener" href="${blastUrl(d.fwd.seq, d.rev.seq)}">用 Primer-BLAST 查特异性 ↗</a>
      <span class="hint">模板长度 ${d.template_len} bp</span>
    </div>
  </div>`;

  $("#btn-vexport").addEventListener("click", async () => {
    const gene = $("#v-gene").value.trim() || (state.selected && state.selected.gene) || "引物";
    const rows = pairRows(
      [{ fwd: { seq: d.fwd.seq, tm: d.fwd.tm }, rev: { seq: d.rev.seq, tm: d.rev.tm }, product: best ? best.product : "" }],
      gene
    );
    try {
      const name = await downloadFile(
        "/api/export.xlsx",
        "POST",
        { rows, label: `${gene}_引物表_${stamp()}` },
        `${gene}_引物表.xlsx`
      );
      toast("已导出 " + name);
    } catch (e) {
      toast(e.message);
    }
  });

  $("#btn-vsave").addEventListener("click", async () => {
    try {
      await api("/api/library", {
        name: `核对-${best ? best.product + "bp" : "引物"}`,
        gene: $("#v-gene").value.trim() || (state.selected && state.selected.gene) || "",
        organism: (state.selected && state.selected.organism) || state.organism,
        transcript: $("#v-acc").value || (state.selected && state.selected.accession) || "",
        fwd: d.fwd.seq,
        rev: d.rev.seq,
        product: best ? best.product : null,
        note: d.issues.map((i) => i.text).join("；"),
        source: "verify",
      });
      toast("已存入引物库");
    } catch (e) {
      toast(e.message);
    }
  });
}

/* ------------------------------------------------ 引物库 */
function bindLibrary() {
  $("#btn-export").addEventListener("click", async () => {
    try {
      const name = await downloadFile("/api/library/export.xlsx", "GET", null, "引物表.xlsx");
      toast("已导出 " + name);
    } catch (e) {
      toast(e.message);
    }
  });

  $("#btn-export-csv").addEventListener("click", () => {
    window.location.href = "/api/library/export";
  });

  $("#btn-manual").addEventListener("click", async () => {
    const name = $("#m-name").value.trim();
    const seq = $("#m-seq").value.trim();
    if (!name || !seq) return toast("名称和序列都要填");
    try {
      await api("/api/library", {
        name,
        fwd: seq,
        tm_f: $("#m-tm").value || null,
        product: $("#m-prod").value || null,
        source: "manual",
      });
      $("#m-name").value = "";
      $("#m-seq").value = "";
      $("#m-tm").value = "";
      $("#m-prod").value = "";
      loadLibrary();
      toast("已添加");
    } catch (e) {
      toast(e.message);
    }
  });

  $("#lib-list").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-del]");
    if (!btn) return;
    if (!confirm("确定从引物库删除这条记录？")) return;
    btn.disabled = true;
    try {
      await api("/api/library/" + btn.dataset.del, undefined, "DELETE");
      await loadLibrary();
      toast("已删除");
    } catch (err) {
      btn.disabled = false;
      toast(err.message);
    }
  });
}

async function loadLibrary() {
  const box = $("#lib-list");
  box.innerHTML = `<div class="loading"><span class="spin"></span>读取中…</div>`;
  try {
    const data = await api("/api/library");
    const rows = data.items || [];
    if (!rows.length) {
      box.innerHTML = `<div class="empty">引物库还是空的。可以在上面手动添加一条，也可以在设计结果里点「存入引物库」。</div>`;
      return;
    }
    box.innerHTML = `<table class="data">
      <thead><tr>
        <th>名称</th><th>基因</th><th>正向引物 (5'→3')</th><th>反向引物 (5'→3')</th>
        <th>产物</th><th>Tm F/R</th><th>备注</th><th></th>
      </tr></thead>
      <tbody>${rows
        .map(
          (r) => `<tr>
            <td><b>${r.name}</b><div class="small muted">${r.transcript || ""}</div></td>
            <td>${r.gene || "—"}<div class="small muted">${r.organism || ""}</div></td>
            <td class="mono" style="font-size:12.5px">${r.fwd}</td>
            <td class="mono" style="font-size:12.5px">${r.rev || '<span class="muted">—</span>'}</td>
            <td>${r.product ?? "—"}</td>
            <td class="small">${r.tm_f ?? "—"}${r.tm_r ? " / " + r.tm_r : ""}</td>
            <td class="small muted" style="max-width:180px">${r.note || ""}</td>
            <td><button class="btn tiny" data-del="${r.id}">删除</button></td>
          </tr>`
        )
        .join("")}</tbody></table>`;
  } catch (e) {
    box.innerHTML = `<div class="empty">${e.message}</div>`;
  }
}

/* ------------------------------------------------ 启动 */
document.addEventListener("DOMContentLoaded", init);
