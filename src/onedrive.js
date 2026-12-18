// Shared OneDrive share-link resolver for the main and global entries.
//
// Personal OneDrive share links ("anyone with the link") are resolved through
// the same anonymous flow the OneDrive web player uses:
//   1. fetch a short-lived "badger" token from api-badgerp.svc.ms
//   2. look the share up on my.microsoftpersonalcontent.com/_api/v2.0
//   3. read the item's @content.downloadUrl (supports HTTP Range, so mpv can
//      seek while streaming)
//
// Nothing here requires signing in, and no link is stored on disk.

const TOKEN_URL = "https://api-badgerp.svc.ms/v1.0/token";
const CONTENT_API = "https://my.microsoftpersonalcontent.com/_api/v2.0";
const BADGER_APP_ID = "5cbed6ac-a083-4e14-b191-b4ba07653de2";

const VIDEO_EXT_RE = /\.(mp4|m4v|mov|mkv|webm|avi|wmv|flv|ts|m2ts|mpg|mpeg|3gp|ogv|rmvb)$/i;
const B64URL_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

let tokenCache = null;
let logFn = null;

function debug() {
  if (!logFn) return;
  try {
    logFn(Array.prototype.map.call(arguments, (a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  } catch (e) {}
}

/* ---------- base64url (no TextEncoder / btoa in the plugin sandbox) ---------- */

function utf8Bytes(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const low = str.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return bytes;
}

function base64UrlEncode(str) {
  const bytes = utf8Bytes(str);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += B64URL_CHARS[b0 >> 2];
    out += B64URL_CHARS[((b0 & 0x03) << 4) | ((b1 === undefined ? 0 : b1) >> 4)];
    if (b1 !== undefined) out += B64URL_CHARS[((b1 & 0x0f) << 2) | ((b2 === undefined ? 0 : b2) >> 6)];
    if (b2 !== undefined) out += B64URL_CHARS[b2 & 0x3f];
  }
  return out;
}

function base64UrlDecodeToAscii(str) {
  const lookup = {};
  for (let i = 0; i < B64URL_CHARS.length; i++) lookup[B64URL_CHARS[i]] = i;
  const clean = String(str).replace(/=+$/, "");
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const v = lookup[clean[i]];
    if (v === undefined) continue;
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return out;
}

/* ------------------------------- URL helpers ------------------------------- */

function extractUrl(text) {
  if (!text) return "";
  const m = String(text).match(/https?:\/\/[^\s<>"'，。；）】]+/i);
  if (!m) return "";
  return m[0].replace(/[),.;!?]+$/, "");
}

function classify(url) {
  const m = /^https?:\/\/([^\/?#]+)([^?#]*)(\?[^#]*)?/i.exec(String(url || ""));
  if (!m) return null;
  const host = m[1].toLowerCase().replace(/:\d+$/, "");
  const path = m[2] || "/";
  const query = m[3] || "";
  if (
    host === "1drv.ms" ||
    host === "1drv.live.com" ||
    host === "onedrive.live.com" ||
    host === "onedrive.com" ||
    host === "www.onedrive.com"
  ) {
    return { type: "personal", host, path, query };
  }
  if (/(^|\.)(sharepoint\.com|sharepoint\.cn)$/.test(host)) {
    return { type: "business", host, path, query };
  }
  return null;
}

function isOneDriveShareLink(url) {
  return !!classify(extractUrl(url));
}

function driveIdOf(itemId) {
  const s = String(itemId || "");
  const i = s.indexOf("!");
  return i > 0 ? s.slice(0, i) : "";
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const text = i === 0 ? String(v) : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2);
  return text + " " + units[i];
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

function apiErrorMessage(res) {
  const status = res ? res.statusCode : 0;
  const body = res && res.text ? String(res.text) : "";
  const parsed = safeJson(body);
  const code = parsed && parsed.error && parsed.error.code ? parsed.error.code : "";
  if (status === 403 || status === 404 || code === "accessDenied" || code === "itemNotFound") {
    return "无法访问这个分享链接：它可能已失效、被撤销，或者需要登录 Microsoft 账号才能查看。请在 OneDrive 中重新创建一个“任何拥有链接的人都可以查看”的分享链接。";
  }
  if (status === 400) {
    return "OneDrive 无法识别这个分享链接。请使用 OneDrive 的“共享 → 复制链接”重新生成链接。";
  }
  if (status === 0) return "网络请求失败，请检查网络连接";
  return "OneDrive 接口返回错误（HTTP " + status + (code ? "，" + code : "") + "）";
}

/* ------------------------------ token handling ------------------------------ */

async function getToken(forceRefresh) {
  if (!forceRefresh && tokenCache && Date.now() < tokenCache.expiresAt) {
    return tokenCache.value;
  }

  let res;
  debug("token: requesting");
  try {
    res = await iina.http.post(TOKEN_URL, {
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      data: { appId: BADGER_APP_ID },
    });
  } catch (e) {
    debug("token: request failed", e && e.statusCode ? "HTTP " + e.statusCode : String(e));
    if (e && typeof e === "object" && typeof e.statusCode === "number") {
      throw new Error("无法获取 OneDrive 匿名访问令牌（HTTP " + e.statusCode + "）");
    }
    throw new Error("无法连接 OneDrive（获取匿名访问令牌失败），请检查网络连接。");
  }
  debug("token: status", res && res.statusCode);

  const data = safeJson(res && res.text);
  if (!res || res.statusCode !== 200 || !data || typeof data.token !== "string") {
    throw new Error("无法获取 OneDrive 匿名访问令牌（HTTP " + (res ? res.statusCode : "?") + "）");
  }

  let expiresAt = Date.now() + 30 * 60 * 1000;
  const parts = data.token.split(".");
  if (parts.length === 3) {
    try {
      const payload = safeJson(base64UrlDecodeToAscii(parts[1]));
      if (payload && typeof payload.exp === "number") {
        const exp = payload.exp * 1000 - 60 * 1000;
        expiresAt = Math.min(exp, Date.now() + 24 * 3600 * 1000);
        if (expiresAt <= Date.now()) expiresAt = Date.now() + 60 * 1000;
      }
    } catch (e) {
      // keep the default expiry
    }
  }
  tokenCache = { value: data.token, expiresAt };
  return data.token;
}

async function contentGet(url) {
  const request = async (token) => {
    debug("api: get");
    try {
      const r = await iina.http.get(url, {
        headers: {
          Accept: "application/json",
          Prefer: "autoredeem",
          Authorization: "Badger " + token,
        },
      });
      debug("api: status", r && r.statusCode, "len", r && r.text ? r.text.length : 0);
      return r;
    } catch (e) {
      // IINA's HTTP module rejects non-2xx responses with { statusCode, text, ... }
      // instead of resolving, so turn them back into regular response objects.
      if (e && typeof e === "object" && typeof e.statusCode === "number") {
        debug("api: status", e.statusCode, "len", e.text ? e.text.length : 0);
        return { statusCode: e.statusCode, text: e.text || "" };
      }
      debug("api: request failed", String(e));
      throw new Error("网络请求失败，请检查网络连接。");
    }
  };
  let res = await request(await getToken(false));
  if (res && res.statusCode === 401) {
    res = await request(await getToken(true));
  }
  return res;
}

/* ------------------------------- OneDrive API ------------------------------- */

async function resolveShare(shareUrl) {
  const encoded = "u!" + base64UrlEncode(shareUrl);
  const url =
    CONTENT_API +
    "/shares/" +
    encoded +
    "/driveitem?select=id,name,size,file,folder,@content.downloadUrl";
  const res = await contentGet(url);
  if (!res || res.statusCode !== 200) throw new Error(apiErrorMessage(res));

  const item = safeJson(res.text);
  if (!item || !item.id) throw new Error("OneDrive 返回了无法解析的数据。");

  const base = {
    id: item.id,
    driveId: driveIdOf(item.id),
    name: item.name || "",
    size: Number(item.size) || 0,
  };

  if (item.folder || !item["@content.downloadUrl"]) {
    return Object.assign({ kind: "folder", childCount: (item.folder && item.folder.childCount) || 0 }, base);
  }
  return Object.assign({ kind: "file" }, base);
}

async function resolveItem(driveId, itemId) {
  const url =
    CONTENT_API +
    "/drives/" +
    encodeURIComponent(driveId) +
    "/items/" +
    encodeURIComponent(itemId) +
    "?select=id,name,size,@content.downloadUrl";
  const res = await contentGet(url);
  if (!res || res.statusCode !== 200) throw new Error(apiErrorMessage(res));

  const item = safeJson(res.text);
  if (!item || !item["@content.downloadUrl"]) throw new Error("无法获取这个文件的播放地址。");
  return {
    id: item.id || itemId,
    name: item.name || "",
    size: Number(item.size) || 0,
    playUrl: item["@content.downloadUrl"],
  };
}

function sortChildren(children) {
  children.sort((a, b) => {
    if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
    if (!a.isFolder && a.isVideo !== b.isVideo) return a.isVideo ? -1 : 1;
    const an = a.name.toLowerCase();
    const bn = b.name.toLowerCase();
    return an < bn ? -1 : an > bn ? 1 : 0;
  });
  return children;
}

async function listFolder(driveId, itemId, nextLink) {
  const url =
    nextLink ||
    CONTENT_API +
      "/drives/" +
      encodeURIComponent(driveId) +
      "/items/" +
      encodeURIComponent(itemId) +
      "?select=children&expand=children(select=id,name,size,file,folder)";
  const res = await contentGet(url);
  if (!res || res.statusCode !== 200) throw new Error(apiErrorMessage(res));

  const data = safeJson(res.text);
  if (!data) throw new Error("OneDrive 返回了无法解析的数据。");

  const children = (data.children || []).map((c) => ({
    id: c.id,
    name: c.name || "(未命名)",
    isFolder: !!c.folder,
    isVideo: !c.folder && VIDEO_EXT_RE.test(c.name || ""),
    size: Number(c.size) || 0,
  }));
  sortChildren(children);
  return { children, nextLink: data["@odata.nextLink"] || null };
}

/**
 * Resolve any supported link into one of:
 *   { kind: "file", id, driveId, name, size }       personal file (play via resolveItem)
 *   { kind: "folder", id, driveId, name, size }     personal folder (browse via listFolder)
 *   { kind: "direct", name, playUrl, experimental }  a ready-to-play URL (SharePoint / legacy)
 */
async function resolveLink(rawUrl) {
  const url = extractUrl(rawUrl);
  const kind = classify(url);
  if (!kind) {
    throw new Error("这不是 OneDrive 分享链接（支持 1drv.ms、onedrive.live.com 以及 SharePoint 链接）。");
  }

  if (kind.type === "business") {
    if (/^\/:f:/i.test(kind.path)) {
      throw new Error("暂不支持 OneDrive 商业版 / SharePoint 的文件夹分享链接，请改为分享单个影片文件。");
    }
    return {
      kind: "direct",
      name: "",
      playUrl: "https://" + kind.host + kind.path + "?download=1",
      experimental: true,
    };
  }

  try {
    return await resolveShare(url);
  } catch (e) {
    // Legacy onedrive.live.com/redir?resid=... links can be turned into a
    // download link directly.
    if (kind.host === "onedrive.live.com" && /\/redir$/i.test(kind.path)) {
      return {
        kind: "direct",
        name: "",
        playUrl: "https://onedrive.live.com/download" + kind.query,
        experimental: false,
      };
    }
    throw e;
  }
}

function setLogger(fn) {
  logFn = fn;
}

module.exports = {
  setLogger,
  extractUrl,
  classify,
  isOneDriveShareLink,
  driveIdOf,
  formatSize,
  errorText,
  resolveLink,
  resolveItem,
  listFolder,
  isVideoFile: (name) => VIDEO_EXT_RE.test(String(name || "")),
};
