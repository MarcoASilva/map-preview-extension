/*
 * Runs inside Google Maps embed iframes and hides the top-left place card.
 * Our floating panel already shows the address + "Open in Maps", so the card
 * is redundant. Scoped to embeds that are framed by this extension.
 */
(function () {
  "use strict";

  // Only touch embeds that sit under our chrome-extension:// preview page.
  // Without this we'd strip the card from every Maps embed on the web.
  function isOurPreview() {
    try {
      const origins = location.ancestorOrigins;
      if (!origins || origins.length === 0) return false;
      for (let i = 0; i < origins.length; i++) {
        if (String(origins[i]).startsWith("chrome-extension://")) return true;
      }
    } catch (_) {
      /* ancestorOrigins can throw in odd contexts */
    }
    return false;
  }

  if (!isOurPreview()) return;

  const STYLE_ID = "mp-hide-place-card";
  const CSS =
    "embed-place-card-element," +
    ".gm-style .place-card," +
    ".gm-style .default-card," +
    ".default-place-card-container," +
    ".place-details-compact-container{" +
    "display:none!important;" +
    "visibility:hidden!important;" +
    "pointer-events:none!important;" +
    "}";

  // Fallback if the MAIN-world Map hook misses: rewrite plain wheel events
  // into Ctrl+wheel, which the embed already treats as zoom.
  const syntheticWheels = new WeakSet();
  document.addEventListener(
    "wheel",
    (e) => {
      if (syntheticWheels.has(e) || e.ctrlKey || e.metaKey) return;
      // Ignore mostly-horizontal pans (trackpad swipe).
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const fake = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        composed: true,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaZ: e.deltaZ,
        deltaMode: e.deltaMode,
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        ctrlKey: true,
      });
      syntheticWheels.add(fake);
      (e.target || document).dispatchEvent(fake);
    },
    { capture: true, passive: false }
  );

  function injectCss() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function hideCards(root) {
    const scope = root && root.querySelectorAll ? root : document;
    scope.querySelectorAll("embed-place-card-element").forEach((el) => {
      try {
        // Prefer Google's own hide flag (Lit property) when available.
        if ("placeCardHidden" in el) el.placeCardHidden = true;
      } catch (_) {
        /* ignore */
      }
      el.setAttribute("hidden", "");
      el.style.setProperty("display", "none", "important");
    });
  }

  function apply(node) {
    injectCss();
    hideCards(node && node.nodeType === Node.ELEMENT_NODE ? node : document);
  }

  apply();

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (
          node.localName === "embed-place-card-element" ||
          (node.querySelector && node.querySelector("embed-place-card-element"))
        ) {
          apply(node);
          return;
        }
      }
    }
  });

  const start = () =>
    observer.observe(document.documentElement || document.body, {
      childList: true,
      subtree: true,
    });

  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
