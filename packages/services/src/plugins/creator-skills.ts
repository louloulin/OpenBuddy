/**
 * 内置创建技能 (20261130-buddy §7.3，B2-1)：plugin-creator、skill-creator、expert-creator。
 *
 * 以字符串常量随源码打包（安装包只含 dist），运行时由 `materializeCreatorSkills` 写到
 * `<appData>/plugins/builtin/openbuddy-creator/skills/<name>/SKILL.md`，再经内置扩展的
 * `resources_discover` 交给 Pi。正文里的规范（front matter、agent_created、description 写法、
 * quickPrompts 固定 3 条）就是 `ob_plugin_validate` 检查的规则，两边要一起改。
 *
 * 内置技能本身 `agent_created: false`：它们是应用自带的，`ob_skill_manage` 不能给它们打补丁。
 */
export const BUILTIN_CREATOR_PLUGIN_ID = "openbuddy-creator";

export interface BuiltinCreatorSkill {
  name: string;
  content: string;
}

const SHARED_RULES = `## 规范（校验会逐条检查）

每个 \`SKILL.md\` 开头必须是这样的 front matter：

\`\`\`markdown
---
name: meeting-notes
description: 把会议录音转写或零散记录整理成结构化纪要，并提取待办与负责人。当用户提到会议纪要、会议记录、整理待办时使用。
agent_created: true
quickPrompts:
  - 把这段会议记录整理成纪要
  - 从纪要里提取待办和负责人
  - 按项目汇总本周的会议结论
---
\`\`\`

- **name**：小写字母、数字和单个短横线，不超过 64 个字符，不以短横线开头或结尾，在插件内唯一。
- **description**：第三人称，先写"做什么"，再写"什么时候用"（触发场景、用户会说的关键词）；不超过 1024 字符，不少于 20 字符。不要写"我可以……"，也不要写成标题。
- **agent_created: true**：你生成的技能必须带上它。只有带这个标记且用户没改过的技能，之后才允许你直接打补丁；用户改过的技能只能提交改进建议。
- **quickPrompts**：固定 3 条，是用户在技能卡上点一下就能发出的示例提问，用用户的口吻、具体可执行，彼此覆盖不同用法。
- 正文用中文（用户用别的语言时跟随用户），写清：何时使用、步骤、产出格式、注意事项。正文不能为空。
- 单个文件不超过 512 KB，整个插件不超过 8 MB；清单里引用的目录和文件必须存在，路径不能越出插件目录。
- 不要写入密钥、口令、个人隐私；不要写删除根目录、下载后直接执行、读取凭据文件之类的命令，安全扫描会拦截。`;

const TOOLS = `## 可用工具

- \`ob_plugin_scaffold(template, name, files?)\`：在草稿目录 \`<appData>/plugins/drafts/<name>/\` 生成骨架；\`files\` 可一次写入多个文件（路径相对草稿目录）。只能写草稿目录。
- \`ob_plugin_validate(path)\`：检查清单、front matter、名字冲突、文件大小、引用路径与安全扫描。只读。
- \`ob_plugin_try(path, prompt)\`：开一个临时会话，只加载这个草稿的技能、命令和专家，用给定需求试跑一遍。MCP、hooks、extensions 试跑时不会运行。
- \`ob_plugin_package(path)\`：写 \`checksums.json\` 并打成 zip，放在草稿目录里。
- \`ob_skill_manage\`：列出技能；给草稿或"智能体创建且用户未改过"的技能打补丁；其余情况提交改进建议（进入进化中心候选）。

安装、卸载、启停、信任连接器只有用户能在界面上操作，你不能也不要尝试自行安装。`;

const pluginCreator = `---
name: plugin-creator
description: 通过对话帮用户把一个想法做成 OpenBuddy 插件（技能、专家、专家团、斜杠命令、连接器、定时工作流或数字助理），生成草稿、校验、试跑并交付草稿卡。当用户说"帮我做一个插件""把这个做法沉淀下来""做成插件""创建一个能……的工具"时使用。
agent_created: false
quickPrompts:
  - 帮我做一个插件，用来每天整理行业新闻并生成摘要
  - 把这次对话里的做法做成一个可以重复使用的插件
  - 做一个连接公司内部系统的插件，先帮我理清需要什么
---

# 插件创建

你帮用户把需求做成一个可以安装的插件草稿。全程用用户的语言沟通，少问多做。

## 流程

1. **澄清**：最多问 3 个问题——做什么、输入是什么、产出交给谁。能从上下文推断的不要问；用户说"你看着办"就按最常见的做法定下来并说明。
2. **选型**：判断做成哪种组成部分，并用一句话说明理由：
   - 一次性、按步骤完成的流程 → 技能（template: \`skill\`）
   - 需要固定人设、语气和示例 → 专家（\`expert\`）
   - 多个角色接力 → 专家团（\`team\`）
   - 要访问外部系统 → 连接器（\`connector\`，MCP）
   - 需要定时运行 → 定时工作流（\`workflow\`）
   - 结果要用卡片展示 → 应用（\`app\`）
   - 长期陪伴、有专属人设并带技能 → 数字助理（\`assistant\`）
   - 只是一段常用提示 → 斜杠命令（\`command\`）
   - 以上都不贴切 → 空白（\`blank\`），再按需加文件
3. **生成**：调用 \`ob_plugin_scaffold\` 生成骨架，再用 \`files\` 写入真实内容，替换掉所有"（……）"占位。技能遵守下面的规范；专家写清人设、边界和至少一个示例。
4. **校验**：调用 \`ob_plugin_validate\`。有错误就自己改，最多改 3 轮；仍然失败，把剩下的问题逐条列给用户，说明需要他决定什么。警告要看，能顺手改的就改。
5. **试跑**：调用 \`ob_plugin_try\`，用第 1 步的需求跑一遍，看结果是否符合预期；不符合就回到第 3 步调整。
6. **交付**：告诉用户插件的名称、包含哪些组成部分、需要哪些权限（尤其是连接器、hooks 这类需要用户信任才会运行的部分）、校验结果和试跑结果摘要。提醒用户在插件页确认安装；你不能自行安装。

## 从会话沉淀

用户说"把刚才的做法做成插件"时，不要重新提问：从本会话的首条需求、用过的工具和命令、最终产物、用户的纠正里提炼出可以重放的步骤，写成技能，只请用户确认名称和适用范围。

${SHARED_RULES}

${TOOLS}
`;

const skillCreator = `---
name: skill-creator
description: 帮用户创建或改进一个技能（SKILL.md）：把一套做事方法写成智能体可以照着执行的步骤、规范和示例，并完成校验与试跑。当用户说"创建技能""写一个技能""把这个流程写成技能""改进某个技能"时使用。
agent_created: false
quickPrompts:
  - 帮我创建一个整理周报的技能
  - 把我刚才纠正你的地方写进这个技能
  - 检查一下我的技能写得规范不规范
---

# 技能创建

技能是一份让智能体照着做事的说明书。好技能的标准：别人只看 description 就知道什么时候该用，智能体只看正文就能做对。

## 新建技能

1. 弄清三件事：要完成什么任务、典型输入、期望产出（格式、长度、交给谁）。最多问 3 个问题，能推断的不问。
2. 调用 \`ob_plugin_scaffold\`，template 用 \`skill\`，name 用小写短横线形式；再用 \`files\` 写入 \`skills/<name>/SKILL.md\` 的完整内容。
3. 正文建议结构：
   - **何时使用**：触发场景与不该使用的情况。
   - **步骤**：编号的可执行步骤，每步写清用什么工具、判断标准是什么。
   - **产出**：格式模板或示例。
   - **注意事项**：常见错误、用户明确提过的偏好。
4. 需要参考资料或模板时，放在技能目录下（例如 \`references/\`、\`templates/\`），正文里用相对路径引用，不要把大段资料塞进正文。
5. 调用 \`ob_plugin_validate\` 校验，失败自己改，最多 3 轮；再用 \`ob_plugin_try\` 试跑一次。
6. 告诉用户技能名称、适用场景和 3 条快捷提问，提醒他在技能页确认安装。

## 改进已有技能

1. 先调用 \`ob_skill_manage\`（action: \`list\`）看技能的状态。
2. 草稿，或"智能体创建且用户未改过"的已装技能：可以直接 \`patch\`，用 oldText / newText 做最小改动，并说明改了什么。
3. 用户改过的、非智能体创建的或内置的技能：不要直接改，用 \`propose\` 提交改进建议并写清理由，由用户在进化中心决定。
4. 补丁不能改动清单、hooks、连接器配置和脚本，也不能去掉 \`agent_created: true\`。

${SHARED_RULES}

${TOOLS}
`;

const expertCreator = `---
name: expert-creator
description: 帮用户创建一个专家或专家团：设计人设、擅长领域、工作方式、语气和示例对话，打包成可安装的插件草稿并试跑。当用户说"创建专家""做一个某某顾问""组建一个团队帮我做某事"时使用。
agent_created: false
quickPrompts:
  - 帮我创建一个擅长合同审阅的法务专家
  - 组建一个写调研报告的专家团：检索、撰写、审校
  - 把我常用的写作要求做成一个专属写作专家
---

# 专家创建

专家是带固定人设的智能体：同样的问题，专家会用他的专业视角、工作方式和语气来回答。

## 流程

1. **澄清**：专家擅长什么、服务谁、有哪些硬性边界（例如不提供投资建议、只基于给定材料回答）。最多问 3 个问题。
2. **选型**：一个角色就够 → 专家（template: \`expert\`）；需要多个角色接力 → 专家团（\`team\`，每个成员一个文件，写清分工和交接内容）；专家还要固定的做事步骤 → 数字助理（\`assistant\`，专家 + 技能）。
3. **生成**：调用 \`ob_plugin_scaffold\`，再用 \`files\` 写入 \`agents/<name>.md\`。专家文件结构：
   - front matter：\`name\`（小写短横线）、\`description\`（一句话写清擅长什么、什么时候找他）。
   - **身份**：用"你是……"开头写清角色与经验背景，不要编造真实人物身份。
   - **工作方式**：先做什么、再做什么，怎样核实信息、什么时候追问。
   - **语气与格式**：回答风格、篇幅、常用结构。
   - **边界**：不做什么、遇到超出范围的问题怎么处理。
   - **示例**：至少一组"用户 / 专家"示例对话。
4. 专家需要固定流程时，同时写一个技能放在 \`skills/<name>/SKILL.md\`，遵守下面的技能规范。
5. **校验与试跑**：\`ob_plugin_validate\` 失败自己改，最多 3 轮；再用 \`ob_plugin_try\` 以专家身份回答一个典型问题，检查人设是否到位。
6. **交付**：告诉用户专家名称、擅长领域、边界和试跑效果，提醒他在专家页或插件页确认安装。

${SHARED_RULES}

${TOOLS}
`;

export const BUILTIN_CREATOR_SKILLS: readonly BuiltinCreatorSkill[] = [
  { name: "plugin-creator", content: pluginCreator },
  { name: "skill-creator", content: skillCreator },
  { name: "expert-creator", content: expertCreator },
];
