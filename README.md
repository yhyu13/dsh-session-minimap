# dsh-session-minimap

> v0.2.0（spec 003，2026-12-20）：verbose UI、真实时间戳/耗时、YOU/REPLY 上/下条、边缘高亮、左置折叠按钮、可拖动 + 左右 dock。v1（0.1.0）交付保留在 `deliverables/002-dsh-session-minimap/v1/`，未修改。

为 DeepSeek Harness Web 会话提供**语义化 Mini Map**：按每一轮真实对话的像素范围画出 scope 块，明确标出**开头 / 结尾**两个跳转边，悬停即可预览这一轮的提问与回复与时间，当前轮与当前视口持续高亮。

它替代宿主内置的固定间距小横杠导轨（一像素堆叠的 tick rail）：不是截图缩略图，也不是只按固定间距排点，而是按真实 DOM 高度做比例布局，因此长回答/长工具过程对应更大的 scope 块，密集的小横杠变成能读懂的会话地图。

## 功能

| 能力 | 说明 |
|---|---|
| 真实 scope 块 | 每个对话轮次一个块，高度按该轮在对话流中的真实高度比例分配；过短块有最小可读高度 44px；约 244px verbose 面板 |
| 开头 / 结尾双跳转 | 每个 scope 上沿按钮跳到该轮开头（留 28px 阅读边距），下沿按钮跳到该轮结尾（留 80px 底边距） |
| 时间戳与耗时 | 悬停/聚焦弹窗显示 YOU 与 REPLY 的真实时钟（来自宿主 `[data-clock]` 文本）+ 可解析时的耗时；缺失显示“未标注”，不编造 |
| YOU / REPLY 上/下条 | YOU 条在地图上方（对话开始）、REPLY 条在地图下方（对话结束）；不再把 YOU/REPLY 压在 scope 块首行 |
| 边缘高亮提示 | 每块上沿（开始）/下沿（结尾）有常驻淡色带 + hover/focus 高亮、箭头与提示，首次用户也能看出可点击 |
| verbose 块 | 块内显示轮号、user 时间、提问摘要、回复时间、耗时（可解析时）与回复摘要 |
| 高亮 | 当前轮（与视口最大交集）高亮；视口窗口以半透明 thumb 标在轨道上；点击跳转后目标轮保持高亮，直到你主动滚动 |
| 视口 thumb | 映射当前屏幕在整段会话中的位置，随对话滚动实时更新 |
| 密集会话处理 | 轮次太多、最小高度放不下时，地图内部独立滚动并自动把当前轮带入可见区，不会把块压成细线 |
| 折叠（按钮在左） | 左侧折叠按钮或 `Alt+M` 折叠为 148×40 紧凑条，仍显示当前轮与总轮数 `Tn/N · N 轮`，并保留 dock 按钮 |
| 拖动 + dock | 拖动标题栏自由移动；靠近左右边缘松手吸附；标题栏右侧 dock 按钮循环 right→left→float；双击标题栏切换左右 dock；位置持久化并夹紧视口 |
| 替换原导轨 | 插件激活且有轮次时隐藏宿主原生密集导轨；卸载、无轮次或存在部分历史时自动恢复/保留 |
| 自适应布局 | 对话区右侧有 gutter 时放到 gutter；docked left/right 按视口夹紧；随视口/输入框/侧栏尺寸变化重排 |
| 中英自动 | 根据页面语言使用中文或英文标签 |

## 操作

- **点击 scope 上沿 / “开头”**：跳到该轮起点。
- **点击 scope 下沿 / “结尾”**：跳到该轮终点。
- **悬停或键盘聚焦任一按钮**：显示该轮提问/回复预览、时间与耗时。
- **点击左上折叠按钮或按 `Alt+M`**：折叠 / 展开地图；折叠态显示轮数与当前轮。
- **拖动标题栏**：自由移动窗口；靠近左/右屏幕边缘松手自动吸附 dock。
- **点击标题栏右侧 dock 按钮 / 双击标题栏**：循环或切换 右 dock ↔ 左 dock ↔ 浮动。
- **Esc**：取消正在进行的拖动。
- **用滚轮 / 键盘 / 拖滚动条滚动对话**：高亮自动跟随；地图内滚动仅移动地图，不跳正文。

## 安装到 DSH profile

插件位于本仓库 `dsh-session-minimap/`。推荐用自带脚本（默认 desktop profile，幂等、先备份 `package.json`、在 `node_modules` 建 junction）：

```powershell
# 先预演，不写文件
node dsh-session-minimap/scripts/install.mjs --dry-run

# 安装到 desktop profile
node dsh-session-minimap/scripts/install.mjs --profile desktop

# 卸载
node dsh-session-minimap/scripts/install.mjs --profile desktop --uninstall
```

安装后**完全重启 DeepSeek Harness**（客户端 bundle 在启动时加载），打开任一有 2 轮以上对话的会话即可看到右侧“会话地图”。

手动安装等价步骤（以 desktop profile 为例）：

1. 编辑 `%USERPROFILE%\.dsh\profiles\desktop\package.json`：
   - `dependencies` 增加 `"dsh-session-minimap": "link:C:/Git-repo-AI/6_Dev/DSH_Plugin/dsh-session-minimap"`
   - `dsh.profile.bundles` 数组追加 `"dsh-session-minimap"`
2. 在 `%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-session-minimap` 建立指向本插件目录的 junction（或让 npm 按 link 依赖安装）。
3. 完全重启 DSH。

> 不想改真实 profile 时，可用 `dsh-session-minimap/test/isolated_dsh_e2e.mjs` 在临时 `DSH_HOME` 里验证，不会触碰真实 profile / 会话 / 设置。

## 工作原理（为什么不卡）

```
DSH Conversation DOM ([data-conversation-content] / [data-chat-flow] / [data-chat-turn])
        │  ResizeObserver + MutationObserver（防抖，仅结构/尺寸变化时重测）
        ▼
DOM Collector：分组每轮可见流节点 → content 坐标 top/bottom + prompt/response 预览 + [data-clock] 时间（缺失不虚构）
        │
        ▼
Layout Algorithm（纯函数）：groupTurnRects → layoutScopes（比例 + 最小高度 + 溢出）
        │
        ▼
Shadow DOM Overlay：scope verbose 块、起/尾边高亮按钮、YOU/REPLY 上下条、tooltip（时间/耗时）、active 高亮、viewport thumb、拖动/dock 状态机
        │  click → scrollTo(start-28 / end-vh+80)
        ▼
Transcript Scroller：scroll 事件仅 rAF 节流更新高亮/thumb，不重新扫描 DOM
```

- **无截图、无 canvas、无网络请求、无 prompt/tool/route 改动**；host 半部为空。时间只读取当前 DOM 文本（`[data-clock="start|end"]` 或 `time[datetime]`），不读 React fiber、不调 API、不编造。
- dock 状态保存在 `localStorage['dsh-session-minimap:dock']`（`{mode:'left'|'right'|'float',x,y}`），折叠偏好保存在 `dsh-session-minimap:collapsed`；读取时校验并回退/夹紧。
- 滚动时只用缓存的 scope/layout 做 O(轮次) 数值计算，不查 DOM；测量由 `ResizeObserver` / 防抖 `MutationObserver` 触发。
- 全部 UI 在 open shadow root 内，样式用宿主主题 CSS 变量并提供亮/暗回退；页面里只额外注入一条只作用于本插件标记属性的隐藏规则，不删除也不改他人的样式节点。
- 只对当前可见对话区的 `[data-chat-turn]` 节点测量；0 轮显示安静空态，1 轮正常渲染单个 scope；0/1 轮/畸形属性都不报错。
- 有未加载历史（宿主出现 `[data-chat-history]`）时**不隐藏**原生 turn rail，并在地图底部标注“仅已加载轮次”；只有全部已知轮次都已加载时才用语义地图替换原生 rail。
- 对宿主 DOM 的唯一写入：给活动对话内、不在 turn 内容中的原生 turn rail `nav` 加 `data-dsh-session-minimap-native-rail="1"`（配合只作用于该属性的全局样式隐藏）；卸载、无轮次或存在部分历史时移除。

## 测试

```powershell
cd dsh-session-minimap
npm test                                   # Node 单测：核心算法 + bundle 同源校验（42 tests：core 33 + bundle 9）
npm run check                              # node --check 两个入口
python test/browser_e2e.py --out ../specs/003-session-minimap-v2/evidence   # Playwright 夹具：103 项（v1 回归 53 + v2 50），含 200 轮压力、390px、时间戳、上下条、边缘高亮、折叠、拖动/dock 与截图
node test/isolated_dsh_e2e.mjs             # 隔离真实 DSH：真实模型两轮 + Playwright + 截图（runner 11/11 步，UI 25/25 项）
node scripts/verify-v2.mjs                 # 综合验收；故意失败：node scripts/verify-v2.mjs --negative
node scripts/build-client.mjs              # 修改 src/{core,client.runtime,client.css} 后重建 lib/client.js
```

当前验证结果与截图证据见 `specs/003-session-minimap-v2/evidence/`（v1 证据保留在 `specs/002-dsh-session-minimap/evidence/`）。

## 限制与注意

- **v0.2 只绘制当前 DOM 已加载的轮次**：DSH 对超长历史采用分页加载，未加载的更早轮次不会出现在地图上；宿主原来的全日志 `turnOutline` 投影尚未接入本插件（后续可将其作为未加载轮次的占位/分页跳转来源）。当宿主显示未加载历史标记 `[data-chat-history]` 时，插件保留原生 turn rail 作为到更早历史的入口，并在地图底部提示“仅已加载轮次”。
- **时间/耗时边界**：回复时间来自宿主 turn-tail 的 `[data-clock="end"]`（其容器文本可能含“用量 xx tok”前缀，插件提取其中时钟）；只有两侧均为纯 `HH:mm` 且差值在 0–24 小时内才显示耗时，跨天/带日期前缀不猜。
- **dock 范围**：仅左右边缘 dock + floating；不支持上下 dock、独立弹出窗口或跨显示器坐标记忆。
- **依赖宿主 DOM 属性**：`[data-conversation-content]`、`[data-chat-flow]`、`[data-chat-turn]`、`[data-composer-seat]` 与原生导轨的 `nav button[data-index]`。这些来自 DSH 0.2.2-rc.x 源码；宿主大版本改 DOM 后需同步调整选择器。
- **不修改宿主 React 树**，所以若宿主改变折叠/隐藏节点的渲染方式（继续使用 0 高度隐藏），仍能跳过不可见节点；若改为虚拟列表卸载节点，地图只反映已挂载轮次。
- 目前只在 Chromium（Playwright）与 Windows DSH Desktop/Web profile 验证；Firefox/Safari 未测。
- 真实 desktop profile 安装脚本默认只做备份与链接，不自动重启 DSH。
