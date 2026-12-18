// Main entry (one instance per player window).
//
// Intercepts OneDrive share links opened directly in IINA (Open URL…, drag &
// drop, `open -a IINA <link>`), resolves them to a direct streaming URL and
// hands that to mpv.

const { core, mpv, console } = iina;
const od = require("./onedrive.js");

const TAG = "[OneDrive Stream]";

// Lightweight debug log for troubleshooting. Writes to the plugin's sandboxed
// data folder (plugins/.data/com.onedrive-stream.iina/debug.log).
function logLine(line) {
  try {
    const path = "@data/debug.log";
    let prev = "";
    try {
      prev = iina.file.read(path) || "";
    } catch (e) {}
    const tail = prev.length > 20000 ? prev.slice(-20000) : prev;
    iina.file.write(path, tail + new Date().toISOString() + " " + line + "\n");
  } catch (e) {}
}
od.setLogger(logLine);
logLine("main entry loaded");

function setTitle(title) {
  if (!title) return;
  try {
    mpv.set("force-media-title", title);
  } catch (e) {
    console.log(TAG + " unable to set title: " + e);
  }
}

// Players created by the hub window pass the video's display name as their
// label, so the title bar shows a nice name instead of the long download URL.
try {
  const label = iina.global && iina.global.getLabel ? iina.global.getLabel() : "";
  if (typeof label === "string" && label) setTitle(label);
} catch (e) {
  // ignore: not a plugin-created player
}

async function handleShareLink(url) {
  core.osd("OneDrive: 正在解析分享链接…");
  const res = await od.resolveLink(url);

  if (res.kind === "file") {
    const item = await od.resolveItem(res.driveId, res.id);
    setTitle(item.name || res.name);
    mpv.set("stream-open-filename", item.playUrl);
    core.osd("OneDrive: " + (item.name || res.name || "开始播放"));
    return;
  }

  if (res.kind === "folder") {
    const listing = await od.listFolder(res.driveId, res.id);
    const playable =
      listing.children.find((c) => !c.isFolder && c.isVideo) ||
      listing.children.find((c) => !c.isFolder);
    if (!playable) {
      mpv.set("stream-open-filename", "");
      core.osd("OneDrive 文件夹「" + (res.name || "") + "」里没有可播放的影片");
      return;
    }
    const item = await od.resolveItem(res.driveId, playable.id);
    const title = item.name || playable.name;
    setTitle(title);
    mpv.set("stream-open-filename", item.playUrl);
    core.osd("OneDrive 文件夹「" + (res.name || "") + "」：正在播放 " + title);
    return;
  }

  if (res.kind === "direct") {
    if (res.name) setTitle(res.name);
    mpv.set("stream-open-filename", res.playUrl);
    core.osd(res.experimental ? "OneDrive 商业版链接（实验性直链）" : "OneDrive: 开始播放");
  }
}

mpv.addHook("on_load", 100, async (next) => {
  try {
    const url = mpv.getString("stream-open-filename") || "";
    if (od.isOneDriveShareLink(url)) {
      console.log(TAG + " resolving OneDrive share link");
      logLine("hook: resolving share link");
      await handleShareLink(url);
      logLine("hook: done");
    }
  } catch (e) {
    logLine("hook error: " + (e && e.stack ? e.stack : e));
    console.log(TAG + " " + (e && e.stack ? e.stack : e));
    core.osd("OneDrive: " + od.errorText(e));
    // Don't let mpv (or yt-dlp) try to open the share page as a media file.
    try {
      mpv.set("stream-open-filename", "");
    } catch (err) {}
  } finally {
    if (typeof next === "function") next();
  }
});
