const test = require("node:test");
const assert = require("node:assert/strict");
const { findAddresses } = require("../extension/src/detector.js");

const texts = (s) => findAddresses(s).map((m) => m.text);

test("detects full addresses", () => {
  const cases = [
    ["1600 Pennsylvania Avenue NW, Washington, DC 20500", "1600 Pennsylvania Avenue NW, Washington, DC 20500"],
    ["1 Infinite Loop Dr, Cupertino, CA 95014", "1 Infinite Loop Dr, Cupertino, CA 95014"],
    ["221B Baker Street, London NW1 6XE", "221B Baker Street, London NW1 6XE"],
    ["10 Downing Street, London SW1A 2AA", "10 Downing Street, London SW1A 2AA"],
    ["350 Fifth Ave, Suite 200, New York, NY 10118", "350 Fifth Ave, Suite 200, New York, NY 10118"],
    ["123 Main St.", "123 Main St"],
    ["Rua Augusta 123, 1100-053 Lisboa", "Rua Augusta 123, 1100-053 Lisboa"],
    ["Avenida da Liberdade, 200, 1250-147 Lisboa", "Avenida da Liberdade, 200, 1250-147 Lisboa"],
    ["Rua 25 de Abril 10, Porto", "Rua 25 de Abril 10, Porto"],
    ["Calle de Alcalá, 25, 28014 Madrid", "Calle de Alcalá, 25, 28014 Madrid"],
    ["Via del Corso 10, 00186 Roma", "Via del Corso 10, 00186 Roma"],
    ["10 Rue de Rivoli, 75001 Paris", "10 Rue de Rivoli, 75001 Paris"],
    ["Hauptstraße 12, 10115 Berlin", "Hauptstraße 12, 10115 Berlin"],
    ["Karl-Marx-Allee 33a, 10178 Berlin", "Karl-Marx-Allee 33a, 10178 Berlin"],
    ["Berliner Straße 5", "Berliner Straße 5"],
    ["Keizersgracht 123, 1015 CJ Amsterdam", "Keizersgracht 123, 1015 CJ Amsterdam"],
  ];
  for (const [input, expected] of cases) {
    assert.deepEqual(texts(input), [expected], input);
  }
});

test("finds the address inside a sentence and reports offsets", () => {
  const input = "Our office is at 42 Wallaby Way, Sydney. Call us!";
  const [m] = findAddresses(input);
  assert.equal(m.text, "42 Wallaby Way, Sydney");
  assert.equal(input.slice(m.start, m.end), "42 Wallaby Way, Sydney");
});

test("finds multiple addresses in one string", () => {
  const found = texts("Branches: 12 Oak Street, Boston, MA 02108 and Rua Augusta 123, 1100-053 Lisboa.");
  assert.deepEqual(found, ["12 Oak Street, Boston, MA 02108", "Rua Augusta 123, 1100-053 Lisboa"]);
});

test("ignores ordinary prose and numbers", () => {
  const cases = [
    "No addresses here at all.",
    "We sold 1500 units last quarter.",
    "In 2024 Annual Road Trip Summary",
    "Call 555-1234 for more information",
    "Am Montag 5 Uhr geht es los",
    "Version 3.2 of the street map was released",
    "I live on main street",
    "",
  ];
  for (const input of cases) assert.deepEqual(texts(input), [], input);
});

test("does not choke on huge or hostile input", () => {
  assert.deepEqual(findAddresses("9 ".repeat(10000)), []);
  const hostile = "1 " + "Word ".repeat(300) + "Street";
  const start = Date.now();
  findAddresses(hostile);
  assert.ok(Date.now() - start < 500, "regex should not backtrack catastrophically");
});
