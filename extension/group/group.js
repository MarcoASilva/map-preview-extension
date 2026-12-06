(async function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const groupId = (params.get("id") || "").trim();
  const embedded = params.get("embedded") === "1";
  const titleEl = document.getElementById("title");
  const openEl = document.getElementById("openMaps");
  const statusEl = document.getElementById("status");
  const missesEl = document.getElementById("misses");
  const mapEl = document.getElementById("map");
  const toolbar = document.querySelector(".toolbar");

  if (embedded && toolbar) {
    toolbar.hidden = true;
    document.body.classList.add("embedded");
  }

  const groupsApi = MapPreviewGroups.createDefaultApi();

  if (!groupId) {
    statusEl.textContent = "No group specified.";
    openEl.removeAttribute("href");
    return;
  }

  let group;
  try {
    group = await groupsApi.getGroup(groupId);
  } catch (err) {
    statusEl.textContent = "Could not load group.";
    return;
  }

  if (!group) {
    statusEl.textContent = "Group not found.";
    return;
  }

  document.title = group.name + " · Group preview";
  titleEl.textContent = group.name;
  titleEl.title = group.name;
  openEl.href = groupsApi.googleMapsGroupUrl(group.places);

  try {
    await MapPreviewGroupMap.renderGroupMap({
      container: mapEl,
      group,
      groupsApi,
      statusEl,
      missesEl,
    });
  } catch (err) {
    statusEl.hidden = false;
    statusEl.textContent = "Could not render map.";
  }
})();
