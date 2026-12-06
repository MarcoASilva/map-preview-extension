const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(
  path.join(__dirname, "../extension/src/embed-hide.js"),
  "utf8"
);

function runInEnv({ ancestorOrigins, withCard = true }) {
  const card = {
    localName: "embed-place-card-element",
    placeCardHidden: false,
    style: { display: "", setProperty(k, v) { this[k] = v; } },
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };

  const styles = [];
  const head = {
    appendChild(el) { styles.push(el); return el; },
  };

  const nodes = withCard ? [card] : [];
  const documentElement = {
    appendChild(el) { styles.push(el); return el; },
    querySelectorAll(sel) {
      if (sel === "embed-place-card-element") return nodes.slice();
      return [];
    },
  };

  const document = {
    documentElement,
    head,
    body: documentElement,
    getElementById(id) { return styles.find((s) => s.id === id) || null; },
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        id: "",
        textContent: "",
        style: {},
      };
    },
    querySelectorAll(sel) {
      return documentElement.querySelectorAll(sel);
    },
    addEventListener() {},
  };

  const mutations = [];
  class MutationObserver {
    constructor(cb) { this.cb = cb; }
    observe() { mutations.push(this); }
  }

  const context = {
    location: { ancestorOrigins },
    document,
    Node: { ELEMENT_NODE: 1 },
    MutationObserver,
    WeakSet,
    WheelEvent: class WheelEvent {},
    setTimeout,
    clearInterval: clearInterval,
    setInterval,
  };

  vm.runInNewContext(SRC, context, { timeout: 1000 });
  return { card, styles, mutations, document };
}

test("hides the place card when framed by the extension", () => {
  const { card, styles, mutations } = runInEnv({
    ancestorOrigins: ["chrome-extension://abcdef/", "https://example.com"],
  });
  assert.equal(card.placeCardHidden, true);
  assert.equal(card.attrs.hidden, "");
  assert.equal(card.style.display, "none");
  assert.equal(styles.length, 1);
  assert.match(styles[0].textContent, /embed-place-card-element/);
  assert.equal(mutations.length, 1);
});

test("does nothing when the embed is not from our preview", () => {
  const { card, styles, mutations } = runInEnv({
    ancestorOrigins: ["https://some-site.example"],
  });
  assert.equal(card.placeCardHidden, false);
  assert.equal(styles.length, 0);
  assert.equal(mutations.length, 0);
});

test("does nothing as a top-level Maps page", () => {
  const { card, styles } = runInEnv({ ancestorOrigins: [] });
  assert.equal(card.placeCardHidden, false);
  assert.equal(styles.length, 0);
});
