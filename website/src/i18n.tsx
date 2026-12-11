import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";

export type Lang = "en" | "zh";

const STORAGE_KEY = "fello-site-lang";

export const en = {
  meta: {
    title: "Fello — Your agent, your workspace, your assistant",
    description:
      "Fello is an agent-neutral desktop AI workspace built on the open ACP protocol, with a resident personal assistant that keeps memory, reminders and a diary. Bring a local agent or any OpenAI-compatible API.",
  },
  nav: {
    assistant: "Assistant",
    features: "Features",
    integrations: "Agents",
    skills: "Skills",
    connect: "Connect",
    download: "Download",
    menu: "Open menu",
    closeMenu: "Close menu",
    language: "Switch language",
    github: "Fello on GitHub",
    home: "Fello home",
    skip: "Skip to content",
    primary: "Primary",
  },
  hero: {
    badge: "v0.1.70 · Built on the open Agent Client Protocol",
    title1: "Your agent. Your workspace.",
    title2: "And an assistant that remembers you.",
    subtitle:
      "Fello is an agent-neutral desktop client. Run a local agent over ACP or connect any OpenAI-compatible API, work across files, diffs and terminals, and keep a resident assistant with its own memory, reminders and diary.",
    ctaDownload: "Download Fello",
    ctaGithub: "View on GitHub",
    gallery: {
      label: "Product screenshots",
      items: [
        {
          caption: "Conversation, diff and file tree side by side",
          alt: "Fello workspace: a conversation, a Replace in File diff card and the project file tree in one window",
        },
        {
          caption: "Scheduled tasks and their output preview",
          alt: "Fello automation: a list of scheduled runs next to a generated Beijing weather page preview",
        },
        {
          caption: "Reminders and diary of the resident assistant",
          alt: "Fello personal assistant: a conversation with the calendar panel showing reminders and a diary entry",
        },
      ],
    },
    stats: [
      { value: "ACP", label: "Open agent protocol" },
      { value: "3 platforms", label: "macOS · Windows · Linux" },
      { value: "GPL-3.0", label: "Open source" },
    ],
  },
  core: {
    label: "The foundation",
    title: "One client. Any agent. A real workspace.",
    subtitle: "Fello is not another agent. It is the desktop client your agents run in.",
    items: [
      {
        index: "01",
        title: "Open by protocol",
        desc: "Built on ACP — the same idea as LSP, but for AI agents. Any compatible agent can plug in.",
      },
      {
        index: "02",
        title: "Bring your own agent",
        desc: "A local Stdio agent over ACP, or an OpenAI-compatible API. Choose per session.",
      },
      {
        index: "03",
        title: "One workspace",
        desc: "Files, previews, diffs and terminals sit beside the conversation and stay in sync.",
      },
      {
        index: "04",
        title: "Local-first",
        desc: "Your code and data stay on your machine unless you choose a cloud API.",
      },
    ],
  },
  assistant: {
    label: "Personal Assistant",
    title: "An assistant that remembers you, not just your repository.",
    subtitle:
      "It lives inside Fello and belongs to no project. It keeps its own workspace, long-term memory and diary, sets reminders, and hands long jobs to background Workers. Create more than one — Work, Writing, whatever you need.",
    chips: [
      "Lives above your projects",
      "Separate memory and reminders",
      "API Agent as source model",
    ],
    loop: {
      label: "How memory works",
      title: "Talk, consolidate, continue",
      caption:
        "Dream turns the current conversation into a diary entry and a fresh long-term memory, then clears the model-visible history. The transcript in the UI stays.",
      conversationTag: "Conversation",
      conversationTitle: "Work as usual",
      conversationDesc:
        "The assistant has its own workspace and can read files, keep notes and use the MCP servers you enable.",
      dreamTag: "Dream",
      dreamTitle: "Consolidate",
      dreamDesc: "Runs at the context limit, on a daily schedule, or when you press Dream now.",
      diaryTitle: "Diary",
      diaryDesc: "Summary, timeline, facts, decisions, commitments, open questions.",
      diaryPath: "memory/diary/",
      memoryTitle: "Long-term memory",
      memoryDesc:
        "Facts, preferences, open commitments and where the last exchange stopped. Open it from the usage menu → View Memory.",
      memoryPath: "memory/memory.md",
      resumeTitle: "Continue from memory",
      resumeDesc: "The next turn starts from what matters, not from a wall of old tokens.",
      note: "Defaults: Dream at 96,000 tokens, and daily at 02:00 once about 8,000 new tokens have accumulated. Cancel a run at any point — no half-written diary or memory is saved.",
    },
    cards: [
      {
        tag: "Dream",
        title: "Memory that settles instead of piling up",
        desc: "A consolidation pass with a visible state — and a stop button.",
        points: [
          "Three triggers: context limit, daily time, or Dream now.",
          "Writes the diary and memory.md, then clears model history.",
          "Cancelling writes nothing half-done.",
        ],
      },
      {
        tag: "Reminders & diary",
        title: "It keeps track so you don't",
        desc: "Reminders are created in plain language and can repeat.",
        points: [
          "They arrive as chat messages and system notifications.",
          "The calendar groups them by trigger time, with a countdown.",
          "The same calendar shows each day's diary entries.",
        ],
      },
      {
        tag: "Workers",
        title: "Long jobs move to the background",
        desc: "The assistant delegates to a background ACP sub-agent and reports back.",
        points: [
          "Worker types define agent, model, permissions, instructions and MCP.",
          "The Worker gets a self-contained brief and runs on its own.",
          "The Workers panel shows status and a read-only transcript.",
        ],
      },
    ],
    noteTitle: "One requirement",
    note: "An assistant needs an enabled OpenAI-compatible API Agent as its source model; Stdio Agents are not supported. Each assistant keeps separate chats, memory, reminders and Workers.",
  },
  features: {
    label: "Features",
    title: "The parts you use every day",
    subtitle: "No feature parade. These are the pieces that change how a session feels.",
    items: [
      {
        title: "Persistent project memory",
        desc: "Conventions, preferences, decisions and corrections survive across sessions, with focused retrieval and transactional updates.",
      },
      {
        title: "Permissions with memory",
        desc: "Approve each tool call, or choose Always allow. Permission modes can be switched per session without restarting.",
      },
      {
        title: "MCP tools on demand",
        desc: "Add stdio or HTTP MCP servers, toggle them per session, and restart the session to apply the change.",
      },
      {
        title: "Automation",
        desc: "Run a prompt once, on a five-field cron schedule, or by hand. Runs carry counts and summaries, can be marked read in bulk, and can be deleted even while running. Failed runs still keep a conversation snapshot.",
      },
      {
        title: "Speech in both directions",
        desc: "Dictate into the input or an Ask User reply, auto-read or manually read answers aloud as they stream, and let the agent call text_to_speech. DashScope, Volcengine, OpenAI and iFlytek are supported.",
      },
      {
        title: "Models at hand",
        desc: "API agents expose their model list; switch model or reasoning level mid-session and watch context usage and per-turn tokens.",
      },
      {
        title: "Your data, your disk",
        desc: "Point Fello at another data root with FELLO_DATA_ROOT or ~/.fellorc. The default is ~/.fello; a restart applies the change.",
      },
      {
        title: "A calm interface",
        desc: "Dark and light themes, tabbed panels, streaming replies, and diffs next to the code they change.",
      },
    ],
  },
  integrations: {
    label: "Agents",
    title: "Deep support where it counts",
    subtitle:
      "Kiro and CodeBuddy get purpose-built handling. Everything else plugs in through the same two paths.",
    kiro: {
      name: "Kiro",
      kind: "Stdio · ACP",
      tagline: "Context, commands and sub-agents, surfaced",
      items: [
        "Live context usage in the session header.",
        "Slash commands detected and shown in the chat UI.",
        "Sub-agents appear as live sub-tasks with current status.",
        "Kiro CLI v3 support, including its /compact context compaction.",
      ],
    },
    codebuddy: {
      name: "CodeBuddy",
      kind: "Stdio · ACP",
      tagline: "Agent Teams, minus the noise",
      items: [
        "Agent Teams with live member and sub-task status.",
        "Re-broadcast turns are filtered out, so history stays clean.",
        "Recommended runtime environment variables are injected automatically.",
      ],
    },
    more: {
      title: "Also at home",
      desc: "Any OpenAI-compatible endpoint works; these are already documented.",
      items: [
        { name: "Kimi", desc: "API Agent, or kimi-cli as a Stdio Agent over ACP." },
        { name: "DeepSeek", desc: "deepseek-chat and deepseek-reasoner via the OpenAI-compatible API." },
        { name: "xAI Grok", desc: "Connect through the open-responses protocol." },
        {
          name: "OpenAI · Anthropic · OpenRouter · Ollama · vLLM",
          desc: "Anything that speaks /v1/chat/completions.",
        },
      ],
    },
  },
  skills: {
    label: "Skills",
    title: "Install a skill, not another agent.",
    subtitle:
      "A skill is a set of instructions and reference files. The agent discovers what is installed, activates what fits the request, and follows it.",
    steps: [
      {
        title: "Browse",
        desc: "Open the Skills panel and browse the skills.sh marketplace.",
      },
      {
        title: "Install",
        desc: "Pick project level or user level. Or run npx skills add <owner/repo>.",
      },
      {
        title: "Use",
        desc: "The agent calls list_skills and activate_skill. Type @ to choose one yourself.",
      },
    ],
    paths: {
      title: "Two scopes",
      projectLabel: "Project",
      projectPath: ".fello/skills/",
      userLabel: "User",
      userPaths: ["~/.fello/skills/", "~/.agents/skills/", "~/.claude/skills/"],
      note: "Fello also reads the Skill format used by other AI tools.",
    },
    tools: {
      title: "Through MCP",
      desc: "Skills are exposed as MCP tools, so discovery is part of the conversation.",
      list: "list_skills",
      activate: "activate_skill",
    },
    mention: "Type @ in the input to point the agent at a specific skill.",
  },
  connect: {
    label: "Connect anywhere",
    title: "Leave the desk. Keep the session.",
    subtitle:
      "The same projects and assistants are reachable from WeChat, a browser on your network, or a public tunnel.",
    ilink: {
      title: "WeChat iLink",
      desc: "Send and receive WeChat messages from Fello. Incoming messages are routed into the session you choose.",
      points: [
        "Connect once by scanning a QR code; the login survives restarts.",
        "Right-click a session to make it the active WeChat session — the assistant works too.",
        "Replies over 2,000 characters are split automatically; the other side sees a typing state.",
        "Prefix a message with ! to switch sessions, models, permissions, features or MCP servers.",
      ],
      note: "The active session handles WeChat messages with Allow All permissions by default.",
    },
    webui: {
      title: "WebUI, LAN or public",
      desc: "Turn on the built-in server and use the full interface from any browser.",
      points: [
        "Set a port and a token; open the URL from a phone, tablet or another computer.",
        "Add devtunnel or ngrok when you need access from outside the LAN; both can run at once.",
        "The access address comes with a QR code — scan it and the phone is in.",
      ],
      tunnelsLabel: "Public tunnels",
      tunnels: ["devtunnel", "ngrok"],
      qrLabel: "QR in the app",
      qrHint: "Scan the address and open it on your phone.",
      note: "A tunnel exposes the WebUI to the internet. Use a strong token and close the tunnel when you are done.",
    },
  },
  server: {
    label: "Headless",
    title: "Run Fello as a service",
    subtitle:
      "No Electron, no display. The server exposes the WebUI, so a Linux box can host the same workspace.",
    runNpx: {
      title: "One command",
      desc: "No install needed.",
      commands: ["npx @zythum02/fello-server --port 9090 --token mysecret"],
    },
    runGlobal: {
      title: "Or install it",
      desc: "Keep fello-server on the PATH.",
      commands: ["npm install -g @zythum02/fello-server", "fello-server -p 9090 -t mysecret"],
    },
    paramsTitle: "Options",
    params: [
      { flag: "--port / -p", desc: "Listening port; auto-assigned by default" },
      { flag: "--token / -t", desc: "Access token; generated if omitted" },
    ],
    accessTitle: "Open it",
    accessDesc: "From any device on the same network:",
    accessUrl: "http://<local-ip>:<port>/?token=<your-token>",
    requirement: "Node.js 20 or newer.",
  },
  platforms: {
    label: "Platforms",
    title: "Where it runs",
    subtitle:
      "The desktop app is native on all three; the WebUI is available everywhere, including a headless server.",
    headers: { platform: "Platform", desktop: "Desktop", webui: "WebUI" },
    available: "Available",
    unavailable: "Not available",
    rows: [
      { name: "macOS", desktop: true, webui: true },
      { name: "Windows", desktop: true, webui: true },
      { name: "Linux", desktop: true, webui: true },
      { name: "fello-server (headless)", desktop: false, webui: true },
    ],
    note: "The headless server needs Node.js 20 or newer.",
  },
  download: {
    label: "Get started",
    title: "Download Fello",
    subtitle: "Free, open source, and local-first. macOS, Windows and Linux.",
    steps: [
      { title: "Download", desc: "Get the latest build from GitHub Releases." },
      { title: "Add an agent", desc: "A local Stdio agent over ACP, or an OpenAI-compatible API." },
      { title: "Start", desc: "Open a project, or create a personal assistant. Both are one click away." },
    ],
    cta: "Download Fello",
    ctaHint: "Latest release · v0.1.70",
    manual: "Read the user manual",
    version: "v0.1.70",
  },
  footer: {
    tagline: "An agent-neutral desktop workspace, plus a personal assistant that remembers you.",
    product: "Product",
    resources: "Resources",
    community: "Community",
    assistant: "Personal Assistant",
    features: "Features",
    skills: "Skills",
    manual: "User Manual",
    developer: "Developer Guide",
    license: "GPL-3.0-or-later",
    issues: "Issues",
    built: "Built by Zythum",
    version: "v0.1.70",
  },
  langSwitch: "中文",
};

export type Dict = typeof en;

export const zh: Dict = {
  meta: {
    title: "Fello — 你的智能体、你的工作区、你的助理",
    description:
      "Fello 是基于开放 ACP 协议的桌面 AI 工作台，内置常驻的个人助理，拥有长期记忆、提醒与日记。可接入本地智能体或任意 OpenAI 兼容 API。",
  },
  nav: {
    assistant: "个人助理",
    features: "功能",
    integrations: "智能体",
    skills: "技能",
    connect: "随处连接",
    download: "下载",
    menu: "打开菜单",
    closeMenu: "关闭菜单",
    language: "切换语言",
    github: "Fello 的 GitHub",
    home: "Fello 首页",
    skip: "跳到主要内容",
    primary: "主导航",
  },
  hero: {
    badge: "v0.1.70 · 基于开放的 Agent Client Protocol",
    title1: "你的智能体，你的工作区。",
    title2: "记得你的助理。",
    subtitle:
      "Fello 是一个智能体中立的桌面客户端。通过 ACP 运行本地智能体，或接入任意 OpenAI 兼容 API；文件、diff 与终端就在对话旁边；再配一个常驻助理，有自己的记忆、提醒和日记。",
    ctaDownload: "下载 Fello",
    ctaGithub: "查看 GitHub",
    gallery: {
      label: "产品截图",
      items: [
        {
          caption: "对话、diff 与文件树并排",
          alt: "Fello 工作区：对话、Replace in File diff 卡片与项目文件树在同一个窗口里并排显示",
        },
        {
          caption: "定时任务与产物预览",
          alt: "Fello 自动化：定时任务列表旁边是生成的北京一周天气网页预览",
        },
        {
          caption: "常驻助理的提醒与日记",
          alt: "Fello 个人助理：对话右侧的日历面板显示提醒与日记",
        },
      ],
    },
    stats: [
      { value: "ACP", label: "开放的智能体协议" },
      { value: "3 个平台", label: "macOS · Windows · Linux" },
      { value: "GPL-3.0", label: "开源" },
    ],
  },
  core: {
    label: "底座",
    title: "任意智能体，一个真正的工作区。",
    subtitle: "Fello 不是又一个智能体，而是智能体运行其间的桌面客户端。",
    items: [
      {
        index: "01",
        title: "以协议开放",
        desc: "基于 ACP——像 LSP 之于语言服务器，只是对象换成了 AI 智能体。任何兼容智能体都能接入。",
      },
      {
        index: "02",
        title: "自带智能体",
        desc: "通过 ACP 接入本地 Stdio 智能体，或接入 OpenAI 兼容 API。按会话选择。",
      },
      {
        index: "03",
        title: "一个工作区",
        desc: "文件、预览、diff 和终端就在对话旁边，始终同步。",
      },
      {
        index: "04",
        title: "本地优先",
        desc: "除非你选择云端 API，代码与数据都留在本机。",
      },
    ],
  },
  assistant: {
    label: "个人助理",
    title: "一个记得你的助理。",
    subtitle:
      "助理住在 Fello 里，不属于任何项目。它有自己的 workspace、长期记忆和日记，会替你记事，也能把长任务交给后台 Worker。可以建多个——「工作」「写作」，随你分。",
    chips: ["侧边栏常驻，项目列表之上", "记忆与提醒彼此独立", "以 API Agent 为来源模型"],
    loop: {
      label: "它如何记住",
      title: "聊、沉淀、继续",
      caption:
        "Dream 把当前对话沉淀成一条日记和一份新的长期记忆，然后清空模型可见的历史。界面里的对话记录仍然保留。",
      conversationTag: "对话",
      conversationTitle: "照常聊",
      conversationDesc:
        "助理在自己的 workspace 里工作，可以读文件、记笔记，也能使用你为它开启的 MCP 服务。",
      dreamTag: "Dream",
      dreamTitle: "沉淀",
      dreamDesc: "上下文到顶、每天定时，或者你按下 Dream now。",
      diaryTitle: "日记",
      diaryDesc: "摘要、时间线、事实、决策、承诺、待解决的问题。",
      diaryPath: "memory/diary/",
      memoryTitle: "长期记忆",
      memoryDesc:
        "事实、偏好、未完成的承诺，以及上次停在哪里。从上下文用量按钮 → View Memory 打开。",
      memoryPath: "memory/memory.md",
      resumeTitle: "从记忆继续",
      resumeDesc: "下一轮从真正重要的内容开始，而不是重读一墙旧 token。",
      note: "默认阈值：上下文上限 96,000 tokens；每天 02:00，且新增对话约 8,000 tokens 后触发。随时可以取消——取消不会留下写了一半的日记或记忆。",
    },
    cards: [
      {
        tag: "Dream",
        title: "记忆会沉淀，而不是越堆越多",
        desc: "一次能看见状态、也能按停的整理过程。",
        points: [
          "三种触发：上下文到顶、每天定时，或 Dream now。",
          "写入日记和 memory.md，然后清空模型历史。",
          "中途取消，不会留下半成品。",
        ],
      },
      {
        tag: "提醒与日记",
        title: "你不想记的，它来记",
        desc: "用一句自然语言创建提醒，也可以周期重复。",
        points: [
          "以聊天消息 + 系统通知的形式到达。",
          "日历按触发时间聚合展示，并带倒计时。",
          "同一个日历里按天展示日记条目。",
        ],
      },
      {
        tag: "Workers",
        title: "长任务挪到后台",
        desc: "助理把活交给后台 ACP 子智能体，完成后回传结果。",
        points: [
          "Worker 类型统一配置智能体、模型、权限、指令与 MCP。",
          "Worker 收到一份自包含的任务说明，独立执行。",
          "Workers 面板展示状态与只读对话记录。",
        ],
      },
    ],
    noteTitle: "一个前提",
    note: "助理需要启用一个 OpenAI 兼容的 API Agent 作为来源模型，不支持 Stdio Agent。每个助理的对话、记忆、提醒和 Worker 都彼此独立。",
  },
  features: {
    label: "功能",
    title: "你每天真正会用到的部分",
    subtitle: "不堆功能清单。这些是真正改变一次会话手感的东西。",
    items: [
      {
        title: "持久项目记忆",
        desc: "项目约定、偏好、决策与修正跨会话保留，支持精准检索与事务性更新。",
      },
      {
        title: "带记忆的权限",
        desc: "每次工具调用都可审批，也可以选择「始终允许」。权限模式可在会话中切换，无需重启。",
      },
      {
        title: "按需取用 MCP 工具",
        desc: "添加 stdio 或 HTTP MCP 服务，按会话开关，重启会话后生效。",
      },
      {
        title: "自动化",
        desc: "按单次时间、五段式 cron 或手动触发一段提示词。任务列表带运行次数与摘要，可批量标记已读，运行中的任务也能删除；失败的任务同样保留会话快照。",
      },
      {
        title: "双向语音",
        desc: "在输入框或 Ask User 回复里用麦克风听写；回复可以自动朗读或手动朗读，边生成边播放；智能体也能调用 text_to_speech。支持 DashScope、火山引擎、OpenAI 与讯飞。",
      },
      {
        title: "模型就在手边",
        desc: "API Agent 会给出模型列表；会话中随时切换模型或推理等级，上下文用量与每轮 token 都看得见。",
      },
      {
        title: "数据放在你的盘上",
        desc: "用 FELLO_DATA_ROOT 或 ~/.fellorc 把数据根指到别处，默认是 ~/.fello；重启后生效。",
      },
      {
        title: "安静的界面",
        desc: "深色与浅色主题、标签式面板、流式回复，diff 就贴在它修改的代码旁边。",
      },
    ],
  },
  integrations: {
    label: "智能体",
    title: "常用智能体，做得更深。",
    subtitle: "Kiro 与 CodeBuddy 有针对性处理；其余智能体走同样两条接入路径。",
    kiro: {
      name: "Kiro",
      kind: "Stdio · ACP",
      tagline: "上下文、命令与子智能体，都浮到界面上",
      items: [
        "会话头部实时显示上下文用量。",
        "斜杠命令自动识别，直接出现在聊天界面。",
        "子智能体以实时子任务呈现，状态即时更新。",
        "支持 Kiro CLI v3，包括它的 /compact 上下文压缩。",
      ],
    },
    codebuddy: {
      name: "CodeBuddy",
      kind: "Stdio · ACP",
      tagline: "Agent Teams，去掉噪音",
      items: [
        "Agent Teams 多智能体协作，成员与子任务状态实时可见。",
        "自动过滤回合重播，历史记录保持干净。",
        "自动注入推荐的运行时环境变量。",
      ],
    },
    more: {
      title: "同样能用",
      desc: "任何 OpenAI 兼容端点都可以接入；下面这些已有现成文档。",
      items: [
        { name: "Kimi", desc: "API Agent，或用 kimi-cli 作为 Stdio Agent 走 ACP。" },
        { name: "DeepSeek", desc: "通过 OpenAI 兼容 API 使用 deepseek-chat 与 deepseek-reasoner。" },
        { name: "xAI Grok", desc: "通过 open-responses 协议接入。" },
        {
          name: "OpenAI · Anthropic · OpenRouter · Ollama · vLLM",
          desc: "任何实现了 /v1/chat/completions 的服务。",
        },
      ],
    },
  },
  skills: {
    label: "技能",
    title: "装个技能，不换智能体。",
    subtitle:
      "技能是一组指令和参考文件。智能体会发现已经安装的技能，在需要时自动激活，然后照着做。",
    steps: [
      {
        title: "浏览",
        desc: "打开 Skills 面板，在 skills.sh 市场里逛。",
      },
      {
        title: "安装",
        desc: "选择项目级或用户级，或者运行 npx skills add <owner/repo>。",
      },
      {
        title: "使用",
        desc: "智能体调用 list_skills 与 activate_skill；输入 @ 也可以自己指定。",
      },
    ],
    paths: {
      title: "两个作用域",
      projectLabel: "项目级",
      projectPath: ".fello/skills/",
      userLabel: "用户级",
      userPaths: ["~/.fello/skills/", "~/.agents/skills/", "~/.claude/skills/"],
      note: "Fello 也会读取其他 AI 工具使用的 Skill 格式。",
    },
    tools: {
      title: "通过 MCP",
      desc: "技能以 MCP 工具的形式暴露，发现技能本身就是对话的一部分。",
      list: "list_skills",
      activate: "activate_skill",
    },
    mention: "在输入框里打 @，可以指定这次要用哪个技能。",
  },
  connect: {
    label: "随处连接",
    title: "离开书桌，会话还在。",
    subtitle: "同一批项目和助理，可以从微信、局域网浏览器或公网隧道到达。",
    ilink: {
      title: "微信 iLink",
      desc: "在 Fello 里收发微信消息。收到的消息会进入你指定的会话。",
      points: [
        "扫码连接一次，登录状态重启后自动恢复。",
        "右键会话即可设为微信活跃会话——个人助理也可以。",
        "超过 2000 字的回复自动分段；对方能看到「正在输入」。",
        "消息以 ! 开头可切换会话、模型、权限、功能或 MCP 服务。",
      ],
      note: "微信活跃会话默认以 Allow All 权限处理消息。",
    },
    webui: {
      title: "WebUI，局域网或公网",
      desc: "打开内置服务，任何浏览器都能使用完整界面。",
      points: [
        "设置端口与令牌，用手机、平板或另一台电脑打开地址。",
        "需要离开局域网时接上 devtunnel 或 ngrok；两者可以同时开。",
        "访问地址旁带二维码，扫一下手机就能用。",
      ],
      tunnelsLabel: "公网隧道",
      tunnels: ["devtunnel", "ngrok"],
      qrLabel: "应用内二维码",
      qrHint: "扫码即可在手机上打开地址。",
      note: "隧道会把 WebUI 暴露到公网。请使用强令牌，不用时及时关闭。",
    },
  },
  server: {
    label: "无头服务器",
    title: "把 Fello 跑成服务",
    subtitle: "不需要 Electron，也不需要显示器。服务器只暴露 WebUI，一台 Linux 机器就能托管同一个工作区。",
    runNpx: {
      title: "一条命令",
      desc: "无需安装。",
      commands: ["npx @zythum02/fello-server --port 9090 --token mysecret"],
    },
    runGlobal: {
      title: "或者装上",
      desc: "把 fello-server 放进 PATH。",
      commands: ["npm install -g @zythum02/fello-server", "fello-server -p 9090 -t mysecret"],
    },
    paramsTitle: "参数",
    params: [
      { flag: "--port / -p", desc: "监听端口，默认自动分配" },
      { flag: "--token / -t", desc: "访问令牌，未设置时自动生成" },
    ],
    accessTitle: "打开",
    accessDesc: "在同一网络的任意设备上：",
    accessUrl: "http://<本机IP>:<端口>/?token=<你的令牌>",
    requirement: "需要 Node.js 20 或更高版本。",
  },
  platforms: {
    label: "平台",
    title: "在哪里运行",
    subtitle: "桌面端三个平台都是原生应用；WebUI 处处可用，包括无头服务器。",
    headers: { platform: "平台", desktop: "桌面端", webui: "WebUI" },
    available: "支持",
    unavailable: "不支持",
    rows: [
      { name: "macOS", desktop: true, webui: true },
      { name: "Windows", desktop: true, webui: true },
      { name: "Linux", desktop: true, webui: true },
      { name: "fello-server（无头）", desktop: false, webui: true },
    ],
    note: "无头服务器需要 Node.js 20 或更高版本。",
  },
  download: {
    label: "开始",
    title: "下载 Fello",
    subtitle: "免费、开源、本地优先。支持 macOS、Windows 与 Linux。",
    steps: [
      { title: "下载", desc: "从 GitHub Releases 获取最新版本。" },
      { title: "添加智能体", desc: "通过 ACP 接入本地 Stdio 智能体，或接入 OpenAI 兼容 API。" },
      { title: "开始", desc: "打开一个项目，或者建一个个人助理。都只差一次点击。" },
    ],
    cta: "下载 Fello",
    ctaHint: "最新版本 · v0.1.70",
    manual: "阅读用户手册",
    version: "v0.1.70",
  },
  footer: {
    tagline: "智能体中立的桌面工作台，和一个记得你的助理。",
    product: "产品",
    resources: "资源",
    community: "社区",
    assistant: "个人助理",
    features: "功能",
    skills: "技能",
    manual: "用户手册",
    developer: "开发者指南",
    license: "GPL-3.0-or-later",
    issues: "Issues",
    built: "由 Zythum 打造",
    version: "v0.1.70",
  },
  langSwitch: "EN",
};

const LangContext = createContext<{
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: Dict;
} | null>(null);

function detectInitialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "zh") return saved;
  } catch {
    // ignore
  }
  if (typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh")) {
    return "zh";
  }
  return "en";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detectInitialLang);
  const t = lang === "zh" ? zh : en;

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = t.meta.title;
  }, [lang, t]);

  return <LangContext.Provider value={{ lang, setLang, t }}>{children}</LangContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(LangContext);
  if (!ctx) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return ctx;
}
