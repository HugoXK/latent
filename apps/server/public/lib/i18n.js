/* Bilingual copy for the console. The shell and every string `app.js` or
   `lib/render.js` writes goes through `createTranslator`. The packs are runtime
   data from the server, so their names, questions and gates are localised here
   by id, never by rewriting the record: the English source stays canonical and
   a missing translation falls back to it rather than inventing a sentence.

   This module is plain ESM so both the browser and `node --test` can import it. */

export const LOCALES = ["en", "zh"];
export const DEFAULT_LOCALE = "en";

const MESSAGES = {
  en: {
    "app.title": "Latent — develop an idea",

    "a11y.skip": "Skip to the stage",
    "controls.language": "Language",
    "controls.theme": "Theme",
    "theme.system": "System",
    "theme.light": "Light",
    "theme.dark": "Dark",
    "theme.systemShort": "Auto",
    "theme.lightShort": "Light",
    "theme.darkShort": "Dark",

    "tagline": "Don’t generate. Develop.",

    "account.title": "Turn a rough idea into a brief",
    "account.subtitle": "Compare directions, check assumptions and prepare a brief on your own or with your team.",
    "account.github": "Continue with GitHub",
    "account.setup": "GitHub sign-in is not configured. Ask your administrator to set up the GitHub OAuth app.",
    "account.titleDialog": "Manage workspaces",
    "account.personal": "Personal",
    "account.owner": "Owner ID",
    "account.logout": "Sign out",
    "account.accept": "Accept invitation",
    "account.active": "Current",
    "account.switch": "Switch",
    "account.team": "Create team",
    "account.name": "Team name",
    "account.members": "Team access",
    "account.hint": "Invite someone who has signed in here. Ask for the GitHub ID shown in this menu. Members can read and edit all team ideas.",
    "account.invite": "Invite",
    "account.number": "GitHub numeric ID",
    "account.cancel": "Cancel invitation",
    "account.remove": "Remove",
    "account.confirm": "Remove access or cancel the invitation for @{name}?",
    "account.duplicate": "Account missing, already invited or already a member.",
    "account.error": "Request failed. Refresh and try again.",
    "account.saved": "Team updated.",
    "capture.button": "Capture a fragment",
    "capture.kicker": "Idea workspace",
    "capture.title": "A half-thought is enough.",
    "capture.formTitle": "What do you want to test?",
    "capture.new": "New idea",
    "idea.pauseWhy": "Why are you pausing this idea?",
    "idea.stopWhy": "Stopping is permanent. Why are you ending this idea?",
    "idea.saving": "Updating status…",
    "idea.park": "Pause",
    "idea.stop": "Stop",
    "idea.resume": "Resume",
    "example.research": "Could bilingual search prompts help readers find more articles in less common languages?",
    "example.startup": "Could schools run a low-cost air quality network to help teachers plan outdoor activities?",
    "example.grant": "Can an open archive of negative results help research teams avoid repeating unsuccessful work?",
    "example.igem": "Could a sensor help community gardeners spot heavy metals in urban soil?",
    "capture.placeholder": "For example, could quieter study spaces help students focus?",
    "capture.scenario": "Project type",
    "capture.privacy": "Visibility",
    "capture.bsl": "team BSL",
    "capture.unspecified": "unspecified",
    "capture.develop": "Explore directions",
    "capture.developing": "Exploring…",
    "capture.reading": "Reading the fragment and writing the assumptions…",
    "capture.developed": "Developed {title}.",
    "capture.biosafety":
      "Refused by the biosafety gate: {category} at BSL {bsl}. The fragment is kept; nothing was developed.",
    "capture.biosafetyUnknown": "unspecified",
    "capture.empty": "Write a sentence or choose an example below.",
    "capture.developEmpty": "A fragment can be short, but it cannot be empty.",

    "privacy.private": "private",
    "privacy.team": "team",
    "privacy.public": "public",

    "pack.loadError": "The scenario list could not be read; iGEM stays the default.",
    "pack.questions.one": "question",
    "pack.questions.other": "questions",
    "pack.gates.one": "gate",
    "pack.gates.other": "gates",

    "sheet.label": "Workspace",
    "sheet.emptyLead":
      "No frames yet. A fragment is the first exposure; select one and press Develop.",
    "sheet.emptyTry": "Try",
    "sheet.exampleBiosensor": "Garden sensor",
    "sheet.exampleResearch": "Bilingual search",
    "sheet.exampleStartup": "School air quality",
    "sheet.exampleGrant": "Open research",

    "action.close": "Close",
    "context.workspace": "Workspace",
    "sidebar.frames": "My ideas",
    "sidebar.search": "Search ideas and drafts",
    "sidebar.empty": "Saved ideas will appear here.",
    "sidebar.local": "Workspace history",
    "sidebar.open": "Open my ideas",
    "sidebar.frame.one": "item",
    "sidebar.frame.other": "items",
    "sidebar.matched": "{shown} of {total}",
    "sidebar.noMatch": "No results for “{query}”.",

    "start.kicker": "The darkroom",
    "start.title": "A half-thought is enough.",
    "start.body": "Describe who has the problem and what you might try. One sentence is enough.",
    "start.step1": "Compare directions",
    "start.step1Body": "See different approaches and the assumptions each one makes.",
    "start.step2": "Check assumptions",
    "start.step2Body": "Answer a question, then add sources for your claims.",
    "start.step3": "Create a brief",
    "start.step3Body": "Review the required checks before compiling your brief.",
    "start.examples": "Try an example",

    "next.kicker": "Next step",
    "inspector.overview": "At a glance",
    "inspector.readiness": "Readiness",
    "inspector.assumptions": "Assumptions",
    "inspector.fragment": "Source fragment",
    "inspector.openAssumptions": "{open} of {total} open",
    "inspector.ready": "ready",

    "stage.kicker": "The darkroom",
    "stage.title": "Select a frame to develop it.",
    "stage.body":
      "A frame is a fragment or an idea. The stage shows one at a time; the margin keeps the guesses visible instead of hiding them in a prompt.",
    "stage.reading": "Reading the frame…",
    "stage.recording": "Recording {variable}…",
    "stage.recorded": "Recorded {variable}.",
    "stage.recordingStatus": "Recording {status}…",
    "stage.assumptionDone": "Assumption {status}.",
    "stage.recordingGate": "Recording gate {status}…",
    "stage.gateDone": "Gate {status}.",
    "stage.gateWaived": "Gate waived.",

    "fragment.title": "Fragment",
    "fragment.develop": "Develop this fragment",
    "fragment.captured": "captured",
    "fragment.kind": "kind",
    "fragment.privacy": "privacy",
    "fragment.source": "source",
    "fragment.language": "language",
    "fragment.media": "media",

    "tab.interview": "Questions",
    "tab.plan": "Plan",
    "tab.ledger": "Ledger",
    "tab.gates": "Checks",
    "tab.brief": "Brief",
    "tab.audit": "Audit",

    "idea.exposures": "Alternatives",
    "idea.exposuresTitle": "Directions to compare",
    "idea.exposuresHint": "Compare the assumptions before deciding which direction to pursue.",
    "idea.margin": "Margin",
    "idea.marginHint":
      "Guesses are written here until a person confirms or refutes them.",
    "idea.noHypotheses":
      "No reconstruction was produced. This is an empty result, not a hidden one.",
    "idea.confidence": "confidence",
    "idea.untitled": "Untitled idea",
    "idea.fragment": "fragment",
    "kind.idea": "idea",
    "kind.fragment": "fragment",
    "variant.conservative": "conservative",
    "variant.ambitious": "ambitious",
    "variant.cross_domain": "cross domain",
    "risk.low": "low",
    "risk.medium": "medium",
    "risk.high": "high",

    "pipeline.capture": "Idea",
    "pipeline.reconstruct": "Directions",
    "pipeline.interrogate": "Question",
    "pipeline.verify": "Verify",
    "pipeline.compile": "Brief",
    "pipeline.done": "done",
    "pipeline.active": "now",
    "pipeline.todo": "next",

    "readiness.ready":
      "No blocker recorded. Compile re-checks the evidence before it writes a brief.",
    "readiness.gateUnknown": "{name} is unknown",
    "readiness.blockers.one": "blocker",
    "readiness.blockers.other": "blockers",
    "readiness.before": " before a brief can compile.",
    "readiness.review": "Review",
    "blocker.BLOCKING_CONSTRAINT": "blocking constraint",
    "blocker.BLOCKING_ASSUMPTION": "blocking assumption",
    "blocker.BLOCKING_GATE": "blocking gate",
    "target.margin": "margin",
    "target.gates": "gates",
    "target.ledger": "ledger",
    "target.brief": "brief",
    "target.audit": "audit",
    "target.exposures": "exposures",

    "meta.vertical": "vertical",
    "meta.hypotheses": "hypotheses",
    "meta.assumptions": "assumptions",
    "meta.open": "{n} open",
    "meta.updated": "updated",

    "assumption.assumed": "assumed",
    "assumption.confirmed": "confirmed",
    "assumption.refuted": "refuted",
    "assumption.confirm": "confirm",
    "assumption.refute": "refute",
    "assumption.risk": "{risk} risk",
    "assumption.by": "by {name}",
    "assumption.none": "No assumptions recorded.",
    "assumption.constraints": "recorded constraints",

    "question.next": "next question",
    "question.blocking": "{list}",
    "question.blockingCount.one": "blocking question",
    "question.blockingCount.other": "blocking questions",
    "question.done":
      "No question is blocking. Decide the gates, then compile the brief.",
    "question.yes": "Yes",
    "question.no": "No",
    "question.record": "Record",
    "question.recordAnswer": "Record answer",
    "question.yourAnswer": "your answer",
    "question.aNumber": "a number",
    "question.other": "other",
    "question.otherAnswer": "Other answer",
    "question.otherAnswerFor": "Other answer for {variable}",
    "question.chooseOne": "Choose at least one option.",
    "question.numberOnly": "Answer must be a number.",
    "question.atLeast": "Answer must be at least {min}.",
    "question.atMost": "Answer must be at most {max}.",

    "status.fragment": "fragment",
    "status.developed": "developed",
    "status.incubating": "incubating",
    "status.verifying": "verifying",
    "status.viable": "viable",
    "status.parked": "parked",
    "status.killed": "killed",
    "status.briefed": "briefed",
    "status.learned": "learned",
    "status.blocking": "blocking",
    "status.open": "open",
    "status.answered": "answered",
    "status.verified": "verified",
    "status.inferred": "inferred",
    "status.unsupported": "unsupported",
    "status.unknown": "unknown",
    "status.contradicted": "contradicted",
    "status.pass": "pass",
    "status.fail": "fail",
    "status.waived": "waived",
    "status.waive": "waive",
    "status.private": "private",
    "status.team": "team",
    "status.public": "public",

    "interview.unreadable": "The interview for this pack could not be read.",
    "interview.kicker": "the margin, in full",
    "interview.progress": "{answered} of {total} answered",
    "interview.blockingHint.one":
      "{n} blocking question still open. A brief cannot compile until it is answered.",
    "interview.blockingHint.other":
      "{n} blocking questions still open. A brief cannot compile until they are answered.",
    "interview.openHint":
      "No blocking question is open. The compiler still re-checks the evidence.",
    "interview.recorded": "Recorded answers ({n})",

    "plan.unreadable": "The plan for this idea could not be read.",
    "plan.kicker": "scenario plan",
    "plan.answers": "answers",
    "plan.open": "open",
    "plan.blocking": "blocking",
    "plan.rules": "rules",
    "plan.timelineKicker": "season timeline · template",
    "plan.p50": "p50",
    "plan.p90": "p90",
    "plan.withinCalendar": "within the calendar",
    "plan.within8": "within 8 weeks",
    "plan.timelineHint":
      "Build → characterise → real sample, simulated from the team's calendar answer. It is a planning baseline, not a forecast for a named project.",
    "plan.bottleneck": "Bottleneck: {list}",
    "plan.evidenceScale": "evidence scale",
    "plan.recorded": "recorded answers",
    "plan.nothingAnswered":
      "Nothing answered yet. The interview is where the plan gets its inputs.",
    "plan.openTitle": "what still has to be decided",
    "plan.noOpen": "No question in this pack is open.",
    "task.sample": "sample",
    "task.characterise": "characterise",
    "task.build": "build",

    "planner.kicker": "component planner · iGEM",
    "planner.hint":
      "Grade the evidence, not your hope. A: peer-reviewed characterisation. B: Registry/wiki only. C: sequence only. The planner is the same rule the CLI uses; the table stays in this browser.",
    "planner.name": "name",
    "planner.sourcePlaceholder": "paper / Registry / sequence",
    "planner.bpPlaceholder": "bp (C only)",
    "planner.remove": "remove",
    "planner.add": "add component",
    "planner.assess": "Assess table",
    "planner.needNameSource": "A component needs a name and a source.",
    "planner.assessing": "Assessing the component table…",
    "planner.assessed": "Component table assessed.",
    "planner.component": "component",
    "planner.source": "source",
    "planner.grade": "grade",
    "planner.decision": "decision",
    "planner.weeks": "weeks",
    "planner.cost": "cost (USD)",
    "planner.summary":
      "Reuse {reuse} · re-characterise {recharacterise} · build {build} · total {total} weeks · critical path {max} weeks · {cost} USD",
    "planner.componentName": "Component {n} name",
    "planner.componentSource": "Component {n} source",
    "planner.componentGrade": "Component {n} evidence grade",
    "planner.componentLength": "Component {n} length in base pairs",

    "gates.none": "No gate recorded for this idea.",
    "gates.falsifier": "Falsifier: {text}",
    "gates.fallback": "fallback {fallback}",
    "gates.hard": "hard gate",
    "gates.decidedBy": "decided by {name}",
    "gates.waiveReason": "Reason for waiving {name}",
    "gates.waivePlaceholder": "waive reason",

    "brief.refuses": "The compiler refuses while any of these remain:",
    "brief.recheck":
      "Compile re-checks the evidence, so this list is a reading of the record, not a verdict.",
    "brief.intro":
      "The brief is compiled from the ledger and the gates. It is not written until you ask for it.",
    "brief.compile": "Compile brief",
    "brief.staleTitle": "This brief is older than the record.",
    "brief.staleBody": "{detail} Compile again before sharing it.",
    "brief.compiling": "Compiling the brief…",
    "brief.compiled": "Brief compiled.",
    "brief.blocking": "Answer the blocking constraints first: {list}",
    "brief.problem": "Problem",
    "brief.approach": "Approach",
    "brief.evidence": "Evidence",
    "brief.risks": "Risks",
    "brief.unknowns": "Unknowns",
    "brief.novelty": "Novelty and collisions",
    "brief.nextSteps": "Next steps",
    "brief.validators": "Validators",
    "brief.risk": "risk",
    "brief.trigger": "trigger",
    "brief.fallback": "fallback",
    "brief.markdown": "Markdown",
    "brief.json": "JSON",
    "brief.print": "Print",
    "brief.recompile": "Recompile",

    "ledger.claim.one": "claim",
    "ledger.claim.other": "claims",
    "ledger.unknown.one": "unknown",
    "ledger.unknown.other": "unknowns",
    "ledger.empty":
      "No claim recorded. A claim without a source would be a guess; it is shown in the margin instead.",
    "ledger.noSource": "no source",
    "ledger.evidence": "Evidence",
    "ledger.verifiedAt": "verified at",
    "ledger.verifier": "verifier",
    "ledger.title": "title",
    "ledger.span": "span",
    "ledger.snapshot": "snapshot",
    "ledger.kind": "kind",
    "ledger.accessed": "accessed",
    "ledger.linkBlocked": "link blocked · {url}",
    "ledger.noSourceRecorded": "No source recorded for this claim.",
    "ledger.contradictions.one": "{n} contradiction",
    "ledger.contradictions.other": "{n} contradictions",
    "ledger.unknownsTitle": "Unknowns",
    "ledger.briefMissing":
      "The brief is not compiled yet, so its unknowns are not computed.",
    "ledger.noUnknown": "The compiled brief records no unknown.",

    "engine.live": "Model · {model} · You will be asked before sending your idea.",
    "engine.consent": "Send this idea to {model} to explore directions? The provider may charge for this request.",
    "engine.template": "Template mode · Directions follow fixed templates. Confidence scores are placeholders.",
    "engine.replay":
      "Replay engine: these readings are recorded model responses from a replay file, not a live model call, and their confidence values are placeholders, not measured evidence.",
    "engine.badge.template": "Template mode",
    "engine.badge.replay": "model replay",
    "engine.badge.model": "model",
    "engine.badge.custom": "custom engine",
    "idea.scaffoldConfidence": "placeholder",

    "source.add": "Add a source",
    "source.hint":
      "Paste a source you actually read. The span is the exact sentence that supports or contradicts the claim; without it the claim stays unsupported.",
    "source.kind": "kind",
    "source.url": "url",
    "source.title": "title",
    "source.span": "span",
    "source.spanPlaceholder": "the exact sentence from the source",
    "source.submit": "Attach and re-judge",
    "source.urlRequired": "A source needs a URL.",
    "source.saving": "Attaching and re-judging…",
    "source.failed": "The source was not attached.",
    "source.recheck": "Re-check sources",
    "source.checking": "Re-checking…",
    "source.kind.paper": "paper",
    "source.kind.registry": "registry",
    "source.kind.wiki": "wiki",
    "source.kind.dataset": "dataset",
    "source.kind.web": "web",
    "source.kind.expert": "expert",
    "source.kind.experiment": "experiment",
    "promotion.verified": "verified",
    "promotion.contradicted": "contradicted",
    "promotion.unsupported": "unsupported",
    "promotion.unchanged": "unchanged",

    "audit.reading": "Reading the audit trail…",
    "audit.kicker": "audit · {transitions} · {claims}",
    "audit.transition.one": "transition",
    "audit.transition.other": "transitions",
    "audit.transitions": "Transitions",
    "audit.claims": "Claims",
    "audit.none": "No transition recorded.",
    "audit.noClaims": "No claim recorded.",
    "audit.type": "type",
    "audit.at": "at",
    "audit.claim": "claim",
    "audit.status": "status",
    "audit.verifier": "verifier",
    "audit.verifiedAt": "verified at",
    "audit.spanSha": "span sha256",

    "stale.version":
      "The idea is now version {version}; the brief was compiled from version {compiled}.",
    "stale.gate": "A gate was decided after this brief was compiled.",
    "stale.claim": "A claim was re-verified after this brief was compiled.",

    "md.problem": "Problem",
    "md.approach": "Approach",
    "md.evidence": "Evidence",
    "md.risks": "Risks",
    "md.novelty": "Novelty and collisions",
    "md.unknowns": "Unknowns",
    "md.nextSteps": "Next steps",
    "md.validators": "Validators",
    "md.status": "Status",
    "md.trigger": "trigger",
    "md.fallback": "fallback",
    "md.kind": "Kind",
    "md.prior": "Prior",
    "md.severity": "Severity",
    "md.note": "Note",

    "footer":
      "Latent reconstructs, shows what it guessed, and compiles a brief. It does not invent a fact to fill a gap.",

    "error.crossOrigin": "Refusing a cross-origin request.",
    "error.requestFailed": "Request failed ({status}).",
  },

  zh: {
    "app.title": "Latent — 想法工作台",

    "a11y.skip": "跳到工作台",
    "controls.language": "语言",
    "controls.theme": "主题",
    "theme.system": "跟随系统",
    "theme.light": "浅色",
    "theme.dark": "深色",
    "theme.systemShort": "自动",
    "theme.lightShort": "浅",
    "theme.darkShort": "深",

    "tagline": "不要生成，要显影。",

    "account.title": "从一个想法，到一份简报",
    "account.subtitle": "比较不同方向，逐项核实假设。可以自己探索，也可以邀请团队一起完善简报。",
    "account.github": "使用 GitHub 登录",
    "account.setup": "当前服务尚未配置 GitHub 登录。请联系管理员配置 GitHub OAuth 应用。",
    "account.titleDialog": "管理工作区",
    "account.personal": "个人工作区",
    "account.owner": "所有者 ID",
    "account.logout": "退出登录",
    "account.accept": "接受邀请",
    "account.active": "使用中",
    "account.switch": "切换",
    "account.team": "创建团队",
    "account.name": "团队名称",
    "account.members": "团队成员",
    "account.hint": "对方需先登录本站，再提供此菜单里的 GitHub 数字 ID。接受邀请后，成员可以查看和编辑全部团队想法。",
    "account.invite": "邀请",
    "account.number": "GitHub 数字 ID",
    "account.cancel": "撤销邀请",
    "account.remove": "移除",
    "account.confirm": "确定移除 @{name} 的访问权限或撤销邀请吗？",
    "account.duplicate": "该账号尚未登录本站、已收到邀请或已加入团队。",
    "account.error": "操作失败，请刷新页面后重试。",
    "account.saved": "团队已更新。",
    "capture.button": "捕捉一个片段",
    "capture.kicker": "想法工作台",
    "capture.title": "半个念头就够了。",
    "capture.formTitle": "你想验证什么想法？",
    "capture.new": "新建想法",
    "idea.pauseWhy": "为什么暂停这个想法？",
    "idea.stopWhy": "终止后无法恢复。请填写终止原因。",
    "idea.saving": "正在更新状态…",
    "idea.park": "暂停",
    "idea.stop": "终止",
    "idea.resume": "恢复",
    "example.research": "使用双语检索词，能否让读者找到更多小语种文章？",
    "example.startup": "学校能否用低成本空气质量监测网络，帮助老师安排户外活动？",
    "example.grant": "建立一个开放的研究阴性结果库，能否帮助团队避免重复无效的工作？",
    "example.igem": "社区花园能否用传感器发现城市土壤中的重金属？",
    "capture.placeholder": "例如，学校能不能把空教室开放成安静的自习室，让学生更专注？",
    "capture.scenario": "项目类型",
    "capture.privacy": "可见范围",
    "capture.bsl": "团队 BSL",
    "capture.unspecified": "未指定",
    "capture.develop": "查看可行方向",
    "capture.developing": "正在梳理…",
    "capture.reading": "正在读取片段并写下假设…",
    "capture.developed": "已梳理《{title}》。",
    "capture.biosafety":
      "被生物安全审核条件拒绝：{category}，BSL {bsl}。片段已保留，未生成方向。",
    "capture.biosafetyUnknown": "未指定",
    "capture.empty": "写下一句话，或选择下方的示例。",
    "capture.developEmpty": "片段可以很短，但不能为空。",

    "privacy.private": "私密",
    "privacy.team": "团队",
    "privacy.public": "公开",

    "pack.loadError": "无法读取场景列表，仍以 iGEM 为默认。",
    "pack.questions.one": "个问题",
    "pack.questions.other": "个问题",
    "pack.gates.one": "项审核条件",
    "pack.gates.other": "项审核条件",

    "sheet.label": "工作区",
    "sheet.emptyLead": "还没有画幅。片段是第一张底片；选中它，然后按“显影”。",
    "sheet.emptyTry": "试试",
    "sheet.exampleBiosensor": "花园传感器",
    "sheet.exampleResearch": "双语检索",
    "sheet.exampleStartup": "校园空气质量",
    "sheet.exampleGrant": "开放研究",

    "action.close": "关闭",
    "context.workspace": "工作台",
    "sidebar.frames": "我的想法",
    "sidebar.search": "搜索想法和草稿",
    "sidebar.empty": "保存的想法会出现在这里。",
    "sidebar.local": "工作区历史",
    "sidebar.open": "打开我的想法",
    "sidebar.frame.one": "条记录",
    "sidebar.frame.other": "条记录",
    "sidebar.matched": "显示 {shown} / {total}",
    "sidebar.noMatch": "没有找到与“{query}”相关的记录。",

    "start.kicker": "暗房",
    "start.title": "半个念头就够了。",
    "start.body": "谁遇到了什么问题？你想试试什么办法？用一句话写下来就好。",
    "start.step1": "比较方向",
    "start.step1Body": "看看有哪些做法，以及每种做法依赖的假设。",
    "start.step2": "核实假设",
    "start.step2Body": "从一个关键问题开始回答，为判断补充来源。",
    "start.step3": "生成简报",
    "start.step3Body": "确认必要条件，证据充分后再生成简报。",
    "start.examples": "填入示例",

    "next.kicker": "下一步",
    "inspector.overview": "概览",
    "inspector.readiness": "就绪度",
    "inspector.assumptions": "前提",
    "inspector.fragment": "源片段",
    "inspector.openAssumptions": "{open} / {total} 待定",
    "inspector.ready": "就绪",

    "stage.kicker": "暗房",
    "stage.title": "选择一个画幅，开始显影。",
    "stage.body":
      "画幅是一个片段或一个想法。工作台一次只呈现一个；边栏把猜测留在明面上，而不是藏进提示词里。",
    "stage.reading": "正在加载想法…",
    "stage.recording": "正在记录 {variable}…",
    "stage.recorded": "已记录 {variable}。",
    "stage.recordingStatus": "正在记录{status}…",
    "stage.assumptionDone": "假设已标记为{status}。",
    "stage.recordingGate": "正在记录审核条件 {status}…",
    "stage.gateDone": "审核条件已标记为 {status}。",
    "stage.gateWaived": "审核条件已豁免。",

    "fragment.title": "片段",
    "fragment.develop": "从草稿整理方向",
    "fragment.captured": "捕捉于",
    "fragment.kind": "类型",
    "fragment.privacy": "隐私",
    "fragment.source": "来源",
    "fragment.language": "语言",
    "fragment.media": "媒体",

    "tab.interview": "问题",
    "tab.plan": "计划",
    "tab.ledger": "账本",
    "tab.gates": "审核条件",
    "tab.brief": "简报",
    "tab.audit": "审计",

    "idea.exposures": "备选方案",
    "idea.exposuresTitle": "对比不同方向",
    "idea.exposuresHint": "对比各个方向的假设，再决定先验证哪一个。",
    "idea.margin": "边栏",
    "idea.marginHint": "在有人确认或反驳之前，猜测都写在这里。",
    "idea.noHypotheses": "没有产生重构。这是一个空结果，而不是被藏起来的结果。",
    "idea.confidence": "置信度",
    "idea.untitled": "未命名想法",
    "idea.fragment": "片段",
    "kind.idea": "想法",
    "kind.fragment": "片段",
    "variant.conservative": "保守",
    "variant.ambitious": "激进",
    "variant.cross_domain": "跨域",
    "risk.low": "低",
    "risk.medium": "中",
    "risk.high": "高",

    "pipeline.capture": "想法",
    "pipeline.reconstruct": "方向",
    "pipeline.interrogate": "追问",
    "pipeline.verify": "验证",
    "pipeline.compile": "简报",
    "pipeline.done": "已完成",
    "pipeline.active": "当前",
    "pipeline.todo": "下一步",

    "readiness.ready": "没有记录到阻塞项。编译前仍会重新核查证据。",
    "readiness.gateUnknown": "{name} 尚未决定",
    "readiness.blockers.one": "个阻塞项",
    "readiness.blockers.other": "个阻塞项",
    "readiness.before": "，在简报生成之前需要处理。",
    "readiness.review": "查看",
    "blocker.BLOCKING_CONSTRAINT": "阻塞约束",
    "blocker.BLOCKING_ASSUMPTION": "阻塞前提",
    "blocker.BLOCKING_GATE": "阻塞审核条件",
    "target.margin": "边栏",
    "target.gates": "审核条件",
    "target.ledger": "账本",
    "target.brief": "简报",
    "target.audit": "审计",
    "target.exposures": "曝光",

    "meta.vertical": "场景",
    "meta.hypotheses": "方向",
    "meta.assumptions": "前提",
    "meta.open": "{n} 条待定",
    "meta.updated": "更新于",

    "assumption.assumed": "假定",
    "assumption.confirmed": "已确认",
    "assumption.refuted": "已反驳",
    "assumption.confirm": "确认",
    "assumption.refute": "反驳",
    "assumption.risk": "{risk}风险",
    "assumption.by": "由 {name}",
    "assumption.none": "没有记录前提。",
    "assumption.constraints": "已记录的约束",

    "question.next": "下一个问题",
    "question.blocking": "{list}",
    "question.blockingCount.one": "个阻塞问题",
    "question.blockingCount.other": "个阻塞问题",
    "question.done": "没有阻塞性问题。先决定审核条件，再生成简报。",
    "question.yes": "是",
    "question.no": "否",
    "question.record": "记录",
    "question.recordAnswer": "记录答案",
    "question.yourAnswer": "你的答案",
    "question.aNumber": "一个数字",
    "question.other": "其他",
    "question.otherAnswer": "其他答案",
    "question.otherAnswerFor": "{variable} 的其他答案",
    "question.chooseOne": "至少选择一个选项。",
    "question.numberOnly": "答案必须是数字。",
    "question.atLeast": "答案不能小于 {min}。",
    "question.atMost": "答案不能大于 {max}。",

    "status.fragment": "片段",
    "status.developed": "已梳理",
    "status.incubating": "孵化中",
    "status.verifying": "验证中",
    "status.viable": "可行",
    "status.parked": "搁置",
    "status.killed": "已终止",
    "status.briefed": "已出简报",
    "status.learned": "已复盘",
    "status.blocking": "阻塞",
    "status.open": "待答",
    "status.answered": "已答",
    "status.verified": "已验证",
    "status.inferred": "推断",
    "status.unsupported": "无依据",
    "status.unknown": "未知",
    "status.contradicted": "被反驳",
    "status.pass": "通过",
    "status.fail": "不通过",
    "status.waived": "已豁免",
    "status.waive": "豁免",
    "status.private": "私密",
    "status.team": "团队",
    "status.public": "公开",

    "interview.unreadable": "无法读取这个场景的访谈。",
    "interview.kicker": "完整边栏",
    "interview.progress": "已答 {answered} / {total}",
    "interview.blockingHint.one": "还有 {n} 个阻塞性问题。在回答之前，简报无法编译。",
    "interview.blockingHint.other": "还有 {n} 个阻塞性问题。在回答之前，简报无法编译。",
    "interview.openHint": "没有开放的阻塞性问题。编译器仍会重新核查证据。",
    "interview.recorded": "已记录的答案（{n}）",

    "plan.unreadable": "无法读取这个想法的计划。",
    "plan.kicker": "场景计划",
    "plan.answers": "已答",
    "plan.open": "待答",
    "plan.blocking": "阻塞",
    "plan.rules": "规则",
    "plan.timelineKicker": "赛季时间线 · 模板",
    "plan.p50": "p50",
    "plan.p90": "p90",
    "plan.withinCalendar": "在日历内完成",
    "plan.within8": "8 周内完成",
    "plan.timelineHint":
      "构建 → 表征 → 真实样本，依据团队填写的日历进行模拟。这是规划基线，不是针对某个具体项目的预测。",
    "plan.bottleneck": "瓶颈：{list}",
    "plan.evidenceScale": "证据等级",
    "plan.recorded": "已记录的答案",
    "plan.nothingAnswered": "还没有回答。计划的输入来自访谈。",
    "plan.openTitle": "仍需决定的事",
    "plan.noOpen": "这个场景没有开放的问题。",
    "task.sample": "取样",
    "task.characterise": "表征",
    "task.build": "构建",

    "planner.kicker": "元件规划器 · iGEM",
    "planner.hint":
      "按证据评级，而不是按希望。A：同行评议的表征。B：仅有登记处/wiki。C：仅有序列。规划器与 CLI 使用同一套规则；表格只留在当前浏览器。",
    "planner.name": "名称",
    "planner.sourcePlaceholder": "论文 / 登记处 / 序列",
    "planner.bpPlaceholder": "bp（仅 C）",
    "planner.remove": "移除",
    "planner.add": "添加元件",
    "planner.assess": "评估表格",
    "planner.needNameSource": "元件需要名称和来源。",
    "planner.assessing": "正在评估元件表…",
    "planner.assessed": "元件表已评估。",
    "planner.component": "元件",
    "planner.source": "来源",
    "planner.grade": "等级",
    "planner.decision": "决策",
    "planner.weeks": "周",
    "planner.cost": "成本（美元）",
    "planner.summary":
      "复用 {reuse} · 重新表征 {recharacterise} · 构建 {build} · 共 {total} 周 · 关键路径 {max} 周 · {cost} 美元",
    "planner.componentName": "元件 {n} 名称",
    "planner.componentSource": "元件 {n} 来源",
    "planner.componentGrade": "元件 {n} 证据等级",
    "planner.componentLength": "元件 {n} 长度（碱基对）",

    "gates.none": "这个想法没有记录审核条件。",
    "gates.falsifier": "证伪条件：{text}",
    "gates.fallback": "后备方案 {fallback}",
    "gates.hard": "硬审核条件",
    "gates.decidedBy": "由 {name} 决定",
    "gates.waiveReason": "豁免 {name} 的理由",
    "gates.waivePlaceholder": "豁免理由",

    "brief.refuses": "只要下列事项还存在，编译器就会拒绝：",
    "brief.recheck": "编译会重新核查证据，所以这份清单是对记录的解读，不是判决。",
    "brief.intro": "简报由账本和审核条件编译而成。你不主动要求，它就不会被写出。",
    "brief.compile": "生成简报",
    "brief.staleTitle": "这份简报比记录旧。",
    "brief.staleBody": "{detail} 分享前请重新编译。",
    "brief.compiling": "正在生成简报…",
    "brief.compiled": "简报已编译。",
    "brief.blocking": "请先回答阻塞性约束：{list}",
    "brief.problem": "问题",
    "brief.approach": "方法",
    "brief.evidence": "证据",
    "brief.risks": "风险",
    "brief.unknowns": "未知",
    "brief.novelty": "新颖性与碰撞",
    "brief.nextSteps": "下一步",
    "brief.validators": "校验器",
    "brief.risk": "风险",
    "brief.trigger": "触发条件",
    "brief.fallback": "后备方案",
    "brief.markdown": "Markdown",
    "brief.json": "JSON",
    "brief.print": "打印",
    "brief.recompile": "重新编译",

    "ledger.claim.one": "条主张",
    "ledger.claim.other": "条主张",
    "ledger.unknown.one": "个未知",
    "ledger.unknown.other": "个未知",
    "ledger.empty": "没有记录主张。没有来源的主张只是猜测，会放在边栏里。",
    "ledger.noSource": "无来源",
    "ledger.evidence": "证据",
    "ledger.verifiedAt": "验证于",
    "ledger.verifier": "校验器",
    "ledger.title": "标题",
    "ledger.span": "引文",
    "ledger.snapshot": "快照",
    "ledger.kind": "类型",
    "ledger.accessed": "访问于",
    "ledger.linkBlocked": "链接被阻止 · {url}",
    "ledger.noSourceRecorded": "这条主张没有记录来源。",
    "ledger.contradictions.one": "{n} 条反证",
    "ledger.contradictions.other": "{n} 条反证",
    "ledger.unknownsTitle": "未知",
    "ledger.briefMissing": "简报尚未编译，所以还没有计算它的未知项。",
    "ledger.noUnknown": "已编译的简报没有记录未知项。",

    "engine.live": "模型 · {model} · 发送想法前会请你确认。",
    "engine.consent": "将这个想法发送给 {model} 以整理方向？本次调用可能产生费用。",
    "engine.template": "模板模式 · 方向来自固定模板，置信度仅为占位值。",
    "engine.replay":
      "回放引擎：下面的解读来自回放文件中的模型响应，不是实时模型调用；其中的置信度只是占位值，不是测量结果。",
    "engine.badge.template": "模板模式",
    "engine.badge.replay": "模型回放",
    "engine.badge.model": "模型",
    "engine.badge.custom": "自定义引擎",
    "idea.scaffoldConfidence": "占位",

    "source.add": "添加来源",
    "source.hint":
      "粘贴你真正读过的来源。引文必须是支持或反驳这条主张的原句；没有引文，主张仍然是未支持的。",
    "source.kind": "类型",
    "source.url": "链接",
    "source.title": "标题",
    "source.span": "引文",
    "source.spanPlaceholder": "来源中的原句",
    "source.submit": "附加并重新判定",
    "source.urlRequired": "来源必须有一个链接。",
    "source.saving": "正在附加并重新判定…",
    "source.failed": "来源没有附加成功。",
    "source.recheck": "重新检查来源",
    "source.checking": "正在重新检查…",
    "source.kind.paper": "论文",
    "source.kind.registry": "登记库",
    "source.kind.wiki": "维基",
    "source.kind.dataset": "数据集",
    "source.kind.web": "网页",
    "source.kind.expert": "专家",
    "source.kind.experiment": "实验",
    "promotion.verified": "已验证",
    "promotion.contradicted": "已被反驳",
    "promotion.unsupported": "未支持",
    "promotion.unchanged": "未改变",

    "audit.reading": "正在读取审计轨迹…",
    "audit.kicker": "审计 · {transitions} · {claims}",
    "audit.transition.one": "次迁移",
    "audit.transition.other": "次迁移",
    "audit.transitions": "状态迁移",
    "audit.claims": "主张",
    "audit.none": "没有记录状态迁移。",
    "audit.noClaims": "没有记录主张。",
    "audit.type": "类型",
    "audit.at": "时间",
    "audit.claim": "主张",
    "audit.status": "状态",
    "audit.verifier": "校验器",
    "audit.verifiedAt": "验证于",
    "audit.spanSha": "引文 sha256",

    "stale.version": "想法现在是版本 {version}；简报生成自版本 {compiled}。",
    "stale.gate": "在这份简报生成之后，有审核条件被决定。",
    "stale.claim": "在这份简报生成之后，有主张被重新验证。",

    "md.problem": "问题",
    "md.approach": "方法",
    "md.evidence": "证据",
    "md.risks": "风险",
    "md.novelty": "新颖性与碰撞",
    "md.unknowns": "未知",
    "md.nextSteps": "下一步",
    "md.validators": "校验器",
    "md.status": "状态",
    "md.trigger": "触发条件",
    "md.fallback": "后备方案",
    "md.kind": "类型",
    "md.prior": "先前工作",
    "md.severity": "严重度",
    "md.note": "说明",

    "footer": "Latent 重构想法，展示它猜了什么，并编译一份简报。它不会为了填补空白而编造事实。",

    "error.crossOrigin": "拒绝跨源请求。",
    "error.requestFailed": "请求失败（{status}）。",
  },
};

export const PACK_ZH = {
  igem: {
    name: "iGEM 选题",
    description:
      "把一个选题片段变成团队、实验室和奖牌标准真正能承载的赛季计划。",
    evidenceScale: [
      "A：同行评议的表征，或经过独立复现的元件",
      "B：登记处或团队 wiki 中带有方法的记录",
      "C：只有序列，没有功能数据",
    ],
    questions: {
      "lab.bsl": {
        prompt: "团队能在哪个生物安全等级下工作？",
        options: {
          "1": "仅 BSL-1",
          "2": "已获 BSL-2 许可",
          "3": "BSL-3",
          unknown: "还不确定",
        },
      },
      "lab.readers": {
        prompt: "团队可以使用哪种定量读数仪器？",
        options: {
          plate_reader: "酶标仪 / 荧光",
          hplc: "HPLC",
          flow: "流式细胞术",
          none: "都没有",
        },
      },
      "lab.equipment": {
        prompt: "团队本赛季可以预约哪些设备？",
        options: {
          plate_reader: "酶标仪",
          hplc: "HPLC",
          flow: "流式细胞仪",
          incubator: "震荡培养箱",
          centrifuge: "离心机",
        },
      },
      "lab.flow_model": {
        prompt: "团队可以使用哪种流式细胞模型？",
        options: {
          attractant: "趋化 / 趋避实验",
          reporter: "报告基因荧光",
          both: "两者都有",
        },
      },
      "time.summer_weeks": {
        prompt: "暑假期间团队能在实验室全职工作多少周？",
        options: {
          "2": "少于 4 周",
          "4": "4–6 周",
          "6": "6–8 周",
          "10": "超过 8 周",
        },
      },
      "success.metric": {
        prompt: "应该用哪一个数字来决定项目是否成功？",
        options: {
          detection_limit: "检测限",
          cost: "每个样本成本",
          time: "出结果时间",
          field: "现场可部署性",
        },
      },
      "team.wet": {
        prompt: "有多少人可以从事湿实验？",
        options: { "1": "1–2 人", "3": "3–5 人", "6": "6 人或更多" },
      },
      "budget.total": {
        prompt: "项目大致预算（美元）？",
        options: {
          "3000": "低于 5 千",
          "10000": "5 千–2 万",
          "30000": "2 万–5 万",
          "80000": "超过 5 万",
        },
      },
      "problem.who": {
        prompt: "今天谁面临这个问题？",
        options: {
          patients: "患者 / 临床医生",
          industry: "产业界",
          researchers: "研究人员",
          agency: "机构 / 政府",
          other: "其他人",
        },
      },
      "skill.want": {
        prompt: "团队最想学习哪项技术？",
        options: {
          protein: "蛋白质工程",
          pathway: "代谢通路",
          cell_free: "无细胞体系",
          rna: "RNA",
          microbiome: "微生物组",
          software: "软件 / 建模",
        },
      },
      "nogo.pathogen": {
        prompt: "使用病原体是硬性禁区吗？",
        options: { true: "是，不碰病原体", false: "否，可以使用" },
      },
      "asset.school": {
        prompt: "学校或导师是否已有相关的菌株、酶或样本渠道？",
        options: { true: "有", false: "没有 / 不确定" },
      },
      "candidate.a": { prompt: "用一两句话描述候选项目。" },
    },
    gates: {
      "measurable readout": {
        name: "可测量的读数",
        criteria: "读数具有剂量响应、动态范围和可判定的阈值。",
        falsifier: "在至少 8 个浓度下都没有超过 2× 本底的响应。",
      },
      "host and BSL": {
        name: "宿主与生物安全等级",
        criteria: "宿主和操作处于 BSL-1，或团队持有 BSL-2 许可。",
        falsifier: "宿主或某项必需操作需要 BSL-2，而团队没有许可。",
      },
      "no unvalidated de novo design": {
        name: "不依赖未经验证的从头设计",
        criteria: "核心不依赖没有任何实验验证的蛋白质设计。",
        falsifier: "通往读数的唯一路径是未经表征的从头设计。",
      },
      "one DBTL loop in season": {
        name: "赛季内完成一个 DBTL 循环",
        criteria: "一个设计–构建–测试–学习循环能在 6–8 周内闭合。",
        falsifier:
          "最早的可解释信号需要一个以上完整循环或超过 8 个实验周。",
      },
      "2× or an order of magnitude": {
        name: "2 倍或一个数量级",
        criteria:
          "至少在一个指标上比现有方案好 2 倍；对于使能工具，失败率或人力降低一个数量级。",
        falsifier:
          "在所选指标上预期改进低于 2 倍（工具类低于一个数量级）。",
      },
      "real external stakeholder": {
        name: "真实的外部利益相关方",
        criteria: "能够访谈一位真实的外部利益相关方，且其结果与其利害相关。",
        falsifier: "赛季内无法联系到任何具名的利益相关方。",
      },
      "shareable contribution": {
        name: "可分享的贡献",
        criteria: "项目能产出可分享的东西：元件、协议、软件、硬件或数据集。",
        falsifier: "赛季结束时拿不出任何可复用的成果。",
      },
    },
  },

  research: {
    name: "研究设计",
    description:
      "把一个观察变成可证伪的问题、可行的研究和可信的证据包。",
    evidenceScale: [
      "A：同行评议或独立复现",
      "B：预印本、数据集或带有方法的实验记录",
      "C：轶事、论坛帖子或无法追溯的说法",
    ],
    questions: {
      field: { prompt: "这个问题属于哪个领域和子领域？" },
      question: {
        prompt:
          "把问题表述成结果可以证伪它的形式。你会测量什么，什么结果算作“否”？",
      },
      phenomenon: { prompt: "你观察到了什么，在哪里观察到的？" },
      "gap.type": {
        prompt: "这项研究填补的是哪一类空白？",
        options: {
          replication: "复现或稳健性检验",
          extension: "扩展到新情境",
          mechanism: "机制或解释",
          measurement: "更好的测量或仪器",
          dataset: "新数据集或基准",
          method: "新方法",
        },
      },
      "prior.studies": { prompt: "你读过多少篇直接相关的前人研究？" },
      "prior.contradiction": {
        prompt: "最接近的前人研究之间，或与你的观察之间，是否存在分歧？",
      },
      "data.available": {
        prompt: "数据将从哪里来？",
        options: {
          new: "我们将收集新数据",
          public: "已有的公开数据集",
          partner: "合作方提供",
          none: "还没有数据路径",
        },
      },
      "data.source": {
        prompt: "说出数据集、队列或采集工具的名称。",
      },
      "method.established": {
        prompt: "这类样本的测量方法是否已经成熟？",
      },
      "sample.size": { prompt: "主分析会使用多少个独立单位？" },
      baseline: { prompt: "对照或基线是什么？" },
      "outcome.metric": {
        prompt: "主要结局是什么，单位是什么，你关心的最小效应有多大？",
      },
      "effect.threshold": { prompt: "多大的效应量才算有意义？" },
      "compute.need": {
        prompt: "分析需要多少算力？",
        options: {
          none: "电子表格之外不需要",
          laptop: "一台笔记本电脑",
          cluster: "集群或 GPU 预算",
          unknown: "尚未估算",
        },
      },
      "ethics.approval": {
        prompt: "伦理或数据保护的审批状态如何？",
        options: {
          not_needed: "不需要",
          pending: "已提交，等待中",
          approved: "已批准",
          unknown: "尚未核查",
        },
      },
      "time.weeks": {
        prompt: "距离第一个可解释的结果还有多少周？",
      },
      venue: {
        prompt: "这个结果应该先投到哪里？",
        options: {
          workshop: "工作坊或短文",
          conference: "会议",
          journal: "期刊",
          preprint: "先发预印本再决定",
        },
      },
      collaborators: {
        prompt: "谁必须作为共同作者或数据所有者，这个结果才可信？",
      },
      preregistration: {
        prompt: "分析计划会在查看结果之前注册吗？",
      },
      "novelty.checked": {
        prompt: "是否真正做过新颖性或先前技术检索？",
      },
    },
    gates: {
      "falsifiable question": {
        name: "可证伪的问题",
        criteria: "主要结局有单位，并且存在可算作“否”的结果。",
        falsifier: "无法用一句话说出测量、单位或能否证伪的结果。",
      },
      "prior work checked": {
        name: "已核查前人工作",
        criteria: "至少读过五篇直接相关的研究，并能说出最接近的几篇。",
        falsifier: "读过的相关研究少于五篇，或不知道最接近的结果。",
      },
      "data path exists": {
        name: "存在数据路径",
        criteria:
          "有具名的数据集、队列或工具可以提供单位，且访问权限已确认。",
        falsifier:
          "数据来源未具名、不可用，或需要尚未启动的审批。",
      },
      "method established": {
        name: "方法已建立",
        criteria:
          "该测量已用于这类样本，或在主研究前安排了预试验。",
        falsifier: "该方法从未用于这类样本，且没有预试验经费。",
      },
      "comparison named": {
        name: "对照已具名",
        criteria: "基线或对照能让所声称的效应可归因。",
        falsifier: "没有指定基线、对照或比较条件。",
      },
      "ethics and data protection": {
        name: "伦理与数据保护",
        criteria: "已获批准，或已有文件说明本研究不需要审批。",
        falsifier:
          "会在没有获批方案的情况下使用人类或个人数据。",
      },
      "first result inside the window": {
        name: "窗口内出第一个结果",
        criteria:
          "在所述周数内能取得一个可解释的结果，包括一次失败运行。",
        falsifier:
          "第一个可解释结果需要超过可用周数或一个以上完整周期。",
      },
      "reproducibility package": {
        name: "可复现材料包",
        criteria: "数据、代码、材料和结果一并可共享。",
        falsifier:
          "由于数据、代码或方法将被保留，结果无法核查。",
      },
      "venue fit": {
        name: "发表渠道匹配",
        criteria:
          "有具体的渠道接受这类贡献，且其截止日期与时间线相符。",
        falsifier: "没有具名渠道，或最近的截止日期早于第一个结果。",
      },
    },
  },

  startup: {
    name: "创业验证",
    description:
      "用愿意付费的客户、可触达的渠道和站得住的单位经济来检验一个创业想法。",
    evidenceScale: [
      "A：签署的试点、已付发票或可测量的留存",
      "B：与预算决策者的访谈，或有记录的测试",
      "C：问卷、候补名单或观点",
    ],
    questions: {
      customer: {
        prompt: "客户是谁？描述要具体到能按名字列出十位。",
      },
      job: { prompt: "他们伸手拿这个产品时，想完成什么任务？" },
      "pain.metric": {
        prompt:
          "痛点是什么，用带单位的数字表示——小时、错误率、每个案例的成本？",
      },
      "pain.cost": { prompt: "这个痛点每年让一位客户付出多少？" },
      "current.solution": {
        prompt: "他们今天用什么替代方案，成本是多少？",
      },
      "willingness.pay": {
        prompt: "有什么证据表明他们愿意付费，而不只是喜欢？",
        options: {
          paid: "已经有人付过钱",
          signed: "已签署试点或意向书",
          budget: "预算决策者已同意",
          interest: "有兴趣，但无承诺",
          none: "还没有证据",
        },
      },
      buyer: {
        prompt: "谁签支票，这个人和用户是同一个人吗？",
      },
      "market.count": {
        prompt:
          "有多少可触达的客户？请自下而上计数，不要引用报告。",
      },
      competition: {
        prompt: "最接近的竞争者或替代方案是谁，什么会让客户转投？",
      },
      wedge: { prompt: "你能赢下的第一个狭窄用例是什么？" },
      moat: {
        prompt:
          "在获得前十位客户后，什么会变得更难复制：数据、工作流、分发还是品牌？",
      },
      channel: {
        prompt: "前十位客户会通过什么渠道听说这个产品？",
        options: {
          outbound: "直接外呼",
          community: "社区或合作伙伴",
          marketplace: "市场平台",
          content: "内容或搜索",
          unknown: "尚未决定",
        },
      },
      "unit.price": { prompt: "单价或月费是多少？" },
      "unit.cogs": {
        prompt: "交付一个单位的成本是多少，包括支持？",
      },
      "time.mvp": {
        prompt: "多少周后客户能用上最小可用版本？",
      },
      "team.skill": {
        prompt: "这个团队能做什么，是聪明的外部人做不到的？",
      },
      "legal.risk": {
        prompt: "关键路径上有哪些许可、隐私或监管审批？",
      },
      pilot: { prompt: "未来八周内，什么试点能证明需求？" },
      retention: { prompt: "什么会让客户下个月再回来？" },
      "runway.weeks": {
        prompt: "按当前消耗，还剩多少周跑道？",
      },
    },
    gates: {
      "named customer": {
        name: "具名客户",
        criteria: "能按名字列出十位真实客户，并至少访谈过三位。",
        falsifier: "客户只是一个类别，而不是一串名字。",
      },
      "quantified pain": {
        name: "量化的痛点",
        criteria:
          "痛点是带单位的数字，并且一位客户能认出其成本。",
        falsifier: "痛点只被描述为烦人、慢或低效。",
      },
      "willingness to pay": {
        name: "付费意愿",
        criteria:
          "至少存在一份已签署试点、发票或预算决策者的承诺。",
        falsifier:
          "唯一信号是兴趣、候补名单或礼貌的交谈。",
      },
      "bottom-up market": {
        name: "自下而上的市场",
        criteria:
          "可触达客户数由具名细分构建，而不是自上而下的报告。",
        falsifier:
          "市场规模只是分析师数字的百分比，没有客户计数。",
      },
      "10x or a narrow wedge": {
        name: "10 倍或狭窄楔子",
        criteria:
          "至少便宜、快或简单 10 倍，或占据现有者忽视的利基。",
        falsifier: "每个维度都好一点，但没有一个维度占优。",
      },
      "unit economics": {
        name: "单位经济",
        criteria: "价格高于交付成本，且毛利能覆盖获客成本。",
        falsifier:
          "每单位在获客成本之前就亏钱，且没有转正路径。",
      },
      "reachable channel": {
        name: "可触达渠道",
        criteria:
          "具名渠道能以毛利支撑的成本触达前十位客户。",
        falsifier: "没有渠道，或获客成本超过生命周期毛利。",
      },
      "MVP inside eight weeks": {
        name: "八周内的 MVP",
        criteria: "客户能在八周内使用最小可用版本。",
        falsifier:
          "第一个可用版本需要超过八周，或需要尚未启动的许可。",
      },
      "legal and regulatory path": {
        name: "法律与监管路径",
        criteria:
          "已识别所需许可，且没有一项阻碍首次试点。",
        falsifier:
          "某项必需审批未知、未启动，或很可能拒绝该用例。",
      },
      "reason to return": {
        name: "回来的理由",
        criteria:
          "一个具体的重复性任务解释了客户为什么回来。",
        falsifier:
          "产品是一次性购买，没有重复任务或扩展路径。",
      },
    },
  },

  grant: {
    name: "基金申请",
    description:
      "用某个基金方的指南、可行的目标和评审能核查的预算与评估计划来检验一份申请。",
    evidenceScale: [
      "A：基金方公布的指南，或评审写下的标准",
      "B：可比的已资助项目，或项目官员的答复",
      "C：传闻、模板或无出处的假设",
    ],
    questions: {
      funder: { prompt: "这是给哪个基金方、哪个项目的？" },
      scheme: { prompt: "用你自己的话复述指南中的一句话目标。" },
      "call.deadline": {
        prompt: "提交截止时间是什么，包括时区？",
      },
      "call.fit": {
        prompt: "这份申请最直接回应哪一条公布的标准？",
      },
      aim: {
        prompt: "陈述一个目标，并给出基金方能核查的可测量终点。",
      },
      gap: { prompt: "今天缺什么，谁受到影响？" },
      "prior.evidence": {
        prompt: "有什么初步结果或先前证据表明这个团队做得到？",
        options: {
          pilot: "已完成的试点",
          preprint: "预印本或数据集",
          unpublished: "未发表的实验室结果",
          analogy: "只有他人的工作",
          none: "还没有",
        },
      },
      method: {
        prompt: "什么方法能产出终点，什么会导致它失败？",
      },
      team: {
        prompt: "谁来做这项工作，他们此前交付过什么？",
      },
      partners: {
        prompt: "需要哪些合作伙伴或支持信？",
      },
      "budget.total": {
        prompt: "申请总额是多少，该项目的上限是多少？",
      },
      "budget.justified": {
        prompt: "哪一条预算最难证明，为什么它是必要的？",
      },
      "cost.share": {
        prompt: "已承诺的成本分摊或配套资金是多少？",
      },
      ethics: {
        prompt: "需要哪些伦理、安全或数据保护审批？",
        options: {
          not_needed: "不需要",
          approved: "已批准",
          planned: "计划在项目中完成",
          unknown: "尚未核查",
        },
      },
      impact: {
        prompt: "如果目标成功，谁会发生什么改变？",
      },
      evaluation: {
        prompt: "基金方如何知道目标已经达成？",
      },
      risk: {
        prompt: "主要风险是什么，后备方案是什么？",
      },
      resubmission: {
        prompt: "这份申请之前提交过吗？改了什么？",
      },
      "buffer.weeks": {
        prompt: "截止日期前多少周能准备好完整草稿？",
      },
    },
    gates: {
      "call fit": {
        name: "与指南匹配",
        criteria:
          "目标以基金方自己的措辞回应了本次指南中公布的标准。",
        falsifier:
          "这份申请更适合另一个项目，或本次指南不资助这类工作。",
      },
      "measurable aim": {
        name: "可测量的目标",
        criteria:
          "一个目标具有基金方无需访谈团队就能核查的终点。",
        falsifier: "目标是一个主题、一个愿望或一串活动。",
      },
      "preliminary evidence": {
        name: "初步证据",
        criteria:
          "团队有试点、预印本、数据集或未发表结果，可降低方法风险。",
        falsifier:
          "唯一证据是他人工作，没有本团队的结果。",
      },
      "feasible method": {
        name: "可行的方法",
        criteria:
          "方法、样本和时间线能在资助期内产出终点。",
        falsifier:
          "终点所需的方法未在此规模下奏效，或所需时间超过资助期。",
      },
      "team capability": {
        name: "团队能力",
        criteria:
          "具名人员交付过这类工作，且所需合作伙伴已同意。",
        falsifier:
          "团队没做过这类工作，所需合作伙伴也未同意。",
      },
      "budget justified": {
        name: "预算合理",
        criteria:
          "每条主要预算都对应一项活动，总额在上限之内。",
        falsifier:
          "某条主要预算没有对应活动，或申请额超过项目上限。",
      },
      "ethics and compliance": {
        name: "伦理与合规",
        criteria:
          "所需审批已获批，或已在项目内安排且留有足够提前量。",
        falsifier:
          "某项必需审批尚未启动，会阻碍第一年的工作。",
      },
      "evaluation plan": {
        name: "评估计划",
        criteria:
          "基金方的成功指标有具名数据来源和报告节点。",
        falsifier:
          "只是声称成功，没有数据来源或报告节点。",
      },
      "deadline buffer": {
        name: "截止缓冲",
        criteria:
          "至少在截止前两周有完整草稿，并有一位具名审阅人。",
        falsifier:
          "草稿会在最后一周才完成，且没有外部审阅。",
      },
      "impact pathway": {
        name: "影响路径",
        criteria:
          "陈述了具名受益人和从结果到使用的合理路径。",
        falsifier:
          "影响只是泛泛的好事，没有受益人或路径。",
      },
    },
  },
};

/** Test seam: the keys a locale actually defines. A key present in English but
    missing in Chinese would otherwise fall back silently to the English string,
    which is exactly the leak the contract test is meant to catch. */
export function messageKeys(locale) {
  return Object.keys(MESSAGES[normalizeLocale(locale)]);
}

export function normalizeLocale(value) {
  const raw = String(value ?? "").toLowerCase();
  if (raw.startsWith("zh")) return "zh";
  if (raw.startsWith("en")) return "en";
  return DEFAULT_LOCALE;
}

/** The BCP-47 tag written to `<html lang>` and used by `Intl`. */
export function localeTag(locale) {
  return normalizeLocale(locale) === "zh" ? "zh-Hans" : "en";
}

export function createTranslator(locale = DEFAULT_LOCALE) {
  const active = normalizeLocale(locale);
  const dictionary = MESSAGES[active] ?? MESSAGES[DEFAULT_LOCALE];
  const fallback = MESSAGES[DEFAULT_LOCALE];
  return function translate(key, vars = {}) {
    const template = dictionary[key] ?? fallback[key] ?? key;
    return String(template).replace(/\{(\w+)\}/g, (match, name) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
    );
  };
}

export function plural(t, n, stem) {
  const suffix = Number(n) === 1 ? "one" : "other";
  return `${n} ${t(`${stem}.${suffix}`)}`;
}

function packOverride(packId, locale) {
  return normalizeLocale(locale) === "zh" ? PACK_ZH[packId] : null;
}

/** Localise the catalogue entry `/v1/verticals` returns. */
export function localizePack(pack, locale) {
  if (!pack) return pack;
  const override = packOverride(pack.id, locale);
  if (!override) return pack;
  return {
    ...pack,
    name: override.name ?? pack.name,
    description: override.description ?? pack.description,
    ...(pack.evidenceScale
      ? { evidenceScale: override.evidenceScale ?? pack.evidenceScale }
      : {}),
    ...(pack.evidence_scale
      ? { evidence_scale: override.evidenceScale ?? pack.evidence_scale }
      : {}),
  };
}

/** The scenario select is static HTML; relabel it from the same catalogue. */
export function localizePackOption(id, fallback, locale) {
  const override = packOverride(id, locale);
  return override?.name ?? fallback;
}

/** A question from the constraint view, the plan or `next_question`. */
export function localizeQuestion(packId, question, locale) {
  if (!question) return question;
  const override = packOverride(packId, locale)?.questions?.[question.variable];
  if (!override) return question;
  const options = Array.isArray(question.options)
    ? question.options.map((option) => {
        const label = override.options?.[String(option.value)];
        return label ? { ...option, label } : option;
      })
    : question.options;
  return {
    ...question,
    prompt: override.prompt ?? question.prompt,
    ...(options ? { options } : {}),
  };
}

/** A question prompt embedded in the plan projection. */
export function localizePrompt(packId, variable, prompt, locale) {
  const override = packOverride(packId, locale)?.questions?.[variable];
  return override?.prompt ?? prompt;
}

/** A stored gate has no `key`, only the English name, so name is the key. */
export function localizeGate(packId, gate, locale) {
  if (!gate) return gate;
  const override = packOverride(packId, locale)?.gates?.[gate.name];
  if (!override) return gate;
  return {
    ...gate,
    name: override.name ?? gate.name,
    criteria: override.criteria ?? gate.criteria,
    falsifier: override.falsifier ?? gate.falsifier,
  };
}
