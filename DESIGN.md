---
name: 庆柬云 / TAKLIP Cloud
description: 以在线请柬设计为入口的庆典一站式服务平台视觉系统
colors:
  primary: "#D24830"
  primary-deep: "#B23A22"
  primary-soft: "rgba(210,72,48,.10)"
  jade: "#14676b"
  jade-soft: "rgba(20,103,107,.10)"
  gold: "#b8893a"
  paper: "#fffefb"
  warm-stone: "#f5f2ec"
  panel-2: "#f3eee7"
  panel-3: "#ebe4d9"
  ink-1: "#2a2118"
  ink-2: "#4c4236"
  ink-3: "#6e5f4a"
  success: "#1d7a6b"
  danger: "#c02b33"
  warning: "#b77a16"
typography:
  display:
    fontFamily: "system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif"
    fontSize: "27px"
    fontWeight: 600
    lineHeight: 1.3
  title:
    fontFamily: "system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif"
    fontSize: "16px"
    fontWeight: 650
    lineHeight: 1.4
  body:
    fontFamily: "system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif"
    fontSize: "12px"
    fontWeight: 600
    letterSpacing: "0.02em"
  numeric:
    fontFamily: "'Bahnschrift', 'DIN Alternate', Arial, system-ui, sans-serif"
rounded:
  sm: "6px"
  md: "10px"
  lg: "14px"
  pill: "999px"
spacing:
  xs: "6px"
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.paper}"
    rounded: "{rounded.sm}"
    padding: "10px 16px"
  button-primary-hover:
    backgroundColor: "{colors.primary-deep}"
    textColor: "{colors.paper}"
    rounded: "{rounded.sm}"
    padding: "10px 16px"
  card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink-1}"
    rounded: "{rounded.md}"
  role-chip:
    backgroundColor: "{colors.jade-soft}"
    textColor: "{colors.jade}"
    rounded: "{rounded.pill}"
    padding: "3px 10px"
---

# Design System: 庆柬云 / TAKLIP Cloud

## Overview

**Creative North Star: "暖石典藏室"**

这套系统像一间暖色调的庆典典藏陈列室：温润的暖石与暖宣纸铺底，朱砂与青玉作为被郑重陈列的藏品点缀，网格与细线构成克制有序的展陈骨架。它服务的是一个跨越 C 端与 B 端的产品——用户在此制作请柬、服务商在此经营、运营者在此治理——因此气质在"庆典的喜气"与"工具的笃定"之间取平衡：既有温度，又不失分寸。

视觉表达以温润为底色、以秩序为骨架。色温偏暖，从不使用纯白或纯黑；强调色克制使用，状态色靠"浅底+深字"成对出现而非高饱和撞色。运营端（B 端）遵循"靠线不靠阴影"的既有不变量，界面在静止时保持扁平，深度只在真正浮起的层（弹窗、下拉、气泡卡片）出现；用户端（C 端）在顶栏、Banner 与主按钮上更放开地使用朱砂红，承托庆典氛围。组件整体温润有质感——轻微圆角、明确的 hover/active 反馈，但克制使用阴影与渐变。

明确拒绝冷硬的通用 AI 审美：不用纯黑纯白、不用青紫霓虹渐变、不用玻璃拟态、不用深底发光。拒绝"万物皆卡片"的堆叠；我们的空间感来自暖色面与细线的分层，而非卡片套卡片。

**Key Characteristics:**
- 暖石与暖宣纸铺底，朱砂主色 + 青玉副色，金色仅用于品牌标识
- 网格排版、细线分隔、状态双角色（浅底 + 深字）
- 圆角克制（6/10/14px，胶囊用于标签与头像）
- B 端靠线不靠阴影；阴影仅用于浮层
- 6 语 + RTL 友好：布局用逻辑属性，视觉不依赖单一语言方向

## Colors

色板以暖色中性为主、朱砂与青玉两个强调色分工明确：朱砂承载品牌与行动，青玉承载信息与角色，金色专属于品牌标识。

### Primary
- **庆典朱砂**（#D24830）：品牌主色与首要行动色。用于主按钮、顶栏、价格强调、当前态指示；与暖白形成稳定对比。hover 态加深为 **深赭朱砂**（#B23A22），并派生 10% 透明度的柔底（rgba(210,72,48,.10)）用于选中态与浅色强调。

### Secondary
- **青玉**（#14676b）：副色与信息色。用于次级强调、角色标签、提示性文字；10% 透明柔底（rgba(20,103,107,.10)）用于青底标签。

### Tertiary
- **鎏金**（#b8893a）：品牌专用色。仅用于 Logo 中"庆柬"二字与金色渐变装饰，不参与通用 UI 着色。

### Neutral
- **暖宣纸**（#fffefb）：面板/卡片底色，替代纯白。
- **暖石**（#f5f2ec）：应用底层背景，替代纯灰。
- **次级面**（#f3eee7）/ **三级面**（#ebe4d9）：表头、分组底、占位与侧栏分组标题。
- **墨色三级**：主文 **#2a2118**、次文 **#4c4236**、弱文/表头/hint **#6e5f4a**；细线为 rgba(74,60,42,.10)，不用纯黑描边。
- **状态双角色**：成功 **#1d7a6b**（深字 #0f5a4e）、危险 **#c02b33**（深字 #8f1d24）、警示 **#b77a16**（深字 #7a4d07），各配 12–14% 透明度柔底。

**The Warm-Base Rule.** 任何界面不得出现纯白（#fff）或纯黑（#000）大面积铺底——底色只能是暖宣纸或暖石，文字最深处为墨色 #2a2118。

**The Single-Accent Rule.** 朱砂是唯一主行动色，青玉只承担信息与次级角色；同一屏内朱砂用于 ≤10% 面积，其稀缺性是强调有效性的来源。

## Typography

**Display / Body / Label Font:** system-ui 字体栈（中文回退 PingFang SC / Microsoft YaHei，西文 Segoe UI / Roboto）。
**Numeric Font:** Bahnschrift / DIN Alternate（等宽数字，用于金额、统计、表格数值）。

**Character:** 字体选择务实、克制、可读优先，无独立展示字体—— personality 由色彩、留白与网格承载，而非字形。数值统一使用等宽数字，保证表格与金额对齐。

### Hierarchy
- **Display**（600, 27px, 1.3）：统计数值与页面级大数字（如运营总台 Statistic）。
- **Title**（650, 16px, 1.4）：面板标题、抽屉/弹窗标题、区块主标题。
- **Body**（400, 14px, 1.6）：正文与表单控件默认值；正文行宽控制在 65–75em 以内。
- **Label**（600, 12px, 0.02em）：标签、表头、hint、角色胶囊；表头用弱墨色 #6e5f4a。

### Named Rules
**The Tabular-Numeral Rule.** 所有金额、计数、统计数字必须用等宽数字字体并启用 `font-variant-numeric: tabular-nums`；金额以分为单位存储、展示时才格式化。

## Layout

空间骨架是网格化的：主区与侧栏分层，内容以响应式栅格组织——双列 `1.4fr/1fr`、三列 `1.2fr/1fr/1fr`、KPI 四列等宽，窄屏逐级降列。核心尺度：侧栏宽 240px（折叠 64px）、顶栏高 56px、表格行高 46px、主区纵向间距 16px、内容容器内边距 `20px 24px 32px`。

间距节奏以 6/8/16/24px 为基础步进（xs/sm/md/lg），面板头内边距 `12px 16px`，表格单元格 `12px 16px`。栅格用 Tailwind 响应式工具类，桌面（≥1024px）保持多列比例、窄屏降为单列或双列。

布局全面拥抱 RTL：方向敏感处使用逻辑属性（`start`/`end`、`inset-inline`），导航箭头、面包屑、进度方向随 `dir` 镜像，视觉表达不得假设从右到左的单一方向。

## Elevation & Depth

深度哲学为"分层克制"：常态下靠细线与暖色面分层，界面保持扁平；阴影只在真正浮起的层出现。这与运营端"靠线不靠阴影、关闭按钮默认阴影"的既有实现一致，同时在用户端的弹窗、下拉、气泡卡片上使用柔和阴影承托浮层。

### Shadow Vocabulary
- **浮层阴影**（`0 16px 48px rgba(42,33,24,.18)`）：账号下拉面板、弹出菜单等浮层专用，暖黑色调而非纯黑。
- **次级浮层**（`0 12px 32px rgba(42,33,24,.14)`）：antd 弹层次级阴影。
- **轻量投影**（Tailwind `shadow-sm` / `shadow-md` / `shadow-lg`）：用户端卡片、按钮与 Banner 的温润投影，按层级递增。

**The Flat-By-Default Rule.** 按钮、输入框、表格行在静止态不加阴影（运营端显式关闭 primary/default/danger 按钮阴影）；深度仅由 hover、焦点或真正的浮层触发。

## Shapes

形态语言温和克制：基础圆角 6px（小控件/按钮）、10px（面板/卡片/弹窗）、14px（Modal），标签、胶囊按钮与头像统一用 999px 全圆角。运营端表格表头圆角为 0（保持网格锐利），Tag 为全圆角胶囊。头像为正圆。边框用极淡的暖色细线 rgba(74,60,42,.10)，绝不用硬黑边；渐变仅用于头像（朱砂→深赭 135°）与面板头暖底（#fdf8f5→#faf3ee），不滥用于背景。

## Components

### Buttons
- **Shape:** 轻圆角按钮（6px），胶囊按钮用于强调型次要操作（999px）。
- **Primary:** 庆典朱砂底 + 暖白字（#D24830 / #fffefb），内边距 16px 水平；用户端主按钮可加轻投影，运营端无阴影。
- **Hover / Focus:** hover 加深为深赭朱砂（#B23A22），焦点态用柔底或描边强化，过渡 0.15s。
- **Secondary / Ghost:** 描边按钮用朱砂字 + 朱砂边 + 透明底；文本按钮为朱砂字 + hover 下划线。

### Chips / Tags
- **Style:** 胶囊全圆角；角色标签用青玉柔底 + 青玉字（rgba(20,103,107,.10)/#14676b），只读态改用警示柔底 + 警示深字。
- **State:** 选中态用朱砂柔底，未选中为中性面底。

### Cards / Containers
- **Corner Style:** 面板 10px，Modal 14px。
- **Background:** 暖宣纸（#fffefb），1px 暖色细线描边。
- **Shadow Strategy:** 静止态扁平靠线分层（见 Elevation）；浮层才用阴影。
- **Internal Padding:** 面板头 12px 16px，主区 20px 24px 32px。

### Inputs / Fields
- **Style:** 细线描边（rgba(74,60,42,.16)），轻圆角，暖白底；禁用态用次级面底 + 弱墨字。
- **Focus:** 描边转朱砂（#D24830），无发光阴影（运营端 `activeShadow: none`）。
- **Error / Disabled:** 错误描边用危险红（#c02b33），禁用态降对比度。

### Navigation
- **Style:** 顶栏朱砂底白字（用户端）／暖宣纸底（运营端）；侧栏暖石系分层，选中项用朱砂柔底 + 朱砂字。
- **Typography:** 导航文字 13–14px，分组标题 11px 弱墨色。
- **States:** hover 用次级面底，active 用柔底强调；移动端二级菜单折叠为抽屉/下拉。

### Brand Header (Signature)
- 用户端顶栏为朱砂红底，"庆柬"二字鎏金 + "云"字纯白，右侧胶囊按钮为白底朱砂字或金渐变——这是全站唯一固定使用金色与红底反白的区域，承载品牌识别。

## Do's and Don'ts

### Do:
- **Do** 用暖宣纸/暖石铺底、朱砂作主行动色、青玉作信息副色，金色仅留给品牌标识。
- **Do** 运营端靠细线与暖色面分层，静止态保持扁平、关闭按钮默认阴影。
- **Do** 金额与统计数字用 Bahnschrift 等宽数字并以分为存储单位。
- **Do** 状态色浅底配深字成对使用，保证浅色面上的可读性。
- **Do** 用逻辑属性与 RTL 镜像，视觉不依赖单一阅读方向。

### Don't:
- **Don't** 用纯白 #fff 或纯黑 #000 大面积铺底，或用纯黑描边。
- **Don't** 用青紫霓虹渐变、深底发光、玻璃拟态等冷硬 AI 通用审美。
- **Don't** 把金色用于普通 UI 着色——它是品牌专属。
- **Don't** 给静止态的按钮/输入框加阴影，或把阴影当常规分层手段。
- **Don't** 用"卡片套卡片"堆叠空间感；用暖色面与细线分层替代。
