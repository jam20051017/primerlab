/* PrimerLab 前端逻辑 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const CUSTOM_ORG = "__custom__";

const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ESC_MAP[c]);
}

const state = {
  meta: { organisms: [], defaults: {} },
  organism: "Homo sapiens",
  taxid: 9606,
  blastOrganism: "Homo sapiens",
  blastTaxid: 9606,
  transcripts: [],
  selected: null,
  pairs: [],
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
  const sel = $("#organism");
  const input = $("#organism-custom");
  sel.innerHTML = opts;

  // 选「其他」时露出输入框，自定义物种去 NCBI Taxonomy 查 taxid
  sel.addEventListener("change", () => {
    const v = sel.value;
    if (v === CUSTOM_ORG) {
      input.hidden = false;
      state.organism = input.value.trim();
      state.taxid = null;
      setTimeout(() => input.focus(), 0);
    } else {
      const o = sel.selectedOptions[0];
      state.organism = v;
      state.taxid = o && o.dataset.taxid ? parseInt(o.dataset.taxid, 10) : null;
      input.hidden = true;
    }
  });

  input.addEventListener("input", () => {
    const text = input.value.trim();
    state.organism = text;
    state.taxid = null;
    clearTimeout(input._t);
    if (text.length >= 3) {
      input._t = setTimeout(() => resolveTaxid(text), 600);
    }
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#btn-search").click();
  });

  bindTabs();
  bindDesign();
  bindBlast(opts);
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
    if (act === "verify") openBlastPair(pair, btn);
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
  if (t.error) return `<span class="tx-err" title="${t.error}">${t.error} · 点一下重试</span>`;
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
  const refresh = (t) => {
    const i = state.transcripts.indexOf(t);
    const cell = $(`[data-meta="${i}"]`);
    if (cell) cell.innerHTML = txMetaHtml(t);
  };

  for (const t of state.transcripts) {
    if (t._loaded || t.error) continue;
    await ensureLoaded(t);
    refresh(t);
  }

  // 失败的再试一次：多数是 NCBI 一时限流，等两秒就好了
  const failed = state.transcripts.filter((t) => t.error && !t._loaded);
  if (failed.length) {
    await new Promise((r) => setTimeout(r, 2500));
    for (const t of failed) {
      t.error = null;
      refresh(t);
      await ensureLoaded(t);
      refresh(t);
    }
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
    t.error = e.message || "获取失败";
    t._loaded = false;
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
      return toast(t.error || "该转录本获取失败，换一条试试");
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
            <button class="btn tiny" data-act="save" data-idx="${i}">存入引物库</button>
            <button class="btn tiny" data-act="verify" data-idx="${i}"
                    title="把这对引物和当前转录本提交 NCBI Primer-BLAST，直接打开结果页">Primer-BLAST ↗</button>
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

/* ------------------------------------------------ Primer-BLAST 验证 */
/* 设计完成后点某对引物的「Primer-BLAST ↗」：后台把这对引物 + 当前转录本提交给 NCBI，
   新标签直接打开结果页（Primer pair 表格 + Products on intended targets） */
async function openBlastPair(pair, btn) {
  if (!pair) return;
  if (!state.organism && !state.taxid) return toast("请先选择物种");
  const sel = state.selected || {};
  const old = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "提交中…";
  }
  setConn("busy", "提交中");

  // 先同步开窗占位：await 之后再 open 会被浏览器当弹窗拦截
  const win = window.open("", "_blank");

  try {
    const d = await api("/api/blast", {
      fwd: pair.fwd.seq,
      rev: pair.rev.seq,
      sequence: "",
      gene: sel.gene || "",
      accession: sel.accession || "",
      organism: state.organism,
      taxid: state.taxid,
    });
    if (win) win.location.href = d.url;
    else window.open(d.url, "_blank", "noopener");
    setConn("ok", "已提交");
    toast("已打开 NCBI 结果页，等 20–60 秒出结果");
  } catch (e) {
    if (win) win.close();
    setConn("err", "提交失败");
    toast(e.message || "提交 Primer-BLAST 失败");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

/* ------------------------------------------------ 序列检索 */
/* 只给「物种 + 两条引物」，让 NCBI Primer-BLAST 在该物种 RefSeq mRNA 全库中反查，
   生成一个可直接打开的结果页链接 */
function bindBlast(opts) {
  const sel = $("#b-organism");
  const input = $("#b-organism-custom");
  sel.innerHTML = opts;

  sel.addEventListener("change", () => {
    const v = sel.value;
    if (v === CUSTOM_ORG) {
      input.hidden = false;
      state.blastOrganism = input.value.trim();
      state.blastTaxid = null;
      setTimeout(() => input.focus(), 0);
    } else {
      const o = sel.selectedOptions[0];
      state.blastOrganism = v;
      state.blastTaxid = o && o.dataset.taxid ? parseInt(o.dataset.taxid, 10) : null;
      input.hidden = true;
    }
  });

  let timer = null;
  input.addEventListener("input", () => {
    const text = input.value.trim();
    state.blastOrganism = text;
    state.blastTaxid = null;
    clearTimeout(timer);
    if (text.length >= 3) {
      timer = setTimeout(async () => {
        try {
          const d = await api("/api/taxid", { name: text });
          if (state.blastOrganism === text) state.blastTaxid = d.taxid || null;
        } catch (e) {
          /* 查不到 taxid 也能提交，只是不带 taxid */
        }
      }, 600);
    }
  });

  $("#btn-blast").addEventListener("click", runBlast);
  ["#b-fwd", "#b-rev", "#b-organism-custom"].forEach((id) => {
    $(id).addEventListener("keydown", (e) => {
      if (e.key === "Enter") runBlast();
    });
  });
}

async function runBlast() {
  const f = $("#b-fwd").value.trim();
  const r = $("#b-rev").value.trim();
  if (!f || !r) return toast("请填入正向和反向引物");
  if (!state.blastOrganism && !state.blastTaxid) return toast("请先选择物种");

  const btn = $("#btn-blast");
  const box = $("#b-result");
  if (btn.disabled) return;
  btn.disabled = true;
  btn.textContent = "提交中…";
  setConn("busy", "正在提交 NCBI");
  box.innerHTML = `<div class="panel"><div class="loading"><span class="spin"></span>正在把引物提交到 NCBI Primer-BLAST…</div></div>`;

  // 先同步开窗占位：await 之后再 open 会被浏览器当弹窗拦截
  const win = window.open("", "_blank");

  try {
    // 自定义物种可能还没查完 taxid，补查一次
    if (!state.blastTaxid && state.blastOrganism) {
      try {
        const t = await api("/api/taxid", { name: state.blastOrganism });
        state.blastTaxid = t.taxid || null;
      } catch (e) {
        /* ignore */
      }
    }
    const d = await api("/api/blast", {
      fwd: f,
      rev: r,
      whole: true,
      organism: state.blastOrganism,
      taxid: state.blastTaxid,
    });
    if (win) win.location.href = d.url;
    else window.open(d.url, "_blank", "noopener");
    renderBlastResult(d);
    setConn("ok", "已生成链接");
  } catch (e) {
    if (win) win.close();
    box.innerHTML = `<div class="panel"><div class="empty">${esc(e.message || "提交失败")}</div></div>`;
    setConn("err", "提交失败");
  } finally {
    btn.disabled = false;
    btn.textContent = "生成结果链接";
  }
}

function renderBlastResult(d) {
  const org = d.organism || state.blastOrganism || "";
  const url = d.url || "";
  $("#b-result").innerHTML = `<div class="panel">
    <div class="link-card">
      <div>
        <div class="big">已提交到 NCBI Primer-BLAST</div>
        <div class="why">物种：${esc(org)} · 按引物反查该物种 RefSeq mRNA 全库</div>
      </div>
      <div class="spacer"></div>
      <a class="btn primary" target="_blank" rel="noopener" href="${esc(url)}">打开结果页 ↗</a>
      <button class="btn ghost" id="btn-copy-link">复制链接</button>
    </div>
    <p class="hint" style="margin:12px 0 0">
      NCBI 通常要算 20–60 秒：页面先显示 Submitted，然后自动跳到结果（引物参数 + Products on target templates）。
      若一直停在 Submitted，刷新一次即可。链接一般 24 小时内有效，可以反复打开或发给别人。
    </p>
    <div class="link-url">${esc(url)}</div>
  </div>`;
  $("#btn-copy-link").addEventListener("click", () => copyText(url, "链接已复制"));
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
