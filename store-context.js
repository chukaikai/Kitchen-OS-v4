(function () {
  "use strict";

  const DOME_STORE = { id: "taipei-dome", name: "大巨蛋" };
  const STORES = [DOME_STORE];
  const SELECTION_KEY = "kitchen-os:selected-store";
  const nativeGet = Storage.prototype.getItem;
  const nativeSet = Storage.prototype.setItem;
  const nativeRemove = Storage.prototype.removeItem;
  // 此站為大巨蛋 6603 專用。沿用既有 taipei-dome 範圍，保留所有歷史資料。
  const selected = DOME_STORE;
  nativeSet.call(localStorage, SELECTION_KEY, selected.id);

  function prefix(key) {
    return `kitchen-os:store:${selected.id}:${key}`;
  }

  function choose(id) {
    if (id !== selected.id) return;
    nativeSet.call(localStorage, SELECTION_KEY, selected.id);
    location.href = "index.html";
  }

  function clearSelection() {
    nativeSet.call(localStorage, SELECTION_KEY, selected.id);
    location.href = "index.html";
  }

  window.KitchenStore = {
    stores: STORES,
    current: selected,
    choose,
    clearSelection,
    cloudId(id) {
      return `${selected.id}--${id}`;
    },
    legacyCloudId() {
      return null;
    },
    rawGet(key) {
      return nativeGet.call(localStorage, key);
    },
  };

  // 所有既有本機資料鍵維持在 taipei-dome 範圍，接續原本大巨蛋資料。
  Storage.prototype.getItem = function (key) {
    if (this !== localStorage || key === SELECTION_KEY) return nativeGet.call(this, key);
    return nativeGet.call(this, prefix(key));
  };
  Storage.prototype.setItem = function (key, value) {
    if (this !== localStorage || key === SELECTION_KEY) return nativeSet.call(this, key, value);
    return nativeSet.call(this, prefix(key), value);
  };
  Storage.prototype.removeItem = function (key) {
    if (this !== localStorage || key === SELECTION_KEY) return nativeRemove.call(this, key);
    return nativeRemove.call(this, prefix(key));
  };

  document.addEventListener("DOMContentLoaded", function () {
    const style = document.createElement("style");
    style.textContent = ".store-context-bar{position:sticky;top:0;z-index:10000;padding:9px 16px;background:#172554;color:#fff;text-align:center;font:14px -apple-system,BlinkMacSystemFont,'PingFang TC','Microsoft JhengHei',sans-serif;box-shadow:0 2px 8px #0002}";
    document.head.append(style);
    document.documentElement.dataset.store = selected.id;
    const bar = document.createElement("div");
    bar.className = "store-context-bar";
    bar.innerHTML = `<span><strong>${selected.name} 6603</strong> 專用</span>`;
    document.body.prepend(bar);
  });
})();
