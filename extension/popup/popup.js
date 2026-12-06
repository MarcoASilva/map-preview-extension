(function () {
  "use strict";

  const STORAGE_KEY = "multiPreview";
  const groupsApi = MapPreviewGroups.createDefaultApi();

  const TRASH_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">' +
    '<path fill="currentColor" d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>';

  const toggle = document.getElementById("multiPreview");
  const emptyEl = document.getElementById("groupsEmpty");
  const listEl = document.getElementById("groupsList");
  const confirmEl = document.getElementById("confirm");
  const confirmTitle = document.getElementById("confirmTitle");
  const confirmCancel = document.getElementById("confirmCancel");
  const confirmOk = document.getElementById("confirmOk");

  let confirmAction = null;
  /** @type {Set<string>} */
  const expanded = new Set();

  chrome.storage.sync.get({ [STORAGE_KEY]: false }, (result) => {
    toggle.checked = !!result[STORAGE_KEY];
  });

  toggle.addEventListener("change", () => {
    chrome.storage.sync.set({ [STORAGE_KEY]: toggle.checked });
  });

  function askConfirm(message, okLabel, action) {
    confirmTitle.textContent = message;
    confirmOk.textContent = okLabel || "Delete";
    confirmAction = action;
    confirmEl.hidden = false;
    confirmOk.focus();
  }

  function closeConfirm() {
    confirmEl.hidden = true;
    confirmAction = null;
  }

  confirmCancel.addEventListener("click", closeConfirm);
  confirmEl.addEventListener("click", (e) => {
    if (e.target === confirmEl) closeConfirm();
  });
  confirmOk.addEventListener("click", async () => {
    const action = confirmAction;
    closeConfirm();
    if (action) await action();
  });

  async function openGroupOnPage(groupId) {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (tab && tab.id != null && /^https?:/.test(tab.url || "")) {
      try {
        const result = await chrome.tabs.sendMessage(tab.id, {
          type: "mp-open-group",
          groupId,
        });
        if (result && result.ok) {
          window.close();
          return;
        }
      } catch (_) {
        /* no content script on this tab */
      }
    }
    await chrome.tabs.create({
      url: chrome.runtime.getURL("group/group.html?id=" + encodeURIComponent(groupId)),
    });
    window.close();
  }

  function renderGroups(groups) {
    listEl.textContent = "";
    if (!groups.length) {
      emptyEl.hidden = false;
      listEl.hidden = true;
      return;
    }
    emptyEl.hidden = true;
    listEl.hidden = false;

    for (const group of groups) {
      const isOpen = expanded.has(group.id);
      const card = document.createElement("article");
      card.className = "group" + (isOpen ? " is-open" : "");

      const top = document.createElement("div");
      top.className = "group-top";

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "group-toggle";
      toggleBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
      toggleBtn.setAttribute(
        "aria-label",
        (isOpen ? "Collapse" : "Expand") + " " + group.name
      );
      toggleBtn.innerHTML = '<span class="chevron" aria-hidden="true"></span>';
      toggleBtn.addEventListener("click", () => {
        if (expanded.has(group.id)) expanded.delete(group.id);
        else expanded.add(group.id);
        renderGroups(groups);
      });

      const nameInput = document.createElement("input");
      nameInput.className = "group-name";
      nameInput.type = "text";
      nameInput.value = group.name;
      nameInput.title = "Rename group";
      nameInput.addEventListener("click", (e) => e.stopPropagation());
      nameInput.addEventListener("change", async () => {
        try {
          await groupsApi.renameGroup(group.id, nameInput.value);
          await refresh();
        } catch (_) {
          nameInput.value = group.name;
        }
      });

      const previewBtn = document.createElement("button");
      previewBtn.type = "button";
      previewBtn.className = "btn primary";
      previewBtn.textContent = "Preview";
      previewBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openGroupOnPage(group.id);
      });

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "btn danger";
      deleteBtn.textContent = "Delete";
      deleteBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        askConfirm(
          'Delete group "' + group.name + '" and all of its addresses?',
          "Delete",
          async () => {
            expanded.delete(group.id);
            await groupsApi.deleteGroup(group.id);
            await refresh();
          }
        );
      });

      top.append(toggleBtn, nameInput, previewBtn, deleteBtn);

      const places = document.createElement("ul");
      places.className = "places";
      places.hidden = !isOpen;
      if (!group.places.length) {
        const li = document.createElement("li");
        li.className = "place";
        li.innerHTML = '<span class="place-address">No addresses yet</span>';
        places.append(li);
      } else {
        for (const place of group.places) {
          const li = document.createElement("li");
          li.className = "place";
          const text = document.createElement("div");
          text.className = "place-text";
          const lab = document.createElement("span");
          lab.className = "place-label";
          lab.textContent = place.label;
          lab.title = place.label;
          const addr = document.createElement("span");
          addr.className = "place-address";
          addr.textContent = place.address;
          addr.title = place.address;
          text.append(lab, addr);
          const removeBtn = document.createElement("button");
          removeBtn.type = "button";
          removeBtn.className = "icon-delete";
          removeBtn.title = "Remove address";
          removeBtn.setAttribute("aria-label", "Remove " + place.label);
          removeBtn.innerHTML = TRASH_SVG;
          removeBtn.addEventListener("click", () => {
            askConfirm(
              'Remove "' + place.label + '" from "' + group.name + '"?',
              "Remove",
              async () => {
                await groupsApi.removePlace(group.id, place.id);
                await refresh();
              }
            );
          });
          li.append(text, removeBtn);
          places.append(li);
        }
      }

      card.append(top, places);
      listEl.append(card);
    }
  }

  async function refresh() {
    const groups = await groupsApi.listGroups();
    renderGroups(groups);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes.groups || changes.groupSeq)) refresh();
  });

  refresh().catch(() => {
    emptyEl.textContent = "Could not load groups.";
  });
})();
