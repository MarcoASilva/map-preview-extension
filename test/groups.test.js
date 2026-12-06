const test = require("node:test");
const assert = require("node:assert/strict");
const { createApi, createMemoryStorage } = require("../extension/src/groups.js");

function api(seed) {
  return createApi(createMemoryStorage(seed));
}

test("peekNextGroupName and createGroup increment seq for defaults", async () => {
  const g = api();
  assert.equal(await g.peekNextGroupName(), "Group 1");
  const a = await g.createGroup("");
  assert.equal(a.name, "Group 1");
  assert.equal(await g.peekNextGroupName(), "Group 2");
  const b = await g.createGroup("   ");
  assert.equal(b.name, "Group 2");
  const custom = await g.createGroup("Trip");
  assert.equal(custom.name, "Trip");
  // Custom names do not consume the sequence.
  assert.equal(await g.peekNextGroupName(), "Group 3");
});

test("addPlace dedupes by address and updates label", async () => {
  const g = api();
  const group = await g.createGroup("A");
  const p1 = await g.addPlace(group.id, "10 Rue de Rivoli, Paris", "Louvre area");
  const p2 = await g.addPlace(group.id, "10 Rue de Rivoli, Paris", "Near Louvre");
  assert.equal(p1.id, p2.id);
  assert.equal(p2.label, "Near Louvre");
  const loaded = await g.getGroup(group.id);
  assert.equal(loaded.places.length, 1);
  assert.equal(loaded.places[0].label, "Near Louvre");
});

test("renameGroup and deleteGroup", async () => {
  const g = api();
  const group = await g.createGroup("Old");
  const renamed = await g.renameGroup(group.id, "New");
  assert.equal(renamed.name, "New");
  await g.deleteGroup(group.id);
  assert.equal(await g.getGroup(group.id), null);
  assert.deepEqual(await g.listGroups(), []);
});

test("removePlace", async () => {
  const g = api();
  const group = await g.createGroup("G");
  const place = await g.addPlace(group.id, "221B Baker Street", "Holmes");
  await g.removePlace(group.id, place.id);
  const loaded = await g.getGroup(group.id);
  assert.equal(loaded.places.length, 0);
});

test("googleMapsGroupUrl", () => {
  const g = api();
  assert.equal(g.googleMapsGroupUrl([]), "https://www.google.com/maps");
  assert.match(
    g.googleMapsGroupUrl([{ address: "A" }]),
    /maps\/search\/\?api=1&query=A/
  );
  assert.equal(
    g.googleMapsGroupUrl([{ address: "A" }, { address: "B Street" }]),
    "https://www.google.com/maps/dir/A/B%20Street"
  );
});

test("geocode cache round-trip", async () => {
  const g = api();
  assert.equal(await g.getGeocode("X"), null);
  await g.setGeocode("X", 1.5, 2.5);
  const hit = await g.getGeocode("X");
  assert.equal(hit.lat, 1.5);
  assert.equal(hit.lon, 2.5);
  assert.ok(hit.ts);
});
