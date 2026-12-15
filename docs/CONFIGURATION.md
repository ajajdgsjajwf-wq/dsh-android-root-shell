# 配置与首次使用

公开包内的 `cordis.patch.yml` 只带**安全默认值 + 占位 token**。真实 token/API key 不要提交到仓库；推荐在 DSH profile 的 `cordis.patch.yml` 里覆盖插件行的 `config`（匹配的覆盖会替换整份 config，所以请写全字段）。

## 1. 生成 token，写进 root 守护进程

```sh
# 在 Termux / root shell 里生成一个长随机串（示例；请自行保存）
head -c 32 /dev/urandom | base64 | tr -d '\n'
```

把同一个值写进 `/data/local/tmp/.mdns-token`（权限 600），并填到插件配置的 `token`：

```sh
su -c 'printf %s "把这里换成你的长随机串" > /data/local/tmp/.mdns-token; chmod 600 /data/local/tmp/.mdns-token'
```

守护进程端口默认 48209；如果改 `port`，同时改 `deploy/refresh.sh` 和 `deploy/00dsh-rootd.sh` 里的端口。

## 2. 在 profile 里覆盖配置（推荐）

在 `$DSH_HOME/profiles/web/cordis.patch.yml`（本机引擎通常在这里；其他 profile 用对应文件）追加：

```yaml
- id: android-root-shell
  name: dsh-android-root-shell
  config:
    port: 48209
    token: CHANGE_ME_TO_A_LONG_RANDOM_TOKEN
    allowBrickRisk: false          # strict: AI 高风险直接拒；true 时 strict 高风险改为普通卡
    reviewMode: strict             # strict / loose / none
    allowDirect: false             # false=只用卡片，封堵直连并移除 shim；true=卡片+直连
    reviewPort: 48210
    guestShims: true               # 仅 allowDirect=true 时安装
    timeoutMs: 299000
    maxOutputBytes: 4194304
    stateFile: /sdcard/Download/DSH-Go/rootd/enabled
    startTimeoutMs: 8000
    stopDaemonOnDisable: true
    aiReview:
      enabled: true
      baseUrl: https://api.deepseek.com
      apiKey: YOUR_API_KEY
      model: deepseek-flash        # 建议换比主模型更稳的模型
      timeoutMs: 8000
```

- `reviewMode: strict` 默认推荐；`loose` 下 AI 判高风险会弹普通卡让用户确认；`none` 不审 AI（扩大正则命中弹正则卡）。
- `aiReview.enabled: false` 或不填 API key：所有模板回退到**只用正则**（范围同 `none`）；strict/loose 砖类直接拒，其它正则命中弹正则卡。
- 若你**不改 profile**，也可以改已安装插件包里的 `cordis.patch.yml` 再重启；但更新插件会覆盖它。**不要提交带真实 key 的文件。**

## 3. 部署 root 守护进程

按 [deploy/INSTALL.md](../deploy/INSTALL.md) 操作；装好后运行 `deploy/check.sh` 检查：

```sh
# 把 deploy/check.sh 复制到 /sdcard/Download/DSH-Go/rootd/ 后：
su -c 'sh /sdcard/Download/DSH-Go/rootd/check.sh'
```

root 守护进程（`.mdns-helper`）**自身以 root 运行**，插件通过 `127.0.0.1:48209` 连接它并传给审查服务；Termux 只在部署/刷新/恢复时用来跑 `su`。如果 root 管理器弹超级用户授权，先让用户自己点允许；用户明确同意后 AI 才可用手机操控帮点。

## 4. 重启、信任、选择

- 改配置/模板/连接方式或更新插件后，**重启引擎**；第一次 root 操作会弹「插件已更改，是否信任」卡片。
- 告诉 AI 你的选择：① 是否接 AI API；② 三套模板选哪套；③ 只用卡片，还是卡片 + 直连（`allowDirect`）。
- 修改任何配置后指纹会变，需要重新确认信任卡。

## 安全提醒

- `token` 是本地逻辑端口口令；请用长随机值，不要用示例值，也不要提交到 Git。
- `apiKey` 只放本机配置；不要贴到聊天/issue/公开仓库。
- 支付保护是命令文本闸门，不是沙箱；详见 README「已知边界」。
