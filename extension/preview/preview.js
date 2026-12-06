// Renders the interactive Google Maps embed for ?q=<address>.
// This page is loaded in an iframe by the content script. It is a separate
// extension page so the embedding site's CSP can't block the Google frame.
(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const query = (params.get("q") || "").trim();
  const lang = (params.get("hl") || "en").trim();

  const status = document.getElementById("status");
  const map = document.getElementById("map");

  if (!query) {
    status.textContent = "No address to show.";
    return;
  }

  // `output=embed` is the keyless embed: fully interactive (zoom, pan, drag,
  // click places, street view), same as maps.google.com.
  const url = new URL("https://www.google.com/maps");
  url.searchParams.set("q", query);
  url.searchParams.set("output", "embed");
  url.searchParams.set("hl", lang);

  map.addEventListener("load", () => {
    status.hidden = true;
  });
  map.src = url.toString();
})();
