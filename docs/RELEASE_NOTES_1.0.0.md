# dsh-android-root-shell 1.0.0（2026-12-15）

把“给模型一条 Android root 命令通道”做成一个 **DSH Cordis 插件 + 独立 root 守护进程 + 必过审查服务**。

## 这一版能做什么

- `android_root` 工具直接跑 UID 0 命令；同时在 Ubuntu 里提供 `sudo` / `dsh-root` 体验 shim（可选）。
- **守护进程强制执行前审查**：工具、token 直连、shim 全走同一审查，连接不上/超时一律拒绝。
- 三套模板：
  - `strict`：砖类和 AI 高风险直接拒；AI 低风险走普通流程（命中正则不再多弹一次）。
  - `loose`：砖类直接拒；AI 高风险弹普通卡确认；AI 低风险走普通流程。
  - `none`：不审 AI，扩大正则范围，只有正则命中弹正则确认卡。
- 没接 AI 审查 API 时：所有模板回退为扩大正则审查，strict/loose 砖类直接拒、其它正则命中弹正则卡。
- 卡片：普通卡为允许一次 / 本轮默认同意 / 取消；`none` 的正则卡为允许一次正则 / 本轮皆允许正则 / 本轮不启用审查 / 取消。**strict/loose 不提供关闭审查的选项，不能关闭审查。**
- 直连 / shim 在 `none` 或无 AI 回退下撞正则时由插件直接弹正则卡；`loose` 下 AI 高风险直连弹普通卡。
- `allowDirect: false` 只用卡片并**封堵直连、移除 shim**；`true` 为卡片 + 直连。
- 支付保护恒开；信任卡；一次性审查票；审计日志；AI 返回 `brick` + `risk` 双维度。
- 给用户/AI 的引导：检查 root 守护进程、root 管理器、Termux；选 API、模板、连接方式；超级用户未授权时用户自己点，用户同意后 AI 可代点。
- **A 通道自动部署**：A 通道（Shizuku/Stellar root 启动）有 root 时，AI 可用 `deploy/install-a-channel.sh` 自动安装 root 守护进程，无需 Termux；配置选择用 `ask_user_question` 卡片询问。
- 插件包自带 `deploy/`（守护进程二进制、开机/刷新/检查脚本、部署文档）。

## 安装

- DSH Go：`设置 › 插件 › 插件市场` 搜索 `dsh-android-root-shell`；或把 `dsh-android-root-shell-1.0.0.tgz` 从**从本地导入**安装（Android）。
- 安装后**必须先改占位 token**并部署 root 守护进程（`deploy/INSTALL.md`）；建议再接 AI 审查 API。
- 配置说明：`docs/CONFIGURATION.md`。

## 注意

- 需要 KernelSU / Magisk / APatch 等 root 环境；安装 root 守护进程/开机脚本需要有 root 权限的设备。
- 这是**受用户授权**的 root 通道：AI 能执行 UID 0 命令；卡片与模板是安全边界，但不是沙箱。请自行评估设备风险；不要在存有重要支付/银行数据的设备上关闭审查。
- 不是 DSH Go 官方插件，也未获其背书；许可证 AGPL-3.0-only，致谢见 `NOTICE.md`。
- 同类思路已有其他项目（如 root 分支的 DSH Go、`dsh-root-bridge` 等）；本项目的特点是把审查放在独立守护进程里强制执行，并做成三模板 + 卡片/直连可选的 Cordis 插件。

## 链接

- GitHub：`https://github.com/<your-github-user>/dsh-android-root-shell`
- 问题反馈：`https://github.com/<your-github-user>/dsh-android-root-shell/issues`
