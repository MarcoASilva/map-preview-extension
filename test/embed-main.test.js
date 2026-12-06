const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(
  path.join(__dirname, "../extension/src/embed-main.js"),
  "utf8"
);

function runInEnv({ ancestorOrigins, withMaps = true }) {
  const mapsCreated = [];
  const OriginalMap = function Map(el, opts) {
    this.el = el;
    this.opts = opts;
    this.setOptionsCalls = [];
    this.setOptions = (o) => {
      this.setOptionsCalls.push(o);
      Object.assign(this.opts, o);
    };
    mapsCreated.push(this);
  };

  const google = withMaps
    ? {
        maps: {
          Map: OriginalMap,
          event: {
            addListenerOnce() {},
          },
        },
      }
    : undefined;

  const timers = [];
  const context = {
    location: { ancestorOrigins },
    window: {},
    google,
    setTimeout(fn, ms) {
      timers.push({ fn, ms });
      return timers.length;
    },
    setInterval(fn) {
      // Run a few times so the hook can install if maps appear late.
      for (let i = 0; i < 3; i++) fn();
      return 1;
    },
    clearInterval() {},
    Date,
  };
  context.window = context;
  if (google) context.window.google = google;

  vm.runInNewContext(SRC, context, { timeout: 1000 });
  return { mapsCreated, google, OriginalMap, timers, context };
}

test("hooks Map and forces greedy scroll zoom when framed by the extension", () => {
  const { google, mapsCreated, timers } = runInEnv({
    ancestorOrigins: ["chrome-extension://abcdef/"],
  });

  const map = new google.maps.Map(null, { backgroundColor: "grey" });
  assert.equal(mapsCreated.length, 1);
  assert.equal(map.opts.gestureHandling, "greedy");
  assert.equal(map.opts.scrollwheel, true);
  assert.equal(map.opts.zoomControl, true);

  // Deferred applyZoomOpts calls from the hook.
  timers.forEach((t) => t.fn());
  assert.ok(map.setOptionsCalls.length >= 1);
  assert.equal(map.setOptionsCalls[0].gestureHandling, "greedy");
});

test("does not hook Map outside our preview", () => {
  const { google, OriginalMap } = runInEnv({
    ancestorOrigins: ["https://other.example"],
  });
  assert.equal(google.maps.Map, OriginalMap);
});
