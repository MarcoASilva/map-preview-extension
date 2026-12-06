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

  // ---- preview panel ------------------------------------------------------

  const PANEL_CSS = `
    :host { all: initial; }
    .panel {
      position: fixed; z-index: 2147483647;
      display: flex; flex-direction: column;
      width: min(460px, calc(100vw - 16px)); height: min(360px, calc(100vh - 16px));
      min-width: 260px; min-height: 200px;
      resize: both; overflow: hidden;
      background: #fff; color: #202124;
      border: 1px solid rgba(0,0,0,.2); border-radius: 10px;
      box-shadow: 0 8px 30px rgba(0,0,0,.35);
      font: 13px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .panel[hidden] { display: none; }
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

  let ui = null; // { host, panel, title, copy, open, frame, address, source, copyTimer }

  function mapsUrl(address) {
    return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(address);
  }

  function previewUrl(address) {
    const params = new URLSearchParams({ q: address, hl: navigator.language || "en" });
    return chrome.runtime.getURL("preview/preview.html") + "?" + params;
  }

  function ensureUi() {
    if (ui && ui.host.isConnected) return ui;

    const host = document.createElement(HOST_TAG);
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = PANEL_CSS;

    const panel = document.createElement("div");
    panel.className = "panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Map preview");
    panel.hidden = true;

    const header = document.createElement("div");
    header.className = "header";
    const title = document.createElement("span");
    title.className = "title";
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

    copy.addEventListener("click", () => copyAddress());
    close.addEventListener("click", closePreview);
    enableDragging(header, panel);

    ui = { host, panel, title, copy, open, frame, address: null, source: null, copyTimer: null };
    return ui;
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

  async function copyAddress() {
    if (!ui || !ui.address) return;
    const text = ui.address;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        copyViaTextarea(text);
      }
      showCopied();
    } catch (_) {
      try {
        copyViaTextarea(text);
        showCopied();
      } catch (_) {
        ui.copy.title = "Could not copy";
        window.setTimeout(() => {
          if (ui) ui.copy.title = "Copy address";
        }, 1500);
      }
    }
  }

  function showCopied() {
    if (!ui) return;
    if (ui.copyTimer) clearTimeout(ui.copyTimer);
    ui.copy.classList.add("copied");
    ui.copy.innerHTML = CHECK_SVG;
    ui.copy.title = "Copied!";
    ui.copy.setAttribute("aria-label", "Address copied");
    ui.copyTimer = setTimeout(() => {
      if (!ui) return;
      ui.copy.classList.remove("copied");
      ui.copy.innerHTML = COPY_SVG;
      ui.copy.title = "Copy address";
      ui.copy.setAttribute("aria-label", "Copy address");
      ui.copyTimer = null;
    }, 1500);
  }

  function enableDragging(handle, panel) {
    let offsetX = 0;
    let offsetY = 0;
    handle.addEventListener("pointerdown", (e) => {
      if (e.target.closest("a, button") || e.button !== 0) return;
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
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    const maxLeft = Math.max(margin, window.innerWidth - w - margin);
    const maxTop = Math.max(margin, window.innerHeight - h - margin);
    panel.style.left = Math.min(Math.max(margin, left), maxLeft) + "px";
    panel.style.top = Math.min(Math.max(margin, top), maxTop) + "px";
  }

  function togglePreview(address, source) {
    if (ui && !ui.panel.hidden && ui.address === address && ui.source === source) {
      closePreview();
    } else {
      openPreview(address, source);
    }
  }

  function openPreview(address, source) {
    const u = ensureUi();
    u.address = address;
    u.source = source;
    u.title.textContent = address;
    u.title.title = address;
    u.open.href = mapsUrl(address);
    try {
      u.frame.src = previewUrl(address);
    } catch (err) {
      // Happens after the extension is reloaded/updated while the tab is open.
      u.frame.removeAttribute("src");
      u.title.textContent = "Extension was updated - please reload this page.";
    }

    const wasHidden = u.panel.hidden;
    u.panel.hidden = false;
    if (wasHidden) {
      // Anchor under (or above) the button the first time; afterwards keep
      // wherever the user dragged it.
      const r = source.getBoundingClientRect();
      const below = window.innerHeight - r.bottom;
      const top = below >= u.panel.offsetHeight + 16 ? r.bottom + 8 : r.top - u.panel.offsetHeight - 8;
      placePanel(u.panel, r.left, top);
    }
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onOutsidePointerDown, true);
  }

  function closePreview() {
    if (!ui) return;
    ui.panel.hidden = true;
    ui.frame.removeAttribute("src"); // stop the map and free memory
    ui.address = null;
    ui.source = null;
    if (ui.copyTimer) {
      clearTimeout(ui.copyTimer);
      ui.copyTimer = null;
      ui.copy.classList.remove("copied");
      ui.copy.innerHTML = COPY_SVG;
      ui.copy.title = "Copy address";
      ui.copy.setAttribute("aria-label", "Copy address");
    }
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("pointerdown", onOutsidePointerDown, true);
  }

  function onKeyDown(e) {
    if (e.key === "Escape") closePreview();
  }

  function onOutsidePointerDown(e) {
    if (!ui) return;
    const path = e.composedPath();
    if (path.includes(ui.host) || path.some((n) => n.localName === BUTTON_TAG)) return;
    closePreview();
  }

  // ---- go -----------------------------------------------------------------

  function start() {
    if (!document.body) return;
    scan(document.body);
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
