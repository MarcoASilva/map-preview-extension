/*
 * Nominatim geocoding with chrome.storage cache via MapPreviewGroups.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.MapPreviewGeocode = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const NOMINATIM = "https://nominatim.openstreetmap.org/search";

  function createGeocoder(groupsApi, fetchImpl) {
    const groups = groupsApi;
    const fetchFn = fetchImpl || fetch.bind(globalThis);
    let chain = Promise.resolve();

    function sleep(ms) {
      return new Promise((r) => setTimeout(r, ms));
    }

    async function geocodeOne(address) {
      const cached = await groups.getGeocode(address);
      if (cached && typeof cached.lat === "number" && typeof cached.lon === "number") {
        return { lat: cached.lat, lon: cached.lon, cached: true };
      }

      const url = new URL(NOMINATIM);
      url.searchParams.set("q", address);
      url.searchParams.set("format", "json");
      url.searchParams.set("limit", "1");

      // Identify the app in the query string — browsers forbid setting User-Agent
      // on fetch(), and Nominatim asks clients to identify themselves.
      url.searchParams.set("email", "address-map-preview-extension@localhost");

      const res = await fetchFn(url.toString(), {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new Error("Geocode HTTP " + res.status);
      const json = await res.json();
      if (!Array.isArray(json) || json.length === 0) {
        return null;
      }
      const lat = parseFloat(json[0].lat);
      const lon = parseFloat(json[0].lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      await groups.setGeocode(address, lat, lon);
      return { lat, lon, cached: false };
    }

    // Serialize requests and space them ~1.1s apart (Nominatim courtesy).
    function geocode(address) {
      const job = chain.then(async () => {
        const result = await geocodeOne(address);
        await sleep(1100);
        return result;
      });
      // Keep the chain alive even if one lookup fails.
      chain = job.catch(() => sleep(1100));
      return job;
    }

    return { geocode };
  }

  return { createGeocoder };
});
