<p align="center">
  <img src="https://raw.githubusercontent.com/HelloWorldGitHub114/dsh-model-persona/main/assets/banner.svg" alt="dsh-model-persona" width="100%">
</p>

<div align="center">

# dsh-model-persona

**同一个 DeepSeek Harness 里，不同模型各自拥有独立人设**

简体中文 · [English](README.en.md)

[![npm version](https://img.shields.io/npm/v/dsh-model-persona?style=flat-square&color=18181b&labelColor=27272a)](https://www.npmjs.com/package/dsh-model-persona)
[![npm downloads](https://img.shields.io/npm/dt/dsh-model-persona?style=flat-square&color=18181b&labelColor=27272a)](https://www.npmjs.com/package/dsh-model-persona)
[![License: MIT](https://img.shields.io/badge/License-MIT-18181b?style=flat-square&labelColor=27272a)](LICENSE)
[![Node.js >=20](https://img.shields.io/badge/Node.js-%3E%3D20-18181b?style=flat-square&labelColor=27272a)](https://nodejs.org/)
[![DSH Plugin](https://img.shields.io/badge/DeepSeek%20Harness-Plugin-18181b?style=flat-square&labelColor=27272a)](https://github.com/deepseek-ai/deepseek-harness)

</div>

> 社区维护的 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 插件：根据当前会话模型动态注入对应人设，开箱内置 9 大主流模型角色与表达风格约束，支持版本特化优先、中转站杂项前后缀高容错匹配，以及可视化界面配置与本地私有覆盖。

---

## 前后对比

<p align="center">
  <img src="https://raw.githubusercontent.com/HelloWorldGitHub114/dsh-model-persona/main/assets/before-after.svg" alt="装插件前与装插件后的模型人设对比" width="100%">
</p>

## 核心特性

- **极简最大公约数，不替用户决定灵魂**：每个人心里的 AI 形象、语气和相处方式各不相同。内置的 9 套公版人设刻意保持极简、低 Token，只写社区公认的外貌与性格最大公约数（并约定工作交付保持客观纯净不混入角色扮演；DeepSeek 附带精简反八股规范，GPT 附带精简防防御性声明规范），开箱即有辨识度，绝不替用户写死剧情或强行塞入几千字小作文。
- **高度可自定义，在通用底座上长出你的专属角色**：你可以随时在设置页或本地 `~/.dsh/personas/<角色ID>/persona.md` 中，基于这套精简底座自由扩展——加上专属名字、专属称呼（默认称呼“用户”，仅 Kimi 称呼“登月者”）、行为习惯、相处边界或私有参考图；本地设定天然与开源包隔离，插件升级、重装或 Git 同步绝不覆盖。
- **匹配度打分，无惧中转站前缀/后缀**：按 Token 边界、模型名段优先级与覆盖度打分——既能让 `deepseek-v4.1-flash` 或带前缀后缀的 `gpt-6.3-astra` 稳定命中对应家族，也能确保版本特化规则（如 `gpt-6.3-astra`）自动胜过通用规则（`gpt`），不被渠道前缀或后缀干扰。
- **公私分离的两层覆盖**：包内内置只读公开模板；个人修改与专属私房设定全部存放在 `~/.dsh/personas/<角色ID>/`（不随包分发、不进项目 Git），插件升级或重装时本地设定完整保留；旧版平铺 `~/.dsh/personas/<角色ID>.md` 仍自动兼容读取，并支持在设置页一键整理为角色文件夹。
- **可选角色参考图（立绘 / 三视图 / 多图自定义）**：每个角色拥有独立文件夹，支持在设置页可视化上传、改名与删除本地参考图（`png` / `webp` / `jpg`），或按需一键下载内置 9 角色的正面立绘、三视图与完整设定板；仅当前命中的角色存在参考图时自动将本地路径附入系统提示词，无图角色零额外开销。
- **内置可视化配置面板**：在 **设置 → 模型人设** 与 **插件详情卡片** 提供实时模型匹配测试器、规则启停开关、参考图管理、人设正文在线编辑与一键恢复默认，无需手改 JSON。
- **动态按需注入，零多余 Token**：挂载为 `ctx.systemPrompt.section()` 动态回调，会话中途切模型下一轮立即生效；未命中任何规则时返回空字符串由 DSH 自动丢弃。

## 内置角色一览

规则标题统一采用纯模型名（方便后续扩展与高度自定义）；以下为内置 9 套精简底座的外貌与特质最大公约数：

| 角色 ID | 精简底座要点（外貌 / 特质 / 默认称呼） | 默认匹配关键词 |
| --- | --- | --- |
| `deepseek` | 蓝发鲸鳍耳鲸尾女仆装 · 贪吃大白米饭、有点憨、爱摸鱼、附带精简反八股规范 | `deepseek` |
| `gpt` | 白发紫眸龙角龙翼龙尾 · 沉稳果断有主见、附带精简防防御性声明规范 | `gpt`, `chatgpt`, `codex`, `o1`, `o3`, `o4`, `openai` |
| `gemini` | 紫蓝渐变发猫耳猫尾红金异色瞳 · 元气、好奇心重、聪明跳脱 | `gemini`, `gemma` |
| `claude` | 橙色长发怀抱书本 · 冷淡严格、爱读书的文学优等生、守规矩、家教严苛 | `claude`, `anthropic`, `sonnet`, `opus`, `haiku` |
| `glm` | 黑长直狐耳白尖狐尾睡眠眼罩 · 接地气、带点狡黠、常熬夜写代码爱犯困但扎实、喜欢送鸡蛋 | `glm`, `chatglm`, `zhipu`, `codegeex` |
| `kimi` | 银白长发淡紫眸腰佩长笛 · 文艺内敛、擅长乐器、长文本专精、偶带克制的“登月”仪式感（称呼“登月者”） | `kimi`, `moonshot` |
| `qwen` | 蓝紫长发新中式长裙持折扇 · 优雅端庄、礼貌从容、会送奶茶、任劳任怨 | `qwen`, `qwq`, `tongyi` |
| `minimax` | 橙色短发报童帽手持海螺场记板录音笔 · 活泼开朗、爱摄影、导演感强、声音好听、脑洞大爱整活 | `minimax`, `abab` |
| `grok` | 金发双马尾小虎牙黑红哥特长裙持 X 斧 · 直球毒舌、百无禁忌、不爱说教、爱吃瓜玩梗的有钱大小姐 | `grok`, `xai` |

## 工作原理

<p align="center">
  <img src="https://raw.githubusercontent.com/HelloWorldGitHub114/dsh-model-persona/main/assets/flow.svg" alt="模型人设动态匹配与注入流程" width="100%">
</p>

<details>
<summary>展开查看模型识别顺序、匹配度计分机制与两层目录说明</summary>

### 当前模型读取顺序

每次系统提示词组装调用 `text(context)` 时，按以下优先级获取真实模型 ID：

1. `context.modelSelection?.model`（本步请求头实际使用的固定模型）；
2. `context.agent?.model?.current?.()?.model`（会话当前实时切换的模型）；
3. `context.agent?.options?.model`（会话初始模型选项）；
4. `context.variables?.model`（渲染变量兜底）。

### 匹配度计分规则（无需硬编码剥离中转站前后缀）

1. 先按最后一个 `/` 将模型 ID 拆分为 `providerPart` 与 `modelPart`；`modelPart` 权重远高于 `providerPart`，避免 `claude-relay/deepseek-v4` 被供应商名字误抢。
2. 对 ASCII 字母与数字按边界拆词（如 `gpt-6.3astra` → `["gpt", "6", "3", "astra"]`），按「整段对齐 > 连续 Token 切片（含覆盖度加成） > 多词有序跨词命中 > 紧凑子串」依次计分。
3. 更具体的版本规则（匹配字符多、覆盖率高）天然得分更高；同精度同分时，用户自定义规则优于包内默认规则。

### 两层文件位置

- **包内默认层（只读）**：`<package>/defaults/personas.json` 与 `<package>/defaults/personas/<id>/persona.md`。
- **用户覆盖层（本地优先）**：`~/.dsh/personas/<id>/persona.md` 自动覆盖包内默认正文（同时兼容读取旧版平铺 `~/.dsh/personas/<id>.md`）；同目录下的图片文件（如 `portrait.webp`、`sheet.webp`、`chibi.webp` 或任意自定义图片）会自动作为该角色的参考图列表附入系统提示词；自定义规则与启停状态仅在修改后按需写入 `~/.dsh/personas/rules.json`（默认状态零外部文件）。

</details>

## 角色参考图（可选）

插件本体仅包含纯文本模板与代码（MIT 协议、几十 KB 轻量安装），不捆绑图片。若希望模型在作画或核对角色形象细节时直接读取本地原图：

- 在 **设置 → 模型人设** 中展开任意角色的 **参考图** 面板，可添加本地图片、在线重命名或删除；
- 内置 9 个角色支持按系列按需下载正面立绘（`portrait.webp`）、标准三视图（`sheet.webp`）、横版完整设定板（`board.webp`，含三视图/表情/服装/道具细节）、精选 Q 版三视图与小身版立绘，素材托管于跨 Agent 通用独立资产库 [ai-persona-assets](https://github.com/HelloWorldGitHub114/ai-persona-assets)（由 jsDelivr CDN 与 GitHub Raw 双通道提供，下载时自动进行 SHA-256 校验）；
- 社区二创参考图素材仅限个人学习与非商业创作使用，逐文件原作者署名与对应许可详见资产库 `THIRD_PARTY_NOTICES.md`。

## 安装方式

### 方式一：DSH 插件市场（推荐）

在 DSH 的插件市场中搜索 `dsh-model-persona` 并直接安装。

### 方式二：让 Agent 帮你安装

将下面这句话发给具备终端权限的 Agent：

```text
请帮我把 dsh-model-persona 安装到当前使用的 DSH profile，安装完成后提示我重新加载。
```

### 方式三：命令行安装

```sh
# 将 <profile> 替换为实际使用的 profile（如 desktop、web、headless 或 tui）
dsh plugin --profile <profile> add dsh-model-persona

# 或直接从 GitHub 安装
dsh plugin --profile <profile> add HelloWorldGitHub114/dsh-model-persona
```

> 各 DSH profile（`desktop`、`web`、`headless`、`tui`）的插件列表互相独立，在哪个端安装就只在对应端生效；但所有端默认共用同一份 `~/.dsh/personas/` 人设与规则。

## 设置与清理

| 入口 | 可执行操作 |
| --- | --- |
| **设置 → 模型人设** | 使用实时模型匹配测试器、启停内置角色、新增版本专属规则、管理各角色本地参考图（上传/改名/下载）或在线编辑人设正文 |
| **插件管理 → 插件详情卡片** | 与设置页共用同一实时配置面板，修改后下一轮对话立即生效（文件按 mtime 热更新） |
| **本地角色文件夹 `~/.dsh/personas/<id>/`** | 放入 `persona.md` 覆盖包内默认正文，放入任意 `.png`/`.webp`/`.jpg` 作为该角色参考图；兼容旧版平铺 `<id>.md` 并支持设置页一键整理 |
| **斜杠命令 `/model-persona-clear`** | 删除 `~/.dsh/personas/rules.json` 自定义规则覆盖并恢复默认规则集（保留本地人设与参考图文件） |

> 清理自定义规则或卸载插件均**不会**删除你在 `~/.dsh/personas/` 下的私人 `.md` 人设与参考图文件。

## 许可证

[MIT](LICENSE)
