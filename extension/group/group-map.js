/*
 * Renders a Leaflet + OSM map for a group of labeled places.
 * Expects global L (Leaflet) and MapPreviewGroups / MapPreviewGeocode.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.MapPreviewGroupMap = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function assetUrl(path) {
    try {
      if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL) {
        return chrome.runtime.getURL(path);
      }
    } catch (_) {
      /* harness */
    }
    return "/" + path.replace(/^\//, "");
  }

  function configureDefaultIcon() {
    if (!globalThis.L || !L.Icon || !L.Icon.Default) return;
    // Leaflet's Default icon prepends a detected imagePath to iconUrl. That
    // breaks absolute chrome-extension:// URLs, so drop the override and set
    // full paths ourselves.
    delete L.Icon.Default.prototype._getIconUrl;
    L.Icon.Default.mergeOptions({
      iconUrl: assetUrl("vendor/leaflet/marker-icon.png"),
      iconRetinaUrl: assetUrl("vendor/leaflet/marker-icon-2x.png"),
      shadowUrl: assetUrl("vendor/leaflet/marker-shadow.png"),
    });
  }

  /**
   * @param {object} opts
   * @param {HTMLElement} opts.container
   * @param {object} opts.group  { name, places:[{address,label}] }
   * @param {object} opts.groupsApi
   * @param {HTMLElement} [opts.statusEl]
   * @param {HTMLElement} [opts.missesEl]
   */
  async function renderGroupMap(opts) {
    const { container, group, groupsApi, statusEl, missesEl } = opts;
    if (!globalThis.L) throw new Error("Leaflet not loaded");
    configureDefaultIcon();

    const map = L.map(container, { scrollWheelZoom: true });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);

    const geocoder = globalThis.MapPreviewGeocode.createGeocoder(groupsApi);
    const places = group.places || [];
    const bounds = [];
    const misses = [];

    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent =
        places.length === 0 ? "This group has no addresses yet." : "Locating places…";
    }

    for (let i = 0; i < places.length; i++) {
      const place = places[i];
      if (statusEl && places.length) {
        statusEl.textContent = "Locating " + (i + 1) + " of " + places.length + "…";
      }
      let coords = null;
      try {
        coords = await geocoder.geocode(place.address);
      } catch (_) {
        coords = null;
      }
      if (!coords) {
        misses.push(place);
        continue;
      }
      const marker = L.marker([coords.lat, coords.lon]).addTo(map);
      const label = place.label || place.address;
      marker.bindTooltip(label, { permanent: true, direction: "top", offset: [0, -12] });
      marker.bindPopup(
        "<strong>" +
          escapeHtml(label) +
          "</strong><br>" +
          escapeHtml(place.address)
      );
      bounds.push([coords.lat, coords.lon]);
    }

    if (statusEl) {
      if (bounds.length === 0) {
        statusEl.hidden = false;
        statusEl.textContent =
          places.length === 0
            ? "This group has no addresses yet."
            : "Could not locate any addresses on the map.";
        map.setView([20, 0], 2);
      } else {
        statusEl.hidden = true;
        if (bounds.length === 1) map.setView(bounds[0], 14);
        else map.fitBounds(bounds, { padding: [28, 28] });
      }
    } else if (bounds.length === 1) {
      map.setView(bounds[0], 14);
    } else if (bounds.length > 1) {
      map.fitBounds(bounds, { padding: [28, 28] });
    } else {
      map.setView([20, 0], 2);
    }

    if (missesEl) {
      if (misses.length === 0) {
        missesEl.hidden = true;
        missesEl.textContent = "";
      } else {
        missesEl.hidden = false;
        missesEl.innerHTML =
          "<strong>Not found:</strong> " +
          misses.map((p) => escapeHtml(p.label || p.address)).join("; ");
      }
    }

    // Leaflet needs a refresh after the container becomes visible/sized.
    setTimeout(() => map.invalidateSize(), 50);
    return map;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  return { renderGroupMap, configureDefaultIcon, assetUrl };
});
