(() => {
  const GROUPS = globalThis.RUC_FAST_ITEMS || [];
  const ALL = GROUPS.flatMap((g) => g.items);
  const KEYS = ALL.map((i) => i.key);
  const HIDDEN = "rucFastHidden";
  const ITEM = "rucFastItem";
  const MAX_SCANS = 12;

  // 条目默认只在门户生效；带 host 的条目（如 QQ空间）按站点区分
  const HOST = location.hostname;
  const BY_KEY = new Map(ALL.map((it) => [it.key, it]));
  const hostOk = (key) => {
    const it = BY_KEY.get(key);
    return HOST === ((it && it.host) || "my.ruc.edu.cn");
  };

  // 默认全开，storage 里显式为 false 才关闭
  const flags = Object.fromEntries(KEYS.map((k) => [k, true]));
  const on = (key) => flags[key] !== false;
  // 首页板块条目语义相反：勾选=保留显示，取消勾选才隐藏
  const applied = (it) => (it.block ? flags[it.key] === false : on(it.key));

  let scans = 0;
  let timer = 0;
  let style = null;
  let favEl = null;
  let targetEl = null;
  let favOrigin = null;

  let favoritesContent = null;
  const favoritesResize = new ResizeObserver(reorderFavorites);

  function cssFor() {
    let out = "";
    for (const it of ALL) {
      if (!on(it.key) || !hostOk(it.key)) continue;
      if (it.css) {
        out += it.css.join(",\n") + " {\n  display: none !important;\n}\n";
      }
      if (it.cssText) out += it.cssText + "\n";
    }
    if (on("reorder")) out += "[data-ruc-favorite-shift] { translate: 0 attr(data-ruc-favorite-shift px); }";
    return out;
  }

  function applyCSS() {
    if (!style) {
      style = document.createElement("style");
      style.id = "ruc-fast-clean";
      (document.head || document.documentElement).appendChild(style);
    }
    style.textContent = cssFor();
  }

  const hidden = (el) => el && el.dataset[HIDDEN] === "1";

  function hide(el, key, skipCollapse) {
    if (!el || hidden(el) || el === document.body || el === document.documentElement) return;
    el.dataset[HIDDEN] = "1";
    el.dataset[ITEM] = key;
    el.style.setProperty("display", "none", "important");
    if (!skipCollapse) collapse(el, key);
  }

  // 回收因隐藏而空掉的包裹层，避免留下大块留白
  function collapse(el, key) {
    let parent = el.parentElement;
    for (let i = 0; i < 3 && parent && parent !== document.body; i++) {
      const hasVisibleChild = Array.from(parent.children).some(
        (child) =>
          !hidden(child) &&
          child.tagName !== "SCRIPT" &&
          child.tagName !== "STYLE" &&
          child.getBoundingClientRect().height > 1
      );
      const hasOwnText = Array.from(parent.childNodes).some(
        (node) => node.nodeType === 3 && node.nodeValue.trim()
      );
      if (hasVisibleChild || hasOwnText) break;
      parent.dataset[ITEM] = key;
      parent.style.setProperty("display", "none", "important");
      parent = parent.parentElement;
    }
  }

  // 关闭某项时把脚本隐藏过的元素还原
  function restore(key) {
    document.querySelectorAll(`[data-ruc-fast-item="${key}"]`).forEach((el) => {
      el.style.removeProperty("display");
      delete el.dataset[HIDDEN];
      delete el.dataset[ITEM];
    });
  }

  function leafByText(text) {
    let fallback = null;
    for (const el of document.querySelectorAll("body *")) {
      if (el.tagName === "SCRIPT" || el.tagName === "STYLE") continue;
      const own = el.textContent || "";
      if (!own.includes(text)) continue;
      if (el.children.length === 0) return el;
      if (!fallback && own.length < text.length + 40) fallback = el;
    }
    return fallback;
  }

  function hideEntry(el, key) {
    hide(el.closest("a,button,[role='button'],li") || el.parentElement || el, key);
  }

  function isGraySmall(el) {
    const cs = getComputedStyle(el);
    const rgb = (cs.color.match(/\d+/g) || []).map(Number);
    if (rgb.length < 3) return false;
    const [r, g, b] = rgb;
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    const luma = (r + g + b) / 3;
    return spread < 26 && luma > 110 && luma < 215 && parseFloat(cs.fontSize) <= 16;
  }

  function hideGraySubtitles() {
    const heads = Array.from(
      document.querySelectorAll("h1,h2,h3,[class*='title'],[class*='Title']")
    ).filter((h) => h.getBoundingClientRect().height > 0);

    for (const head of heads.slice(0, 8)) {
      const headBox = head.getBoundingClientRect();
      if (headBox.top > 380) continue;
      let sib = head.nextElementSibling;
      if (!sib && head.parentElement) sib = head.parentElement.nextElementSibling;
      if (!sib || hidden(sib)) continue;
      const text = (sib.textContent || "").trim();
      if (text.length < 6 || text.length > 120) continue;
      if (sib.querySelector("a,button,input")) continue;
      if (Math.abs(sib.getBoundingClientRect().top - headBox.bottom) > 80) continue;
      if (!isGraySmall(sib)) continue;
      hide(sib, "autoGray");
    }
  }

  function leafOf(text) {
    for (const el of document.querySelectorAll(".sui-app-page *")) {
      if (el.children.length) continue;
      if (!(el.textContent || "").includes(text)) continue;
      if (el.getBoundingClientRect().height < 1) continue;
      return el;
    }
    return null;
  }

  // 以模块标题为锚点隐藏首页整块，避免直接依赖哈希类名
  // 只在 main 范围内做整段文字精确匹配，防止正文里的长标题被误命中。
  // 标题可能已被 spaceAILabels 补空格（如「AI智能服务」→「AI 智能服务」），
  // 所以比较时忽略空白，仍按站点的原始连排文案匹配
  const dense = (s) => String(s || "").replace(/\s+/g, "");

  function hideBlock(text, key) {
    if (document.querySelector(`[data-ruc-fast-item="${key}"]`)) return;
    const main =
      document.querySelector(".sui-app-page .mainPage .main-content") ||
      document.querySelector(".mainPage .main-content");
    if (!main) return;
    let leaf = null;
    for (const el of main.querySelectorAll("*")) {
      if (el.children.length) continue;
      if (dense(el.textContent) !== dense(text)) continue;
      if (el.getBoundingClientRect().height < 1) continue;
      leaf = el;
      break;
    }
    if (!leaf) return;
    let el = leaf;
    while (el.parentElement && el.parentElement !== main) el = el.parentElement;
    if (!el || el === main) return;
    hide(el, key, true);
  }

  function lowestCommonAncestor(a, b) {
    const seen = new Set();
    for (let node = a; node; node = node.parentElement) seen.add(node);
    for (let node = b; node; node = node.parentElement) {
      if (seen.has(node)) return node;
    }
    return null;
  }

  function childUnder(ancestor, element) {
    while (element.parentElement !== ancestor) element = element.parentElement;
    return element;
  }

  // Move the entire favorites panel ahead of the dashboard cards.
  function reorderFavorites() {
    if (!on("reorder") || !hostOk("reorder")) return;
    if (favEl?.isConnected && targetEl?.isConnected &&
        favEl.nextElementSibling === targetEl) return;

    const root = document.querySelector(".mainPage .main-content") ||
      document.querySelector(".sui-app-page") || document.body;
    const labels = new Set(["我的收藏", "为您推荐", "收藏排序", "通知公告", "日程中心"]);
    const matches = new Map();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const label = dense(node.nodeValue).replace(/[>›＞]$/, "");
      if (!labels.has(label) || matches.has(label)) continue;
      const element = node.parentElement;
      if (element?.getClientRects().length) matches.set(label, element);
      if (matches.size === labels.size) break;
    }

    const favorite = matches.get("我的收藏") || matches.get("为您推荐");
    const notice = matches.get("通知公告");
    if (!favorite || !notice) return;
    const ancestor = lowestCommonAncestor(favorite, notice);
    if (!ancestor || ancestor === favorite || ancestor === notice) return;
    const panel = childUnder(ancestor, favorite);
    const target = childUnder(ancestor, notice);
    const companion = matches.get("收藏排序") || matches.get("为您推荐");
    if (companion && !panel.contains(companion)) return;

    const calendar = matches.get("日程中心");
    const calendarBranch = calendar && ancestor.contains(calendar) && calendar !== ancestor
      ? childUnder(ancestor, calendar)
      : null;
    if (calendarBranch === panel) return;
    const firstCard = calendarBranch &&
      (calendarBranch.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING)
      ? calendarBranch : target;
    // GridStack positions cards by grid coordinates, independently of DOM order.
    if (panel.matches(".grid-stack-item") && firstCard.matches(".grid-stack-item")) {
      const cells = [...ancestor.children].filter(el => el.matches(".grid-stack-item"));
      const y = el => Number(el.getAttribute("gs-y") || 0);
      const start = Math.min(y(target), calendarBranch ? y(calendarBranch) : y(target));
      const end = y(panel);
      const panelRect = panel.getBoundingClientRect();
      const rows = Number(panel.getAttribute("gs-h"));
      if (!rows || !panelRect.height) return;
      const rowHeight = panelRect.height / rows;
      const content = panel.querySelector(".mbox");
      if (content !== favoritesContent) {
        favoritesResize.disconnect();
        favoritesContent = content;
        if (content) favoritesResize.observe(content);
      }
      const contentBottom = content?.getBoundingClientRect().bottom ?? panelRect.bottom;
      const occupiedHeight = Math.min(panelRect.height, contentBottom - panelRect.top + rowHeight);
      const compactHeight = Math.max(rowHeight, occupiedHeight);
      for (const cell of cells) {
        const cellY = y(cell);
        let offset = 0;
        if (start < end) {
          if (cell === panel) offset = (start - end) * rowHeight;
          else if (cellY >= end) offset = compactHeight - panelRect.height;
          else if (cellY >= start) offset = compactHeight;
        }
        if (offset) cell.dataset.rucFavoriteShift = String(offset);
        else delete cell.dataset.rucFavoriteShift;
      }
      return;
    }
    if (panel.nextElementSibling === firstCard) return;
    if (favEl !== panel || favOrigin?.parent !== panel.parentElement) {
      favOrigin = { parent: panel.parentElement, next: panel.nextElementSibling };
    }
    favEl = panel;
    targetEl = firstCard;
    ancestor.insertBefore(panel, firstCard);
    document.documentElement.dataset.rucFastMoved = "1";
  }

  function restoreFavorites() {
    favoritesResize.disconnect();
    favoritesContent = null;
    document.querySelectorAll("[data-ruc-favorite-shift]").forEach(el => delete el.dataset.rucFavoriteShift);
    if (favOrigin && favEl?.isConnected) {
      const { parent, next } = favOrigin;
      if (parent.isConnected && favEl.parentElement === parent) {
        parent.insertBefore(favEl, next?.parentElement === parent ? next : null);
      }
    }
    favOrigin = favEl = targetEl = null;
    delete document.documentElement.dataset.rucFastMoved;
  }

  // 站点把「AI中心」「AI智能服务」写成了中英文连排，统一在 I 与汉字之间补一个空格
  const AI_LABELS = [
    ["AI中心", "AI 中心"],
    ["AI智能服务", "AI 智能服务"],
  ];

  function spaceAILabels() {
    for (const [from, to] of AI_LABELS) {
      for (const el of document.querySelectorAll(".sui-app-page span, .sui-app-page div")) {
        if (el.children.length) continue;
        if ((el.textContent || "").trim() !== from) continue;
        el.textContent = to;
        const trigger = el.closest("button, a");
        if (trigger && trigger.getAttribute("title") === from) {
          trigger.setAttribute("title", to);
        }
      }
    }
  }

  function scan() {
    spaceAILabels();
    if (++scans > MAX_SCANS) return;
    for (const it of ALL) {
      if (!hostOk(it.key)) continue;
      if (it.block) {
        if (applied(it)) hideBlock(it.block, it.key);
        continue;
      }
      if (!on(it.key) || !it.texts) continue;
      for (const text of it.texts) {
        const el = leafByText(text);
        if (!el) continue;
        it.entry ? hideEntry(el, it.key) : hide(el, it.key);
      }
    }
    if (on("autoGray") && hostOk("autoGray")) hideGraySubtitles();
    reorderFavorites();
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(scan, 600);
  }

  function start() {
    scan();
    setTimeout(scan, 1200);
    setTimeout(scan, 3000);
    if (!document.body) return;
    new MutationObserver(() => {
      reorderFavorites();
      schedule();
    }).observe(document.body, {
      attributeFilter: ["gs-y", "gs-h"],
      childList: true,
      subtree: true
    });
  }

  // 远程禁用守卫（guard.js）先行；被禁用时不再注入样式、不再扫描页面
  const gate = globalThis.__rucGate || Promise.resolve(true);

  gate.then((ok) => {
    if (!ok) return;

    chrome.storage.local.get({ items: {} }).then(({ items }) => {
      for (const k of KEYS) if (items[k] === false) flags[k] = false;
      document.documentElement.dataset.rucFast = "103.0.0.104";
      applyCSS();
      if (document.body) {
        start();
      } else {
        document.addEventListener("DOMContentLoaded", start, { once: true });
      }
    });

    // 菜单勾选后即时生效，无需刷新
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes.items) return;
      const next = changes.items.newValue || {};
      let reapply = false;
      for (const it of ALL) {
        const k = it.key;
        const was = applied(it);
        flags[k] = next[k] !== false;
        const now = applied(it);
        if (was && !now) {
          restore(k);
          if (k === "reorder") restoreFavorites();
        }
        if (!was && now) reapply = true;
      }
      applyCSS();
      if (reapply && document.body) {
        scans = 0;
        scan();
      }
    });
  });
})();
