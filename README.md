# PrimerLab · 引物查找 / 设计 / 序列检索

[![License: MIT](https://img.shields.io/badge/License-MIT-2ea44f.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.9%2B-3776ab.svg?logo=python&logoColor=white)](https://www.python.org/)
[![Flask](https://img.shields.io/badge/Flask-web-000000.svg?logo=flask&logoColor=white)](https://flask.palletsprojects.com/)

> **EN:** A local primer lookup / design tool that condenses NCBI search → species → CDS → primer pick → Primer-BLAST verification into three steps.

按《引物查找及核对》的操作流程做成的本地小工具：把「NCBI 找基因 → 选种属 → 进 mRNA → 找 CDS → Pick Primers → 挑产物小于 200 bp 的引物 → Primer-BLAST 验证」这一串手工点击，压缩成三步。

## 启动

双击 `启动引物工具.bat`。

**便携版**（发给别人的 zip）自带 Python 运行环境，解压后直接双击即可，不用装任何东西。
**源码版**首次运行会自动建 `.venv` 并联网装依赖。

会弹出一个黑色命令行窗口，刷出 `PrimerLab ready: http://127.0.0.1:8765/` 之后浏览器自动打开。端口被占用时会自动换号，以窗口里打印的地址为准（也可以自己指定，比如 `启动引物工具.bat --port=9000`）。**这个窗口要一直开着**，关掉它服务就停了。

如果双击之后只闪一下就没了，或者完全没反应：在文件夹的地址栏里输入 `cmd` 回车，然后敲 `启动引物工具.bat` 再回车——这样窗口不会自动关闭，能看到具体报错。

## 两个发布包

| 包 | 内置 Python | 适用系统 | 体积 |
|---|---|---|---|
| `PrimerLab_引物工具_便携版.zip` | 3.13 | Win8 / 10 / 11 | 27 MB |
| `PrimerLab_引物工具_Win7兼容版.zip` | 3.8.10 | Win7 SP1 及以上 | 26 MB |

**必须先解压再用**。直接在压缩包里双击 `启动引物工具.bat`，Windows 只会把 bat 单独抽到临时目录，找不到 `runtime`，于是会去建虚拟环境然后失败——这正是「报 failed to create .venv」的原因。现在 bat 遇到这种情况会直接提示「文件不完整，请先解压」。

Win7 版用的是 Python 3.8（3.9 起不再支持 Win7），依赖锁定在 flask 2.3.3 / biopython 1.83 / openpyxl 3.1.2，Tm 计算结果与新版完全一致。老系统若提示缺少 dll，先装「通用 C 运行库」补丁 KB2999226。

启动脚本会先自检运行环境（`import flask, werkzeug, Bio, openpyxl`）。如果检测到旧版本文件混在同一个文件夹里（覆盖解压旧包时最容易出现），会直接提示删掉旧文件夹、重新完整解压，而不是弹一屏英文报错。

## 五个功能

**1. 引物设计**
- 输入基因名（IL6 / GAPDH …）或 RefSeq 登录号（NM_000600），选物种，检索。
- 物种下拉框最后一项是「其他（自己输入）…」：
  - 填了名字 → 按这个物种检索，学名（`Ovis aries`）或俗名（`zebrafish`）都行。程序会顺手去 NCBI Taxonomy 查出 taxid，用在 Primer-BLAST 链接里；查不到也不影响检索，只是 BLAST 链接不带物种。
  - **留空不填 → 检索下拉列表之外的所有物种**（排除列表里那 14 个常用物种），适合想看「还有哪些物种有这条基因」。这时每张卡片上会额外标出物种名。
- 转录本列表会显示长度、CDS 长度、外显子数；`XM_` 开头的是计算预测转录本，带「预测」标记。
- 点一条转录本，自动抓取序列并从 CDS 区设计引物，输出若干对候选：
  - 每对给出 F/R 序列（5'→3'）、长度、Tm、GC%、在转录本上的位置、产物长度；
  - 标注是否跨外显子连接（跨连接点的引物在 gDNA 污染时不会出条带）；
  - 底部一条缩略图显示扩增区在整条 mRNA 上的位置；
  - 「复制一对」直接得到 `F: / R:` 两行，可粘到订购表；
  - 「Primer-BLAST ↗」一键把这对引物 + 当前转录本 + 物种提交给 NCBI，新标签页直接打开结果页（见下）。

**2. 序列检索（按引物反查，只填引物 + 物种 → 给链接）**
- 填**物种 + 两条引物**（5'→3'，反向引物不用自己反向互补），点「生成结果链接」。
- 程序把引物交给 NCBI Primer-BLAST，在所选物种的 RefSeq mRNA 全库里反查它能扩增出的所有模板，
  浏览器新标签页直接打开结果页，页面上同时给出「打开结果页」和「复制链接」。
- 结果页的 Products on target templates 会列出每一条命中序列和 product length，可用来确认引物特异性。
- 链接约 24 小时内有效，可以反复打开或发给别人。
- 不知道引物来自哪个基因时用这个；知道基因和转录本时，用下面第 3 条从设计结果直接跳转。

**3. Primer-BLAST 验证（设计完直接跳转 NCBI 结果页）**
- 每对候选引物右侧的「Primer-BLAST ↗」就是入口：点一下，程序把「这对引物 + 当前选中的转录本序列 + 物种」提交给 NCBI，浏览器新标签页直接打开 Primer-BLAST 结果页，中间不用再填任何东西。
- 结果页先显示 Submitted，通常 20–60 秒后自动跳到结果（刷新一次也可）：
  - **Primer pair 表**：Forward / Reverse 引物的长度、位置、Tm、GC%、Self complementarity；
  - **Products on intended targets**：这对引物在当前转录本上的扩增产物与 product length；
  - **Products on target templates**：该物种 RefSeq mRNA 库里的其他命中，用来判断特异性。
- 反向引物保持 5'→3' 书写方向提交，NCBI 会自行按反向互补比对。
- 链接一般 24 小时内有效，可以反复打开或转发。
- 知道转录本时用这条最省事；只知道引物、想反查靶标时用上面的「序列检索」页签。

**4. 导出标准引物表（Excel）**
- 设计页右上角「导出 Excel 引物表」：把当前所有候选按下面这张表的样子导出，两条引物各占一行。
- 引物库页「导出 Excel」：把库里存过的引物一起导出；旁边的「CSV」保留为兼容格式。
- 项目根目录的 `引物表示例.xlsx` 就是导出效果。

| 引物名称 | 引物序列（5'→3'） | 退火温度℃ | 产物长度 |
|---|---|---|---|
| IL6-1-F | TGTGAAAGCAGCAAAGAGG | 60 | 101 |
| IL6-1-R | CAAGTCTCCTCATTGAATCCAG | 60 | 101 |
| miRNA-155-F | TTAATGCTAATCGTGATAGGGGTT | 60 | |

退火温度取 Tm 四舍五入到整数；产物长度写在该对引物所在的行上；miRNA 这类没有产物的引物，产物长度留空。

**5. 引物库**
- 设计的结果可以一键存入，保存在 `data/library.json`。
- 库里还有一行「手动添加」：名称 + 序列就能存一条（Tm 可留空自动算）。miRNA、U6 这类工具查不到、但你又只需要正向引物的，直接手工录，不用凑一条反向引物。
- 名称结尾已经是 `-F` / `-R` 的，导出时不会重复加后缀。

## 参数默认值

| 项目 | 默认 |
|---|---|
| 目标区域 | CDS 编码区 |
| 产物长度 | 80–200 bp（与文档「总长 200 bp 以内」一致） |
| 引物长度 | 18–22 nt |
| Tm | 60 ± 2 ℃ |
| GC | 40–60 % |
| 必须跨外显子 | 打开 |

Tm 采用最近邻法（SantaLucia 1998 统一参数）+ Owczarzy 盐校正，体系为 50 mM Na⁺ / 1.5 mM Mg²⁺ / 0.2 mM dNTP / 250 nM 引物，与 Primer3 默认体系接近，可直接对照文献值。

## 目录说明

```
app.py                 Flask 服务与接口
core/ncbi.py           NCBI 检索、转录本 / CDS / 外显子解析（含本地缓存）
core/thermo.py         Tm、GC、发夹、二聚体
core/design.py         引物设计与打分
core/verify.py         序列清洗与本地电子 PCR（备用）
core/export.py         导出标准引物表（Excel）
templates/ static/     前端页面
data/cache/            抓取过的转录本缓存（可随时删除）
data/library.json      我的引物库
```

## 说明

- 需要访问 NCBI。网络抖动时请求会重试 5 次；抓过的转录本会缓存，第二次秒开。
- 默认直连、不走系统代理：Windows 里残留的代理设置（代理软件关掉后还在）会让程序提示「连不上 NCBI」，
  但浏览器却正常。确实需要代理时，先设置环境变量 `PRIMERLAB_PROXY=http://127.0.0.1:10808` 再启动。
- 本工具的特异性判断只到「目标转录本」层面，全基因组特异性请点结果里的 Primer-BLAST ↗ 按钮确认。
- 设计结果是候选，正式下单前建议至少用 Primer-BLAST 过一遍，并在实验里跑熔解曲线。


---

## ⭐ 支持这个项目

如果它帮你省下了时间，欢迎点个 **Star**，也欢迎提 Issue 或 PR —— 这能让更多需要它的人看到。

- License: [MIT](./LICENSE)
