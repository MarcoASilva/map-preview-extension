# Address Map Preview

Chrome extension (Manifest V3) that puts a small pin button after every address it finds on a page. Clicking it opens a floating, draggable, resizable panel with the interactive Google Maps embed (zoom, pan, click, satellite, street view), so you never leave the page.

## Install (unpacked)

1. Open `chrome://extensions` and enable **Developer mode**.
2. **Load unpacked** and select the `extension/` folder.
3. Visit any page with an address (or open `test/harness.html`, see below).

Esc, the close button, or clicking elsewhere on the page closes the preview. "Open in Maps" opens the same address on google.com/maps in a new tab.

### Extension menu

Click the extension icon for:

- **Multiple previews** — keep several single-address panels open; clicking an already-open address highlights that panel.
- **Preview Groups** — manage saved address groups (rename, delete, remove places, preview). Delete/remove actions ask for confirmation.

### Group previews

Press and hold an address pin, then choose **Add to group preview**. You can set a label (defaults to the address) and pick an existing group or create one (defaults to `Group N`).

**Preview** opens a multi-pin map rendered with **Leaflet + OpenStreetMap** (badge: “with Leaflet”). Addresses are geocoded via [Nominatim](https://nominatim.openstreetmap.org/) (results cached locally; lookups are rate-limited). **Open in Google Maps** opens a multi-stop Maps URL in a new tab.

## Layout

```
extension/
  manifest.json
  src/detector.js     address detection (unit-tested)
  src/groups.js       group storage helpers (unit-tested)
  src/geocode.js      Nominatim + cache
  src/content.js      DOM scanning, buttons, panels, long-press menu
  preview/            Google Maps single-address embed host
  group/              Leaflet group map page
  vendor/leaflet/     vendored Leaflet assets
  popup/              extension menu
  icons/
test/
  *.test.js           npm test
  harness.html        run the content script without installing
```

## Development

```
npm test                       # unit tests (Node >= 18)
python3 -m http.server 8765    # then open http://localhost:8765/test/harness.html
```

After editing the extension, click the reload icon on `chrome://extensions` and refresh the page.

## How detection works

Heuristic and regex based. It recognises US/UK, PT/ES/IT, FR, DE/NL-style street addresses and `<address>` elements. See `extension/src/detector.js` and `test/detector.test.js`.

## Known limitations

- An address split across several elements is not detected unless it is inside `<address>`.
- Text in iframes, shadow DOM of other components, and editable fields is not scanned.
- The single-address map uses Google's keyless embed (`output=embed`); not an official API.
- Group maps use OSM tiles + Nominatim; geocode misses appear as “Not found” under the map without a marker.
- Groups are stored in `chrome.storage.local` (not synced across devices).
