const STORAGE_KEY = "multiPreview";

const toggle = document.getElementById("multiPreview");

chrome.storage.sync.get({ [STORAGE_KEY]: false }, (result) => {
  toggle.checked = !!result[STORAGE_KEY];
});

toggle.addEventListener("change", () => {
  chrome.storage.sync.set({ [STORAGE_KEY]: toggle.checked });
});
