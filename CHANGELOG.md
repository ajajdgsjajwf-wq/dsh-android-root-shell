# Changelog

## v2.0.0 — 2026-12-19（重构正式版）

覆盖原 2.0 发布：

- 卡片加直连模式下普通低风险命令直接执行，不弹普通卡
- 高风险卡固定提供：允许一次 / 本轮允许 / 取消
- 自定义模板直接列出审查项，逐项开启或关闭；允许一次不可关闭
- rootd 子进程 stdout/stderr 改为 pipe，修复 settings/am 写入不生效
- AI 审查超时 4.5 秒，输出上限 400 tokens
- 只读命令本地快速路径，AI 缓存，审计记录 reviewMs 和 cmdMs
- 保留 strict / loose / none、砖类拒绝、支付保护、信任卡和审计
- B 通道独立可用，不再依赖 A 兜底

## v1.1.0 — 2026-12-19

- 卡片加直连模式下直接执行普通命令，不再弹普通卡片。
- 高风险卡片新增“允许一次”，选项为：允许一次 / 本轮允许 / 取消。
- 新增自定义模板：选择 `reviewMode: custom` 后，直接列出全部审查项，逐项开启或关闭，不再询问总开关。
- 自定义模板保存到 `~/.dsh/android-root-shell.custom.json`。
- 自定义模板审查项：AI 审查、正则审查、砖类拒绝、高风险审查、普通卡、高危卡、允许一次、本轮允许、支付保护、信任卡、AI 超时回退、本地快速路径、审计日志。
## v2.0.0 — 2026-12-19（插件 2.0 正式版）

首个正式版。保留既有安全审查、strict/loose/none 模板、AI brick/risk 审查、正则回退、支付保护、信任卡、审计日志和 rootd 部署方式。

包含 v1.1.0 的全部修复：

- 卡片加直连模式下，普通低风险命令直接执行；高风险命令使用“本轮允许”卡片
- 同一轮高风险授权可复用
- rootd 子进程 stdout/stderr 由 TCP socket 改为 pipe，修复 settings/am 写入不生效
- AI 审查超时 4.5 秒，输出上限 400 tokens
- 简单只读管道走本地快速路径，兼容绝对路径命令
- AI 结果缓存，审计记录 reviewMs 和 cmdMs

后续版本方向：

- 模块加插件形式
- 整体直观化，提供运行状态和审查统计面板
- 保留现有安全特性

## v1.1.0 — 2026-12-19（修复版）

### 1. 整体授权逻辑修复
- 卡片加直连模式 `allowDirect=true` 下，普通低风险命令不再弹普通卡片，直接执行。
- 高风险命令改为“本轮允许”卡片，不再使用“允许一次”作为主路径。
- 同一轮高风险授权会被记住，后续高风险命令不再重复弹卡片。
- 砖类仍然直接拒绝，支付保护仍然恒开；仅卡片模式保持原逻辑。

### 2. rootd 写入不生效修复
- 根因：rootd 把客户端 TCP socket 直接作为子进程 stdout/stderr，`settings`/`am` 在该环境下返回 `Failed transaction`，`content` 正常。
- 修复：子进程 stdout/stderr 改用 pipe，父进程读取 pipe 并转发给客户端。
- 验证：B 通道 `settings get`、`settings put`、`am`、`content` 均正常。

### 3. AI 审查过久修复
- AI 审查超时从 8 秒降到 4.5 秒。
- AI 输出上限从 200 恢复到 400，保持安全审查余量。
- 简单只读管道走本地快速路径，不调用 AI；绝对路径命令也兼容。
- AI 结果继续缓存；审计日志新增 `reviewMs` 和 `cmdMs`。
- AI 超时后回退本地正则，不阻塞命令。

## v1.0.0 — 2026-12-15（首个公开版）

### 架构
- 从最初的「Termux su 启动 root 守护进程」工具插件，演进为 **Cordis Host 插件 + 独立 C root 守护进程 + 本地审查服务** 三层结构。
- 守护进程（`rootd-server`，运行名 `.mdns-helper`）默认监听 `127.0.0.1:48209`，自身以 root 运行；开机脚本 `/data/adb/service.d/00dsh-rootd.sh` / `deploy/refresh.sh` 启动，`token` 文件鉴权。
- **守护进程在执行任何命令前必须请求插件审查服务**；`android_root` 工具、token 直连、`sudo`/`dsh-root` shim 全部走同一审查（fail-closed，连不上/超时/异常一律拒绝）。
- 工具路径在审查 + 用户确认后签发绑定命令的一次性审查票（120 秒、内存中，直连不能伪造/重放）。
- 插件代码或配置变更后需要「插件已更改」信任卡确认；未确认前所有路径拒绝。含审计日志 `~/.dsh/android-root-shell.log`。
- 守护进程修复：子进程继承监听 fd 的 FD_CLOEXEC 问题（先前 vfcsd 会继承 48209 端口）；单进程约束；审查超时保护。

### 审查模板与 AI
- 三套模板：`strict` / `loose` / `none`。
- AI 审查同时判断 `brick`（会不会无法开机）与 `risk`（严重危害）；早期版本所有模板砖类都直接拒绝，后调整为 **strict/loose 砖类直接拒绝、none 的砖类正则也走正则确认卡**。
- 正则规则分层：砖类（启动链、块设备、刷写等）与高风险（`rm/mv /data/adb`、`setprop persist.*`、`mount remount`、`setenforce`、`chmod/chown /system`、隐藏脚本等）；`none` 使用扩大范围（`settings put/delete`、`pm` 修改、`setprop`、`reboot`、`ksud/magisk`、`curl|sh`、`rm -rf /data`、写 `/data/system`、iptables、`am/cmd` 等）。
- **没有可用的 AI 审查时**：所有模板都退化为只用扩大后的正则审查（范围同 `none`）；strict/loose 的砖类仍直接拒绝，其它正则命中弹**正则确认卡**。
- **有 AI 时**：strict/loose 不再因为命中正则而让用户二次判断——砖类直接拒；strict 的 AI 高风险直接拒（`allowBrickRisk: true` 时改为普通卡）；loose 的 AI 高风险弹普通卡确认；AI 低风险走普通流程。AI 审查 API 不可用/超时/出错触发上述正则回退。

### 卡片与授权
- 新增**正则确认卡**（用于 `none` 与无 AI 回退）：显示触发的正规则名/原始正则，接入 AI 时显示 AI 风险详情；选项：**允许一次正则 / 本轮皆允许正则 / 取消**；**仅 `none` 额外有「本轮不启用审查」**（strict/loose 不提供）。
- **普通卡片**：**允许一次 / 本轮默认同意 / 取消**；「本轮默认同意」只对未撞砖、非 AI 高风险的普通命令有效；**strict/loose 没有关闭审查选项**。
- **本轮不启用审查（仅 `none`）**：本轮剩余正则确认跳过（包括砖类），支付保护仍生效；**strict/loose 不能关闭审查**。
- 直连/shim 撞正则（`none`/无 AI 回退）时由插件直接弹同一张正则卡；弹不出来则拒绝并提示改用工具。loose 下直连 AI 高风险也会弹普通卡（可取消）。
- 授权/授权集按对话 + 当前 turn 绑定，turn 结束自动失效；支付保护恒开（移植自 dsh-go-root Root 模式的 PaymentGuard，MIT 上游见 NOTICE）。

### 连接方式与引导
- 新增 `allowDirect`：`true` 为卡片 + 直连/自连（直连仍审查）；`false` 为**只用卡片**，封堵直连并在加载时移除 `sudo`/`dsh-root` shim。
- 新增 `guestShims`（Ubuntu 内 `/usr/local/bin/dsh-root`、`/usr/local/bin/sudo`、`/var/lib/dsh-root/bridge.json`），不本地执行，全部转发到守护进程审查。
- 新增给用户/给 AI 的教程、功能一览、工具描述指导：**超级用户授权处理**（用户自己点；用户明确同意后 AI 可用手机操控帮点）、**依赖软件自检**（root 守护进程 / root 管理器 / Termux）、**先接 AI API → 选三套模板 → 选连接方式**。
- 插件包内置 `deploy/rootd-server`、`00dsh-rootd.sh`、`refresh.sh`、`check.sh`、`install-a-channel.sh`、`INSTALL.md`；新增 **A 通道 root 自动部署**（无需 Termux）：AI 可用 A 通道运行 `install-a-channel.sh` 自动装守护进程；配置选择通过 `ask_user_question` 卡片询问（API 开关/模板/连接方式；API Key 不进卡片）。AI 可按说明帮用户部署 root 守护进程（含 Termux 下载入口、root 守护进程检查与超级用户弹窗），不自动安装 root 管理器。

### 文档、测试与发布
- README：功能 17 项、教程（依赖 → API → 模板 → 连接方式 → 使用 → 信任）、模板表、正则卡/普通卡、配置项、协议、审计、边界、部署。
- 新增 `deploy/INSTALL.md`、`deploy/check.sh` 与 `test/`（工具路径 mock、直连审查、风险规则、无 AI 回退）；`npm test` 可运行。
- 公共发布清理：剥除真实 token / API key 的示例配置、AGPL-3.0-only 许可证、NOTICE 致谢、安装/发布/公告草稿。

## v0.3 — 卡片与授权阶段（12 月 14–15 日）
- 引入正则确认卡（四选项，后调整为 strict/loose 不可关闭审查）、AI 风险展示；普通卡曾加入「本轮不启用审查」，后在 v1.0.0 移除；本轮 grant 管理器；直连/shim 卡片路径；`none` 扩大正则；无 AI 回退到扩大正则。

## v0.2 — 安全审查阶段（12 月 13–14 日）
- root 守护进程从“工具自行审批”演进为**执行前强审**，加入独立审查服务；三模板、AI 审查（brick + risk）、砖类硬拒绝、支付保护、体验 shim、正则规则收窄、信任卡/审计完善。

## v0.1 — 初版（2026-12-12）
- `android_root` Cordis 工具 + 由 Termux `su` 启动的本地 root 守护进程（127.0.0.1 + token）。
- 简单策略 `strict` / `moderate` / `loose`（strict 每条弹卡、moderate 只读放行、loose 全部放行）；卡片选项「允许一次 / 本轮允许 / 始终允许 / 拒绝」；本轮授权；审计日志；无审查服务、无 AI、无支付保护。
