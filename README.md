# OneDrive Stream for IINA

一个 IINA 插件（IINA 1.4+，已在 1.5.0 上验证）：在 IINA 里直接浏览你的 OneDrive 网盘并流式播放里面的影片——**登录后看网盘目录、点击文件即播、可拖动进度**；也继续支持 OneDrive 分享链接。

## 功能

窗口顶部有两个标签页：

### 1. 我的 OneDrive（登录账号 → 浏览网盘 → 点击播放）

- 自动识别本机 **rclone** 里已登录的 OneDrive 账号（例如 `r-onedrive:`），不需要重新登录；多个账号可在顶部下拉框切换。
- 顶部显示账号名与容量占用（如 `已用 120 GB / 1.00 TB`）。
- 像文件管理器一样浏览：面包屑导航（`我的 OneDrive › media › Films`）、文件夹优先排序、视频/音频/图片优先、显示文件大小、刷新、加载更多（分页）。
- **点击视频 / 音频 / 图片文件** → 插件现取一个 OneDrive 直链交给 IINA 播放（支持拖动进度）；新窗口标题显示文件名。
- 没配置过 rclone 也能用：点 **登录 OneDrive**（或右上角 **＋账号**）→ 自动打开浏览器 → 登录 Microsoft 账号并授权 → 自动保存到 rclone 配置并刷新列表。登录凭据由 rclone 保存在本机，插件不接触密码。
- 没安装 rclone 时，窗口会给出安装指引。

### 2. 分享链接

- 粘贴 `1drv.ms` 等 OneDrive 分享链接 → 文件卡片点播放；文件夹链接可浏览并点播。
- 也可以把分享链接直接拖进 IINA、用「打开 URL…」或 `iina-cli "<链接>"`，主入口的 `on_load` 钩子会自动解析并播放。

## 前置要求

- IINA 1.4+（已验证 1.5.0）
- **我的 OneDrive** 模式需要本机装有 `rclone`（`brew install rclone`）并至少登录过一个 OneDrive 账号（已有配置直接复用；没有可在插件窗口里点「登录 OneDrive」）。
  - 插件会在 `/opt/homebrew/bin/rclone`、`/usr/local/bin/rclone`、`~/.local/bin/rclone`、`~/bin/rclone` 以及 PATH 中查找 rclone。
  - 已有 rclone 配置路径会自动探测：`~/.config/rclone/rclone.conf`、`~/Library/Application Support/rclone/rclone.conf`、`~/.rclone.conf`。

## 安装

以下方式任选其一（安装后请完全退出并重启 IINA）：

1. **下载预编译包（推荐）**：到 [Releases](https://github.com/tmdarc/iina-onedrive/releases) 下载最新的 `iina-onedrive-stream-<版本>.iinaplgz`，双击后按 IINA 提示安装并启用。
2. **从 GitHub 安装**：IINA → 设置 → 插件 → Install from GitHub，输入 `tmdarc/iina-onedrive`。
3. **本地打包安装**：克隆本仓库后，在仓库目录执行：
   ```sh
   /Applications/IINA.app/Contents/MacOS/iina-plugin pack .
   ```
   然后双击生成的 `.iinaplgz` 文件按提示安装并启用。
4. **开发模式**：克隆后在仓库目录执行 `iina-plugin link .`，再到 IINA「设置 → 插件」里勾选启用。

## 使用

1. 重启 IINA → 菜单 **Plugin → OneDrive Stream: Open Link…**（⌘⇧O）打开窗口。
2. 默认在 **我的 OneDrive** 标签页：看到你的网盘目录 → 点文件夹进入 → 点视频文件播放。
3. 想换账号 / 加账号：顶部下拉框切换，或点 **＋账号** 走一次浏览器登录。

## 支持范围与限制

| 场景 | 支持情况 |
|---|---|
| 个人版 / 商业版 OneDrive 自己的文件（通过 rclone 登录 + Microsoft Graph） | ✅ 浏览 + 直链流式播放 + 拖动进度 |
| 在插件窗口内登录新账号（rclone authorize 流程，最多等待 5 分钟） | ✅ 自动打开浏览器、自动保存配置；失败时给出提示 |
| 文件夹内视频/音频/图片 | ✅ 点击播放（其他类型文件会列出但不能直接播放） |
| Personal Vault 等受保护文件夹 | ❌ 接口会返回无权限，窗口显示错误提示 |
| 已登录凭据过期 | 插件会自动调用 `rclone about` 让 rclone 刷新并写回配置；刷新失败会提示运行 `rclone config reconnect <remote>:` |
| 分享链接（1drv.ms 文件/文件夹） | ✅ 完整支持（匿名接口） |
| OneDrive 商业版 / SharePoint 分享链接 | ⚠️ 单文件实验性直链；文件夹链接不支持 |
| 需要登录的分享链接（“特定人员可查看”） | ❌ 不支持；请改为“任何拥有链接的人都可以查看” |

其他注意点：

- **直链有效期约 1 小时**：Graph / 匿名接口返回的播放直链带 `tempauth`，每次点击文件时现取，正常连续播放没问题；若暂停很久或超过 1 小时后再拖动，重新点一下播放即可。
- **依赖 rclone**：自有账号模式完全复用 rclone 的 OAuth（登录、刷新、令牌轮换都由 rclone 处理，插件只读取当前 access token 并调用 `graph.microsoft.com`），因此不需要自己申请 Azure 应用、也不会破坏 rclone 的登录状态。
- **IINA 子进程环境为空**：IINA 的 `utils.exec` 启动子进程时不带 `HOME`/`PATH`，所以插件调用 rclone 时都显式传绝对路径和 `--config <rclone.conf>`，否则 rclone 会找不到配置。
- **隐私**：只访问 `graph.microsoft.com`、`api-badgerp.svc.ms`、`my.microsoftpersonalcontent.com` 三个域名；分享链接与账号信息不落盘，`debug.log` 只记录步骤和状态码（不记录链接、不记录令牌）。
- 分享链接匿名接口是 OneDrive 网页端内部接口，并非微软公开承诺的 API，未来可能变化。

## 工作原理

**我的 OneDrive（src/graph.js + src/global.js）**

1. `rclone --config <cfg> config dump` 读取 rclone 中 `type=onedrive` 的 remote 及其 token（access_token / expiry）。
2. `rclone about <remote>:` 在临近过期时触发 rclone 刷新令牌（并写回它自己的配置），再重新读取。
3. 用 `Authorization: Bearer <access_token>` 调用 Microsoft Graph：
   - `GET /me/drive?$select=driveType,quota,owner`：账号类型、容量、用户名；
   - `GET /me/drive/root/children` 或 `/me/drive/items/{id}/children`：列目录（`$top=200`，`@odata.nextLink` 分页）；
   - `GET /me/drive/items/{id}?select=id,name,size,@microsoft.graph.downloadUrl`：点击播放时现取直链（注意这里用 `select=` 而不是 `$select=`，后者不会返回该注解字段）。
4. 直链交给 `global.createPlayerInstance({ url, label: 文件名 })` 在 IINA 新窗口播放；创建窗口必须切回主线程（`setTimeout(..., 0)`），否则 IINA 会在 HTTP 回调线程里建窗口而崩溃。
5. 登录新账号：`rclone --config <cfg> authorize onedrive --auth-no-open-browser`（外层 `/bin/sh` 带 5 分钟超时），从输出中提取 `http://127.0.0.1:53682/auth?...` 用默认浏览器打开，完成后解析 token JSON，探测 driveType，再用 `rclone config create <name> onedrive drive_type <personal|business> token '<json>' --non-interactive` 写入配置。

**分享链接（src/onedrive.js + src/main.js）**

1. `POST api-badgerp.svc.ms/v1.0/token` 获取匿名 badger 令牌（内存缓存至 JWT 过期前）。
2. 分享链接 base64url 编码成 `u!<encoded>`，调用 `my.microsoftpersonalcontent.com/_api/v2.0/shares/u!<encoded>/driveitem`（`Prefer: autoredeem`）拿条目信息 / 文件夹树。
3. 播放前用 `.../drives/{driveId}/items/{itemId}?select=@content.downloadUrl` 现取直链交给 mpv。
4. 主入口通过 `mpv.addHook("on_load", ...)` 把直接打开的 OneDrive 分享链接改写成直链。

## 文件结构

```
iina-onedrive-stream/
├── Info.json          # 插件清单（入口、权限、允许访问的域名）
├── src/
│   ├── graph.js       # 自有 OneDrive：rclone 账号/令牌、Graph 列目录、取直链、登录流程
│   ├── onedrive.js    # 分享链接解析 / 文件夹列表 / 直链获取
│   ├── main.js        # 主入口：on_load 钩子，拦截直接打开的 OneDrive 链接
│   └── global.js      # 全局入口：菜单项、窗口通信、创建播放器
└── ui/
    └── browser.html   # 窗口界面（我的 OneDrive 文件浏览器 + 分享链接）
```

## 排错

- 插件数据目录：`~/Library/Application Support/com.colliderli.iina/plugins/.data/com.onedrive-stream.iina/`，`debug.log` 记录了关键步骤（`driveInit`、`rclone: config dump`、`graph: status`、`driveList`、`drivePlay`、`webview resolve` 等），排查时先看它。
- 窗口提示「OneDrive 登录凭据已失效」：在终端运行 `rclone config reconnect <remote>:` 重新登录，或在插件里点「＋账号」重新添加。
- 窗口提示「未检测到 rclone」：在终端运行 `brew install rclone`，或确认 rclone 安装在常见目录后点「重新检测」。
- 播放失败：多为直链过期或该文件不是可播放媒体；重新点击文件即可获取新直链。
- 修改插件代码后需**完全退出并重启 IINA** 才生效。

## 卸载

IINA → 设置 → 插件 → 选中 OneDrive Stream → 卸载（或删除插件目录下 `com.onedrive-stream.iina.iinaplugin` 及对应 `PluginEnabled.com.onedrive-stream.iina` 配置），然后重启 IINA。
