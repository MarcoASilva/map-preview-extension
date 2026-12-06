/*
 * Content script: finds addresses in the page, adds a small pin button after
 * each one, and shows a floating, draggable map preview when it is clicked.
 *
 * Design notes
 *  - The page's text is never rewritten; we only split a text node at the end
 *    of a match and insert our button between the halves.
 *  - Button and panel live in shadow roots so page CSS can't break them (and
 *    ours can't leak out).
 *  - The map itself is rendered by an extension page (preview/preview.html).
 *    Extension URLs are exempt from the host page's CSP, so sites with a
 *    strict `frame-src` still work.
 */
(function () {
  "use strict";

  if (window.__mapPreviewLoaded) return;
  window.__mapPreviewLoaded = true;

  const { findAddresses, normalize } = window.MapPreviewDetector;

  const BUTTON_TAG = "mp-address-button";
  const HOST_TAG = "mp-preview-host";
  const DONE_ATTR = "data-mp-done";

  // Text under these elements is never scanned.
  const SKIP_SELECTOR = [
    "script", "style", "noscript", "template", "textarea", "input", "select",
    "option", "button", "summary", "svg", "canvas", "iframe", "code", "title",
    '[contenteditable=""]', '[contenteditable="true"]', '[role="button"]',
    `[${DONE_ATTR}]`, BUTTON_TAG, HOST_TAG,
  ].join(",");

  const PIN_SVG =
    '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">' +
    '<path fill="currentColor" d="M12 2C8.1 2 5 5.1 5 9c0 5.2 7 13 7 13s7-7.8 7-13c0-3.9-3.1-7-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg>';

  const processed = new WeakSet();

  // ---- address button -----------------------------------------------------

  const BUTTON_CSS = `
    :host { all: initial; display: inline; }
    button {
      all: initial;
      box-sizing: border-box;
      display: inline-flex; align-items: center; justify-content: center;
      width: 18px; height: 18px; margin: 0 3px; padding: 0;
      vertical-align: text-bottom;
      border-radius: 50%;
      background: #1a73e8; color: #fff;
      cursor: pointer;
      box-shadow: 0 1px 2px rgba(0,0,0,.35);
      transition: transform .12s ease, background .12s ease;
    }
    button:hover { background: #1558b0; transform: scale(1.18); }
    button:focus-visible { outline: 2px solid #1a73e8; outline-offset: 2px; }
  `;

  function createButton(address) {
    const host = document.createElement(BUTTON_TAG);
    host.dataset.address = address;
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = BUTTON_CSS;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.title = "Preview on map: " + address;
    btn.setAttribute("aria-label", "Preview on map: " + address);
    btn.innerHTML = PIN_SVG;
    // Listen on the host: clicks (and Enter/Space on the inner <button>)
    // bubble out of the shadow root and are retargeted to it.
    host.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePreview(address, host);
    });
    // Keep the host page from reacting (e.g. closing a menu, starting a drag).
    for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup", "dblclick"]) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }
    root.append(style, btn);
    return host;
  }

  // ---- scanning -----------------------------------------------------------

  function shouldSkip(textNode) {
    const el = textNode.parentElement;
    return !el || el.closest(SKIP_SELECTOR) !== null;
  }

  function processTextNode(node) {
    if (processed.has(node)) return;
    processed.add(node);
    if (!node.isConnected || shouldSkip(node)) return;

    const matches = findAddresses(node.nodeValue);
    if (matches.length === 0) return;

    const anchor = node.parentElement.closest("a");

    // Right-to-left so earlier offsets stay valid after each split.
    let current = node;
    for (let i = matches.length - 1; i >= 0; i--) {
      const m = matches[i];
      const after = current.splitText(m.end);
      processed.add(after);
      const button = createButton(m.text);
      if (anchor) {
        // Never put a clickable inside another link.
        if (!(anchor.nextElementSibling && anchor.nextElementSibling.localName === BUTTON_TAG)) {
          anchor.after(button);
        }
      } else {
        current.parentNode.insertBefore(button, after);
      }
    }
  }

  // <address> elements are explicitly marked up by the page author, often with
  // one part per line. Treat the whole element as a single address.
  function processAddressElement(el) {
    if (el.hasAttribute(DONE_ATTR)) return;
    el.setAttribute(DONE_ATTR, "");
    if (el.closest(`a, button, ${HOST_TAG}`)) return;
    const text = normalize(
      (el.innerText || "")
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .join(", ")
    );
    if (text.length < 6 || text.length > 300) {
      el.removeAttribute(DONE_ATTR);
      return;
    }
    el.append(createButton(text));
  }

  function scan(root) {
    if (root.nodeType === Node.TEXT_NODE) {
      processTextNode(root);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    if (root.nodeType === Node.ELEMENT_NODE && root.closest(SKIP_SELECTOR)) return;

    const scope = root.nodeType === Node.DOCUMENT_NODE ? root.documentElement : root;
    if (scope.localName === "address") processAddressElement(scope);
    scope.querySelectorAll("address").forEach(processAddressElement);

    // Collect first: processing mutates the tree we are walking.
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!processed.has(n) && /\d/.test(n.nodeValue)) nodes.push(n);
    }
    nodes.forEach(processTextNode);
  }

  const pending = new Set();
  let timer = null;

  function flush() {
    timer = null;
    const batch = [...pending];
    pending.clear();
    for (const node of batch) {
      if (node.isConnected) scan(node);
    }
  }

  function schedule() {
    if (timer !== null) return;
    timer = setTimeout(flush, 250);
  }

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.ELEMENT_NODE) {
          const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
          if (el && (el.localName === BUTTON_TAG || el.localName === HOST_TAG)) continue;
          pending.add(node);
        }
      }
    }
    if (pending.size) schedule();
  });

  // ---- preview panels -----------------------------------------------------

  const PANEL_CSS = `
    :host { all: initial; }
    .panel {
      position: fixed; z-index: 2147483646;
      display: flex; flex-direction: column;
      width: min(460px, calc(100vw - 16px)); height: min(360px, calc(100vh - 16px));
      min-width: 260px; min-height: 200px;
      resize: both; overflow: hidden;
      background: #fff; color: #202124;
      border: 1px solid rgba(0,0,0,.2); border-radius: 10px;
      box-shadow: 0 8px 30px rgba(0,0,0,.35);
      font: 13px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      transition: box-shadow .15s ease;
    }
    .panel.highlight {
      box-shadow: 0 0 0 3px #1a73e8, 0 8px 30px rgba(0,0,0,.4);
      animation: mp-pulse .7s ease;
    }
    @keyframes mp-pulse {
      0%, 100% { box-shadow: 0 0 0 3px #1a73e8, 0 8px 30px rgba(0,0,0,.4); }
      50% { box-shadow: 0 0 0 7px rgba(26,115,232,.4), 0 8px 30px rgba(0,0,0,.4); }
    }
    .header {
      display: flex; align-items: center; gap: 8px;
      padding: 6px 8px 6px 12px;
      background: #f1f3f4; border-bottom: 1px solid #dadce0;
      cursor: move; user-select: none; touch-action: none;
    }
    .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
    .icon-btn {
      all: unset; box-sizing: border-box; flex-shrink: 0;
      width: 26px; height: 26px; border-radius: 50%;
      display: inline-flex; align-items: center; justify-content: center;
      cursor: pointer; color: #5f6368;
    }
    .icon-btn:hover { background: #dadce0; color: #202124; }
    .icon-btn.copied { color: #188038; }
    .icon-btn svg { width: 14px; height: 14px; }
    .open {
      color: #1a73e8; text-decoration: none; white-space: nowrap; cursor: pointer;
      padding: 4px 6px; border-radius: 6px;
    }
    .open:hover { background: #e8f0fe; }
    .close {
      all: unset; box-sizing: border-box; width: 26px; height: 26px; border-radius: 50%;
      display: inline-flex; align-items: center; justify-content: center;
      font-size: 18px; line-height: 1; cursor: pointer; color: #5f6368;
    }
    .close:hover { background: #dadce0; }
    .close:focus-visible, .open:focus-visible, .icon-btn:focus-visible { outline: 2px solid #1a73e8; }
    iframe { flex: 1; width: 100%; border: 0; background: #e5e3df; }
    .panel.dragging iframe { pointer-events: none; }
    @media (prefers-color-scheme: dark) {
      .panel { background: #202124; color: #e8eaed; border-color: rgba(255,255,255,.2); }
      .panel.highlight { box-shadow: 0 0 0 3px #8ab4f8, 0 8px 30px rgba(0,0,0,.55); }
      @keyframes mp-pulse {
        0%, 100% { box-shadow: 0 0 0 3px #8ab4f8, 0 8px 30px rgba(0,0,0,.55); }
        50% { box-shadow: 0 0 0 7px rgba(138,180,248,.45), 0 8px 30px rgba(0,0,0,.55); }
      }
      .header { background: #292a2d; border-bottom-color: #3c4043; }
      .open { color: #8ab4f8; } .open:hover { background: #3c4043; }
      .icon-btn { color: #9aa0a6; } .icon-btn:hover { background: #3c4043; color: #e8eaed; }
      .icon-btn.copied { color: #81c995; }
      .close { color: #9aa0a6; } .close:hover { background: #3c4043; }
    }
  `;

  const COPY_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path fill="currentColor" d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>';
  const CHECK_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path fill="currentColor" d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';

  const STORAGE_KEY = "multiPreview";
  /** @type {Map<string, object>} address -> panel state */
  const panels = new Map();
  let multiPreview = false;
  let activePanel = null;
  let zCounter = 2147483640;
  let openCount = 0;
  let globalListenersOn = false;

  function mapsUrl(address) {
    return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(address);
  }

  function previewUrl(address) {
    const params = new URLSearchParams({ q: address, hl: navigator.language || "en" });
    return chrome.runtime.getURL("preview/preview.html") + "?" + params;
  }

  function loadSettings() {
    try {
      chrome.storage.sync.get({ [STORAGE_KEY]: false }, (result) => {
        if (chrome.runtime.lastError) return;
        multiPreview = !!result[STORAGE_KEY];
      });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "sync" || !changes[STORAGE_KEY]) return;
        multiPreview = !!changes[STORAGE_KEY].newValue;
        // Turning multi off: collapse to a single preview (keep the active one).
        if (!multiPreview && panels.size > 1) {
          const keep = activePanel && panels.get(activePanel.address);
          for (const panel of [...panels.values()]) {
            if (panel !== keep) closePanel(panel);
          }
        }
      });
    } catch (_) {
      /* chrome.storage may be missing in the local harness */
    }
  }

  function createPanel(address) {
    const host = document.createElement(HOST_TAG);
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = PANEL_CSS;

    const panel = document.createElement("div");
    panel.className = "panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Map preview: " + address);

    const header = document.createElement("div");
    header.className = "header";
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = address;
    title.title = address;
    const copy = document.createElement("button");
    copy.className = "icon-btn";
    copy.type = "button";
    copy.title = "Copy address";
    copy.setAttribute("aria-label", "Copy address");
    copy.innerHTML = COPY_SVG;
    const open = document.createElement("a");
    open.className = "open";
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.textContent = "Open in Maps ↗";
    open.href = mapsUrl(address);
    const close = document.createElement("button");
    close.className = "close";
    close.type = "button";
    close.title = "Close (Esc)";
    close.setAttribute("aria-label", "Close map preview");
    close.textContent = "×";
    header.append(title, copy, open, close);

    const frame = document.createElement("iframe");
    frame.title = "Google Maps preview";
    frame.referrerPolicy = "no-referrer-when-downgrade";
    frame.allow = "fullscreen";
    frame.setAttribute("allowfullscreen", "");

    panel.append(header, frame);
    root.append(style, panel);
    document.documentElement.append(host);

    const state = {
      host,
      panel,
      title,
      copy,
      open,
      frame,
      address,
      source: null,
      copyTimer: null,
      highlightTimer: null,
    };

    copy.addEventListener("click", () => copyAddress(state));
    close.addEventListener("click", () => closePanel(state));
    panel.addEventListener("pointerdown", () => bringToFront(state));
    enableDragging(header, panel, state);

    return state;
  }

  function copyViaTextarea(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (!ok) throw new Error("execCommand copy failed");
  }

  async function copyAddress(state) {
    if (!state || !state.address) return;
    const text = state.address;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        copyViaTextarea(text);
      }
      showCopied(state);
    } catch (_) {
      try {
        copyViaTextarea(text);
        showCopied(state);
      } catch (_) {
        state.copy.title = "Could not copy";
        window.setTimeout(() => {
          if (panels.get(state.address) === state) state.copy.title = "Copy address";
        }, 1500);
      }
    }
  }

  function showCopied(state) {
    if (state.copyTimer) clearTimeout(state.copyTimer);
    state.copy.classList.add("copied");
    state.copy.innerHTML = CHECK_SVG;
    state.copy.title = "Copied!";
    state.copy.setAttribute("aria-label", "Address copied");
    state.copyTimer = setTimeout(() => {
      if (panels.get(state.address) !== state) return;
      state.copy.classList.remove("copied");
      state.copy.innerHTML = COPY_SVG;
      state.copy.title = "Copy address";
      state.copy.setAttribute("aria-label", "Copy address");
      state.copyTimer = null;
    }, 1500);
  }

  function enableDragging(handle, panel, state) {
    let offsetX = 0;
    let offsetY = 0;
    handle.addEventListener("pointerdown", (e) => {
      if (e.target.closest("a, button") || e.button !== 0) return;
      bringToFront(state);
      const rect = panel.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      handle.setPointerCapture(e.pointerId);
      panel.classList.add("dragging");
      e.preventDefault();
    });
    handle.addEventListener("pointermove", (e) => {
      if (!handle.hasPointerCapture(e.pointerId)) return;
      placePanel(panel, e.clientX - offsetX, e.clientY - offsetY);
    });
    const end = (e) => {
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      panel.classList.remove("dragging");
    };
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }

  function placePanel(panel, left, top) {
    const margin = 8;
    const w = panel.offsetWidth || 460;
    const h = panel.offsetHeight || 360;
    const maxLeft = Math.max(margin, window.innerWidth - w - margin);
    const maxTop = Math.max(margin, window.innerHeight - h - margin);
    panel.style.left = Math.min(Math.max(margin, left), maxLeft) + "px";
    panel.style.top = Math.min(Math.max(margin, top), maxTop) + "px";
  }

  function bringToFront(state) {
    activePanel = state;
    state.panel.style.zIndex = String(++zCounter);
  }

  function highlightPanel(state) {
    bringToFront(state);
    state.panel.classList.remove("highlight");
    // Restart the animation even if it was already highlighting.
    void state.panel.offsetWidth;
    state.panel.classList.add("highlight");
    if (state.highlightTimer) clearTimeout(state.highlightTimer);
    state.highlightTimer = setTimeout(() => {
      state.panel.classList.remove("highlight");
      state.highlightTimer = null;
    }, 900);
  }

  function syncGlobalListeners() {
    const need = panels.size > 0;
    if (need && !globalListenersOn) {
      document.addEventListener("keydown", onKeyDown, true);
      document.addEventListener("pointerdown", onOutsidePointerDown, true);
      globalListenersOn = true;
    } else if (!need && globalListenersOn) {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onOutsidePointerDown, true);
      globalListenersOn = false;
    }
  }

  function cascadeOffset() {
    // Stagger newly opened panels so they don't land in the exact same spot.
    const n = openCount % 6;
    return { x: n * 28, y: n * 28 };
  }

  function togglePreview(address, source) {
    const existing = panels.get(address);

    if (existing) {
      if (multiPreview) {
        existing.source = source;
        highlightPanel(existing);
        return;
      }
      // Single-preview mode: clicking the open address closes it.
      closePanel(existing);
      return;
    }

    if (!multiPreview) {
      for (const panel of [...panels.values()]) closePanel(panel);
    }

    openPanel(address, source);
  }

  function openPanel(address, source) {
    const state = createPanel(address);
    state.source = source;
    panels.set(address, state);
    openCount += 1;

    try {
      state.frame.src = previewUrl(address);
    } catch (_) {
      state.frame.removeAttribute("src");
      state.title.textContent = "Extension was updated - please reload this page.";
    }

    const r = source.getBoundingClientRect();
    const offset = multiPreview ? cascadeOffset() : { x: 0, y: 0 };
    const panelH = 360;
    const below = window.innerHeight - r.bottom;
    const top =
      below >= panelH + 16
        ? r.bottom + 8 + offset.y
        : r.top - panelH - 8 + offset.y;
    placePanel(state.panel, r.left + offset.x, top);
    bringToFront(state);
    syncGlobalListeners();
  }

  function closePanel(state) {
    if (!state) return;
    if (panels.get(state.address) === state) panels.delete(state.address);
    if (activePanel === state) activePanel = null;
    if (state.copyTimer) clearTimeout(state.copyTimer);
    if (state.highlightTimer) clearTimeout(state.highlightTimer);
    state.frame.removeAttribute("src");
    state.host.remove();
    syncGlobalListeners();
  }

  function onKeyDown(e) {
    if (e.key !== "Escape") return;
    if (activePanel && panels.has(activePanel.address)) {
      closePanel(activePanel);
    } else {
      const last = [...panels.values()].pop();
      if (last) closePanel(last);
    }
  }

  function onOutsidePointerDown(e) {
    // In multi-preview mode, panels stay until closed explicitly.
    if (multiPreview) return;
    const path = e.composedPath();
    if (path.some((n) => n.localName === HOST_TAG || n.localName === BUTTON_TAG)) return;
    for (const panel of [...panels.values()]) closePanel(panel);
  }

  // ---- go -----------------------------------------------------------------

  function start() {
    if (!document.body) return;
    loadSettings();
    scan(document.body);
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
