# Android Root 插件 2.0 正式版（`dsh-android-root-shell`）

> 作者：Skyfield

> 演示视频（B站）：https://www.bilibili.com/video/BV1VLUGzhE5t

给模型一个 UID 0 的 Android 命令通道：Cordis 插件 + root 守护进程 + 本地审查服务。**守护进程在执行任何命令前都会向插件审查服务请求审查**——`android_root` 工具、token 直连、`sudo` / `dsh-root` shim 都绕不过去（连不上/超时/异常一律拒绝，fail-closed）。

> v2.0.0 正式版（2026-12-19）；许可证 AGPL-3.0-only，致谢见 [NOTICE.md](NOTICE.md)，完整变更见 [CHANGELOG.md](CHANGELOG.md)。

## 版本兼容

- 需要 **DSH 0.3.0-rc.1 及以上**（`engines.dsh: ^0.3.0-rc.1`），对应 **DSH Go 1.9 及以上 / 2.0**。
- **DSH Go 1.8.2 及更早** 使用 DSH 0.2.x 引擎（1.8.2 为 0.2.2-rc.1），插件管理器会报版本不兼容，**不能直接安装**。
- 如果安装时提示版本不兼容或加载失败，请把 **本插件的公开 `.tgz`** 交给你的 AI，让它按你的 DSH 版本适配插件接口、重新打包后再导入。**不要发送本机配置、API key 或 root token**。也可以先升级到 DSH Go 1.9+ 再安装。

## 安装（公开版）

- **DSH Go（Android）**：`设置 › 插件 › 插件市场` 搜索 `dsh-android-root-shell`；或把 `dsh-android-root-shell-2.0.0.tgz` 用 **从本地导入** 安装（仅 Android；必须是 `npm pack` 的 `.tgz`，包需声明 `dsh.bundle`）。
- 命令行/其他主机（发布到 npm 后）：`dsh plugin --profile web add dsh-android-root-shell`。
- 安装后先做三件事：
  1. **部署 root 守护进程**（[`deploy/INSTALL.md`](deploy/INSTALL.md)）。**有 root 的 A 通道（Shizuku/Stellar root 模式）时可由 AI 自动部署，不需要 Termux**：见下面「A 通道自动部署」。**公开包里的 token 是占位符**：必须换成长随机串，并让守护进程使用同一个值（`/data/local/tmp/.mdns-token`，600）。
  2. 建议接入 **AI 审查 API**（`aiReview.enabled: true` + `apiKey`）；不接也能用，会回退到扩大正则审查。
  3. 选模板（默认 `strict`）和连接方式（默认 `allowDirect: false` 只用卡片），重启引擎；第一次 root 操作过信任卡。
- 配置方法见 [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md)。**不要把真实 token/API key 提交到公开仓库。**

## 功能一览（逐项介绍）

1. **超级用户授权处理**：root 管理器（KernelSU/Magisk/APatch）没给超级用户或还挂着授权弹窗时，先让用户自己点「允许/永久允许」；用户明确同意的话，AI 也可用手机操控帮点；不允许则 handoff 给用户。
2. **依赖软件自检 + A 通道自动部署（无需 Termux）**：插件通过 `127.0.0.1:48209` 连接 **root 守护进程**（`rootd-server`，运行后是 `/data/local/tmp/.mdns-helper`，**自身以 root 运行**）。开始前检查它是否已安装/在跑（进程、端口 48209、`/data/adb/service.d/00dsh-rootd.sh`、`/sdcard/Download/DSH-Go/rootd/` 文件）。缺了时：**A 通道是 root（uid 0）→ 用 `deploy/install-a-channel.sh` 自动部署**；A 通道没有 root/不可用 → 按 `deploy/INSTALL.md` 用 Termux `su`（或别的 root shell）部署。插件包自带 `deploy/rootd-server`、`00dsh-rootd.sh`、`refresh.sh`、`check.sh`、`install-a-channel.sh`。Termux 只在没有 root A 通道时用于部署/刷新/恢复；没有就提供 F-Droid / GitHub 下载入口。root 管理器由用户自己授权，不自动安装。
3. **强制审查（fail-closed）**：root 守护进程执行任何命令前都向插件审查服务请求；`android_root` 工具、token 直连、`sudo`/`dsh-root` shim 都走同一条路；审查服务连不上/超时/异常一律拒绝。
4. **三套审查模板**：`strict`（砖类/AI 高风险直接拒；AI 低风险按普通流程；正则命中本身不再弹正则卡）、`loose`（砖类直接拒；AI 高风险弹普通卡确认；AI 低风险按普通流程）、`none`（不审 AI/风险，正则范围最大，只保留正则命中再确认）。**没接 AI 时** strict/loose 回退为扩大正则审查（撞正则弹正则卡，砖类仍直接拒）。
5. **AI 审查**：同时判断 `brick`（会不会导致无法开机）与 `risk`（严重危害）；砖类在 strict/loose 直接拒绝。strict 下 AI 高风险（非砖）直接拒（`allowBrickRisk:true` 时改为普通卡确认）；loose 下 AI 高风险弹普通卡确认。没接 API / 不可用时，所有模板退化为扩大后的正则审查（范围等同 `none`），撞正则弹正则确认卡。
6. **正则确认卡**（仅 `none`，以及没 AI 时 strict/loose 的回退）：列出触犯的正则（中文规则名 + 原始正则）；有 AI 时再列 AI 风险详情；选项：**允许一次正则 / 本轮皆允许正则 / 取消**；**只有 `none` 多一个 `本轮不启用审查`**（strict/loose 不能关闭审查）。工具、直连、shim 都会弹。
7. **普通确认卡**（strict/loose）：**允许一次 / 本轮默认同意 / 取消**（高风险命令只有允许一次 / 取消）；**没有关闭审查选项**；`本轮默认同意` 只对普通命令有效，AI 审查仍然运行。
8. **本轮皆允许正则**（正则卡选项）：本轮后续正则命中不再询问；严格/宽松下砖类仍拒绝；无模板下正则命中直接放行。
9. **本轮不启用审查（仅 `none`）**：只有 `none` 的正则确认卡提供；选中后本轮后续正则确认全部跳过（**含砖类**），支付保护仍生效。**strict/loose 里没有这个选项，也不允许关闭审查**。
10. **直连 / 自连**：token 直连（`rootd` 协议）、`sudo`、`dsh-root`（`exec/read/write/list/stat/info`）；都走审查；`none` / 无 AI 回退下撞正则时插件直接弹正则卡，`loose` 下 AI 高风险弹普通卡。
11. **连接方式选择（`allowDirect`）**：让用户选「卡片」或「卡片 + 自连」；选**卡片**（`allowDirect: false`）时**封堵自连**：token 直连被拒、不安装（并移除）`sudo`/`dsh-root` shim，只能用 `android_root` 工具；选**卡片 + 自连**（`true`）时直连/shim 可用，但同样过审查。
12. **砖类自动拒绝（strict/loose）**：正则砖类（写块设备、格式化、刷写/擦除分区、写/删 `/system` `/boot` `/init`、改 verity、`magisk --install`、`insmod/rmmod`、启停关键服务）或 AI 判 `brick` → 直接拒绝，不受风险度和 `allowBrickRisk` 影响；`none` 下砖类正则命中走正则确认卡（不自动拒）。
13. **支付保护（恒开）**：支付/银行类包名、数据路径、整树读取一律拒绝；`ls`/`du`/`stat`/`find`（无 `-exec/-delete`）等元数据命令放行。
14. **信任卡**：插件代码或设置（模板 / 连接方式 / API / 开关等）变化后，第一次 root 操作弹「插件已更改，是否信任」；未确认前工具/直连都拒绝。
15. **一次性审查票**：工具路径在审查 + 用户确认后于内存签发绑定命令的票（120 秒、一次性）；直连无法伪造/重放。
16. **审计日志**：`~/.dsh/android-root-shell.log` 记录工具/直连、审查结论、卡片决定、来源、退出码。
17. **工具与 shim**：`android_root` 工具；`dsh-root exec/read/write/list/stat/info`、`sudo`。

## 给用户 / 给 AI 的使用教程（先看这里）

0. **先检查依赖软件**（插件要连的 root 守护进程 + root 管理器 + Termux）：
   - **超级用户授权**：如果 root 管理器（KernelSU/Magisk/APatch）的「超级用户」里还没放行（DSH Go / Termux / 守护进程没出现在列表里，或还挂着授权弹窗）→ 先让用户自己点「允许 / 永久允许」；**用户明确同意的话，AI 也可以用手机操控帮用户点**；用户不同意就让用户自己来。不要点支付、登录、验证码类弹窗。
   - 插件连的是 **root 守护进程**（`rootd-server` / `.mdns-helper`，`127.0.0.1:48209`，**自己以 root 跑**；不是 Termux）。检查：进程在不在、48209 是否监听、`/data/adb/service.d/00dsh-rootd.sh` 和 `/sdcard/Download/DSH-Go/rootd/` 是否存在。
   - 缺了 → **优先检查 A 通道**（Shizuku/Stellar 以 root 启动，uid 0）：有 root 时 AI 用 `deploy/install-a-channel.sh` 自动部署（不需要 Termux）；A 通道没有 root/不可用 → 按 [`deploy/INSTALL.md`](deploy/INSTALL.md) 用 Termux `su` 部署（Termux 没装就给 F-Droid / GitHub 下载入口，**不自动安装 root 管理器**）。把 `deploy/check.sh` 复制到 `/sdcard/Download/DSH-Go/rootd/` 后，`su -c 'sh /sdcard/Download/DSH-Go/rootd/check.sh'` 可一键检查。
   - root 管理器用 KernelSU / Magisk / APatch（授权 root）；
   - **Termux** 只在没有 root A 通道时用于部署/刷新/恢复；运行时不需要它；没装就给 F-Droid / GitHub 下载入口。
1. **先接 AI 审查 API**（`config.aiReview`：OpenAI 兼容的 `baseUrl` / `apiKey` / `model`，推荐用比主模型更稳的模型）。
   - **接了**：审查 = 正则 + AI 风险详情。砖类（正则或 AI 判定会破坏启动链）直接拒绝；撞正则的卡片同时列出**触犯的正则**和 **AI 风险**。
   - **没接或不可用**：所有模板都退化为**只用正则审查**，而且正则范围扩大到和 `none` 一样（`settings put`、`pm uninstall`、`setprop`、`reboot`、`ksud/magisk`、`curl|sh` 等系统修改类都算命中）；卡片只显示命中的正则文本，没有 AI 风险。砖类与支付保护仍然生效。
2. **再选模板**（`config.reviewMode`，四选一，`custom` 为自定义）：
   - `strict`（默认，推荐大多数人）：砖类/AI 高风险直接拒；AI 低风险按普通流程（不因为正则多弹卡）；
   - `loose`：砖类直接拒；AI 高风险弹普通卡确认（更宽松）；AI 低风险按普通流程；
   - `none`：不审 AI/风险，正则范围最大；只有正则命中需要再确认一次。
   - **没接 AI** 时：strict/loose 都退化为扩大正则审查，撞正则弹正则卡（砖类仍直接拒）。
3. **再选连接方式**（`config.allowDirect`）：
   - `false` → **只用卡片**：token 直连、`sudo`/`dsh-root` 全部封堵（shim 会被移除），只能用 `android_root` 工具（带卡片）；
   - `true` → **卡片 + 直连/自连**：直连和 shim 也可用，但同样过审查；`none` / 无 AI 回退下撞正则直接弹正则卡，`loose` 下 AI 高风险弹普通卡（弹不出来才拒绝并提示改用工具）。
4. 然后用 root 通道（`android_root` 工具；若允许直连则还可用 Ubuntu 里的 `sudo` / `dsh-root`）；直连/sudo 撞正则时同样弹正则确认卡，用户必须手动点一次。
5. 模板 / 连接方式切换或插件更新后，第一次 root 操作会弹「插件已更改，是否信任」卡片。

> 一句话给 AI：**先检查依赖软件——插件要连的是 root 守护进程（rootd-server，48209，自己有 root）；A 通道有 root 就按 deploy/INSTALL.md 的 A 通道流程自动部署（无需 Termux），否则用 Termux su；配置选择用 ask_user_question 卡片问（API 开关 / 模板 / 连接方式），API Key 不进卡片；root 管理器没给超级用户就先让用户自己点允许，用户明确同意时 AI 可用手机操控帮点。之后 root 命令按当前模板 + 卡片规则执行。**

## A 通道自动部署（无 Termux）

前提：A 通道（Shizuku / Stellar）是 **root 启动**（`uid 0`），或 A 通道本身是 shell 但能执行 `su`（如 KernelSU 已授权的 A 通道）。纯 ADB shell（`uid 2000`、不能 `su`）写不了 `/data/adb`、`/data/local/tmp`，不能自动部署。

如果 A 通道是 shell 但 `su` 可用，AI 通过同一 A 通道执行 `su -c 'sh /sdcard/Download/DSH-Go/rootd/install-a-channel.sh'` 即可；命令确认由用户在 A 通道弹窗点。

AI 在 root 守护进程缺失时可以这样做：

1. 把插件包 `deploy/` 里的 `rootd-server`、`00dsh-rootd.sh`（以及 `refresh.sh`、`check.sh`）复制到 `/sdcard/Download/DSH-Go/rootd/`。
2. 生成随机 token，写入 `/sdcard/Download/DSH-Go/rootd/.token`（权限 600），并把同一个 token 写进插件配置的 `token`。
3. 通过 A 通道执行：
   ```sh
   sh /sdcard/Download/DSH-Go/rootd/install-a-channel.sh
   ```
   看到 `A_CHANNEL_INSTALL_OK ...` 即成功。脚本会：安装 `/data/local/tmp/.mdns-helper`、写 `/data/local/tmp/.mdns-token`（600）、安装 `/data/adb/service.d/00dsh-rootd.sh`、重启守护进程、删除临时 `.token`、写 `enabled`。
4. 把配置（token / AI 审查 / 模板 / 连接方式）写回插件并重载或重启引擎；首次 root 调用会弹「插件已更改」信任卡。
5. 用户需要点：**A 通道命令确认**、配置卡片、可能出现的超级用户授权、信任卡。AI 不能替用户点这些。

配置卡片由 AI 用 `ask_user_question` 询问：是否启用 AI 审查 API、三套模板选哪套、连接方式「只用卡片 / 卡片 + 直连」。**不要用卡片收集 API Key**：API Key 要提前保存在配置里或让用户单独填入；也可以选“不接 API”，回退到扩大正则审查后照样能完成验证。

## 审查模板（`reviewMode`）

| 模板 | 工具路径 | 直连 / shim |
| --- | --- | --- |
| `strict`（默认） | **砖类（正则/AI）→ 直接拒**；**AI 高风险（非砖）→ 直接拒**（`allowBrickRisk:true` 时改为普通卡确认）；AI 低风险 → 普通流程（命中正则也不再弹正则卡）；**没 AI 时**回退扩大正则，撞正则弹正则卡 | 砖类/AI 高风险 → 拒绝并提示改用工具；AI 低风险 → 放行（不弹正则卡）；**没 AI 时**撞正则弹正则卡 |
| `loose` | 砖类 → 直接拒；**AI 高风险（非砖）→ 普通卡确认**（允许一次 / 取消）；AI 低风险 → 普通流程（不弹正则卡）；**没 AI 时**回退扩大正则，撞正则弹正则卡 | 砖类 → 拒绝；AI 高风险 → 直接弹普通卡确认；AI 低风险 → 放行；**没 AI 时**撞正则弹正则卡 |
| `custom` | 选择后直接列出全部审查项，逐项开启或关闭；允许一次固定保留，配置保存在 `~/.dsh/android-root-shell.custom.json` |
| `none` | 不审 AI/风险、默认不弹卡；**正则范围扩大**（settings put、pm、setprop、reboot、ksud/magisk、curl|sh 等系统修改类）；**唯一限制：正则命中 → 正则确认卡**（不定为砖直接拒） | 正则命中 → 同一张正则确认卡；未命中 → 放行 |

**说明：有了 AI 后，strict/loose 不再因为“命中正则”让用户再判一次**：正则只负责砖类和兜底；是否安全由 AI 判定——太离谱（砖类/AI 高风险）直接拒，没事的（AI 低风险）走普通卡片或直接放行。只有 `none` 和“没接 AI”的回退才用正则确认卡。

**正则确认卡（`none`、没 AI 时的 strict/loose 回退；工具 / 直连 / shim 都会出）**

- 卡片上写清 **触犯的正则**（中文规则名 + 原始正则）；接了 AI 审查时再列 **AI 风险**详情；没接 API 时只显示正则内容。
- 选项：**允许一次正则 / 本轮皆允许正则 / 取消**；**仅 `none` 多一个「本轮不启用审查」**（strict/loose 不提供、不能关闭审查）。
  - 允许一次正则：只放行这一条；
  - 本轮皆允许正则：本轮剩下的 root 命令即使命中正则也不再询问（严格/宽松下砖类仍直接拒；无模板下正则命中都放行）；
  - 本轮不启用审查（仅 `none`）：本轮剩下的正则确认全部跳过（含砖类；**支付保护仍拦截**）；
  - 取消：不执行。
- **直连 / `sudo` shim 撞正则时由插件直接弹这张卡**（用上一个活跃 root 对话 / 唯一的 root 对话）；弹不出来（没有活跃对话、超时、取消）则拒绝，并提示改用 `android_root` 工具再执行同一条命令弹卡确认。用户必须手动点卡片，不能跳过。
- **普通卡片**（包括 strict/loose 下 AI 判低风险的正则命中命令）保留「允许一次 / 本轮默认同意 / 取消」；**没有关闭审查选项**；`本轮默认同意` 只对未撞砖、非 AI 高风险的普通命令生效（strict 的 AI 高风险直接拒；loose 的 AI 高风险用高风险普通卡，不提供本轮默认同意）。strict/loose 始终运行审查，不能关闭。

**strict/loose 的硬规则：**

- **可能导致不开机 → 直接拒绝，不论风险度**：正则的砖类规则（写块设备、格式化、刷写 boot/vbmeta/super/分区表、删除/覆盖 `/system` `/boot` `/init` 等启动链、改 verity、`magisk --install`、`insmod/rmmod`、停关键服务）或 AI 判定 `brick=true`，一律拒绝；不听 `allowBrickRisk`，不给卡片，不提供放行选项。**（`none` 模板例外：砖类正则也归入正则门，命中后弹正则确认卡。）**

  **正则范围**：砖类只保留真正会破坏启动链的（写块设备、格式化、刷写/擦除分区、写或删 `/system` `/boot` `/init`、改 verity、`magisk --install`、`insmod/rmmod`、启停关键服务等）。`rm/mv /data/adb/...`、`mount -o remount`、`setenforce`、`chmod/chown /system`、`setprop persist.*` 是高风险（走普通/正则确认卡），不是砖。AI 对 `/data/adb` 下单个模块/自定义数据的删除不算砖，只有整个 `/data/adb` 或 `/data/adb/modules` 算高风险。`none` 模板另外把系统修改类（settings put/delete、pm 修改、setprop、reboot、ksud/magisk 模块、curl|sh、rm -rf /data、写入 /data/system|/data/misc、iptables、am/cmd 控制等）纳入正则门。
- **支付保护（恒开，移植自 dsh-go-root Root 模式）**：支付/银行类 App 的包名、`/data/data/<包>`、`/data/user/0/<包>`、`/data/app/<包>-*` 等路径、以及 `cp -r /data/data` / `tar` / `grep -r` / `find -exec cat` 这类整树读取一律拒绝；`ls`/`du`/`stat`/`find`（无 `-exec/-delete`）等只看元数据的命令放行。它在 `strict`/`loose`/`none` 都生效，和审查模板无关（`与 fork 的“恒开”一致`）。

`allowBrickRisk`（默认 `false`）：**strict** 下 AI 判高风险（非砖）直接拒；设为 `true` 后改为普通卡逐条确认。**loose** 下 AI 判高风险总是弹普通卡确认（不受此项影响）。砖类和支付保护永远不能由它放行；`none` 下砖类正则仍按正则确认卡处理。

用户可在 `cordis.patch.yml` 的 `config.reviewMode` 切换模板；切换后是**新指纹**，第一次 root 操作会弹「插件已更改，是否信任」卡片；未确认信任前直连/shim 都会被拒绝。

## 体验 shim（`guestShims: true`，默认开）

插件加载时在 Ubuntu 里安装：

- `/usr/local/bin/dsh-root`：`dsh-root exec <命令>`、`read/list/write/stat <路径>`、`info`
- `/usr/local/bin/sudo`：`sudo <命令>` → `dsh-root exec`
- `/var/lib/dsh-root/bridge.json`（0600）：守护进程端口与 token

**只在 `allowDirect: true` 且 `guestShims: true` 时安装**；`allowDirect: false`（只用卡片）时不安装并移除已有的 shim，直连在审查服务里也被拒绝。

**它们不本地执行任何东西**，全部转发给守护进程 → 同一套审查服务（含支付保护、砖类拒绝、正则确认卡）。所以 `sudo` 也绕不过审查；直连/shim 命中正则时由插件直接弹正则确认卡（弹不出来才拒绝并提示用 `android_root` 工具）。不改动系统的 `/usr/bin/su`；如果 `/usr/local/bin/{dsh-root,sudo}` 已存在且不是本插件写的，会跳过安装并记日志。插件停用时移除自己写的 shim。

## 配置项

- `port` / `token`：守护进程 loopback 端口与口令。
- `reviewMode`：`strict` / `loose` / `none`；`allowDirect`：`true` = 卡片 + 直连/自连（直连仍审查），`false` = 只用卡片，**封堵直连并移除 shim**。
- `reviewPort`：审查服务端口（默认 48210；守护进程用 `DSH_ROOTD_REVIEW_PORT` 覆盖）。
- `allowBrickRisk`：默认 false（只影响非砖高风险，砖类永远拒绝）。
- `guestShims`：默认 true。
- `aiReview`：OpenAI 兼容接口；输出 `{"brick":bool,"risk":"high"|"none","reason":"..."}`；**建议用比主模型更稳的模型**（示例 `deepseek-flash`）。不可用时所有模板退化为扩大正则审查；strict/loose 砖类直接拒、其它正则命中弹正则卡；卡片只显示正则命中。

## 协议

- 守护进程 → 客户端（`rootd.js`）：`<token>\n[ref <一次性审查票>\n]<base64(command)>\n`
- 守护进程 → 审查服务（`review-service.js`）：`<token>\n<ref 或空>\n<base64(command)>\n` → `ALLOW` / `DENY <原因>`
- 审查票由工具路径在审查+确认后于内存中签发，绑定命令、120 秒、一次性；直连/shim 拿不到，不能伪造。`echo __DSH_ROOTD_READY__` 仅用于探活，无副作用。

## 审计

`~/.dsh/android-root-shell.log`：工具路径记 `mode`、`brick`、审查结论、reviewedBy、卡片决定、退出码；直连/shim 记 `source: direct`、`direct-allow`/`direct-deny`、`brick`、审查者与原因；另有 `payment-deny`、`brick-deny`、`risk-deny`。

## 已知边界

- 审查服务与 AI 同机同权限；硬边界是“拿 token 不能绕过审查”。能改插件代码/杀进程/占端口/自建审查服务的程序不在防护范围内（插件指纹信任卡与审计会暴露）。
- 支付保护是命令/路径文本闸门，不是沙箱（能自己写 C 调 `openat` 的模型可绕过）；`none` 模板除支付保护与正则门之外不做审查，用户在正则卡上确认后命令会执行。`本轮不启用审查` **只在 `none` 提供**，本轮内跳过后续正则确认（含砖类），支付保护仍然生效；strict/loose 没有任何关闭审查的入口。
- 守护进程只在引擎监听 3080 且插件 `enabled` 标记存在时有效。

## 开发与测试

- 依赖：Node.js 18+（仅用内置模块）；Android 侧需要 KernelSU/Magisk/APatch 授权 root。
- 测试：`npm test`（`test/` 下用 mock root 守护进程 + mock AI 审查覆盖 strict/loose/none 工具路径、直连审查、无 AI 回退、风险规则、支付保护）。
- root 守护进程源码：`daemon/rootd-server.c`，预编译 aarch64 二进制在 `daemon/rootd-server` 与 `deploy/rootd-server`；刷新脚本 `deploy/refresh.sh`。
- 改动 `index.js` / 审查相关文件 / 配置后，重启引擎后第一次 root 操作需过「插件已更改」信任卡；守护进程协议未变（`token\n[ref]\nbase64\n`），无需重新编译守护进程。

## 许可与致谢

- 项目许可证：**AGPL-3.0-only**，见 [LICENSE](LICENSE)。
- 支付保护/root 集成思路来自 `dsh-go-root`；上游 PaymentGuard 为 MIT；详见 [NOTICE.md](NOTICE.md)。
- 本项目不是 DSH Go 官方项目，也未获得其背书。发布到 DSH Go 插件市场前请遵守该市场的提交与免责声明要求。
