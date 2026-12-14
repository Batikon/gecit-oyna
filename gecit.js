"use strict";

// Pages deploys this file both as the entry script and as its scoped worker.
// No install-time precache. Only a running player can promote a new snapshot.
if (typeof document === "undefined") {
  const base = self.registration.scope;
  const url = file => new URL(file, base).href;
  const cacheName = "gecit:offline:" + base;
  const buildPath = /^Build\/[a-zA-Z0-9._-]+$/;
  self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

  self.addEventListener("fetch", event => {
    const req = event.request;
    if (req.method !== "GET" || !req.url.startsWith(base)) return;
    const path = req.url.slice(base.length).split("?")[0];
    const page = req.mode === "navigate" && (path === "" || path === "index.html");
    if (!page && !buildPath.test(path) &&
        !["gecit.css", "gecit.js", "kale.jpg", "gecit-build.json"].includes(path)) return;
    // A successful online request, including an intentional rollback, wins.
    event.respondWith(fetch(req, page ? { cache: "no-cache" } : {}).catch(async error => {
      const cached = await caches.match(page ? url("index.html") : req, { cacheName });
      if (!cached) throw error;
      return cached;
    }));
  });

  async function remember(build, script, style) {
    if (!/^gecit\.js\?v=[a-f0-9]{16}$/.test(script) ||
        !/^gecit\.css\?v=[a-f0-9]{16}$/.test(style)) return;
    const cache = await caches.open(cacheName);
    const old = await cache.match(url("gecit-build.json"));
    if (old && JSON.stringify(await old.json()) === build &&
        await cache.match(url(script)) && await cache.match(url(style))) return;
    const live = await fetch(url("gecit-build.json"), { cache: "no-cache" });
    if (!live.ok) return;
    const manifest = await live.json();
    if (JSON.stringify(manifest) !== build) return;
    const files = Object.values(manifest).filter(value => buildPath.test(value));
    if (files.length < 4) return;
    const requests = ["index.html", "gecit-build.json", "kale.jpg", script, style, ...files]
      .map(path => new Request(url(path), { cache: buildPath.test(path) ? "force-cache" : "no-cache" }));
    // Cache.addAll commits as a batch. An interruption leaves the last good build intact.
    await cache.addAll(requests);
    const keep = new Set(requests.map(req => req.url));
    for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req);
  }

  self.addEventListener("message", event => {
    if (!event.source?.url?.startsWith(base) || event.data?.type !== "gecit-ready") return;
    const { build, script, style } = event.data;
    event.waitUntil(remember(build, script, style).catch(() => {}));
  });
} else {
const script = document.currentScript.getAttribute("src");
const style = document.querySelector('link[rel="stylesheet"]').getAttribute("href");

async function rememberGame(build) {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  try {
    await navigator.serviceWorker.register(script, { updateViaCache: "none" });
    const registration = await navigator.serviceWorker.ready;
    registration.active?.postMessage({ type: "gecit-ready", build, script, style });
  } catch {
    // Storage may be disabled in private mode. Keep the online game playable.
  }
}

function syncVisibleWidth() {
  const width = window.visualViewport?.width || window.innerWidth;
  document.documentElement.style.setProperty("--gecit-visible-width", width + "px");
}
syncVisibleWidth();
window.visualViewport?.addEventListener("resize", syncVisibleWidth);
window.addEventListener("resize", syncVisibleWidth);

const game = document.getElementById("game");
const canvas = document.getElementById("unity-canvas");
const cover = document.getElementById("cover");
const start = document.getElementById("start");
const download = document.getElementById("download");
const progress = document.getElementById("progress");
const statusLine = document.getElementById("status");
const alternatives = document.getElementById("alternatives");
const rotatePlay = document.getElementById("rotate-play");
const narrowPortrait = window.matchMedia("(orientation: portrait) and (max-width: 900px)");
let state = "ready";
let rotateTimeout;

function updateRotateHint() {
  clearTimeout(rotateTimeout);
  rotatePlay.hidden = state !== "playing" || !narrowPortrait.matches;
  if (!rotatePlay.hidden) {
    rotateTimeout = setTimeout(() => { rotatePlay.hidden = true; }, 4500);
  }
}

function showFailure(message) {
  state = "failed";
  updateRotateHint();
  cover.hidden = false;
  download.hidden = true;
  start.textContent = "Yeniden dene";
  start.hidden = false;
  alternatives.hidden = false;
  statusLine.textContent = message;
  start.focus({ preventScroll: true });
}

function loadScript(url) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

function requestPlayingArea() {
  if (window.matchMedia("(pointer: coarse)").matches &&
      document.fullscreenEnabled && game.requestFullscreen) {
    game.requestFullscreen().then(() => {
      if (screen.orientation && screen.orientation.lock) {
        return screen.orientation.lock("landscape");
      }
    }).catch(() => {});
  }
}

async function launch() {
  if (state === "failed") {
    window.location.reload();
    return;
  }
  if (state !== "ready") return;
  state = "loading";
  start.hidden = true;
  download.hidden = false;
  statusLine.textContent = "Oyun yükleniyor…";
  if (!window.WebAssembly || !window.WebGL2RenderingContext) {
    showFailure("Bu tarayıcıda 3B oyun desteği bulunamadı. Bağlantıyı güncel Safari veya Chrome’da aç.");
    return;
  }

  requestPlayingArea();
  try {
    const response = await fetch("gecit-build.json", { cache: "no-cache" });
    if (!response.ok) throw new Error("Build bilgisi okunamadı.");
    const manifest = await response.json();
    const { loaderUrl, ...config } = manifest;
    if (!loaderUrl || !config.dataUrl || !config.frameworkUrl || !config.codeUrl) {
      throw new Error("Build dosyalarının adresleri eksik.");
    }
    config.devicePixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    config.autoSyncPersistentDataPath = true;
    config.showBanner = (message, type) => {
      if (type === "error") {
        console.error(message);
        showFailure("Oyun bu tarayıcıda başlatılamadı. Sayfayı yenileyebilir veya bağlantıyı başka bir tarayıcıda açabilirsin.");
      } else if (type === "warning") {
        console.warn(message);
      }
    };

    await loadScript(loaderUrl);
    let lastPercent = -10;
    await window.createUnityInstance(canvas, config, (ratio) => {
      if (state !== "loading") return;
      const percent = Math.round(ratio * 100);
      progress.value = percent;
      if (percent >= 90) {
        statusLine.textContent = "Savaş alanı hazırlanıyor…";
      } else if (percent >= lastPercent + 10) {
        lastPercent = percent;
        statusLine.textContent = "Oyun yükleniyor · %" + percent;
      }
    });
    if (state !== "loading") return;
    state = "playing";
    rememberGame(JSON.stringify(manifest));
    cover.hidden = true;
    updateRotateHint();
    canvas.focus({ preventScroll: true });
  } catch (error) {
    console.error(error);
    if (state !== "failed") {
      showFailure("Oyun dosyaları açılamadı. Bağlantını kontrol edip yeniden dene.");
    }
  }
}

window.launch = launch;
start.addEventListener("click", launch);
narrowPortrait.addEventListener("change", updateRotateHint);
canvas.addEventListener("webglcontextlost", () => {
  showFailure("Tarayıcı 3B görüntüyü durdurdu. Oyun alanını yeniden açmak için tekrar dene.");
});
}
