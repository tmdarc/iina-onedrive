// Own-account OneDrive access through Microsoft Graph, reusing the user's
// existing rclone OneDrive login. rclone stays responsible for OAuth (login,
// token refresh, token storage); this module only reads the current token via
// `rclone config dump` and talks to Microsoft Graph with it.

const GRAPH = "https://graph.microsoft.com/v1.0";

const VIDEO_EXT_RE = /\.(mp4|m4v|mov|mkv|webm|avi|wmv|flv|ts|m2ts|mpg|mpeg|3gp|ogv|rmvb)$/i;
const AUDIO_EXT_RE = /\.(mp3|flac|m4a|aac|wav|ogg|opus|wma|ape|alac|mka)$/i;
const IMAGE_EXT_RE = /\.(jpg|jpeg|png|gif|webp|bmp|heic|tif|tiff)$/i;

const RCLONE_CANDIDATES = [
  "/opt/homebrew/bin/rclone",
  "/usr/local/bin/rclone",
  "/usr/bin/rclone",
  "/opt/local/bin/rclone",
];

let logFn = null;

function debug() {
  if (!logFn) return;
  try {
    logFn(Array.prototype.map.call(arguments, (a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  } catch (e) {}
}

function setLogger(fn) {
  logFn = fn;
}

function errorText(e) {
  return e && e.message ? e.message : String(e);
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

// rclone writes expiry like "2026-12-18T17:19:01.708593+08:00"; trim extra
// fractional digits so Date.parse works everywhere.
function parseExpiryMs(str) {
  if (!str) return NaN;
  return Date.parse(String(str).replace(/(\.\d{3})\d+/, "$1"));
}

function findRclone() {
  const utils = iina.utils;
  const candidates = RCLONE_CANDIDATES.slice();
  try {
    candidates.push(utils.resolvePath("~/.local/bin/rclone"));
    candidates.push(utils.resolvePath("~/bin/rclone"));
  } catch (e) {}
  for (let i = 0; i < candidates.length; i++) {
    try {
      if (utils.fileInPath(candidates[i])) return candidates[i];
    } catch (e) {}
  }
  try {
    if (utils.fileInPath("rclone")) return "rclone";
  } catch (e) {}
  return "";
}

// IINA runs plugin child processes with an empty environment (no HOME / PATH),
// so rclone cannot find its config on its own. Every rclone call therefore gets
// an explicit absolute --config path.
function homeDir() {
  try {
    const h = iina.utils.resolvePath("~/");
    if (h) return String(h).replace(/\/+$/, "");
  } catch (e) {}
  return "";
}

function getConfigPath() {
  const home = homeDir();
  const candidates = [
    home + "/.config/rclone/rclone.conf",
    home + "/Library/Application Support/rclone/rclone.conf",
    home + "/.rclone.conf",
  ];
  for (let i = 0; i < candidates.length; i++) {
    try {
      if (iina.utils.fileInPath(candidates[i])) return candidates[i];
    } catch (e) {}
  }
  // No config yet: login will create one at rclone's usual macOS location.
  return home + "/.config/rclone/rclone.conf";
}

function rcloneArgs(extra) {
  return ["--config", getConfigPath()].concat(extra);
}

function shellQuote(s) {
  return "'" + String(s).replace(/'/g, "'\"'\"'") + "'";
}

/* ----------------------------- rclone config ----------------------------- */

async function loadAccounts() {
  const bin = findRclone();
  if (!bin) return { rcloneFound: false, accounts: [] };

  let res;
  try {
    res = await iina.utils.exec(bin, rcloneArgs(["config", "dump"]), null, null, null);
  } catch (e) {
    throw new Error("无法运行 rclone：" + errorText(e));
  }
  const stdout = (res && res.stdout) || "";
  debug(
    "rclone: config dump status=" + (res && res.status) +
      " stdout=" + stdout.length +
      (res && res.status !== 0 ? " stderr=" + String(res.stderr || "").slice(0, 140) : "")
  );
  if (res && res.status !== 0 && !stdout.trim()) {
    throw new Error("无法读取 rclone 配置：" + String((res && res.stderr) || "").slice(0, 200));
  }
  let cfg = {};
  try {
    cfg = JSON.parse(stdout || "{}") || {};
  } catch (e) {
    debug("rclone: config dump parse failed: " + stdout.slice(0, 80));
    cfg = {};
  }

  const accounts = [];
  const names = Object.keys(cfg);
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const r = cfg[name] || {};
    if (r.type !== "onedrive") continue;
    let token = null;
    try {
      token = typeof r.token === "string" ? JSON.parse(r.token) : r.token;
    } catch (e) {
      token = null;
    }
    accounts.push({ name, driveType: r.drive_type || "", token });
  }
  return { rcloneFound: true, accounts };
}

async function getAccount(remoteName) {
  const res = await loadAccounts();
  const found = res.accounts.filter((a) => a.name === remoteName)[0];
  return found || null;
}

/* --------------------------------- tokens --------------------------------- */

async function refreshAccountToken(account) {
  const bin = findRclone();
  if (!bin) throw new Error("没有找到 rclone，无法刷新 OneDrive 登录凭据。");
  debug("graph: refreshing token via rclone for " + account.name);
  try {
    // Any API call makes rclone refresh its token if needed — and persist the
    // rotated refresh token back into its own config.
    await iina.utils.exec(bin, rcloneArgs(["about", account.name + ":"]), null, null, null);
  } catch (e) {
    throw new Error("刷新 OneDrive 登录凭据失败：" + errorText(e));
  }
  const fresh = await loadAccounts();
  const updated = fresh.accounts.filter((a) => a.name === account.name)[0];
  if (updated && updated.token && updated.token.access_token) {
    account.token = updated.token;
    return updated.token.access_token;
  }
  throw new Error(
    "OneDrive 登录已过期，请在插件窗口中重新登录，或在终端运行：rclone config reconnect " + account.name + ":"
  );
}

async function getAccessToken(account, forceRefresh) {
  const token = account.token;
  const expMs = token && token.expiry ? parseExpiryMs(token.expiry) : NaN;
  const needsRefresh =
    forceRefresh || !token || !token.access_token || isNaN(expMs) || expMs - Date.now() < 120 * 1000;
  if (!needsRefresh) return token.access_token;
  return refreshAccountToken(account);
}

/* ------------------------------- Graph calls ------------------------------- */

function graphErrorMessage(account, status, text) {
  const parsed = safeJson(text);
  const code = parsed && parsed.error && parsed.error.code ? parsed.error.code : "";
  if (status === 401) {
    return (
      "OneDrive 登录凭据已失效。请在终端运行 rclone config reconnect " +
      account.name +
      ": 重新登录，或在插件窗口中重新添加账号。"
    );
  }
  if (status === 403) {
    return "没有权限访问这个内容（可能是 Personal Vault 等受保护的文件夹）。";
  }
  if (status === 404) {
    return "找不到这个文件或文件夹，它可能已被移动或删除。";
  }
  return "OneDrive 接口返回错误（HTTP " + status + (code ? "，" + code : "") + "）";
}

async function graphGet(account, urlOrPath, allowRetry) {
  const url = /^https:\/\//i.test(urlOrPath) ? urlOrPath : GRAPH + urlOrPath;
  const token = await getAccessToken(account, false);
  debug("graph: request");
  let res;
  try {
    res = await iina.http.get(url, {
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    });
  } catch (e) {
    // IINA's HTTP module rejects non-2xx responses with { statusCode, text, ... }
    if (e && typeof e === "object" && typeof e.statusCode === "number") {
      res = { statusCode: e.statusCode, text: e.text || "" };
    } else {
      debug("graph: network error " + String(e));
      throw new Error("无法连接 Microsoft Graph，请检查网络连接。");
    }
  }
  if (res && res.statusCode === 401 && allowRetry !== false) {
    debug("graph: 401, forcing token refresh");
    await getAccessToken(account, true);
    return graphGet(account, urlOrPath, false);
  }
  if (!res || res.statusCode < 200 || res.statusCode >= 300) {
    debug("graph: status " + (res ? res.statusCode : "?"));
    throw new Error(graphErrorMessage(account, res ? res.statusCode : 0, res ? res.text : ""));
  }
  debug("graph: status 200");
  return safeJson(res.text) || {};
}

async function getDriveInfo(account) {
  const d = await graphGet(account, "/me/drive?$select=driveType,quota,owner");
  const q = d.quota || {};
  const owner = d.owner && d.owner.user ? d.owner.user : {};
  const hasQuota = !!(q.total || q.used);
  return {
    driveType: d.driveType || account.driveType || "",
    ownerName: owner.displayName || owner.email || "",
    quota: hasQuota
      ? { total: Number(q.total) || 0, used: Number(q.used) || 0, remaining: Number(q.remaining) || 0 }
      : null,
  };
}

function kindRank(c) {
  if (c.isFolder) return 0;
  if (c.isVideo) return 1;
  if (c.isAudio) return 2;
  if (c.isImage) return 3;
  return 4;
}

function sortChildren(children) {
  children.sort((a, b) => {
    const ra = kindRank(a);
    const rb = kindRank(b);
    if (ra !== rb) return ra - rb;
    const an = a.name.toLowerCase();
    const bn = b.name.toLowerCase();
    return an < bn ? -1 : an > bn ? 1 : 0;
  });
  return children;
}

async function listChildren(account, itemId, nextLink) {
  const url =
    nextLink ||
    (itemId == null
      ? "/me/drive/root/children?$select=id,name,size,folder,file&$top=200"
      : "/me/drive/items/" +
        encodeURIComponent(itemId) +
        "/children?$select=id,name,size,folder,file&$top=200");
  const data = await graphGet(account, url);
  const children = (data.value || []).map((c) => {
    const name = c.name || "(未命名)";
    const isFolder = !!c.folder;
    return {
      id: c.id,
      name: name,
      isFolder: isFolder,
      isVideo: !isFolder && VIDEO_EXT_RE.test(name),
      isAudio: !isFolder && AUDIO_EXT_RE.test(name),
      isImage: !isFolder && IMAGE_EXT_RE.test(name),
      size: Number(c.size) || 0,
    };
  });
  sortChildren(children);
  return { children, nextLink: data["@odata.nextLink"] || null };
}

async function getDownloadUrl(account, itemId) {
  // Note: for instance annotations like @microsoft.graph.downloadUrl, Graph only
  // returns the field when the query uses `select=` (not `$select=`).
  const item = await graphGet(
    account,
    "/me/drive/items/" + encodeURIComponent(itemId) + "?select=id,name,size,@microsoft.graph.downloadUrl"
  );
  const url = item["@microsoft.graph.downloadUrl"];
  if (!url) throw new Error("这个文件没有可用的播放地址（可能是 OneDrive 特殊文件夹中的项目）。");
  return { name: item.name || "", size: Number(item.size) || 0, playUrl: url };
}

/* -------------------------------- logging in -------------------------------- */

function extractTokenJson(text) {
  const raw = String(text || "");
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.charAt(0) === "{" && t.indexOf("access_token") >= 0) {
      try {
        const obj = JSON.parse(t);
        if (obj && obj.access_token) return t;
      } catch (e) {}
    }
  }
  const m = raw.match(/\{[\s\S]*?"access_token"[\s\S]*?\}/);
  if (m) {
    try {
      const obj = JSON.parse(m[0]);
      if (obj && obj.access_token) return m[0];
    } catch (e) {}
  }
  return null;
}

async function loginNewAccount(onProgress) {
  const notify = typeof onProgress === "function" ? onProgress : function () {};
  const bin = findRclone();
  if (!bin) {
    throw new Error("没有找到 rclone。请先在终端安装（例如 brew install rclone）后再试。");
  }

  const existing = await loadAccounts();
  const used = {};
  existing.accounts.forEach((a) => {
    used[a.name] = true;
  });
  let remoteName = "onedrive";
  for (let i = 2; used[remoteName]; i++) remoteName = "onedrive-" + i;

  notify({ stage: "starting", message: "正在启动 OneDrive 登录…" });

  let buffer = "";
  let openedUrl = false;
  const onChunk = (chunk) => {
    if (!chunk) return;
    buffer += String(chunk);
    if (!openedUrl) {
      const m = buffer.match(/http:\/\/127\.0\.0\.1:53682\/auth\?[^\s"'<>]+/);
      if (m) {
        openedUrl = true;
        try {
          iina.utils.open(m[0]);
        } catch (e) {}
        notify({
          stage: "waiting",
          message: "已打开浏览器，请在浏览器中登录 Microsoft 账号并授权。若浏览器没有自动打开，请点击右侧按钮。",
          authUrl: m[0],
        });
      }
    }
  };

  // 5 minute timeout: the background subshell kills rclone (same pid after exec).
  const authorizeArgs = rcloneArgs(["authorize", "onedrive", "--auth-no-open-browser"]);
  let cmd = "(sleep 300; kill $$) >/dev/null 2>&1 & exec " + shellQuote(bin);
  for (let i = 0; i < authorizeArgs.length; i++) cmd += " " + shellQuote(authorizeArgs[i]);
  let res;
  try {
    res = await iina.utils.exec("/bin/sh", ["-c", cmd], null, onChunk, onChunk);
  } catch (e) {
    throw new Error("启动 OneDrive 登录失败：" + errorText(e));
  }

  const all = buffer + "\n" + ((res && res.stdout) || "") + "\n" + ((res && res.stderr) || "");
  const tokenStr = extractTokenJson(all);
  if (!tokenStr) {
    throw new Error("登录未完成或已超时。请重试，或在终端运行 rclone config 手动配置 OneDrive。");
  }
  let token;
  try {
    token = JSON.parse(tokenStr);
  } catch (e) {
    throw new Error("无法解析 rclone 返回的登录凭据。");
  }

  // Detect personal vs business so rclone's config gets the right drive_type.
  let driveType = "personal";
  try {
    const r = await iina.http.get(GRAPH + "/me/drive?$select=driveType", {
      headers: { Authorization: "Bearer " + token.access_token, Accept: "application/json" },
    });
    const d = safeJson(r && r.text);
    if (d && (d.driveType === "business" || d.driveType === "personal")) driveType = d.driveType;
  } catch (e) {}

  notify({ stage: "saving", message: "登录成功，正在保存账号…" });

  let createRes;
  try {
    createRes = await iina.utils.exec(
      bin,
      rcloneArgs([
        "config",
        "create",
        remoteName,
        "onedrive",
        "drive_type",
        driveType,
        "token",
        JSON.stringify(token),
        "--non-interactive",
      ]),
      null,
      null,
      null
    );
  } catch (e) {
    throw new Error("保存 OneDrive 账号失败：" + errorText(e));
  }

  const after = await loadAccounts();
  const added = after.accounts.filter((a) => a.name === remoteName)[0];
  if (!added) {
    const detail = String((createRes && (createRes.stderr || createRes.stdout)) || "").slice(0, 200);
    throw new Error("保存 OneDrive 账号失败：" + (detail || "rclone 没有写入配置。"));
  }
  return { remote: remoteName, driveType: driveType };
}

module.exports = {
  setLogger,
  errorText,
  findRclone,
  loadAccounts,
  getAccount,
  getDriveInfo,
  listChildren,
  getDownloadUrl,
  loginNewAccount,
  _extractTokenJson: extractTokenJson,
};
