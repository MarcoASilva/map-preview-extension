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
  const MENU_TAG = "mp-context-menu";
  const DIALOG_TAG = "mp-group-dialog";
  const DONE_ATTR = "data-mp-done";
  const LONG_PRESS_MS = 500;
  const MOVE_TOLERANCE = 8;

  const groupsApi =
    window.MapPreviewGroups && window.MapPreviewGroups.createDefaultApi
      ? window.MapPreviewGroups.createDefaultApi()
      : null;

  // Text under these elements is never scanned.
  const SKIP_SELECTOR = [
    "script", "style", "noscript", "template", "textarea", "input", "select",
    "option", "button", "summary", "svg", "canvas", "iframe", "code", "title",
    '[contenteditable=""]', '[contenteditable="true"]', '[role="button"]',
    `[${DONE_ATTR}]`, BUTTON_TAG, HOST_TAG, MENU_TAG, DIALOG_TAG,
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
    btn.title = "Preview on map: " + address + " (press and hold for group options)";
    btn.setAttribute("aria-label", "Preview on map: " + address);
    btn.innerHTML = PIN_SVG;

    let suppressClick = false;
    let pressTimer = null;
    let startX = 0;
    let startY = 0;

    function clearPress() {
      if (pressTimer !== null) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    }

    host.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      if (e.button !== 0 && e.pointerType === "mouse") return;
      suppressClick = false;
      startX = e.clientX;
      startY = e.clientY;
      clearPress();
      pressTimer = setTimeout(() => {
        pressTimer = null;
        suppressClick = true;
        showPinContextMenu(address, host);
      }, LONG_PRESS_MS);
    });
    host.addEventListener("pointermove", (e) => {
      if (pressTimer === null) return;
      if (
        Math.abs(e.clientX - startX) > MOVE_TOLERANCE ||
        Math.abs(e.clientY - startY) > MOVE_TOLERANCE
      ) {
        clearPress();
      }
    });
    host.addEventListener("pointerup", (e) => {
      e.stopPropagation();
      clearPress();
    });
    host.addEventListener("pointercancel", (e) => {
      e.stopPropagation();
      clearPress();
    });
    host.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      togglePreview(address, host);
    });
    for (const type of ["mousedown", "mouseup", "dblclick"]) {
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

  // ---- pin context menu + add-to-group dialog ----------------------------

  let menuHost = null;
  let dialogHost = null;

  const MENU_CSS = `
    :host { all: initial; }
    .menu {
      position: fixed; z-index: 2147483647;
      min-width: 180px;
      background: #fff; color: #202124;
      border: 1px solid rgba(0,0,0,.15); border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0,0,0,.25);
      font: 13px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      padding: 4px; overflow: hidden;
    }
    button {
      all: unset; box-sizing: border-box; display: block; width: 100%;
      padding: 8px 10px; border-radius: 6px; cursor: pointer;
    }
    button:hover, button:focus-visible { background: #e8f0fe; color: #174ea6; }
    @media (prefers-color-scheme: dark) {
      .menu { background: #292a2d; color: #e8eaed; border-color: rgba(255,255,255,.15); }
      button:hover, button:focus-visible { background: #3c4043; color: #8ab4f8; }
    }
  `;

  const DIALOG_CSS = `
    :host { all: initial; }
    .backdrop {
      position: fixed; inset: 0; z-index: 2147483647;
      background: rgba(0,0,0,.35);
      display: flex; align-items: center; justify-content: center;
      padding: 16px;
      font: 13px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      color: #202124;
    }
    .card {
      width: min(360px, 100%);
      background: #fff; border-radius: 12px;
      box-shadow: 0 12px 40px rgba(0,0,0,.35);
      padding: 16px;
      display: flex; flex-direction: column; gap: 12px;
    }
    h2 { margin: 0; font-size: 15px; font-weight: 600; }
    label { display: flex; flex-direction: column; gap: 4px; font-weight: 500; }
    input, select {
      font: inherit; padding: 8px 10px; border-radius: 8px;
      border: 1px solid #dadce0; background: #fff; color: inherit;
    }
    input:focus, select:focus { outline: 2px solid #1a73e8; outline-offset: 1px; }
    .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
    .actions button {
      font: inherit; border-radius: 8px; padding: 8px 12px; cursor: pointer;
      border: 1px solid #dadce0; background: #fff;
    }
    .actions .primary {
      background: #1a73e8; color: #fff; border-color: #1a73e8;
    }
    .actions .primary:hover { background: #1558b0; }
    .hint { color: #5f6368; font-weight: 400; font-size: 12px; }
    .new-name[hidden] { display: none; }
    @media (prefers-color-scheme: dark) {
      .card { background: #292a2d; color: #e8eaed; }
      input, select, .actions button { background: #202124; border-color: #3c4043; color: #e8eaed; }
      .actions .primary { background: #8ab4f8; color: #202124; border-color: #8ab4f8; }
      .hint { color: #9aa0a6; }
    }
  `;

  function closePinContextMenu() {
    if (menuHost) {
      menuHost.remove();
      menuHost = null;
    }
    document.removeEventListener("pointerdown", onMenuOutside, true);
    document.removeEventListener("keydown", onMenuKey, true);
  }

  function onMenuOutside(e) {
    if (!menuHost) return;
    if (e.composedPath().includes(menuHost)) return;
    closePinContextMenu();
  }

  function onMenuKey(e) {
    if (e.key === "Escape") closePinContextMenu();
  }

  function showPinContextMenu(address, anchor) {
    closePinContextMenu();
    const host = document.createElement(MENU_TAG);
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = MENU_CSS;
    const menu = document.createElement("div");
    menu.className = "menu";
    menu.setAttribute("role", "menu");
    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.textContent = "Add to group preview";
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      closePinContextMenu();
      openAddToGroupDialog(address);
    });
    menu.append(item);
    root.append(style, menu);
    document.documentElement.append(host);
    menuHost = host;

    const r = anchor.getBoundingClientRect();
    const top = Math.min(r.bottom + 6, window.innerHeight - 48);
    const left = Math.min(r.left, window.innerWidth - 200);
    menu.style.top = Math.max(8, top) + "px";
    menu.style.left = Math.max(8, left) + "px";

    document.addEventListener("pointerdown", onMenuOutside, true);
    document.addEventListener("keydown", onMenuKey, true);
    item.focus();
  }

  function closeAddToGroupDialog() {
    if (dialogHost) {
      dialogHost.remove();
      dialogHost = null;
    }
  }

  async function openAddToGroupDialog(address) {
    if (!groupsApi) {
      window.alert("Group previews are unavailable in this context.");
      return;
    }
    closeAddToGroupDialog();

    const groups = await groupsApi.listGroups();
    const defaultName = await groupsApi.peekNextGroupName();

    const host = document.createElement(DIALOG_TAG);
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = DIALOG_CSS;
    const backdrop = document.createElement("div");
    backdrop.className = "backdrop";
    backdrop.innerHTML =
      '<div class="card" role="dialog" aria-modal="true" aria-label="Add to group preview">' +
      "<h2>Add to group preview</h2>" +
      '<label>Label<span class="hint">Shown on the group map</span>' +
      '<input id="label" type="text" /></label>' +
      "<label>Group" +
      '<select id="group"></select></label>' +
      '<label class="new-name" id="newNameWrap" hidden>New group name' +
      '<input id="newName" type="text" /></label>' +
      '<div class="actions">' +
      '<button type="button" id="cancel">Cancel</button>' +
      '<button type="button" class="primary" id="save">Add</button>' +
      "</div></div>";
    root.append(style, backdrop);
    document.documentElement.append(host);
    dialogHost = host;

    const card = backdrop.querySelector(".card");
    const labelEl = card.querySelector("#label");
    const groupEl = card.querySelector("#group");
    const newWrap = card.querySelector("#newNameWrap");
    const newNameEl = card.querySelector("#newName");
    const cancelBtn = card.querySelector("#cancel");
    const saveBtn = card.querySelector("#save");

    labelEl.value = address;
    const createOpt = document.createElement("option");
    createOpt.value = "__new__";
    createOpt.textContent = "Create new group…";
    groupEl.append(createOpt);
    for (const g of groups) {
      const opt = document.createElement("option");
      opt.value = g.id;
      opt.textContent = g.name + " (" + g.places.length + ")";
      groupEl.append(opt);
    }
    if (groups.length) groupEl.value = groups[0].id;
    else {
      groupEl.value = "__new__";
      newWrap.hidden = false;
      newNameEl.value = defaultName;
    }

    function syncNewName() {
      const isNew = groupEl.value === "__new__";
      newWrap.hidden = !isNew;
      if (isNew && !newNameEl.value) newNameEl.value = defaultName;
    }
    groupEl.addEventListener("change", syncNewName);

    cancelBtn.addEventListener("click", closeAddToGroupDialog);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeAddToGroupDialog();
    });
    card.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeAddToGroupDialog();
    });

    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      try {
        let groupId = groupEl.value;
        if (groupId === "__new__") {
          const created = await groupsApi.createGroup(newNameEl.value);
          groupId = created.id;
        }
        await groupsApi.addPlace(groupId, address, labelEl.value);
        closeAddToGroupDialog();
      } catch (err) {
        saveBtn.disabled = false;
        window.alert((err && err.message) || "Could not save.");
      }
    });

    labelEl.focus();
    labelEl.select();
  }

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
    .badge {
      flex-shrink: 0; font-size: 11px; font-weight: 500; color: #5f6368;
      background: #e8eaed; border-radius: 999px; padding: 2px 8px; white-space: nowrap;
    }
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
      .badge { background: #3c4043; color: #9aa0a6; }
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
  /** @type {Map<string, object>} panel key -> panel state */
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

  function groupPreviewUrl(groupId) {
    // embedded=1 hides the inner page toolbar so we don't double the header
    // (outer panel already has title / Leaflet badge / Open in Google Maps / close).
    return (
      chrome.runtime.getURL("group/group.html") +
      "?id=" +
      encodeURIComponent(groupId) +
      "&embedded=1"
    );
  }

  function groupPanelKey(groupId) {
    return "group:" + groupId;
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
          const keep = activePanel && panels.get(activePanel.key);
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
      key: address,
      address,
      kind: "address",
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

  function createGroupPanel(group) {
    const key = groupPanelKey(group.id);
    const host = document.createElement(HOST_TAG);
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = PANEL_CSS;

    const panel = document.createElement("div");
    panel.className = "panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Group preview: " + group.name);
    panel.style.width = "min(520px, calc(100vw - 16px))";
    panel.style.height = "min(420px, calc(100vh - 16px))";

    const header = document.createElement("div");
    header.className = "header";
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = group.name;
    title.title = group.name;
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = "with Leaflet";
    badge.title = "Map rendered with Leaflet and OpenStreetMap";
    const open = document.createElement("a");
    open.className = "open";
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.textContent = "Open in Google Maps ↗";
    open.href = groupsApi
      ? groupsApi.googleMapsGroupUrl(group.places)
      : "https://www.google.com/maps";
    const close = document.createElement("button");
    close.className = "close";
    close.type = "button";
    close.title = "Close (Esc)";
    close.setAttribute("aria-label", "Close group preview");
    close.textContent = "×";
    header.append(title, badge, open, close);

    const frame = document.createElement("iframe");
    frame.title = "Group map preview";
    frame.allow = "fullscreen";
    frame.setAttribute("allowfullscreen", "");

    panel.append(header, frame);
    root.append(style, panel);
    document.documentElement.append(host);

    const state = {
      host,
      panel,
      title,
      open,
      frame,
      key,
      address: key,
      kind: "group",
      groupId: group.id,
      source: null,
      copyTimer: null,
      highlightTimer: null,
    };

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
          if (panels.get(state.key) === state) state.copy.title = "Copy address";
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
      if (panels.get(state.key) !== state) return;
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
    panels.set(state.key, state);
    openCount += 1;

    try {
      state.frame.src = previewUrl(address);
    } catch (_) {
      state.frame.removeAttribute("src");
      state.title.textContent = "Extension was updated - please reload this page.";
    }

    positionNewPanel(state, source, 360);
    bringToFront(state);
    syncGlobalListeners();
  }

  function positionNewPanel(state, source, panelH) {
    const offset = multiPreview || state.kind === "group" ? cascadeOffset() : { x: 0, y: 0 };
    let left = 24 + offset.x;
    let top = 24 + offset.y;
    if (source && source.getBoundingClientRect) {
      const r = source.getBoundingClientRect();
      const below = window.innerHeight - r.bottom;
      top =
        below >= panelH + 16
          ? r.bottom + 8 + offset.y
          : r.top - panelH - 8 + offset.y;
      left = r.left + offset.x;
    }
    placePanel(state.panel, left, top);
  }

  async function openGroupPreview(groupId, source) {
    if (!groupsApi) return { ok: false, error: "unavailable" };
    const key = groupPanelKey(groupId);
    const existing = panels.get(key);
    if (existing) {
      highlightPanel(existing);
      return { ok: true, highlighted: true };
    }

    const group = await groupsApi.getGroup(groupId);
    if (!group) return { ok: false, error: "not_found" };

    if (!multiPreview) {
      for (const panel of [...panels.values()]) closePanel(panel);
    }

    const state = createGroupPanel(group);
    panels.set(state.key, state);
    openCount += 1;

    try {
      state.frame.src = groupPreviewUrl(groupId);
    } catch (_) {
      state.frame.removeAttribute("src");
      state.title.textContent = "Extension was updated - please reload this page.";
    }

    positionNewPanel(state, source || null, 420);
    bringToFront(state);
    syncGlobalListeners();
    return { ok: true };
  }

  function closePanel(state) {
    if (!state) return;
    if (panels.get(state.key) === state) panels.delete(state.key);
    if (activePanel === state) activePanel = null;
    if (state.copyTimer) clearTimeout(state.copyTimer);
    if (state.highlightTimer) clearTimeout(state.highlightTimer);
    state.frame.removeAttribute("src");
    state.host.remove();
    syncGlobalListeners();
  }

  function onKeyDown(e) {
    if (e.key !== "Escape") return;
    if (dialogHost) {
      closeAddToGroupDialog();
      return;
    }
    if (menuHost) {
      closePinContextMenu();
      return;
    }
    if (activePanel && panels.has(activePanel.key)) {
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
    if (
      path.some(
        (n) =>
          n.localName === HOST_TAG ||
          n.localName === BUTTON_TAG ||
          n.localName === MENU_TAG ||
          n.localName === DIALOG_TAG
      )
    ) {
      return;
    }
    for (const panel of [...panels.values()]) closePanel(panel);
  }

  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || message.type !== "mp-open-group") return;
      openGroupPreview(message.groupId)
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
      return true;
    });
  } catch (_) {
    /* harness without messaging */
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
