/*
 * Runs in the PAGE world (not the extension isolated world) inside Google
 * Maps embed iframes. Forces scroll-to-zoom without Ctrl/Cmd and ensures the
 * +/- zoom controls are visible.
 *
 * Declared with "world": "MAIN" in the manifest so it can touch google.maps
 * despite the embed's CSP.
 */
(function () {
  "use strict";

  function isOurPreview() {
    try {
      const origins = location.ancestorOrigins;
      if (!origins || origins.length === 0) return false;
      for (let i = 0; i < origins.length; i++) {
        if (String(origins[i]).startsWith("chrome-extension://")) return true;
      }
    } catch (_) {
      /* ignore */
    }
    return false;
  }

  if (!isOurPreview()) return;

  const ZOOM_OPTS = {
    gestureHandling: "greedy",
    scrollwheel: true,
    zoomControl: true,
    disableDoubleClickZoom: false,
  };

  function applyZoomOpts(map) {
    if (!map || typeof map.setOptions !== "function") return;
    try {
      map.setOptions(ZOOM_OPTS);
    } catch (_) {
      /* ignore */
    }
  }

  function hookMapConstructor() {
    if (!window.google || !google.maps || typeof google.maps.Map !== "function") {
      return false;
    }
    const Original = google.maps.Map;
    if (Original.__mpGreedyZoom) return true;

    function Map(el, opts) {
      const next = Object.assign({}, opts || {}, ZOOM_OPTS);
      const map = new Original(el, next);
      applyZoomOpts(map);
      // Embed code sometimes tweaks options after construction.
      setTimeout(() => applyZoomOpts(map), 0);
      setTimeout(() => applyZoomOpts(map), 250);
      setTimeout(() => applyZoomOpts(map), 1000);
      try {
        google.maps.event.addListenerOnce(map, "idle", () => applyZoomOpts(map));
        google.maps.event.addListenerOnce(map, "tilesloaded", () => applyZoomOpts(map));
      } catch (_) {
        /* ignore */
      }
      return map;
    }

    Map.prototype = Original.prototype;
    Object.assign(Map, Original);
    Map.__mpGreedyZoom = true;
    google.maps.Map = Map;
    return true;
  }

  if (hookMapConstructor()) return;

  const started = Date.now();
  const timer = setInterval(() => {
    if (hookMapConstructor() || Date.now() - started > 15000) {
      clearInterval(timer);
    }
  }, 20);
})();
