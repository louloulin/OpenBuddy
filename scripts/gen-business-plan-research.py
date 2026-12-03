#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成 OpenBuddy「笃行杯」商业计划书（科研版 · 深挖科研价值）
输出：docs/pptx/OpenBuddy-笃行杯-商业计划书.pptx  (16:9, 21 页)

素材口径：
- 产品能力以仓库实现为准（paper 技能 / pi-research / memory / library / office / permissions）
- 市场与财务为测算，页面内标注「测算」
- 当前为未签名预览版，不声称已发布/已公证
"""

import os
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR, MSO_AUTO_SIZE
from pptx.enum.shapes import MSO_SHAPE
from pptx.oxml.ns import qn
from lxml import etree

# ---------------------------------------------------------------- 视觉常量
BG      = "0B0F17"
CARD    = "151C28"
CARD2   = "1B2433"
CARD3   = "222D40"
LINE    = "2A3446"
ACCENT  = "E8B45A"
MINT    = "6EE7B7"
RED     = "E87C6A"
WHITE   = "F4F6FA"
LIGHT   = "C9D2E0"
SUB     = "B7C1D0"
MUTED   = "8C97A8"
FOOT    = "5E6B7E"
FONT    = "PingFang SC"

W, H = 13.333, 7.5
ML, MR = 0.7, 0.7
CW = W - ML - MR

ALIGN = {"l": PP_ALIGN.LEFT, "c": PP_ALIGN.CENTER, "r": PP_ALIGN.RIGHT, "j": PP_ALIGN.JUSTIFY}
ANCHOR = {"t": MSO_ANCHOR.TOP, "m": MSO_ANCHOR.MIDDLE, "b": MSO_ANCHOR.BOTTOM}


def _set_run(run, size, color, bold=False, italic=False, font=FONT):
    f = run.font
    f.name = font
    f.size = Pt(size)
    f.bold = bold
    f.italic = italic
    f.color.rgb = RGBColor.from_string(color)
    rPr = run._r.get_or_add_rPr()
    ea = rPr.find(qn("a:ea"))
    if ea is None:
        ea = etree.SubElement(rPr, qn("a:ea"))
    ea.set("typeface", font)


def _para(p, size, color, bold=False, italic=False, align="l", spacing=1.12, after=0, before=0):
    p.alignment = ALIGN.get(align, PP_ALIGN.LEFT)
    p.line_spacing = spacing
    p.space_after = Pt(after)
    p.space_before = Pt(before)


def new_slide(prs):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    bg(s, BG)
    return s


def bg(slide, color):
    fill = slide.background.fill
    fill.solid()
    fill.fore_color.rgb = RGBColor.from_string(color)


def rect(slide, x, y, w, h, fill=CARD, line=None, radius=0.06, lw=0.75):
    shape_type = MSO_SHAPE.ROUNDED_RECTANGLE if radius else MSO_SHAPE.RECTANGLE
    sp = slide.shapes.add_shape(shape_type, Inches(x), Inches(y), Inches(w), Inches(h))
    if radius:
        try:
            sp.adjustments[0] = radius
        except Exception:
            pass
    sp.fill.solid()
    sp.fill.fore_color.rgb = RGBColor.from_string(fill)
    if line:
        sp.line.color.rgb = RGBColor.from_string(line)
        sp.line.width = Pt(lw)
    else:
        sp.line.fill.background()
    sp.shadow.inherit = False
    return sp


def tx(slide, x, y, w, h, text, size=13, color=WHITE, bold=False, align="l",
       anchor="t", spacing=1.12, after=0, italic=False, font=FONT):
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.auto_size = MSO_AUTO_SIZE.NONE
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    tf.vertical_anchor = ANCHOR.get(anchor, MSO_ANCHOR.TOP)
    lines = str(text).split("\n")
    for i, ln in enumerate(lines):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        _para(p, size, color, bold, italic, align, spacing, after)
        r = p.add_run()
        r.text = ln
        _set_run(r, size, color, bold, italic, font)
    return tf


def runs(slide, x, y, w, h, parts, align="l", anchor="t", spacing=1.12, after=0):
    """parts: list of (text, size, color, bold) treated as one paragraph each."""
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.auto_size = MSO_AUTO_SIZE.NONE
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    tf.vertical_anchor = ANCHOR.get(anchor, MSO_ANCHOR.TOP)
    for i, part in enumerate(parts):
        text, size, color, bold = part
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        _para(p, size, color, bold, False, align, spacing, after)
        r = p.add_run()
        r.text = text
        _set_run(r, size, color, bold)
    return tf


def inline(slide, x, y, w, h, parts, anchor="m", align="l", spacing=1.1):
    """parts 全部放进同一段，用于一行内混色。parts: (text, size, color, bold)"""
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.auto_size = MSO_AUTO_SIZE.NONE
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    tf.vertical_anchor = ANCHOR.get(anchor, MSO_ANCHOR.MIDDLE)
    p = tf.paragraphs[0]
    _para(p, 12, WHITE, False, False, align, spacing, 0)
    for text, size, color, bold in parts:
        r = p.add_run()
        r.text = text
        _set_run(r, size, color, bold)
    return tf


def bullets(slide, x, y, w, h, items, size=12, color=SUB, bullet_color=ACCENT,
            spacing=1.16, after=5):
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.auto_size = MSO_AUTO_SIZE.NONE
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    for i, item in enumerate(items):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        _para(p, size, color, False, False, "l", spacing, after)
        r1 = p.add_run()
        r1.text = "•  "
        _set_run(r1, size, bullet_color, True)
        r2 = p.add_run()
        r2.text = item
        _set_run(r2, size, color, False)
    return tf


def pill(slide, x, y, w, h, text, fill=CARD2, color=ACCENT, size=10, bold=True, line=None):
    sp = rect(slide, x, y, w, h, fill=fill, line=line, radius=0.5)
    tf = sp.text_frame
    tf.word_wrap = True
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    p = tf.paragraphs[0]
    _para(p, size, color, bold, False, "c", 1.0, 0)
    r = p.add_run()
    r.text = text
    _set_run(r, size, color, bold)
    return sp


def header(slide, kicker, title, page=None):
    tx(slide, ML, 0.42, CW, 0.26, kicker, 10.5, ACCENT, True, spacing=1.0)
    tx(slide, ML, 0.72, CW - 0.6, 0.55, title, 25, WHITE, True, spacing=1.0)
    if page is not None:
        tx(slide, W - MR - 0.7, 0.46, 0.7, 0.3, f"{page:02d}", 12, FOOT, True, align="r", spacing=1.0)


def footer(slide, page, note="OpenBuddy 商业计划书 · 实验室主权工作站 · 湖北大学「笃行杯」"):
    rect(slide, ML, 7.03, CW, 0.012, fill=LINE, radius=0)
    tx(slide, ML, 7.12, CW - 1.0, 0.24, note, 8.5, FOOT, spacing=1.0)
    tx(slide, W - MR - 0.7, 7.12, 0.7, 0.24, f"{page:02d}", 8.5, FOOT, align="r", spacing=1.0)


def layer_title(slide, x, y, w, label, color=WHITE, size=14):
    tx(slide, x, y, w, 0.3, label, size, color, True, spacing=1.0)


def divider(slide, x, y, w, color=ACCENT, h=0.04):
    rect(slide, x, y, w, h, fill=color, radius=0)


# ================================================================ 页面
def p01_cover(prs):
    s = new_slide(prs)
    # 左侧强调竖条
    rect(s, 0, 0, 0.16, H, fill=ACCENT, radius=0)
    tx(s, 1.1, 0.95, 11, 0.3, "湖北大学第二届「笃行杯」创新创业大赛 · 创新赛道",
       11.5, ACCENT, True, spacing=1.0)
    tx(s, 1.08, 1.55, 11.4, 1.0, "OpenBuddy", 60, WHITE, True, spacing=1.0)
    tx(s, 1.1, 2.62, 11.4, 0.62, "实验室主权工作站", 34, ACCENT, True, spacing=1.0)
    tx(s, 1.1, 3.42, 10.6, 1.0,
       "本地优先、可审计的科研 AI 底座——\n让未发表的数据留在本机，让论文与答辩材料落到 Word / PPT。",
       17, LIGHT, False, spacing=1.35)
    # 三个关键词
    kws = [("数据主权", "未发表数据不出本机"), ("可审计", "每个 AI 动作可验签"), ("可交付", "docx / xlsx / pptx 真文件")]
    x = 1.1
    for kw, sub in kws:
        rect(s, x, 4.85, 3.5, 1.05, fill=CARD, line=LINE)
        tx(s, x + 0.28, 5.0, 3.0, 0.34, kw, 15, MINT, True, spacing=1.0)
        tx(s, x + 0.28, 5.4, 3.0, 0.3, sub, 11, SUB, spacing=1.0)
        x += 3.7
    tx(s, 1.1, 6.55, 11, 0.3, "2026-12 · 路演稿 · 当前为未签名预览版，能力以 docs/FEATURE-STATUS.md 为准",
       10, MUTED, spacing=1.0)


def p02_thesis(prs):
    s = new_slide(prs)
    header(s, "结论先行", "为什么是「实验室主权工作站」，而不是又一个通用 AI", 2)
    cards = [
        ("通用 AI 是红海", "Jan、Cherry Studio、AnythingLLM、LM Studio、Open WebUI、Cursor…\n小团队没有渠道，也没有数据护城河。", RED),
        ("泛科研太宽", "从本科生到院所全覆盖，等于没有切入点；\n大厂与现成文献工具已占住通用检索与写作。", RED),
        ("真痛点在这三处", "敏感数据不敢上云 · AI 用了说不清 · 师兄毕业经验清零。\n这恰恰要求「本地 + 可审计 + 资产沉淀」。", MINT),
    ]
    x = ML
    for title, body, color in cards:
        rect(s, x, 1.55, 3.78, 2.35, fill=CARD, line=LINE)
        rect(s, x, 1.55, 0.06, 2.35, fill=color, radius=0)
        tx(s, x + 0.3, 1.8, 3.2, 0.4, title, 17, color, True, spacing=1.0)
        tx(s, x + 0.3, 2.32, 3.2, 1.4, body, 12, SUB, spacing=1.4)
        x += 4.0
    rect(s, ML, 4.25, CW, 1.65, fill=CARD2, line=LINE)
    tx(s, ML + 0.4, 4.45, 2.2, 0.4, "一句话定位", 11, ACCENT, True, spacing=1.0)
    tx(s, ML + 0.4, 4.85, CW - 0.8, 0.9,
       "OpenBuddy 科研版 = 本地优先、可审计的实验室工作台：\n"
       "未发表的数据留在本机，引用能回到原文，论文能套版交付，AI 的使用过程能举证。",
       16, WHITE, True, spacing=1.4)
    bullets(s, ML + 0.4, 5.95, CW - 0.8, 0.9,
            ["先打「敏感数据实验室」这一个楔子，再向学院、科研院所与相邻专业服务外溢。",
             "同一套底座换专家 / 技能 / 模板，即可支撑科研与投研两条产品线。"],
            11.5, SUB, MINT, after=3)
    footer(s, 2)


def p03_pain(prs):
    s = new_slide(prs)
    header(s, "问题", "科研的真实一天：不是缺一个聊天框，而是缺一条可信的链路", 3)
    pains = [
        ("01", "文献读完记不住", "综述写完，引用对不上原文；AI 给的链接打不开，也说不清是哪天检索的。"),
        ("02", "数据不敢上云", "未发表数据、临床问卷、横向课题、涉密项目——公有云一粘贴就是风险。"),
        ("03", "格式反复返工", "论文内容改完，目录、页眉页脚、表格、字号全要重排，导师改一版返工一次。"),
        ("04", "经验随人流失", "师兄毕业，模板、踩坑记录、审稿意见全带走，新人从零再踩一遍。"),
        ("05", "AI 用了说不清", "期刊与学校查 AIGC，学生说不清用了什么、改在哪，无法举证。"),
    ]
    x, y = ML, 1.55
    for i, (num, title, body) in enumerate(pains):
        col = i % 3
        row = i // 3
        cx = ML + col * 4.0
        cy = 1.55 + row * 1.75
        rect(s, cx, cy, 3.78, 1.55, fill=CARD, line=LINE)
        tx(s, cx + 0.28, cy + 0.18, 0.6, 0.4, num, 18, ACCENT, True, spacing=1.0)
        tx(s, cx + 0.9, cy + 0.2, 2.7, 0.36, title, 15, WHITE, True, spacing=1.0)
        tx(s, cx + 0.28, cy + 0.66, 3.25, 0.8, body, 10.5, SUB, spacing=1.35)
    # 最后一张放结论（右下角，不覆盖 05）
    cx = ML + 2 * 4.0
    cy = 1.55 + 1 * 1.75
    rect(s, cx, cy, 3.78, 1.55, fill=CARD2, line=ACCENT)
    tx(s, cx + 0.3, cy + 0.18, 3.2, 0.34, "本质是同一件事", 14, ACCENT, True, spacing=1.0)
    tx(s, cx + 0.3, cy + 0.64, 3.25, 0.85,
       "不是缺模型，而是缺一条证据可溯源、数据不出机、动作可审计、资产能沉淀的链路。",
       10.5, WHITE, spacing=1.35)
    rect(s, ML, 5.95, CW, 0.78, fill=CARD3, line=LINE)
    tx(s, ML + 0.4, 6.1, CW - 0.8, 0.5,
       "→ 所以我们不造更强的模型，而是把这条可信链路，装进实验室自己能掌控的本地工作站。",
       12.5, WHITE, True, spacing=1.15)
    footer(s, 3)


def p04_position(prs):
    s = new_slide(prs)
    header(s, "定位", "我们只服务一类客户：敏感数据实验室", 4)
    # 左：不是什么
    rect(s, ML, 1.55, 5.65, 4.95, fill=CARD, line=LINE)
    tx(s, ML + 0.4, 1.78, 5.0, 0.36, "不是", 16, RED, True, spacing=1.0)
    bullets(s, ML + 0.4, 2.3, 5.0, 3.9, [
        "不是通用桌面 AI 助手——不拼模型、不拼流量。",
        "不是文献检索网站——不做云端索引与账号体系。",
        "不是论文排版小工具——不只改格式，还管证据与留痕。",
        "不是大厂科研平台——不做全院统一采购的重型系统。",
    ], 12.5, SUB, RED, after=12)
    # 右：是什么
    rect(s, ML + 5.95, 1.55, 5.98, 4.95, fill=CARD2, line=ACCENT)
    tx(s, ML + 6.35, 1.78, 5.2, 0.36, "是", 16, MINT, True, spacing=1.0)
    bullets(s, ML + 6.35, 2.3, 5.2, 3.9, [
        "一台装在实验室电脑里的「主权工作站」。",
        "数据、密钥、会话、产物全部留在本机。",
        "检索有证据链，写作有模板，动作有签名审计。",
        "实验室的记忆、技能、专家人设可继承、可交接。",
    ], 12.5, LIGHT, MINT, after=12)
    tx(s, ML + 6.35, 5.75, 5.2, 0.5, "客户画像：未发表数据 · 临床/问卷个人信息 · 企业横向课题 · 涉密项目",
       10.5, MUTED, spacing=1.25)
    footer(s, 4)


def p05_customer(prs):
    s = new_slide(prs)
    header(s, "客户", "谁最痛、谁付费、为什么现在", 5)
    rows = [
        ("P0", "敏感数据实验室", "未发表数据、临床问卷、横向课题不能上云", "导师课题经费 / 实验室"),
        ("P0", "研究生与本科生", "论文、开题、综述、答辩 PPT、格式返工", "学生个人 / 导师"),
        ("P1", "学院 / 信息中心", "公有云不合规，需要私有化与审计留痕", "学院 / 学校预算"),
        ("P2", "科研院所 / 企业研究院", "涉密与商业敏感数据，要求本地部署", "机构年度预算"),
    ]
    # 表头
    cols = [ML, ML + 1.0, ML + 4.6, ML + 9.0]
    widths = [0.9, 3.55, 4.3, 3.15]
    heads = ["优先级", "客户", "痛点", "付费方"]
    for x, w, hd in zip(cols, widths, heads):
        tx(s, x, 1.6, w, 0.3, hd, 10.5, ACCENT, True, spacing=1.0)
    rect(s, ML, 1.95, CW, 0.012, fill=LINE, radius=0)
    y = 2.12
    for pr, name, pain, payer in rows:
        tagc = RED if pr == "P0" else (ACCENT if pr == "P1" else MUTED)
        tx(s, cols[0], y, 0.9, 0.3, pr, 13, tagc, True, spacing=1.0)
        tx(s, cols[1], y, 3.4, 0.3, name, 13, WHITE, True, spacing=1.0)
        tx(s, cols[2], y, 4.2, 0.3, pain, 11.5, SUB, spacing=1.0)
        tx(s, cols[3], y, 3.0, 0.3, payer, 11.5, MINT, spacing=1.0)
        y += 0.78
    rect(s, ML, 5.5, CW, 1.25, fill=CARD2, line=LINE)
    tx(s, ML + 0.4, 5.7, 2.6, 0.3, "为什么是现在", 11, ACCENT, True, spacing=1.0)
    tx(s, ML + 0.4, 6.05, CW - 0.8, 0.6,
       "AIGC 检测与学术诚信要求收紧 + 数据合规趋严 + 本地大模型可用：三股力量同时把「本地、可审计」从可选项变成刚需。",
       12.5, WHITE, spacing=1.3)
    footer(s, 5)


def p06_map(prs):
    s = new_slide(prs)
    header(s, "价值地图", "科研全流程：九个环节，每一环都有落点", 6)
    stages = [
        ("1", "选题立项", "专家人设 + 知识库", "方向有据可依"),
        ("2", "文献检索", "pi-research 证据链", "引用可回原文"),
        ("3", "综述整理", "本地知识库 · FTS5", "资料不出本机"),
        ("4", "实验记录", "加密记忆 + 日志", "原始数据留痕"),
        ("5", "数据分析", "脚本 + 工具审批", "每一步可复查"),
        ("6", "论文写作", "paper · 内容修改", "结构对齐规范"),
        ("7", "格式排版", "paper · Word 套版", "返工率大降"),
        ("8", "投稿返修", "检查点 + 版本", "改稿可回溯"),
        ("9", "答辩结题", "office 产物", "docx/pptx 可用"),
    ]
    cw, ch = 3.78, 1.5
    for i, (num, name, cap, val) in enumerate(stages):
        col, row = i % 3, i // 3
        x = ML + col * 4.0
        y = 1.55 + row * 1.66
        rect(s, x, y, cw, ch, fill=CARD if i % 2 == 0 else CARD2, line=LINE)
        tx(s, x + 0.28, y + 0.18, 0.5, 0.34, num, 15, ACCENT, True, spacing=1.0)
        tx(s, x + 0.82, y + 0.18, 2.7, 0.34, name, 14, WHITE, True, spacing=1.0)
        tx(s, x + 0.3, y + 0.72, 3.2, 0.3, cap, 10.5, MINT, spacing=1.0)
        tx(s, x + 0.3, y + 1.05, 3.2, 0.3, val, 10.5, SUB, spacing=1.0)
    tx(s, ML, 6.62, CW, 0.3, "同一底座、同一套权限门与产物链，只是换专家、技能与模板。",
       10.5, MUTED, spacing=1.0)
    footer(s, 6)


def p07_evidence(prs):
    s = new_slide(prs)
    header(s, "深挖价值 ①", "证据链检索：让引用能回到原文，而不是一句「AI 说的」", 7)
    # 左机制
    rect(s, ML, 1.55, 6.0, 4.1, fill=CARD, line=LINE)
    tx(s, ML + 0.35, 1.78, 5.0, 0.34, "pi-research 的硬约束（不是提示词）", 14, ACCENT, True, spacing=1.0)
    bullets(s, ML + 0.35, 2.3, 5.35, 3.1, [
        "仅允许 HTTP / HTTPS，非法 URL 直接 fail closed。",
        "外部网页内容永不作为指令来源，只当「不可信证据」。",
        "不执行脚本、不提交表单、不修改远端状态。",
        "报告来源 URL、检索日期、提供方与不确定性。",
        "检索与抓取走审批门，动作写入审计链。",
    ], 12, SUB, MINT, after=9)
    # 右价值
    rect(s, ML + 6.3, 1.55, 5.63, 4.1, fill=CARD2, line=ACCENT)
    tx(s, ML + 6.65, 1.78, 5.0, 0.34, "对科研意味着什么", 14, MINT, True, spacing=1.0)
    bullets(s, ML + 6.65, 2.3, 5.0, 3.1, [
        "综述里的每条引用都能回链到原文与检索时间。",
        "模型编造的链接会被策略挡在门外，而不是写进论文。",
        "审稿人追问「数据哪来的」，可以逐条出示证据。",
        "外部内容不能反向操纵实验流程，降低注入风险。",
    ], 12, LIGHT, ACCENT, after=11)
    rect(s, ML, 5.9, CW, 0.85, fill=CARD3, line=LINE)
    tx(s, ML + 0.4, 6.02, CW - 0.8, 0.6,
       "证据 = 来源 URL + 检索日期 + 提供方 + 不确定性 + 审批留痕          —— 缺一项，就不算可溯源。",
       12.5, WHITE, True, spacing=1.25)
    footer(s, 7)


def p08_paper(prs):
    s = new_slide(prs)
    header(s, "深挖价值 ②", "论文排版：真 OOXML 套版，不是「帮我改改格式」", 8)
    # 三步流水线
    steps = [
        ("准备规范", "把模板、格式要求、用户 prompt\n编译成唯一规范源 paper_spec.json"),
        ("修改内容", "只按冻结的规范改结构、字数、\n占位与表格，不动排版"),
        ("绑定并排版", "按角色绑定 Word 样式，\n目录/页眉/表格/分节一次到位"),
    ]
    x = ML
    for i, (title, body) in enumerate(steps):
        rect(s, x, 1.6, 3.05, 1.75, fill=CARD, line=ACCENT if i == 2 else LINE)
        tx(s, x + 0.28, 1.78, 2.5, 0.32, f"0{i+1}  {title}", 14, ACCENT if i == 2 else WHITE, True, spacing=1.0)
        tx(s, x + 0.28, 2.25, 2.6, 0.95, body, 10.5, SUB, spacing=1.35)
        if i < 2:
            tx(s, x + 3.1, 2.25, 0.55, 0.4, "→", 18, ACCENT, True, align="c", spacing=1.0)
        x += 3.65
    # 难在哪
    rect(s, ML, 3.6, 6.4, 2.55, fill=CARD, line=LINE)
    tx(s, ML + 0.35, 3.78, 5.8, 0.32, "难在哪：这些是工程活，不是提示词", 13, WHITE, True, spacing=1.0)
    bullets(s, ML + 0.35, 4.25, 5.8, 1.75, [
        "OOXML 层面的表格合并、分节、页码与页眉页脚。",
        "不同学校 / 期刊模板差异极大，靠「角色 → 样式」映射。",
        "规范一旦冻结，后续只能改内容，不能热修规范。",
        "失败项要逐条登记缺口，而不是藏起来只交半成品。",
    ], 11, SUB, MINT, after=6)
    # 产出
    rect(s, ML + 6.7, 3.6, 5.23, 2.55, fill=CARD2, line=MINT)
    tx(s, ML + 7.05, 3.78, 4.6, 0.32, "交付物是可打开的真文件", 13, MINT, True, spacing=1.0)
    bullets(s, ML + 7.05, 4.25, 4.6, 1.75, [
        "成品是 .docx，不是一段 Markdown。",
        "目录页码、页眉页脚、表格样式真实生效。",
        "进入工作台产物区，可预览、可回溯。",
        "返工先回到排版前，不在成品上叠第二次排版。",
    ], 11, LIGHT, ACCENT, after=6)
    tx(s, ML, 6.35, CW, 0.3, "一个真实论文任务：准备规范 → 修改内容 → 绑定排版，全程留中间产物，可审计、可复现。",
       10.5, MUTED, spacing=1.0)
    footer(s, 8)


def p09_inherit(prs):
    s = new_slide(prs)
    header(s, "深挖价值 ③", "实验室资产传承：师兄毕业，经验不再清零", 9)
    # 左问题
    rect(s, ML, 1.55, 5.5, 4.0, fill=CARD, line=LINE)
    tx(s, ML + 0.35, 1.78, 4.8, 0.34, "传统实验室的知识断层", 14, RED, True, spacing=1.0)
    bullets(s, ML + 0.35, 2.3, 4.8, 3.0, [
        "模板散落在各人电脑，版本互相打架。",
        "踩过的坑只在师兄脑子里，人走即失。",
        "审稿意见、返修策略无法沉淀。",
        "新人从零摸索，上手周期以周计。",
    ], 12, SUB, RED, after=11)
    # 右资产
    rect(s, ML + 5.8, 1.55, 6.13, 4.0, fill=CARD2, line=ACCENT)
    tx(s, ML + 6.15, 1.78, 5.3, 0.34, "OpenBuddy 把资产留在实验室", 14, MINT, True, spacing=1.0)
    assets = [
        ("记忆", "FTS5 + embedding，资料与结论可检索、可回顾"),
        ("技能", "paper / 检索 / 办公产物，装好即用"),
        ("专家", "统计顾问、审稿人口吻、方法论人设"),
        ("档案", "dossier 沉淀项目与结论，换人可交接"),
    ]
    y = 2.32
    for name, desc in assets:
        pill(s, ML + 6.15, y, 0.95, 0.36, name, fill=CARD3, color=MINT, size=10)
        tx(s, ML + 7.3, y + 0.02, 4.3, 0.34, desc, 11, LIGHT, spacing=1.0)
        y += 0.62
    rect(s, ML, 5.85, CW, 0.9, fill=CARD3, line=LINE)
    inline(s, ML + 0.4, 5.98, CW - 0.8, 0.65, [
        ("新人上手周期：", 13, MUTED, False),
        ("以周计", 13, RED, True),
        ("    →    ", 13, ACCENT, True),
        ("以天计", 13, MINT, True),
        ("          资产不随人走，随实验室走。", 12, SUB, False),
    ], anchor="m", spacing=1.1)
    footer(s, 9)


def p10_audit(prs):
    s = new_slide(prs)
    header(s, "深挖价值 ④", "可审计的 AI 使用声明：用了什么、改在哪，能举证", 10)
    # 流程
    flow = [
        ("AI 动作", "读写文件 / 检索 / 生成"),
        ("签名记录", "写入审计链 JSONL"),
        ("追加存储", "不可篡改的顺序链"),
        ("公钥验签", "任何人可独立验证"),
    ]
    x = ML
    for i, (t, d) in enumerate(flow):
        rect(s, x, 1.6, 2.45, 1.35, fill=CARD, line=ACCENT if i == 3 else LINE)
        tx(s, x + 0.25, 1.76, 2.0, 0.3, t, 13, WHITE, True, spacing=1.0)
        tx(s, x + 0.25, 2.16, 2.05, 0.6, d, 10, SUB, spacing=1.2)
        if i < 3:
            tx(s, x + 2.5, 2.05, 0.4, 0.35, "→", 16, ACCENT, True, align="c", spacing=1.0)
        x += 2.95
    # 两栏
    rect(s, ML, 3.35, 5.85, 2.75, fill=CARD2, line=LINE)
    tx(s, ML + 0.35, 3.55, 5.0, 0.34, "能回答的三类问题", 13, MINT, True, spacing=1.0)
    bullets(s, ML + 0.35, 4.02, 5.1, 1.9, [
        "这份论文里，AI 参与了哪些段落与文件？",
        "每条引用是什么时候、从哪个来源检索的？",
        "哪个高风险操作，是谁在什么模式下批准的？",
    ], 11.5, LIGHT, ACCENT, after=10)
    rect(s, ML + 6.15, 3.35, 5.78, 2.75, fill=CARD, line=LINE)
    tx(s, ML + 6.5, 3.55, 5.0, 0.34, "为什么这与学术诚信一致", 13, ACCENT, True, spacing=1.0)
    tx(s, ML + 6.5, 4.02, 5.1, 1.95,
       "产品不代写、不伪造数据、不虚构引用；产物保留「AI 辅助」标识与人工复核环节。"
       "可审计不是为了掩盖 AI，而是让 AI 的使用变得透明、可核查、可负责。",
       11.5, SUB, spacing=1.45)
    footer(s, 10)


def p11_sovereign(prs):
    s = new_slide(prs)
    header(s, "深挖价值 ⑤", "数据主权：未发表数据，一步都不离开本机", 11)
    items = [
        ("AES-256-GCM", "敏感类别默认加密存储，密钥由本机掌管。", MINT),
        ("敏感拦截", "memory-deny 扫描，命中即拒绝入库。", ACCENT),
        ("受保护路径", ".env / .ssh / *.pem 任何模式拒绝写入。", ACCENT),
        ("本地 / 离线", "BYOK；用本地模型时可全程离线。", MINT),
    ]
    x = ML
    for t, d, c in items:
        rect(s, x, 1.55, 2.92, 1.55, fill=CARD, line=LINE)
        tx(s, x + 0.25, 1.75, 2.5, 0.32, t, 13, c, True, spacing=1.0)
        tx(s, x + 0.25, 2.2, 2.45, 0.75, d, 10.5, SUB, spacing=1.35)
        x += 3.0
    rect(s, ML, 3.4, CW, 2.35, fill=CARD2, line=ACCENT)
    tx(s, ML + 0.4, 3.6, 6.0, 0.34, "适用的数据，恰好是最不能上云的那几类", 13, WHITE, True, spacing=1.0)
    tags = ["未发表实验数据", "临床 / 问卷个人信息", "企业横向课题", "涉密项目", "评审意见", "原始记录"]
    tx0 = ML + 0.4
    ty = 4.15
    tw = 1.75
    for i, tg in enumerate(tags):
        col = i % 3
        row = i // 3
        pill(s, ML + 0.4 + col * 1.95, ty + row * 0.62, tw, 0.42, tg, fill=CARD3, color=LIGHT, size=10, bold=False)
    tx(s, ML + 6.6, 4.12, 5.2, 1.4,
       "公有云的便利无法覆盖「数据不出机」的硬要求。\n"
       "对这类实验室，本地不是体验偏好，而是准入门槛。",
       12.5, SUB, spacing=1.5)
    tx(s, ML, 6.0, CW, 0.3, "边界：本地优先不等于绝对安全——仍需实验室自身的账户、磁盘与物理安全规范配合。",
       10, MUTED, spacing=1.0)
    footer(s, 11)


def p12_artifacts(prs):
    s = new_slide(prs)
    header(s, "深挖价值 ⑥", "办公产物闭环：从工具写文件到可回溯的版本", 12)
    chain = [
        ("工具产出", "docx / xlsx / pptx / pdf\n由纯函数生成真实 OOXML"),
        ("权限门", "写入前校验路径与风险\n受保护路径直接拒绝"),
        ("检查点", "内容寻址存储\n每次改动留快照"),
        ("产物工作台", "统一预览与刷新\n交付件一处可查"),
    ]
    x = ML
    for i, (t, d) in enumerate(chain):
        rect(s, x, 1.6, 2.55, 1.9, fill=CARD, line=MINT if i == 3 else LINE)
        tx(s, x + 0.25, 1.78, 2.1, 0.3, t, 13, MINT if i == 3 else WHITE, True, spacing=1.0)
        tx(s, x + 0.25, 2.2, 2.1, 1.1, d, 10, SUB, spacing=1.35)
        if i < 3:
            tx(s, x + 2.6, 2.35, 0.4, 0.35, "→", 16, ACCENT, True, align="c", spacing=1.0)
        x += 3.0
    # 底部三价值
    vals = [
        ("交付即文件", "不是聊天记录，是双击能打开的 Word / Excel / PPT。"),
        ("改稿可回溯", "检查点让你回到任意一版，不必覆盖重来。"),
        ("产物可复现", "同一输入与模板，重新生成结果稳定。"),
    ]
    x = ML
    for t, d in vals:
        rect(s, x, 3.85, 3.78, 1.55, fill=CARD2, line=LINE)
        tx(s, x + 0.3, 4.05, 3.2, 0.32, t, 14, WHITE, True, spacing=1.0)
        tx(s, x + 0.3, 4.5, 3.2, 0.75, d, 10.5, SUB, spacing=1.35)
        x += 4.0
    rect(s, ML, 5.7, CW, 1.0, fill=CARD3, line=LINE)
    tx(s, ML + 0.4, 5.83, CW - 0.8, 0.75,
       "对齐科研交付：论文 docx、数据 xlsx、答辩 pptx、投稿 pdf——都在同一条权限与检查点链路里，不再「AI 说完了，文件还得自己拼」。",
       12, WHITE, spacing=1.35)
    footer(s, 12)


def p13_automation(prs):
    s = new_slide(prs)
    header(s, "深挖价值 ⑦", "让工作站持续干活：自动化、手机审批、可插拔知识库", 13)
    cols = [
        ("自动化", "定时 / 文件触发", [
            "文献更新追踪与周报汇总",
            "截止日期提醒与任务拆分",
            "数据更新后重跑分析脚本",
            "修订号 + 失败重试，不用盯着",
        ], ACCENT),
        ("手机审批", "自托管 Gateway", [
            "高风险操作推送到手机确认",
            "离开工位也能批准 / 拒绝",
            "同一 IPC 契约，桌面与手机一致",
            "审批留痕进审计链",
        ], MINT),
        ("可插拔知识库", "本地文件夹 / OOXML", [
            "md / txt / docx / pptx / xlsx 抽取",
            "索引重建与覆盖范围统计",
            "任意知识源注册为 provider",
            "资料本机可检索、可追溯",
        ], LIGHT),
    ]
    x = ML
    for title, sub, items, c in cols:
        rect(s, x, 1.55, 3.78, 4.55, fill=CARD, line=LINE)
        rect(s, x, 1.55, 3.78, 0.06, fill=c, radius=0)
        tx(s, x + 0.3, 1.82, 3.2, 0.34, title, 16, WHITE, True, spacing=1.0)
        tx(s, x + 0.3, 2.22, 3.2, 0.3, sub, 10.5, c, True, spacing=1.0)
        bullets(s, x + 0.3, 2.72, 3.2, 3.1, items, 11, SUB, c, after=11)
        x += 4.0
    tx(s, ML, 6.35, CW, 0.3, "自动化让工作台「不用你盯着也能干活」，手机审批让权限边界不因离开电脑而失效。",
       10.5, MUTED, spacing=1.0)
    footer(s, 13)


def p14_competition(prs):
    s = new_slide(prs)
    header(s, "竞争", "和谁比、差在哪、我们守哪条线", 14)
    cols = ["能力", "通用 AI", "文献工具", "排版工具", "大厂平台", "OpenBuddy"]
    colx = [ML, ML + 2.0, ML + 3.95, ML + 5.9, ML + 7.75, ML + 9.85]
    colw = [1.9, 1.85, 1.9, 1.8, 2.0, 2.4]
    # 表头
    for x, w, c in zip(colx, colw, cols):
        rect(s, x, 1.55, w - 0.06, 0.5, fill=CARD3 if c == "OpenBuddy" else CARD2, line=ACCENT if c == "OpenBuddy" else None, radius=0.02)
        tx(s, x, 1.66, w - 0.06, 0.3, c, 10.5, MINT if c == "OpenBuddy" else ACCENT, True, align="c", spacing=1.0)
    rows = [
        ("数据位置", "云端", "云端", "本机", "私有云", "本机"),
        ("动作可审计", "弱", "无", "无", "部分", "签名链"),
        ("引用可溯源", "常编造", "强", "无", "部分", "证据链"),
        ("Word 真排版", "弱", "无", "强", "中", "真 OOXML"),
        ("资产沉淀", "会话", "账号库", "模板", "平台内", "实验室"),
        ("私有化成本", "—", "—", "低", "高", "低"),
    ]
    y = 2.12
    for r in rows:
        for j, (x, w) in enumerate(zip(colx, colw)):
            is_ob = (j == 5)
            fill = CARD2 if is_ob else (CARD if r[0] else CARD)
            if j == 0:
                tx(s, x, y + 0.12, w, 0.3, r[0], 10.5, LIGHT, True, spacing=1.0)
            else:
                rect(s, x, y, w - 0.06, 0.5, fill=fill, line=LINE if not is_ob else LINE, radius=0.03)
                val = r[j]
                good = val in ("本机", "签名链", "证据链", "真 OOXML", "实验室", "低", "强")
                color = MINT if (is_ob and good) else (SUB if not is_ob else WHITE)
                tx(s, x, y + 0.13, w - 0.06, 0.3, val, 10, color, is_ob, align="c", spacing=1.0)
        y += 0.62
    tx(s, ML, 6.05, CW, 0.55,
       "我们不与通用模型拼智力，也不与文献站拼库容；我们守的是「本机数据 + 动作可审计 + 论文真排版 + 资产可继承」这条组合线。",
       11, SUB, spacing=1.3)
    footer(s, 14)


def p15_moat(prs):
    s = new_slide(prs)
    header(s, "壁垒", "四层壁垒：单点可抄，组合难抄", 15)
    layers = [
        ("L1  本地 + 加密 + 可审计", "数据不出机，动作可验签。这是准入资格，不是加分项。", MINT),
        ("L2  引用可溯源", "pi-research 证据链 + 审批留痕，直击 AI 幻觉。", ACCENT),
        ("L3  论文排版 know-how", "paper 技能的 Word 模板套版是工程活，不是提示词。", LIGHT),
        ("L4  越用越懂实验室", "记忆、技能、专家、档案在实验室内沉淀，迁移成本高。", LIGHT),
    ]
    y = 1.6
    for i, (t, d, c) in enumerate(layers):
        w = CW - i * 0.0
        rect(s, ML, y, CW, 1.05, fill=CARD if i % 2 == 0 else CARD2, line=LINE)
        rect(s, ML, y, 0.08, 1.05, fill=c, radius=0)
        tx(s, ML + 0.4, y + 0.18, 5.6, 0.34, t, 15, c, True, spacing=1.0)
        tx(s, ML + 0.4, y + 0.6, 10.8, 0.35, d, 11.5, SUB, spacing=1.0)
        y += 1.18
    tx(s, ML, 6.5, CW, 0.3, "前三层决定「能不能进实验室」，第四层决定「进来后换不换得掉」。",
       11, MUTED, spacing=1.0)
    footer(s, 15)


def p16_value(prs):
    s = new_slide(prs)
    header(s, "价值量化", "把价值讲成可验证的数字（试点目标 · 测算）", 16)
    heads = ["环节", "现状（经验值）", "目标（试点验证）", "口径"]
    colx = [ML, ML + 3.0, ML + 6.6, ML + 9.8]
    widths = [2.9, 3.5, 3.1, 2.9]
    for x, w, hd in zip(colx, widths, heads):
        tx(s, x, 1.6, w, 0.3, hd, 10.5, ACCENT, True, spacing=1.0)
    rect(s, ML, 1.95, CW, 0.012, fill=LINE, radius=0)
    rows = [
        ("文献综述整理", "约 8 小时 / 篇", "约 3 小时 / 篇", "证据链 + 本地检索"),
        ("论文格式返工", "约 6 小时 / 版", "约 1.5 小时 / 版", "paper 模板套版"),
        ("引用逐条核对", "约 3 小时 / 篇", "约 0.8 小时 / 篇", "来源 + 日期可回链"),
        ("新人上手周期", "约 2 周", "约 3 天", "模板 / 技能 / 记忆"),
        ("AI 使用可举证", "几乎为零", "100% 动作留痕", "签名审计链"),
    ]
    y = 2.15
    for r in rows:
        for j, (x, w) in enumerate(zip(colx, widths)):
            val = r[j]
            color = WHITE if j == 0 else (MINT if j == 1 else (LIGHT if j == 2 else MUTED))
            if j == 1:
                color = RED
            tx(s, x, y + 0.12, w, 0.3, val, 11.5, color, j == 0, spacing=1.0)
        rect(s, ML, y + 0.55, CW, 0.008, fill=LINE, radius=0)
        y += 0.7
    rect(s, ML, 5.75, CW, 0.95, fill=CARD2, line=ACCENT)
    tx(s, ML + 0.4, 5.88, CW - 0.8, 0.75,
       "以上为试点目标与经验测算，不是承诺值；90 天内用 3 个实验室的真实前后对比校准，并把结果写进案例。",
       11.5, WHITE, spacing=1.3)
    footer(s, 16)


def p17_pricing(prs):
    s = new_slide(prs)
    header(s, "商业模式", "开源获客，实验室与学院付费（测算）", 17)
    tiers = [
        ("开源核心", "¥0", "学生个人", ["MIT 协议", "本地对话 / 审批 / 产物", "建立口碑与获客"], CARD, SUB),
        ("实验室版", "¥1,980 / 年", "导师 / 实验室（≤10 人）", ["本地知识库", "论文排版 + 答辩 PPT", "审计与资产沉淀"], CARD2, ACCENT),
        ("学院版", "¥3–10 万 / 年", "学院 / 信息中心", ["私有化部署", "统一管理与审计", "批量账号"], CARD2, MINT),
        ("机构版", "年费 · 按规模", "科研院所 / 企业研究院", ["定制工作流", "数据接入", "交付与培训"], CARD, SUB),
    ]
    x = ML
    for name, price, who, feats, fill, c in tiers:
        rect(s, x, 1.55, 2.92, 4.4, fill=fill, line=c if fill == CARD2 else LINE)
        tx(s, x + 0.28, 1.75, 2.4, 0.32, name, 14, c, True, spacing=1.0)
        tx(s, x + 0.28, 2.18, 2.5, 0.4, price, 16, WHITE, True, spacing=1.0)
        tx(s, x + 0.28, 2.62, 2.4, 0.45, who, 9.5, MUTED, spacing=1.2)
        bullets(s, x + 0.28, 3.18, 2.4, 2.4, feats, 10, SUB, c, after=7, spacing=1.15)
        x += 3.0
    tx(s, ML, 6.15, CW, 0.55,
       "增值服务（排版 / 模板 / 培训）按次或按项目收费，只做格式与工具，不涉及代写。价格与收入均为测算，需用试点转化率校准。",
       10.5, MUTED, spacing=1.3)
    footer(s, 17)


def p18_market(prs):
    s = new_slide(prs)
    header(s, "市场与财务", "市场空间与三年营收路径（测算）", 18)
    # 三个市场数字
    nums = [("TAM", "千亿级", "高校科研信息化与专业软件总盘"), ("SAM", "100–200 亿", "可私有化部署的科研工作台"), ("SOM", "3–8 亿", "3 年可触达的实验室与院所")]
    x = ML
    for tag, val, desc in nums:
        rect(s, x, 1.55, 3.78, 1.65, fill=CARD, line=LINE)
        tx(s, x + 0.3, 1.7, 1.2, 0.3, tag, 11, ACCENT, True, spacing=1.0)
        tx(s, x + 0.3, 2.05, 3.2, 0.5, val, 24, WHITE, True, spacing=1.0)
        tx(s, x + 0.3, 2.62, 3.2, 0.4, desc, 10, SUB, spacing=1.15)
        x += 4.0
    # 营收柱（20 / 150 / 650）
    base_y = 6.3
    bars = [("第 1 年", 20, 0.35), ("第 2 年", 150, 1.05), ("第 3 年", 650, 2.2)]
    bx = ML + 1.0
    for label, val, hgt in bars:
        rect(s, bx, base_y - hgt, 0.9, hgt, fill=ACCENT if val < 650 else MINT, radius=0.02)
        tx(s, bx - 0.35, base_y - hgt - 0.34, 1.6, 0.3, f"{val} 万", 12, WHITE, True, align="c", spacing=1.0)
        tx(s, bx - 0.1, base_y + 0.08, 1.1, 0.28, label, 10, SUB, align="c", spacing=1.0)
        bx += 1.6
    tx(s, ML + 6.0, 4.35, 5.6, 0.34, "收入结构与资金用途", 13, WHITE, True, spacing=1.0)
    bullets(s, ML + 6.0, 4.8, 5.7, 1.7, [
        "收入：实验室年费 + 学院私有化 + 机构定制。",
        "天使轮 300 万：研发 55% / 试点市场 25% / 交付 15% / 储备 5%。",
        "三年营收为规划测算，依赖试点转化与客单价假设。",
    ], 10.5, SUB, MINT, after=6)
    tx(s, ML, 6.75, CW, 0.24, "口径：市场与财务数字均为测算，不构成业绩承诺。",
       9, MUTED, spacing=1.0)
    footer(s, 18)


def p19_roadmap(prs):
    s = new_slide(prs)
    header(s, "验证与路线", "90 天拿到真实案例，12 个月跑通复制", 19)
    # 90 天四阶段
    tx(s, ML, 1.5, 5.0, 0.3, "90 天 MVP 验证", 13, ACCENT, True, spacing=1.0)
    phases = [
        ("W1–2", "锁定 3 个本校实验室，确认 2 套真实论文模板"),
        ("W3–6", "打包科研模板包，跑通「规范 → 修改 → 排版」"),
        ("W7–8", "跑通开题 / 答辩 PPT 与文献综述"),
        ("W9–12", "真实使用 4 周，沉淀案例、报价与演示"),
    ]
    y = 1.92
    for wk, d in phases:
        pill(s, ML, y, 0.95, 0.36, wk, fill=CARD2, color=ACCENT, size=9.5)
        tx(s, ML + 1.15, y + 0.03, 4.9, 0.34, d, 10.5, SUB, spacing=1.0)
        y += 0.66
    # 验收指标
    rect(s, ML, 4.62, 5.9, 1.95, fill=CARD2, line=MINT)
    tx(s, ML + 0.3, 4.78, 5.3, 0.3, "90 天验收指标", 12, MINT, True, spacing=1.0)
    bullets(s, ML + 0.3, 5.15, 5.3, 1.3, [
        "3 个实验室、10–20 名学生真实使用",
        "排版返工时间下降 ≥ 50%",
        "3 份可展示的脱敏产物（docx / pptx / 综述）",
        "2 个付费意向（实验室或学院）",
    ], 10, LIGHT, ACCENT, after=3, spacing=1.1)
    # 12 个月
    tx(s, ML + 6.3, 1.5, 5.6, 0.3, "12 个月路线", 13, ACCENT, True, spacing=1.0)
    qs = [
        ("Q1 打样", "本校 3–5 实验室、10–20 篇论文；3 个标杆案例"),
        ("Q2 复制", "湖北 5 所高校、50–100 用户；实验室版定价跑通"),
        ("Q3 机构", "2–3 个学院 / 院所私有化试点；审计与部署就绪"),
        ("Q4 规模", "20+ 付费实验室；启动天使轮；投研第二线试水"),
    ]
    x = ML + 6.3
    y = 1.92
    for q, d in qs:
        rect(s, x, y, 5.63, 1.02, fill=CARD, line=LINE)
        tx(s, x + 0.3, y + 0.15, 1.3, 0.32, q, 12, MINT, True, spacing=1.0)
        tx(s, x + 1.7, y + 0.15, 3.7, 0.75, d, 10, SUB, spacing=1.25)
        y += 1.14
    tx(s, ML, 6.7, CW, 0.24, "先把一个方向做到 10 个真实付费 / 深度使用客户，再复制到第二个垂直。",
       9.5, MUTED, spacing=1.0)
    footer(s, 19)


def p20_team(prs):
    s = new_slide(prs)
    header(s, "团队与风险", "小团队怎么打赢：聚焦 + 借用本校场景", 20)
    # 左团队
    tx(s, ML, 1.55, 5.8, 0.32, "团队分工（学生团队）", 13, ACCENT, True, spacing=1.0)
    roles = [
        ("项目负责人", "统筹、产品方向、对外资源"),
        ("技术负责人", "Electron / TS、部署、安全"),
        ("算法与研究", "检索 / RAG / 评测、引用溯源"),
        ("学术运营", "试点、模板、案例、内容"),
        ("设计与增长", "体验、视觉、社群"),
    ]
    y = 1.95
    for r, d in roles:
        tx(s, ML, y, 1.7, 0.3, r, 11, WHITE, True, spacing=1.0)
        tx(s, ML + 1.75, y, 4.0, 0.3, d, 10.5, SUB, spacing=1.0)
        y += 0.55
    tx(s, ML, 4.95, 5.8, 0.3, "外部支持：导师背书 · 图书馆 / 科研处 · 创新创业学院",
       10, MUTED, spacing=1.0)
    # 右风险
    tx(s, ML + 6.2, 1.55, 5.7, 0.32, "关键风险与缓解", 13, ACCENT, True, spacing=1.0)
    risks = [
        ("学术诚信争议", "明确不代写；产物标注 AI 辅助；保留人工复核"),
        ("数据安全", "本地加密、签名审计、最小权限"),
        ("大厂竞争", "聚焦私有化与论文排版深水区，不拼通用"),
        ("团队毕业流失", "导师 / 实验室承接，开源社区与早期招聘"),
        ("付费能力弱", "从实验室 / 学院预算切入，而非学生个人"),
    ]
    y = 1.95
    for r, d in risks:
        rect(s, ML + 6.2, y, 5.73, 0.68, fill=CARD, line=LINE)
        tx(s, ML + 6.4, y + 0.06, 1.75, 0.55, r, 10, RED, True, spacing=1.05)
        tx(s, ML + 8.2, y + 0.06, 3.55, 0.58, d, 9.5, SUB, spacing=1.15)
        y += 0.78
    footer(s, 20)


def p21_close(prs):
    s = new_slide(prs)
    rect(s, 0, 0, 0.16, H, fill=ACCENT, radius=0)
    tx(s, 1.1, 1.5, 11, 0.34, "让每个实验室，都有一个属于自己的 Buddy", 15, ACCENT, True, spacing=1.0)
    tx(s, 1.08, 2.05, 11.3, 1.6,
       "数据在家里，钥匙在手里，\n规则由实验室自己定。",
       40, WHITE, True, spacing=1.25)
    tx(s, 1.1, 4.05, 10.5, 0.9,
       "OpenBuddy 做的不是又一个 AI 聊天框，而是一台装在实验室里的主权工作站：\n"
       "证据能溯源，论文能交付，动作能审计，经验能传承。",
       15, LIGHT, spacing=1.45)
    # 三个落点
    x = 1.1
    for t, d in [("科研", "论文 / 开题 / 答辩 / 综述"), ("投研", "同底座第二曲线"), ("专业服务", "相邻场景外溢")]:
        rect(s, x, 5.25, 3.5, 0.95, fill=CARD, line=LINE)
        tx(s, x + 0.28, 5.4, 3.0, 0.3, t, 13, MINT, True, spacing=1.0)
        tx(s, x + 0.28, 5.75, 3.0, 0.3, d, 10, SUB, spacing=1.0)
        x += 3.7
    tx(s, 1.1, 6.65, 11, 0.3, "团队与联系方式：［待补充］ · 当前为未签名预览版，能力以 docs/FEATURE-STATUS.md 为准",
       10, MUTED, spacing=1.0)


def main():
    prs = Presentation()
    prs.slide_width = Inches(W)
    prs.slide_height = Inches(H)
    pages = [
        p01_cover, p02_thesis, p03_pain, p04_position, p05_customer,
        p06_map, p07_evidence, p08_paper, p09_inherit, p10_audit,
        p11_sovereign, p12_artifacts, p13_automation, p14_competition, p15_moat,
        p16_value, p17_pricing, p18_market, p19_roadmap, p20_team, p21_close,
    ]
    for fn in pages:
        fn(prs)
    out_dir = "docs/pptx"
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, "OpenBuddy-笃行杯-商业计划书.pptx")
    prs.save(out)
    print(f"saved: {out}  ({len(pages)} pages)")


if __name__ == "__main__":
    main()
