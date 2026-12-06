/*
 * Group preview storage helpers.
 * Works in the extension (chrome.storage.local) and in Node tests via an
 * optional in-memory backend injected as `storage`.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.MapPreviewGroups = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const DEFAULTS = {
    groupSeq: 1,
    groups: [],
    geocodeCache: {},
  };

  function uid(prefix) {
    return (
      prefix +
      Date.now().toString(36) +
      "_" +
      Math.random().toString(36).slice(2, 8)
    );
  }

  function createMemoryStorage(seed) {
    let data = Object.assign({}, DEFAULTS, seed || {}, {
      groups: (seed && seed.groups ? seed.groups : []).map(cloneGroup),
      geocodeCache: Object.assign({}, (seed && seed.geocodeCache) || {}),
    });
    return {
      async get() {
        return {
          groupSeq: data.groupSeq,
          groups: data.groups.map(cloneGroup),
          geocodeCache: Object.assign({}, data.geocodeCache),
        };
      },
      async set(next) {
        data = {
          groupSeq: next.groupSeq,
          groups: next.groups.map(cloneGroup),
          geocodeCache: Object.assign({}, next.geocodeCache || {}),
        };
      },
    };
  }

  function createChromeStorage() {
    return {
      get() {
        return new Promise((resolve, reject) => {
          try {
            chrome.storage.local.get(DEFAULTS, (result) => {
              if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
                return;
              }
              resolve({
                groupSeq: result.groupSeq || 1,
                groups: Array.isArray(result.groups) ? result.groups : [],
                geocodeCache:
                  result.geocodeCache && typeof result.geocodeCache === "object"
                    ? result.geocodeCache
                    : {},
              });
            });
          } catch (err) {
            reject(err);
          }
        });
      },
      set(next) {
        return new Promise((resolve, reject) => {
          try {
            chrome.storage.local.set(
              {
                groupSeq: next.groupSeq,
                groups: next.groups,
                geocodeCache: next.geocodeCache,
              },
              () => {
                if (chrome.runtime.lastError) {
                  reject(new Error(chrome.runtime.lastError.message));
                  return;
                }
                resolve();
              }
            );
          } catch (err) {
            reject(err);
          }
        });
      },
    };
  }

  function clonePlace(p) {
    return { id: p.id, address: p.address, label: p.label };
  }

  function cloneGroup(g) {
    return {
      id: g.id,
      name: g.name,
      places: (g.places || []).map(clonePlace),
    };
  }

  function createApi(storage) {
    const store = storage || createChromeStorage();

    async function read() {
      const data = await store.get();
      return {
        groupSeq: Number(data.groupSeq) > 0 ? Number(data.groupSeq) : 1,
        groups: Array.isArray(data.groups) ? data.groups.map(cloneGroup) : [],
        geocodeCache:
          data.geocodeCache && typeof data.geocodeCache === "object"
            ? Object.assign({}, data.geocodeCache)
            : {},
      };
    }

    async function write(data) {
      await store.set({
        groupSeq: data.groupSeq,
        groups: data.groups.map(cloneGroup),
        geocodeCache: Object.assign({}, data.geocodeCache || {}),
      });
    }

    async function listGroups() {
      const data = await read();
      return data.groups;
    }

    async function getGroup(groupId) {
      const data = await read();
      return data.groups.find((g) => g.id === groupId) || null;
    }

    async function peekNextGroupName() {
      const data = await read();
      return "Group " + data.groupSeq;
    }

    async function createGroup(name) {
      const data = await read();
      const trimmed = (name || "").trim();
      const useDefault = !trimmed;
      const group = {
        id: uid("g_"),
        name: useDefault ? "Group " + data.groupSeq : trimmed,
        places: [],
      };
      data.groups.push(group);
      if (useDefault) data.groupSeq += 1;
      await write(data);
      return cloneGroup(group);
    }

    async function renameGroup(groupId, name) {
      const data = await read();
      const group = data.groups.find((g) => g.id === groupId);
      if (!group) throw new Error("Group not found");
      const trimmed = (name || "").trim();
      if (!trimmed) throw new Error("Name required");
      group.name = trimmed;
      await write(data);
      return cloneGroup(group);
    }

    async function deleteGroup(groupId) {
      const data = await read();
      const next = data.groups.filter((g) => g.id !== groupId);
      if (next.length === data.groups.length) throw new Error("Group not found");
      data.groups = next;
      await write(data);
    }

    async function addPlace(groupId, address, label) {
      const data = await read();
      const group = data.groups.find((g) => g.id === groupId);
      if (!group) throw new Error("Group not found");
      const addr = (address || "").trim();
      if (!addr) throw new Error("Address required");
      const lbl = ((label != null ? label : addr) || "").trim() || addr;
      const existing = group.places.find((p) => p.address === addr);
      if (existing) {
        existing.label = lbl;
        await write(data);
        return clonePlace(existing);
      }
      const place = { id: uid("p_"), address: addr, label: lbl };
      group.places.push(place);
      await write(data);
      return clonePlace(place);
    }

    async function removePlace(groupId, placeId) {
      const data = await read();
      const group = data.groups.find((g) => g.id === groupId);
      if (!group) throw new Error("Group not found");
      const before = group.places.length;
      group.places = group.places.filter((p) => p.id !== placeId);
      if (group.places.length === before) throw new Error("Place not found");
      await write(data);
    }

    async function getGeocode(address) {
      const data = await read();
      return data.geocodeCache[address] || null;
    }

    async function setGeocode(address, lat, lon) {
      const data = await read();
      data.geocodeCache[address] = { lat, lon, ts: Date.now() };
      await write(data);
      return data.geocodeCache[address];
    }

    function googleMapsGroupUrl(places) {
      const list = (places || [])
        .map((p) => (p.address || "").trim())
        .filter(Boolean);
      if (list.length === 0) return "https://www.google.com/maps";
      if (list.length === 1) {
        return (
          "https://www.google.com/maps/search/?api=1&query=" +
          encodeURIComponent(list[0])
        );
      }
      return (
        "https://www.google.com/maps/dir/" +
        list.map((a) => encodeURIComponent(a)).join("/")
      );
    }

    return {
      DEFAULTS,
      createMemoryStorage,
      listGroups,
      getGroup,
      peekNextGroupName,
      createGroup,
      renameGroup,
      deleteGroup,
      addPlace,
      removePlace,
      getGeocode,
      setGeocode,
      googleMapsGroupUrl,
      cloneGroup,
    };
  }

  return {
    DEFAULTS,
    createMemoryStorage,
    createApi,
    // Default chrome-backed singleton for extension pages/scripts.
    createDefaultApi() {
      return createApi(createChromeStorage());
    },
  };
});
