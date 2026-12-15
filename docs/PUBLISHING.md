# 发布清单（GitHub / npm / 酷安 / B站 / DSH Go 插件市场）

## 发布前必须由机主确认

- [ ] **真机验证**：重启引擎 → 过信任卡 → 跑 `deploy/check.sh`；验证 strict/loose/none、直连撞正则/loose 高风险卡、`allowDirect: false` 封堵；验证完再公开发布。
- [ ] 提供 **GitHub 用户名 / 仓库名**（默认 `dsh-android-root-shell`），替换所有 `<your-github-user>` 占位符（README/发布说明/包 metadata）。
- [ ] 提供 **npm 账号**（包名 `dsh-android-root-shell` 目前无占用）；发布前登录并确认 2FA。
- [ ] 确认作者署名 / 联系方式 / 许可证（当前 AGPL-3.0-only；若想换成 MIT，需要先重写/移除来自 `dsh-go-root` 的 PaymentGuard 规则代码并更新 NOTICE）。
- [ ] 确认公开包内的 `cordis.patch.yml` 是占位配置，**没有真实 token / API key**。

## GitHub

1. 把 `release/dsh-android-root-shell/` 作为仓库根（含 `.gitignore`、LICENSE、NOTICE、CHANGELOG、README、docs、test、deploy）。
2. `git init && git add . && git commit -m "release: dsh-android-root-shell v1.0.0"`，创建远程并 push main。
3. 打 tag `v1.0.0`；Release 正文可用 `docs/RELEASE_NOTES_1.0.0.md`（替换占位链接）。
4. 可附上 `dsh-android-root-shell-1.0.0.tgz` 作为 Release asset。

## npm

在 `release/dsh-android-root-shell/` 执行：

```sh
npm test
npm pack --dry-run   # 检查 files 与体积
npm publish          # 需要 npm login；包名必须未被占用
```

- 包名、`cordis.patch.yml` 的 `name` 都是 `dsh-android-root-shell`；`package.json` 不再 `private`。
- 记得把 `repository` / `homepage` / `bugs` 换成真实地址。
- 不要把带真实凭据的本地 `cordis.patch.yml` 发布出去；发布包里的是占位默认值。

## DSH Go 插件市场

- **本地导入（Android）**：`设置 › 插件 › 已安装 › 从本地导入` 选 `.tgz`（必须 `npm pack`，包声明 `dsh.bundle`；≤32MB 压缩 / ≤128MB 解压；仅 Android 本机引擎）。
- **DSH Go 市场（官方）**：`设置 › 插件 › 插件市场`，页面底部有 **提交插件** 入口；按页面要求提交（通常需 npm 包或仓库地址、描述、图标、截图等）。
- **社区目录**（DSH Market Pro / dshfind）： npm / Git 来源；发布到 npm 或 GitHub 后可被收录。
- 当前包已经声明 `dsh.bundle.patch`、`exports`（`./locale/*.json`、`./icon`）、locale 标题/描述；市场安装时会读取 `meta.title` / `meta.description`，详情页默认回退到 README。若提交需要预览图，再按 DSH 文档补充 `meta.detail` + `docs/DETAIL.md`。
- 市场对第三方插件有风险提示与免责声明；不要宣传为“绝对安全”，如实写明需 root、需用户授权、不是沙箱。

## 酷安 / B站

- 标题建议：`给 DSH Go 加一条可审查的 root 通道：Android root shell 插件 1.0.0`
- 正文可用 `docs/RELEASE_NOTES_1.0.0.md` 的「这一版能做什么 / 注意」；配图建议：功能列表、模板表、正则卡截图、部署检查截图。
- 发布时附上 GitHub / npm / 插件市场入口；明确说明需要 root 设备，风险自担。
- 酷安/B站是账号发布，需要机主自己登录上传；我可以先准备文案、图片与文件包。

## 我需要机主提供

1. GitHub 用户名（及仓库是否叫 `dsh-android-root-shell`）
2. npm 账号（用于 `npm publish`，或你自己执行一条命令）
3. 公开署名 / 联系方式（可只放 GitHub Issues）
4. 是否接受 AGPL-3.0-only（或要求换 MIT）
5. 酷安 / B站 账号发布由你操作；我提供文案、截图和文件。
