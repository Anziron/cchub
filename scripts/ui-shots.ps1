# 在 Windows 设备上用无头 Edge 截 demo 界面，检查布局和弹出菜单。
# 用法：pcrun "powershell -ExecutionPolicy Bypass -File scripts\ui-shots.ps1"，图片在 .cc\shots\。
# 只截名称以某前缀开头的几张: -Only usage-
# 每项是 名称、地址、窗口尺寸。demo 参数：?s=会话 ?theme= ?scene=tasks|offline|conn ?pane=窗格（空值关闭）?click=加载后点击的选择器。
# 改版后的布局参数：?sidew= ?panew=（宽度 px）?collapsed=1（收起会话栏）?frame=custom（模拟无边框窗口按钮）?then=（点完 click 后再点的第二个元素）；
# 每次加载不带 sidew / panew / collapsed 就回到默认，不会把上一张的设置带过来。layout-* 是改版的一组。
# ?click 触发的内层滚动在截图里看不到；要验证滚动，用 --dump-dom --enable-logging=stderr 看 console 输出。
# 无头 Edge 窗口最窄约 500px，更窄的截图只会裁切，不能用来判断窄屏布局。
param([string]$Out = ".cc\shots", [string]$Only = "", [switch]$NoMotion)
$ErrorActionPreference = "Continue"
$shots = @(
  @("rich-light", "/?s=rich&theme=light&pane=", "1440,900"),
  @("rich-dark", "/?s=rich&theme=dark&pane=", "1440,900"),
  @("rich-changes", "/?s=rich&theme=light&pane=changes", "1440,900"),
  @("pin-on", "/?s=rich&theme=dark&pane=&click=.icon.pin", "1200,700"),
  @("tasks-1200", "/?s=rich&scene=tasks&theme=light&pane=tasks", "1200,800"),
  @("welcome", "/?theme=light&pane=", "1440,900"),
  # 新会话页内容窄：主区域要撑满面板，不能按内容缩（曾经右侧空出一大片）
  @("devices-light", "/?s=rich&scene=devices&theme=light&pane=&frame=custom", "1200,800"),
  @("devices-dark", "/?s=rich&scene=devices&theme=dark&pane=&frame=custom", "1200,800"),
  @("devices-cool", "/?s=rich&scene=devices&theme=cool&pane=&frame=custom", "1200,800"),
  @("workspace-folder", "/?scene=devices&theme=light&pane=&frame=custom&click=.chip-dd%2B.chip-dd%20.dd-btn&then=.chip-dd%20.mi[role=menuitem]", "1200,800"),
  @("workspace-projects", "/?scene=devices&theme=light&pane=&frame=custom&click=.chip-dd%2B.chip-dd%20.dd-btn", "1200,800"),
  @("workspace-first", "/?scene=devices&theme=light&pane=&frame=custom&cwd=", "1200,800"),
  @("workspace-devices", "/?scene=devices&theme=light&pane=&frame=custom&click=.chip-dd%20.dd-btn", "1200,800"),
  @("devices-menu", "/?s=rich&scene=devices&theme=light&pane=&frame=custom&click=.dev-switch%20.dd-btn", "1200,800"),
  @("devices-pick", "/?s=rich&scene=devices&theme=light&pane=&frame=custom&device=laptop", "1200,800"),
  @("welcome-wide", "/?theme=dark&pane=&frame=custom", "1500,940"),
  @("approval", "/?s=approval&theme=light&pane=", "1200,800"),
  @("small", "/?s=rich&theme=light&pane=", "900,460"),
  @("menu-pane", "/?s=rich&theme=light&pane=&click=.pane-menu%20.dd-btn", "1200,700"),
  @("menu-usage", "/?theme=light&pane=&click=.usage%20.dd-btn", "900,460"),
  @("turns", "/?s=turns&theme=light&pane=", "1200,800"),
  # 进度更新（工具之间写给你的话）折成一行“进展”；Claude 的提醒醒目显示，侧栏“等你” + 原话，状态行“等你操作：…”
  @("progress-light", "/?s=progress&theme=light&pane=&frame=custom", "1200,800"),
  @("progress-dark", "/?s=progress&theme=dark&pane=&frame=custom", "1200,800"),
  @("progress-small", "/?s=progress&theme=light&pane=", "900,460"),
  # 点开第一条“进展”看正文（窗口加高，整段对话都在图里）
  @("progress-open", "/?s=progress&theme=light&pane=&click=details.step:not(.group-step)%3Esummary", "1200,1300"),
  # 带截图的消息：图片在上、文字气泡在下；数据被省掉的显示「图片」占位；输入框里贴了两张
  @("images-light", "/?s=images&theme=light&pane=", "1200,800"),
  @("images-dark", "/?s=images&theme=dark&pane=", "1200,800"),
  # Claude 读过的图：收起的工具行下面排缩略图；「图片」窗格；点开看大图；旧 hubd 时缩略图提示升级
  @("photos-light", "/?s=photos&theme=light&pane=", "1200,800"),
  @("photos-pane-dark", "/?s=photos&theme=dark&pane=images", "1440,900"),
  # 大图的适应比例由 ZoomView 按放图区域算，--screenshot 在截图前一刻才把视口改成窗口大小，这张里的图比实际小一点；
  # 准确的大图截图（电脑、手机、输入框截图）和缩放、拖动、手势检查见 zoom-check.ps1
  @("photos-gallery", "/?s=photos&theme=dark&pane=&click=.log-images.peek%20.log-thumb%20button", "1200,800"),
  @("photos-old", "/?s=photos&scene=images-old&theme=light&pane=", "1200,800"),
  @("menu-model", "/?s=rich&theme=light&pane=&click=.tools%20.model", "1200,800"),
  @("menu-effort", "/?s=rich&scene=effort&theme=dark&pane=&click=.tools%20.model", "1200,800"),
  @("usage-light", "/?s=rich&theme=light&pane=usage&range=30d", "1440,900"),
  @("usage-dark", "/?theme=dark&pane=usage&range=30d", "1200,800"),
  @("usage-cost", "/?theme=light&pane=usage&range=30d&models=cost", "1200,1200"),
  @("usage-proj-tokens", "/?theme=dark&pane=usage&range=30d&models=tokens", "1200,1200"),
  @("server-light", "/?s=rich&theme=light&pane=server", "1440,1000"),
  @("server-busy-dark", "/?theme=dark&pane=server&scene=load-busy", "1200,1000"),
  @("usage-proj-narrow", "/?theme=dark&pane=usage&range=30d&models=tokens&panew=300", "1200,1200"),
  @("usage-proj-wide", "/?theme=dark&pane=usage&range=30d&models=tokens&panew=640", "1440,1200"),
  @("usage-proj-old", "/?scene=usage-old&theme=light&pane=usage&range=30d&models=tokens", "1200,1200"),
  @("usage-small", "/?s=rich&theme=light&pane=usage&range=30d", "900,460"),
  @("usage-hover-heat", "/?theme=light&pane=usage&range=30d&hover=.heat-grid%20i.today", "1200,800"),
  @("usage-hover-bar", "/?theme=dark&pane=usage&range=30d&hover=.bars%20.bar:nth-last-child(2)", "1200,800"),
  @("usage-today", "/?theme=light&pane=usage&range=today&hover=.bars%20.bar.today", "1200,800"),
  @("layout-1440-light", "/?s=rich&theme=light&pane=&frame=custom", "1440,900"),
  @("layout-1440-dark", "/?s=rich&theme=dark&pane=&frame=custom", "1440,900"),
  @("layout-pane", "/?s=rich&theme=light&pane=changes&frame=custom", "1200,800"),
  @("layout-pane-wide", "/?s=rich&theme=dark&pane=tasks&scene=tasks&panew=640&sidew=220&frame=custom", "1440,900"),
  @("layout-900", "/?s=rich&theme=light&pane=&sidew=420&frame=custom", "900,460"),
  @("layout-collapsed", "/?s=rich&theme=light&pane=&collapsed=1&frame=custom", "1200,800"),
  @("layout-float", "/?s=rich&theme=light&pane=&sidew=420&frame=custom&click=.titlebar-nav%20button:last-child", "900,460"),
  @("layout-gear", "/?s=rich&theme=light&pane=&frame=custom&click=.rail-gear%20.rail-btn", "1200,700"),
  @("layout-look", "/?s=rich&theme=dark&pane=&frame=custom&click=.rail-gear%20.rail-btn&then=.menu%20.mi:first-child", "1200,800"),
  @("layout-look-small", "/?s=rich&theme=light&pane=&frame=custom&click=.rail-gear%20.rail-btn&then=.menu%20.mi:first-child", "900,460"),
  @("layout-gear-small", "/?s=rich&theme=light&pane=&frame=custom&click=.rail-gear%20.rail-btn", "900,460"),
  @("layout-narrow", "/?s=rich&theme=light&pane=&frame=custom", "820,700"),
  @("layout-drawer", "/?s=rich&theme=light&pane=&frame=custom&click=.drawer-open", "820,700"),
  @("layout-drawer-plain", "/?s=rich&theme=light&pane=&click=.drawer-open", "820,700"),
  # 本机缓存：设置面板（齿轮菜单最后一项）；同步中锁住的卡片和状态行。sync-* 要加 -NoMotion：状态行延迟淡入，不加可能截不到
  @("cache-light", "/?s=rich&theme=light&pane=&frame=custom&click=.rail-gear%20.rail-btn&then=.menu%20.mi:last-child", "1200,800"),
  @("cache-dark", "/?s=rich&theme=dark&pane=&frame=custom&click=.rail-gear%20.rail-btn&then=.menu%20.mi:last-child", "1200,800"),
  @("cache-limit-light", "/?s=rich&theme=light&pane=&frame=custom&click=.rail-gear%20.rail-btn&then=.menu%20.mi:last-child&then=.cache-limit%20.dd-btn", "1200,800"),
  @("cache-clear-dark", "/?s=rich&theme=dark&pane=&frame=custom&click=.rail-gear%20.rail-btn&then=.menu%20.mi:last-child&then=.cache-panel%20.actions%20.quiet", "1200,800"),
  @("sync-light", "/?s=approval&scene=syncing&theme=light&pane=", "1200,800"),
  @("sync-dark", "/?s=approval&scene=syncing&theme=dark&pane=", "1200,800"),
  # bot 对话（假 bot 在 web/src/demoBots.ts）：每日热门（日报、等你批准的卡片、失败可重新批准、提醒）、会话经验（全文、你的话和回话）、
  # 样本（testdata/bots/ 每种行）、系统；bot 服务停了、同步中；点批准后（回显、执行中）和点了没下文（已送达，等 bot 处理）；窄屏的对话和抽屉
  @("bots-light", "/?view=bots&theme=light&pane=&frame=custom", "1200,800"),
  @("bots-dark", "/?view=bots&theme=dark&pane=&frame=custom", "1200,800"),
  @("bots-tall", "/?view=bots&theme=light&pane=&click=.bot-fold%3Esummary", "1200,2400"),
  @("bots-lessons", "/?view=bots&bot=@demo-lessons&theme=light&pane=&frame=custom&click=.bot-doc%3Esummary", "1200,1300"),
  @("bots-sample", "/?view=bots&bot=@demo-sample&theme=light&pane=", "1200,1600"),
  @("bots-system-dark", "/?view=bots&bot=@_system&theme=dark&pane=", "1200,700"),
  @("bots-none", "/?view=bots&bot=&theme=light&pane=&frame=custom", "1200,700"),
  @("bots-down", "/?view=bots&scene=bots-down&theme=light&pane=", "1200,800"),
  @("bots-syncing", "/?view=bots&scene=syncing&theme=dark&pane=", "1200,800"),
  @("bots-approve", "/?view=bots&theme=light&pane=&click=.bot-card.open%20.btn.solid", "1200,800"),
  @("bots-pending", "/?view=bots&botreply=none&theme=light&pane=&click=.bot-card.open%20.btn.solid", "1200,800"),
  @("bots-small", "/?view=bots&theme=light&pane=", "900,460"),
  @("bots-narrow", "/?view=bots&theme=light&pane=", "600,900"),
  @("bots-narrow-list", "/?view=bots&theme=dark&pane=&click=.drawer-open", "600,900"),
  @("bots-home-rail", "/?s=rich&theme=light&pane=&frame=custom", "1200,700"),
  # 设备 / 智能体配置页（假数据和场景在 web/src/demoAgents.ts；12-15 右边减负）：总览（一件要你处理、三种各一件、展开排队的、马上恢复、都正常、
  # “派活规矩”第二层）、智能体页（12-23：左边它的样子和五行，右边和它对话；有额度、按量计费、停用、没说过话、暂停、额度太旧、到 80%、
  # 自检没过、旧服务器、点开“记忆”和“调整”、正在回答、等你确认、960 宽上下排、手机）、第二层“模型和额度”、派活记录、托管记录、
  # 小窗和窄屏、旧 hubd、空登记表、保存出错、登记表读不出。动画另有 scripts/fold-check.mjs
  @("agents-light", "/?view=agents&theme=light&pane=&frame=custom", "1200,800"),
  @("agents-dark", "/?view=agents&theme=dark&pane=&frame=custom", "1200,800"),
  @("agents-todo", "/?view=agents&scene=agents-todo&theme=light&pane=&frame=custom", "1200,800"),
  @("agents-todo-dark", "/?view=agents&scene=agents-todo&theme=dark&pane=&frame=custom", "1200,800"),
  @("agents-todo-queue", "/?view=agents&scene=agents-todo&theme=light&pane=&frame=custom&click=.ag-todo-queue%20.btn", "1200,800"),
  @("agents-todo-resume", "/?view=agents&scene=agents-todo&theme=light&pane=&frame=custom&click=.ag-todo-agent%20.btn", "1200,800"),
  @("agents-ok", "/?view=agents&scene=agents-ok&theme=light&pane=&frame=custom", "1200,800"),
  @("agents-rules", "/?view=agents&layer=rules&theme=light&pane=&frame=custom", "1200,900"),
  @("agents-detail", "/?view=agents&agent=laptop/chatgpt&theme=light&pane=&frame=custom", "1280,800"),
  @("agents-detail-dark", "/?view=agents&agent=laptop/chatgpt&theme=dark&pane=&frame=custom", "1280,800"),
  @("agents-detail-metered", "/?view=agents&agent=desktop/chatgpt&theme=light&pane=&frame=custom", "1280,800"),
  @("agents-detail-off", "/?view=agents&agent=desktop/grok&theme=light&pane=&frame=custom", "1280,800"),
  @("agents-detail-talk", "/?view=agents&agent=server/antigravity&theme=light&pane=&frame=custom", "1280,800"),
  @("agents-paused", "/?view=agents&scene=agents-paused&agent=laptop/chatgpt&theme=light&pane=&frame=custom", "1280,800"),
  @("agents-stale", "/?view=agents&scene=agents-stale&agent=laptop/chatgpt&theme=light&pane=&frame=custom", "1280,800"),
  @("agents-over", "/?view=agents&scene=agents-over&agent=laptop/chatgpt&theme=dark&pane=&frame=custom", "1280,800"),
  @("agents-problem", "/?view=agents&scene=agents-problem&agent=laptop/chatgpt&theme=light&pane=&frame=custom", "1280,800"),
  @("agents-old-page", "/?view=agents&scene=agents-old-page&agent=laptop/chatgpt&theme=light&pane=&frame=custom", "1280,800"),
  @("agents-memory", "/?view=agents&agent=laptop/chatgpt&theme=dark&pane=&frame=custom&click=.ag-fold:nth-child(4)%20summary", "1280,900"),
  @("agents-adjusted", "/?view=agents&agent=laptop/chatgpt&theme=light&pane=&frame=custom&click=.ag-fold:nth-child(5)%20summary", "1280,800"),
  @("agents-asking", "/?view=agents&scene=agents-asking&agent=laptop/chatgpt&theme=dark&pane=&frame=custom", "1280,800"),
  @("agents-confirm", "/?view=agents&scene=agents-confirm&agent=laptop/chatgpt&theme=light&pane=&frame=custom", "1280,800"),
  @("agents-confirm-overview", "/?view=agents&scene=agents-confirm&theme=light&pane=&frame=custom", "1200,800"),
  @("agents-stacked", "/?view=agents&agent=server/antigravity&theme=dark&pane=", "960,720"),
  @("agents-phone", "/?view=agents&agent=laptop/chatgpt&theme=light&pane=", "520,900"),
  @("agents-phone-confirm", "/?view=agents&scene=agents-confirm&agent=laptop/chatgpt&theme=dark&pane=", "520,900"),
  @("agents-layer-model", "/?view=agents&agent=laptop/chatgpt&layer=model&theme=light&pane=&frame=custom", "1200,1400"),
  @("agents-layer-model-manual", "/?view=agents&agent=desktop/chatgpt&layer=model&theme=light&pane=&frame=custom", "1200,1400"),
  @("agents-layer-model-many", "/?view=agents&agent=server/antigravity&layer=model&theme=dark&pane=&frame=custom", "1200,1100"),
  @("agents-log", "/?view=agents&agent=log&theme=light&pane=&frame=custom&click=.ag-rec:nth-child(7)%20.ag-rec-head", "1200,1100"),
  @("agents-log-dark", "/?view=agents&agent=log&theme=dark&pane=&frame=custom&click=.ag-rec:nth-child(9)%20.ag-rec-head", "1200,1000"),
  @("agents-talk", "/?view=agents&agent=log&theme=light&pane=&frame=custom&click=.ag-rec:nth-child(4)%20.ag-rec-head", "1200,1400"),
  @("agents-talk-dark", "/?view=agents&agent=log&theme=dark&pane=&frame=custom&click=.ag-rec:nth-child(2)%20.ag-rec-head", "1200,1100"),
  @("agents-changes", "/?view=agents&agent=changes&theme=light&pane=&frame=custom", "1200,1100"),
  @("agents-changes-dark", "/?view=agents&agent=changes&theme=dark&pane=&frame=custom", "1200,1100"),
  @("agents-small", "/?view=agents&scene=agents-todo&theme=light&pane=", "900,460"),
  @("agents-small-detail", "/?view=agents&agent=laptop/chatgpt&theme=light&pane=", "900,460"),
  @("agents-narrow", "/?view=agents&agent=laptop/chatgpt&theme=light&pane=", "600,1000"),
  @("agents-narrow-todo", "/?view=agents&scene=agents-todo&theme=light&pane=", "600,1000"),
  @("agents-narrow-layer", "/?view=agents&agent=laptop/chatgpt&layer=model&theme=light&pane=", "600,1000"),
  @("agents-narrow-changes", "/?view=agents&agent=changes&theme=light&pane=", "600,1100"),
  @("agents-narrow-list", "/?view=agents&theme=dark&pane=&click=.drawer-open", "600,900"),
  @("agents-old", "/?view=agents&scene=agents-old&theme=light&pane=&frame=custom", "1200,700"),
  @("agents-empty", "/?view=agents&scene=agents-empty&theme=light&pane=&frame=custom", "1200,700"),
  @("agents-error", "/?view=agents&scene=agents-error&theme=light&pane=&frame=custom&click=.ag-auto%20.ag-switch", "1200,800"),
  @("agents-error-layer", "/?view=agents&scene=agents-error&agent=laptop/chatgpt&layer=model&theme=light&pane=&frame=custom&click=.ag-choice:not(.on)", "1200,800"),
  @("agents-undo-error", "/?view=agents&scene=agents-error&agent=changes&theme=light&pane=&frame=custom&click=.ag-row-more%20.dd-btn&then=.menu%20.mi&then=.ag-undo%20.btn.solid", "1200,900"),
  @("agents-broken", "/?view=agents&scene=agents-broken&theme=dark&pane=&frame=custom", "1200,800"),
  # 点了之后：打开自动指派、派活记录的筛选下拉框、按智能体筛（标题带成绩）和按“失败”筛、托管记录的 ⓘ 说明和点开一条、行尾菜单、撤销确认框（模型、暂停、暗色、窄屏）、
  # 撤成和撤不成、第二层选另一个模型、交回托管、马上恢复
  @("agents-auto-on", "/?view=agents&theme=light&pane=&frame=custom&click=.ag-auto%20.ag-switch", "1200,800"),
  @("agents-log-menu", "/?view=agents&agent=log&theme=light&pane=&frame=custom&click=.ag-filter%20.dd-btn", "1200,900"),
  @("agents-log-agent", "/?view=agents&agent=log&theme=light&pane=&frame=custom&click=.ag-filter%20.dd-btn&then=.ag-filter-menu%20.mi:nth-child(2)", "1200,900"),
  @("agents-log-filter", "/?view=agents&agent=log&theme=light&pane=&frame=custom&click=.ag-filter%2B.ag-filter%20.dd-btn&then=.ag-filter-menu%20.mi:nth-child(5)", "1200,900"),
  @("agents-changes-info", "/?view=agents&agent=changes&theme=light&pane=&frame=custom&click=.ag-section-head%20.ag-info", "1200,900"),
  @("agents-change-open", "/?view=agents&agent=changes&theme=light&pane=&frame=custom&click=.ag-change%20.ag-rec-head", "1200,900"),
  @("agents-undo-menu", "/?view=agents&agent=changes&theme=light&pane=&frame=custom&click=.ag-row-more%20.dd-btn", "1200,900"),
  @("agents-undo-confirm", "/?view=agents&agent=changes&theme=light&pane=&frame=custom&click=.ag-row-more%20.dd-btn&then=.menu%20.mi", "1200,900"),
  @("agents-undo-confirm-dark", "/?view=agents&agent=changes&theme=dark&pane=&frame=custom&click=.ag-row-more%20.dd-btn&then=.menu%20.mi", "1200,900"),
  @("agents-undo-confirm-pause", "/?view=agents&scene=agents-paused&agent=changes&theme=light&pane=&frame=custom&click=.ag-row-more%20.dd-btn&then=.menu%20.mi", "1200,900"),
  @("agents-undo-confirm-narrow", "/?view=agents&agent=changes&theme=light&pane=&click=.ag-row-more%20.dd-btn&then=.menu%20.mi", "600,900"),
  @("agents-pick", "/?view=agents&agent=laptop/chatgpt&layer=model&theme=light&pane=&frame=custom&click=.ag-choice:nth-child(3)", "1200,800"),
  @("agents-undo", "/?view=agents&agent=changes&theme=light&pane=&frame=custom&click=.ag-row-more%20.dd-btn&then=.menu%20.mi&then=.ag-undo%20.btn.solid", "1200,1100"),
  @("agents-unlock", "/?view=agents&agent=desktop/chatgpt&layer=model&theme=light&pane=&frame=custom&click=.ag-managed%20.btn", "1200,700"),
  @("agents-resume", "/?view=agents&scene=agents-paused&agent=laptop/chatgpt&theme=light&pane=&frame=custom&click=.ag-pause%20.btn", "1280,800"),
  # 侧边对话（PR #36）：右侧窗格里的分叉对话；旧 hubd 不说支持分叉时提示升级、输入框锁住
  @("side-pane", "/?s=rich&pane=side&scene=sides&theme=light&frame=custom", "1440,900"),
  @("side-history", "/?s=rich&pane=side&scene=sides&theme=light&frame=custom&click=.side-history%20.dd-btn", "1440,900"),
  @("side-new", "/?s=rich&pane=side&theme=light&frame=custom", "1440,900"),
  @("side-old", "/?s=rich&pane=side&scene=side-old&theme=light&frame=custom", "1440,900"),
  # 输入框左下角的「协同」（12-15 晚用户定的三层：开关 → 自动 | 手动 → 手动选哪家、再可选模型）：按钮（自动、手动、手动带模型、已关）；
  # 选单（开着自动、点了手动、手动选了一家、模型第二层、关着、两家停用时手动变灰、旧 exe 存的强度）、新对话默认关时的新会话页、
  # 暗色、旧 hubd、小窗、窄屏、新会话页、侧边对话、设备页那张“新对话默认开「协同」”卡片，以及“跳过权限”时发送键左边的提醒
  @("collab-btn-auto", "/?s=rich&theme=light&pane=", "1200,800"),
  @("collab-btn-only", "/?s=rich&theme=light&pane=&collab=only", "1200,800"),
  @("collab-btn-model", "/?s=rich&theme=light&pane=&collab=model", "1200,800"),
  @("collab-btn-none", "/?s=rich&theme=light&pane=&collab=none", "1200,800"),
  @("collab-menu", "/?s=rich&theme=light&pane=&click=.collab-trigger%20.dd-btn", "1200,800"),
  @("collab-menu-pick", "/?s=rich&theme=light&pane=&click=.collab-trigger%20.dd-btn&then=.collab-seg%20button:nth-child(2)", "1200,800"),
  @("collab-menu-only", "/?s=rich&theme=light&pane=&collab=only&click=.collab-trigger%20.dd-btn", "1200,800"),
  @("collab-menu-models", "/?s=rich&theme=light&pane=&collab=model&click=.collab-trigger%20.dd-btn&then=.collab-model", "1200,800"),
  @("collab-menu-off", "/?s=rich&theme=light&pane=&collab=none&click=.collab-trigger%20.dd-btn", "1200,800"),
  @("collab-menu-stopped", "/?s=rich&scene=agents-off&theme=light&pane=&click=.collab-trigger%20.dd-btn&then=.collab-seg%20button:nth-child(2)", "1200,800"),
  @("collab-dark", "/?s=rich&theme=dark&pane=&collab=model&click=.collab-trigger%20.dd-btn", "1200,800"),
  @("collab-dark-off", "/?s=rich&theme=dark&pane=&collab=none&click=.collab-trigger%20.dd-btn", "1200,800"),
  # 12-15 那种旧的派活、讨论（「协同」C，?s=collab）按群聊显示：各家的话、结论单独一条，排队、被拦下写在那一行下面
  @("exec-light", "/?s=collab&theme=light&pane=", "1200,2000"),
  @("exec-dark", "/?s=collab&theme=dark&pane=", "1200,2000"),
  @("exec-narrow", "/?s=collab&theme=light&pane=", "820,700"),
  @("exec-900", "/?s=collab&theme=light&pane=&sidew=420", "900,460"),
  @("exec-scan", "/?s=collab&theme=light&pane=&click=[data-anchor~=c-fix]>summary&then=[data-anchor=c-fix]>summary", "1200,2000"),
  # 群聊（12-16「协同」放开权限，?s=group）：Claude 标志、@ 的小标签、长回答先显示几行、派活结论和核对、请示卡片（等你点、拒了、
  # 在「派活」对话里批了），点批准、点的时候别处已经定了；@ 菜单（新会话页、对话里、筛名字）
  @("group-light", "/?s=group&theme=light&pane=", "1200,2600"),
  @("group-dark", "/?s=group&theme=dark&pane=", "1200,2600"),
  @("group-bottom", "/?s=group&theme=light&pane=", "1200,900"),
  @("group-narrow", "/?s=group&theme=light&pane=", "820,900"),
  @("group-phone", "/?s=group&theme=light&pane=", "520,860"),
  @("group-more", "/?s=group&theme=light&pane=&click=.gc-more", "1200,2600"),
  @("group-open", "/?s=group&theme=light&pane=&click=.gc-process>summary", "1200,2600"),
  @("group-open-dark", "/?s=group&theme=dark&pane=&click=.gc-process>summary", "1200,2600"),
  @("group-allow", "/?s=group&theme=light&pane=&click=.gc-request.open%20.btn.solid", "1200,900"),
  @("group-late", "/?s=group&theme=light&pane=&decide=late&click=.gc-request.open%20.btn.quiet", "1200,900"),
  @("group-mention", "/?s=group&theme=light&pane=&draft=%40&focus=.box%20textarea", "1200,900"),
  @("group-mention-ant", "/?s=group&theme=dark&pane=&draft=%E9%97%AE%E9%97%AE%20%40ant&focus=.box%20textarea", "1200,900"),
  @("group-mention-off", "/?s=group&theme=light&pane=&scene=agents-off&draft=%40&focus=.box%20textarea", "1200,900"),
  @("group-mention-welcome", "/?theme=light&pane=&draft=%40&focus=.box%20textarea", "1200,800"),
  # 群聊里有等你点的请示时，设备页总览的“要你处理”
  @("group-agents-todo", "/?view=agents&s=group&theme=light&pane=&frame=custom", "1200,900"),
  @("group-agents-todo-phone", "/?view=agents&s=group&theme=light&pane=", "520,900"),
  @("collab-old", "/?s=rich&scene=agents-old&theme=light&pane=&click=.collab-trigger%20.dd-btn", "1200,800"),
  @("collab-small", "/?s=rich&theme=light&pane=&collab=only&click=.collab-trigger%20.dd-btn", "900,460"),
  @("collab-narrow", "/?s=rich&theme=light&pane=&collab=only&click=.collab-trigger%20.dd-btn", "600,900"),
  @("collab-welcome", "/?theme=light&pane=&click=.collab-trigger%20.dd-btn", "1200,800"),
  @("collab-welcome-off", "/?theme=light&pane=&autoassign=off", "1200,800"),
  @("collab-side", "/?s=rich&pane=side&theme=light&collab=only&frame=custom", "1440,900"),
  @("collab-agents-card", "/?view=agents&theme=light&pane=&frame=custom", "1200,800"),
  @("collab-agents-card-off", "/?view=agents&theme=light&pane=&frame=custom&autoassign=off", "1200,800"),
  @("collab-perm", "/?s=rich&theme=light&pane=&perm=bypassPermissions", "1200,800")
)
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if (-not (Test-Path $edge)) { $edge = "C:\Program Files\Microsoft\Edge\Application\msedge.exe" }
New-Item -ItemType Directory -Force $Out | Out-Null
New-Item -ItemType Directory -Force ".cc" | Out-Null
# 开发服务器必须固定 127.0.0.1，并等端口就绪后再截图，否则拿到的是“拒绝连接”页面。
$p = Start-Process -PassThru -WindowStyle Hidden -FilePath "cmd.exe" -ArgumentList "/c npx vite --host 127.0.0.1 --port 5199 --strictPort > ..\.cc\vite.log 2>&1" -WorkingDirectory "web"
for ($i = 0; $i -lt 80; $i++) { try { Invoke-WebRequest -UseBasicParsing http://127.0.0.1:5199/ -TimeoutSec 2 | Out-Null; break } catch { Start-Sleep -Milliseconds 500 } }
$full = (Resolve-Path $Out).Path
foreach ($s in $shots) {
  if ($Only -and -not $s[0].StartsWith($Only)) { continue }
  $file = Join-Path $full ($s[0] + ".png")
  # 独立的用户目录：设备上开着 Edge 时，共用目录的无头实例会把请求交给已开的浏览器后直接退出，截不到图。
  # -NoMotion：按“减少动画”渲染（styles.css 会关掉过渡），排除主题切换时颜色过渡没走完造成的发暗。
  $motion = if ($NoMotion) { "--force-prefers-reduced-motion" } else { "--no-first-run" }
  & $edge --headless=new "--user-data-dir=$env:TEMP\cchub-shots-edge" --disable-gpu --hide-scrollbars $motion --virtual-time-budget=4000 "--window-size=$($s[2])" "--screenshot=$file" "http://127.0.0.1:5199$($s[1])" 2>$null | Out-Null
}
Get-ChildItem $full -Filter *.png | Select-Object Name, Length
taskkill /PID $p.Id /T /F 2>$null | Out-Null
