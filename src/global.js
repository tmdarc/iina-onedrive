// Global entry (single instance, available even when no video is open).
//
// Adds "OneDrive Stream: Open Link…" to IINA's Plugin menu and hosts the hub
// window: own OneDrive browsing (via rclone login + Microsoft Graph) and
// OneDrive share links.

const { console, menu, standaloneWindow, global, file } = iina;
const od = require("./onedrive.js");
const gr = require("./graph.js");

const TAG = "[OneDrive Stream]";

function logLine(line) {
  try {
    let prev = "";
    try {
      prev = file.read("@data/debug.log") || "";
    } catch (e) {}
    const tail = prev.length > 20000 ? prev.slice(-20000) : prev;
    file.write("@data/debug.log", tail + new Date().toISOString() + " " + line + "\n");
  } catch (e) {}
}
od.setLogger(logLine);
gr.setLogger(logLine);
logLine("global entry loaded");

let loginRunning = false;

function showBrowser() {
  standaloneWindow.loadFile("ui/browser.html");
  standaloneWindow.setProperty({
    title: "OneDrive",
    resizable: true,
    fullSizeContentView: false,
    hideTitleBar: false,
  });
  standaloneWindow.setFrame(640, 720);

  // Handlers are attached each time the window is (re)loaded, mirroring how
  // IINA's own plugins talk to their standalone windows.
  standaloneWindow.onMessage("resolve", onResolve);
  standaloneWindow.onMessage("listFolder", onListFolder);
  standaloneWindow.onMessage("playItem", onPlayItem);
  standaloneWindow.onMessage("playUrl", onPlayUrl);
  standaloneWindow.onMessage("driveInit", onDriveInit);
  standaloneWindow.onMessage("driveList", onDriveList);
  standaloneWindow.onMessage("drivePlay", onDrivePlay);
  standaloneWindow.onMessage("driveLogin", onDriveLogin);
  standaloneWindow.onMessage("openExternal", onOpenExternal);

  standaloneWindow.open();
}

let menuItem;
try {
  menuItem = menu.item("OneDrive Stream: Open Link…", () => showBrowser(), {
    keyBinding: "Meta+Shift+o",
  });
} catch (e) {
  menuItem = menu.item("OneDrive Stream: Open Link…", () => showBrowser());
}
menu.addItem(menuItem);

/* ============================ own OneDrive (Graph) ============================ */

// { remote? } -> driveInfo
async function onDriveInit(data) {
  const requested = data && data.remote ? String(data.remote) : "";
  try {
    const bin = gr.findRclone();
    logLine("driveInit rclone=" + (bin ? "found" : "missing"));
    if (!bin) {
      standaloneWindow.postMessage("driveInfo", { ok: true, rcloneFound: false, accounts: [] });
      return;
    }
    const res = await gr.loadAccounts();
    const accounts = res.accounts.map((a) => ({ name: a.name, driveType: a.driveType || "" }));
    if (!accounts.length) {
      standaloneWindow.postMessage("driveInfo", { ok: true, rcloneFound: true, accounts: [] });
      return;
    }
    const account = res.accounts.filter((a) => a.name === requested)[0] || res.accounts[0];
    const info = {
      accountName: account.name,
      driveType: account.driveType || "",
      quota: null,
      ownerName: "",
    };
    try {
      const d = await gr.getDriveInfo(account);
      info.quota = d.quota;
      info.ownerName = d.ownerName;
      if (d.driveType) info.driveType = d.driveType;
    } catch (e) {
      info.warning = gr.errorText(e);
    }
    standaloneWindow.postMessage(
      "driveInfo",
      Object.assign({ ok: true, rcloneFound: true, accounts: accounts, active: account.name }, info)
    );
  } catch (e) {
    logLine("driveInit failed: " + gr.errorText(e));
    standaloneWindow.postMessage("driveInfo", { ok: false, error: gr.errorText(e) });
  }
}

// { remote, itemId, name, nextLink, append } -> driveFolder
async function onDriveList(data) {
  const remote = data && data.remote ? String(data.remote) : "";
  const itemId = data && data.itemId != null ? data.itemId : null;
  const nextLink = data && data.nextLink ? String(data.nextLink) : null;
  const append = !!(data && data.append);
  const name = data && data.name ? String(data.name) : "";
  logLine("driveList append=" + append);
  try {
    const account = await gr.getAccount(remote);
    if (!account) throw new Error("找不到 OneDrive 账号「" + remote + "」，它可能已在 rclone 中被删除。");
    const listing = await gr.listChildren(account, itemId, nextLink);
    standaloneWindow.postMessage("driveFolder", {
      ok: true,
      remote: remote,
      itemId: itemId,
      name: name,
      append: append,
      children: listing.children,
      nextLink: listing.nextLink,
    });
  } catch (e) {
    logLine("driveList failed: " + gr.errorText(e));
    standaloneWindow.postMessage("driveFolder", { ok: false, append: append, error: gr.errorText(e) });
  }
}

// { remote, itemId, name } -> played (fetches a fresh Graph download URL, then opens a player)
async function onDrivePlay(data) {
  const remote = data && data.remote ? String(data.remote) : "";
  const itemId = data && data.itemId ? String(data.itemId) : "";
  const fallbackName = data && data.name ? String(data.name) : "";
  logLine("drivePlay");
  try {
    const account = await gr.getAccount(remote);
    if (!account) throw new Error("找不到 OneDrive 账号「" + remote + "」。");
    const item = await gr.getDownloadUrl(account, itemId);
    const title = item.name || fallbackName;
    const options = { url: item.playUrl };
    if (title) options.label = title;
    // Window creation must happen on the main thread, not on the HTTP queue.
    setTimeout(() => {
      try {
        global.createPlayerInstance(options);
        standaloneWindow.postMessage("played", { ok: true, name: title });
      } catch (e) {
        logLine("drivePlay createPlayer failed: " + gr.errorText(e));
        standaloneWindow.postMessage("played", { ok: false, error: gr.errorText(e) });
      }
    }, 0);
  } catch (e) {
    logLine("drivePlay failed: " + gr.errorText(e));
    standaloneWindow.postMessage("played", { ok: false, error: gr.errorText(e) });
  }
}

// {} -> loginStatus / loginDone
async function onDriveLogin() {
  if (loginRunning) return;
  loginRunning = true;
  logLine("driveLogin start");
  try {
    const res = await gr.loginNewAccount((progress) => {
      standaloneWindow.postMessage("loginStatus", progress || {});
    });
    logLine("driveLogin ok " + res.remote);
    standaloneWindow.postMessage("loginDone", { ok: true, remote: res.remote });
  } catch (e) {
    logLine("driveLogin failed: " + gr.errorText(e));
    standaloneWindow.postMessage("loginDone", { ok: false, error: gr.errorText(e) });
  } finally {
    loginRunning = false;
  }
}

function onOpenExternal(data) {
  const url = data && data.url ? String(data.url) : "";
  if (!/^https?:\/\//i.test(url)) return;
  try {
    iina.utils.open(url);
  } catch (e) {}
}

/* ============================== share links ============================== */

// { url } -> resolved
async function onResolve(data) {
  const raw = data && data.url ? String(data.url) : "";
  const url = od.extractUrl(raw);
  logLine("webview resolve");
  if (!url) {
    standaloneWindow.postMessage("resolved", { ok: false, error: "请粘贴一个 OneDrive 分享链接" });
    return;
  }
  try {
    const res = await od.resolveLink(url);
    if (res.kind === "file") {
      standaloneWindow.postMessage("resolved", {
        ok: true,
        kind: "file",
        id: res.id,
        driveId: res.driveId,
        name: res.name,
        size: res.size,
      });
      return;
    }
    if (res.kind === "folder") {
      const listing = await od.listFolder(res.driveId, res.id);
      standaloneWindow.postMessage("resolved", {
        ok: true,
        kind: "folder",
        id: res.id,
        driveId: res.driveId,
        name: res.name,
        children: listing.children,
        nextLink: listing.nextLink,
      });
      return;
    }
    if (res.kind === "direct") {
      standaloneWindow.postMessage("resolved", {
        ok: true,
        kind: "direct",
        name: res.name || "",
        playUrl: res.playUrl,
        experimental: !!res.experimental,
      });
      return;
    }
    standaloneWindow.postMessage("resolved", { ok: false, error: "无法识别的链接类型" });
  } catch (e) {
    console.log(TAG + " resolve failed: " + e);
    logLine("webview resolve failed: " + od.errorText(e));
    standaloneWindow.postMessage("resolved", { ok: false, error: od.errorText(e) });
  }
}

// { driveId, itemId, name, nextLink, append } -> folder
async function onListFolder(data) {
  const driveId = data && data.driveId;
  const itemId = data && data.itemId;
  const nextLink = data && data.nextLink ? data.nextLink : null;
  const append = !!(data && data.append);
  const name = data && data.name ? String(data.name) : "";
  logLine("webview listFolder append=" + append);
  try {
    const listing = await od.listFolder(driveId, itemId, nextLink);
    standaloneWindow.postMessage("folder", {
      ok: true,
      driveId,
      itemId,
      name,
      append,
      children: listing.children,
      nextLink: listing.nextLink,
    });
  } catch (e) {
    console.log(TAG + " listFolder failed: " + e);
    logLine("webview listFolder failed: " + od.errorText(e));
    standaloneWindow.postMessage("folder", { ok: false, append, error: od.errorText(e) });
  }
}

// { driveId, itemId, name } -> played (resolves a fresh download URL, then opens a player)
async function onPlayItem(data) {
  const driveId = data && data.driveId;
  const itemId = data && data.itemId;
  const fallbackName = data && data.name ? String(data.name) : "";
  logLine("webview playItem");
  try {
    const item = await od.resolveItem(driveId, itemId);
    const title = item.name || fallbackName;
    const options = { url: item.playUrl };
    if (title) options.label = title;
    // The HTTP completion runs on a background queue; creating a window has to
    // happen on the main thread, so hand the work over with setTimeout.
    setTimeout(() => {
      try {
        global.createPlayerInstance(options);
        standaloneWindow.postMessage("played", { ok: true, name: title });
      } catch (e) {
        logLine("webview playItem createPlayer failed: " + od.errorText(e));
        standaloneWindow.postMessage("played", { ok: false, error: od.errorText(e) });
      }
    }, 0);
  } catch (e) {
    console.log(TAG + " playItem failed: " + e);
    logLine("webview playItem failed: " + od.errorText(e));
    standaloneWindow.postMessage("played", { ok: false, error: od.errorText(e) });
  }
}

// { url, name } -> played (ready-to-play URL, used for SharePoint / legacy links)
function onPlayUrl(data) {
  const url = data && data.url ? String(data.url) : "";
  if (!url) return;
  const name = data && data.name ? String(data.name) : "";
  logLine("webview playUrl");
  const options = { url };
  if (name) options.label = name;
  try {
    global.createPlayerInstance(options);
    standaloneWindow.postMessage("played", { ok: true, name });
  } catch (e) {
    logLine("webview playUrl failed: " + od.errorText(e));
    standaloneWindow.postMessage("played", { ok: false, error: od.errorText(e) });
  }
}
