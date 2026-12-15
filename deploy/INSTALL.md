# root 守护进程部署（插件要连接的「软件」）

插件通过 `127.0.0.1:48209` 连接 **root 守护进程**（`rootd-server`，运行后是 `/data/local/tmp/.mdns-helper`）。它**自身以 root 运行**（由 KernelSU / Magisk / APatch 授权、`su` 拉起或开机脚本启动），插件不依赖 Termux 运行它；Termux 只是在需要 `su` 时用来部署/刷新/重启它。

## 依赖检查（AI 先做）

把本目录的 `check.sh` 复制到 `/sdcard/Download/DSH-Go/rootd/check.sh` 后，用 root 执行 `sh /sdcard/Download/DSH-Go/rootd/check.sh`（Termux：`su -c 'sh /sdcard/Download/DSH-Go/rootd/check.sh'`），可一次检查 root 管理器、守护进程、48209 端口、文件、token、Termux。

1. **root 管理器**：KernelSU / Magisk / APatch 任一，且已给 DSH Go / 守护进程授权 root。
2. **root 守护进程**（本目录文件，插件要连的软件）：
   - `/data/local/tmp/.mdns-helper` 存在；`ps -A` 能看到 `.mdns-helper`；
   - 48209 在监听（`/proc/net/tcp` 里 `0100007F:BC51` 状态 `0A`）；
   - `/sdcard/Download/DSH-Go/rootd/` 里有 `rootd-server`、`refresh.sh`、`enabled`；
   - 开机脚本 `/data/adb/service.d/00dsh-rootd.sh` 存在。
   - 以上缺一 → 守护进程没装/没跑，按下面部署；插件工具会提示 “root 守护进程没有运行”。
3. **Termux**（包名 `com.termux`）：只在部署/刷新/恢复时需要 `su` 执行 `refresh.sh`。没装就告诉用户从 F-Droid（https://f-droid.org/packages/com.termux/）或 GitHub（https://github.com/termux/termux-app/releases）下载；**不要自动安装 root 管理器**（会解锁/刷机风险）。
4. **DSH Go**：本插件运行在 DSH Go 的引擎里（宿主 App），用户已在用。

## 超级用户授权

如果 root 管理器（KernelSU / Magisk / APatch）的「超级用户」列表里没有 DSH Go / Termux / 守护进程，或弹出了授权弹窗：

- 先让**用户自己**点「允许 / 永久允许」；
- 用户明确同意的话，AI 也可以用手机操控工具帮用户点「允许 / 永久允许」；
- 用户不同意就在应用里让用户自己操作（handoff）。不要点支付、登录、验证码类弹窗。

## A 通道自动部署（无需 Termux）

如果手机上有 **A 通道（Shizuku / Stellar 以 root 启动，uid 0）**，AI 可以直接自动部署，不需要 Termux：

1. 把本目录的 `rootd-server`、`00dsh-rootd.sh`、`refresh.sh`、`check.sh`、`install-a-channel.sh` 放到 `/sdcard/Download/DSH-Go/rootd/`。
2. 生成一个长随机 token，写入 `/sdcard/Download/DSH-Go/rootd/.token`（权限 600）；同一个 token 稍后写进插件配置的 `token`。
3. 通过 A 通道执行：
   ```sh
   sh /sdcard/Download/DSH-Go/rootd/install-a-channel.sh
   ```
   看到 `A_CHANNEL_INSTALL_OK` 就成功；脚本会安装 `/data/local/tmp/.mdns-helper`、写 `/data/local/tmp/.mdns-token`（600）、安装 `/data/adb/service.d/00dsh-rootd.sh`、启动守护进程、删除 `.token`、写 `enabled`。
4. 插件配置写回后重载/重启引擎；第一次 root 操作点信任卡。
5. 脚本只负责部署，不修改插件配置；API/template/connection 由 AI 用 `ask_user_question` 卡片询问后写回（API Key 不要通过卡片收集）。

**纯 ADB shell（uid 2000）且不能 `su` 不行**：它写不了 `/data/adb`、`/data/local/tmp`。如果 A 通道是 shell 但能执行 `su`（KernelSU 已授权），通过 A 通道执行 `su -c 'sh /sdcard/Download/DSH-Go/rootd/install-a-channel.sh'` 即可，仍然不需要 Termux。两者都不行时才用下面的 Termux `su` 部署步骤。

## 部署步骤（用户或 AI 指导）

本目录自带：`rootd-server`（aarch64 二进制）、`00dsh-rootd.sh`（开机脚本）、`refresh.sh`、`check.sh`、`install-a-channel.sh`。

1. 把 `rootd-server`、`refresh.sh` 放到 `/sdcard/Download/DSH-Go/rootd/`；确保 `/sdcard/Download/DSH-Go/rootd/enabled` 存在。
2. 把插件配置里的 `token` 写进 `/data/local/tmp/.mdns-token`（权限 600）；端口默认 48209（与插件 `port` 一致）。
3. 把 `00dsh-rootd.sh` 放到 `/data/adb/service.d/00dsh-rootd.sh`（权限 755）——开机自动拉起。
4. 在 Termux 执行：`su -c 'sh /sdcard/Download/DSH-Go/rootd/refresh.sh'`（或直接重启手机让开机脚本拉起）。
5. 验证：`ps -A -o PID,NAME,ARGS | grep mdns` 有进程；`cat /proc/net/tcp | grep BC51` 有 `0A`；再回插件里试 `android_root`。

**Termux 没装**：给用户上面的 F-Droid / GitHub 下载入口，让用户装好后再执行第 4 步；root 管理器授权弹窗由用户自己点。

> 注意：`refresh.sh` 的端口写死 48209；改插件 `port` 时把脚本里的 48209 一起改。`token` 必须与插件配置一致，否则守护进程会拒绝连接。
