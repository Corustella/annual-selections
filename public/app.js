(() => {
  "use strict";

  const archive = window.FolioArchive;
  document.documentElement.style.setProperty("--cover-ratio", String(archive.coverRatio));
  const types = {
    anime: { name: "动画", english: "Animation", creator: "监督", date: "发行年份" },
    manga: { name: "漫画", english: "Manga", creator: "作者", date: "出版年份" },
    novel: { name: "小说", english: "Fiction", creator: "作者", date: "出版年份" },
    film: { name: "影视", english: "Screen", creator: "导演", date: "发行年份" },
  };
  const $ = (id) => document.getElementById(id);
  const sheet = $("sheet");
  const collection = $("works");
  const edition = $("edition-data");
  const reading = Boolean(edition);
  const browserCatalogue = document.documentElement.dataset.catalogue === "browser";
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let state = archive.defaults();
  let active = state.active;
  let durable = true;
  let writeQueue = Promise.resolve();
  let channel;
  let noticeTimer;
  let returnTo;
  let startedOutsideDetail = false;
  let detailId;
  let draft;
  let mediaVersion = 0;
  let gettingCover = false;
  let busy = false;
  let finderRequest;
  let finderTimer;
  let finderVersion = 0;
  let composing = false;
  let exporting = false;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#" + name);
    svg.append(use);
    return svg;
  }

  function announce(message, className = "toast") {
    const notice = $("notice");
    clearTimeout(noticeTimer);
    notice.className = className;
    notice.textContent = message;
    notice.hidden = false;
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 4400);
  }

  function webLink(raw) {
    try {
      const url = new URL(raw);
      if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
    } catch { /* This entry has no public catalogue link. */ }
    return "";
  }

  function imageRef(raw) {
    return typeof raw === "string" && /^data:image\/(?:webp|png|jpeg|gif|avif);base64,/i.test(raw);
  }

  function colourPair(work) {
    const p = work.palette;
    return p && /^#[\da-f]{6}$/i.test(p.bg) && /^#[\da-f]{6}$/i.test(p.ink) ? p : archive.paperFor(work.title);
  }

  // Old and manually entered works may have no language metadata. Kana give a
  // language cue; Han-only names can still use the collection's Japanese face.
  function typeset(node, text, lang, work = {}) {
    const hasKana = value => /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(value || "");
    const known = typeof lang === "string" && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(lang) ? lang : "";
    const language = hasKana(text) ? "ja" : /\p{Script=Hangul}/u.test(text) ? "ko" : known;
    const hanFallback = !language && /\p{Script=Han}/u.test(text)
      && (hasKana(work.title) || active === "anime" || active === "manga");
    node.classList.toggle("japanese", /^ja(?:-|$)/i.test(language) || hanFallback);
    if (language) node.lang = language;
    else node.removeAttribute("lang");
    return node;
  }

  function applyColour(node, palette) {
    node.style.setProperty("--leaf", palette.bg);
    node.style.setProperty("--leaf-ink", palette.ink);
  }

  function setPoster(target, work) {
    applyColour(target, colourPair(work));
    target.replaceChildren();
    const typography = () => {
      const cover = element("span", "type-cover");
      cover.setAttribute("aria-hidden", "true");
      const initial = Array.from(work.title?.trim() || "扉")[0];
      cover.append(typeset(element("span", "", initial), initial, work.titleLang, work));
      target.replaceChildren(cover);
    };
    if (!imageRef(work.cover)) return typography();
    const img = element("img");
    img.alt = work.title + " · 海报或封面";
    img.decoding = "async";
    img.addEventListener("error", typography, { once: true });
    img.src = work.cover;
    target.append(img);
  }

  function activeList() { return state.lists[active]; }
  function findItem(id) { return activeList().items.find(item => item.id === id); }
  function hasWorks() { return Object.values(state.lists).some(list => list.items.length > 0); }

  function workButton(work) {
    const li = element("li");
    const button = element("button", "work");
    button.type = "button";
    button.dataset.id = work.id;
    button.setAttribute("aria-label", "阅读《" + work.title + "》");
    button.setAttribute("aria-haspopup", "dialog");
    applyColour(button, colourPair(work));
    const poster = element("span", "poster");
    setPoster(poster, work);
    const leaf = element("span", "leaf");
    leaf.setAttribute("aria-hidden", "true");
    leaf.append(typeset(element("span", "work-name", work.title), work.title, work.titleLang, work));
    const by = element("span", "work-by");
    if (work.creator) by.append(element("small", "", types[active].creator),
      typeset(element("span", "", work.creator), work.creator, work.creatorLang, work));
    leaf.append(by, element("span", "work-year", work.year || ""));
    button.append(poster, leaf);
    li.append(button);
    return li;
  }

  function render() {
    const list = activeList();
    const count = list.items.length;
    const info = types[active];
    document.documentElement.dataset.edition = reading ? "reader" : "editor";
    document.title = info.english + " · 年度私选集";
    $("heading-english").textContent = info.english;
    for (const button of document.querySelectorAll("[data-type]")) {
      button.setAttribute("aria-pressed", String(button.dataset.type === active));
    }
    for (const button of document.querySelectorAll("[data-limit]")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.limit) === list.limit));
    }
    $("capacity").hidden = reading;
    $("read-label").hidden = !reading;
    $("empty-add").hidden = reading || count > 0;
    $("empty-reader").hidden = !reading || count > 0;
    $("more-add").hidden = reading || !count || count >= list.limit;
    const collected = hasWorks();
    $("export").hidden = reading || !collected;
    $("export").disabled = exporting || !collected;
    $("stage").classList.toggle("has-works", count > 0);
    collection.hidden = !count;
    collection.replaceChildren(...list.items.map(workButton));
    $("count").textContent = String(count).padStart(2, "0");
    $("count-limit").textContent = String(list.limit);
    $("list-hint").hidden = reading || durable;
    $("list-hint").textContent = "浏览器存储不可用。本次修改仅在当前标签页保留，可导出 HTML 留存。";
  }

  function change(edit) {
    const apply = async () => {
      if (durable) {
        state = await archive.change(edit);
        channel?.postMessage("saved");
      } else {
        const next = structuredClone(state);
        edit(next);
        state = next;
      }
      render();
    };
    const job = writeQueue.then(apply);
    writeQueue = job.catch(() => {});
    return job;
  }

  async function selectType(type) {
    if (type === active || !Object.hasOwn(types, type)) return;
    active = type;
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
    if (!reading) {
      try { await change(next => { next.active = type; }); }
      catch { announce("本次分类已切换。浏览器未能记住这个选择。"); }
    }
  }

  async function setLimit(value) {
    if (reading || ![10, 15, 20, 30].includes(value) || value === activeList().limit) return;
    const type = active;
    try {
      await change(next => {
        const list = next.lists[type];
        if (list.items.length > value) {
          throw new Error("已收录 " + list.items.length + " 部。先移出 " + (list.items.length - value) + " 部，即可改为 " + value + " 部。");
        }
        list.limit = value;
      });
    } catch (error) { announce(error.message || "未能保存收录数量。"); }
  }

  function cancelLookup() {
    clearTimeout(finderTimer);
    finderVersion++;
    finderRequest?.abort();
    finderRequest = undefined;
  }

  function measureDetailPoster() {
    const poster = $("detail-poster");
    const { width, height } = poster.getBoundingClientRect();
    const image = poster.querySelector("img");
    const paintedWidth = image ? Math.min(width, height * (image.naturalWidth / image.naturalHeight || 0)) : width;
    $("detail").style.setProperty("--art-width", paintedWidth + "px");
    $("detail").style.setProperty("--art-height", height + "px");
  }

  function showPage(name) {
    if (name !== "finder") cancelLookup();
    const opening = !sheet.open;
    if (opening) returnTo = document.activeElement;
    const unfold = name === "detail" && !reducedMotion.matches;
    if (unfold) sheet.dataset.spread = "folded";
    else delete sheet.dataset.spread;
    $("detail").inert = false;
    sheet.dataset.page = name;
    for (const page of ["finder", "editor", "detail"]) $(page).hidden = page !== name;
    const title = { finder: "find-heading", editor: "form-heading", detail: "detail-title" }[name];
    sheet.setAttribute("aria-labelledby", title);
    $("sheet-bar").hidden = name === "detail";
    $("sheet-context").textContent = name === "detail" ? "" : types[active].english;
    $("edit-work").hidden = reading || name !== "detail";
    if (name !== "detail") {
      sheet.style.removeProperty("--sheet-bg");
      sheet.style.removeProperty("--sheet-ink");
    }
    if (opening) sheet.showModal();
    sheet.scrollTop = 0;
    if (name === "detail") measureDetailPoster();
    if (unfold) {
      // Commit the clipped first frame before starting the two independent transitions.
      $("detail-copy").getBoundingClientRect();
      sheet.dataset.spread = "open";
    }
  }

  async function closeDetail() {
    if (sheet.dataset.spread === "joining" || sheet.dataset.spread === "closing") return;
    if (reducedMotion.matches) { sheet.close(); return; }
    $("detail").inert = true;
    const poster = $("detail-poster");
    const binding = $("detail-copy").parentElement.getBoundingClientRect().left;
    if (binding - poster.getBoundingClientRect().right > 0.25) {
      sheet.dataset.spread = "joining";
      await Promise.allSettled(poster.getAnimations().map(animation => animation.finished));
      if (!sheet.open || sheet.dataset.spread !== "joining") return;
    }
    sheet.dataset.spread = "closing";
    // Waiting on live transitions also handles reversing an unfinished entrance.
    const transitions = sheet.getAnimations({ subtree: true }).filter(animation => "transitionProperty" in animation);
    await Promise.allSettled(transitions.map(animation => animation.finished));
    if (sheet.open && sheet.dataset.spread === "closing") sheet.close();
  }

  function focusAfterClose() {
    const previous = returnTo;
    const previousId = previous?.closest(".work")?.dataset.id || detailId;
    requestAnimationFrame(() => {
      if (sheet.open) return;
      if (previous?.isConnected && previous !== document.body && previous.getClientRects().length) {
        previous.focus({ preventScroll: true });
        return;
      }
      const match = Array.from(document.querySelectorAll(".work")).find(button => button.dataset.id === previousId);
      const fallback = match || [$("empty-add"), $("more-add"), document.querySelector('.categories [aria-pressed="true"]')].find(node => node?.getClientRects().length);
      fallback?.focus({ preventScroll: true });
    });
  }

  function showFinder(reset = true) {
    if (reading) return;
    if (activeList().items.length >= activeList().limit) return announce("已收满 " + activeList().limit + " 部，可在顶栏增加收录数量。");
    if (reset) {
      $("query").value = "";
      $("results").replaceChildren();
      $("search-status").textContent = "";
    }
    draft = undefined;
    detailId = undefined;
    ++mediaVersion;
    showPage("finder");
    $("query").focus({ preventScroll: true });
  }

  function foldedTitle(value) {
    return String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();
  }

  function sameWork(a, b) {
    if (a.sourceId && b.sourceId && a.sourceId === b.sourceId) return true;
    return foldedTitle(a.title) === foldedTitle(b.title)
      && (!a.creator || !b.creator || foldedTitle(a.creator) === foldedTitle(b.creator))
      && (!a.year || !b.year || String(a.year) === String(b.year));
  }

  function resultRow(work) {
    const entry = element("li");
    const button = element("button", "result");
    button.type = "button";
    const thumb = element("span", "result-art", Array.from(work.title)[0]);
    thumb.setAttribute("aria-hidden", "true");
    const preview = work.thumbnail || work.cover;
    if (typeof preview === "string" && (preview.startsWith("/api/") || (browserCatalogue && preview.startsWith("https://")))) {
      const img = element("img");
      img.alt = "";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => thumb.replaceChildren(document.createTextNode(Array.from(work.title)[0])), { once: true });
      img.src = preview;
      thumb.replaceChildren(img);
    }
    const copy = element("span", "result-text");
    copy.append(typeset(element("span", "result-title", work.title), work.title, work.titleLang, work));
    const sub = element("span", "result-sub");
    const fields = [
      work.localTitle && work.localTitle !== work.title ? element("span", "", work.localTitle) : null,
      work.creator ? typeset(element("span", "", work.creator), work.creator, work.creatorLang, work) : null,
      work.year, work.source,
    ].filter(Boolean);
    fields.forEach((field, i) => { if (i) sub.append(" · "); sub.append(field); });
    copy.append(sub);
    const existing = activeList().items.find(item => sameWork(work, item));
    button.append(thumb, copy, existing ? element("small", "", "已收录") : icon("right"));
    button.addEventListener("click", () => existing ? showDetail(existing.id) : showForm(work));
    entry.append(button);
    return entry;
  }

  async function lookupWorks(type, query, signal) {
    if (browserCatalogue) {
      const catalogue = await import("./catalogue-net.mjs");
      return catalogue.lookup(type, query, signal);
    }
    const params = new URLSearchParams({ type, q: query });
    const response = await fetch("/api/search?" + params, { signal });
    if (!response.ok) throw new Error("lookup");
    return response.json();
  }

  async function search() {
    cancelLookup();
    const q = $("query").value.trim();
    $("results").replaceChildren();
    if (!q) { $("search-status").textContent = ""; return; }
    const version = finderVersion;
    const controller = new AbortController();
    finderRequest = controller;
    $("search-status").textContent = "正在检索作品…";
    try {
      const data = await lookupWorks(active, q, controller.signal);
      if (version !== finderVersion) return;
      const works = Array.isArray(data.works) ? data.works.filter(work => typeof work.title === "string" && work.title.trim()) : [];
      $("results").replaceChildren(...works.map(resultRow));
      $("search-status").textContent = works.length
        ? "找到 " + works.length + " 部作品" + (data.partial ? "，部分来源暂未响应。" : "")
        : (data.partial ? "部分来源暂未响应。可稍后重试，也可手动录入。" : "未找到匹配作品。可换用原名检索，或手动录入。");
    } catch {
      if (version === finderVersion) $("search-status").textContent = "暂时无法连接作品资料库。可重试搜索，或手动录入。";
    }
  }

  function scheduleSearch() {
    cancelLookup();
    $("results").replaceChildren();
    $("search-status").textContent = "";
    if ($("query").value.trim() && !composing) finderTimer = setTimeout(search, 480);
  }

  function showForm(work = {}, editing = false) {
    if (reading) return;
    ++mediaVersion;
    gettingCover = false;
    const title = String(work.title || "");
    draft = {
      type: active, original: editing ? work : null, sourceId: work.sourceId || "", source: work.source || "",
      sourceUrl: webLink(work.sourceUrl), titleLang: work.titleLang || "", creatorLang: work.creatorLang || "", cover: editing ? work.cover : "",
      palette: editing ? colourPair(work) : archive.paperFor(title),
    };
    $("entry-form").reset();
    $("entry-title").value = title;
    $("entry-local").value = work.localTitle === title ? "" : work.localTitle || "";
    $("entry-creator").value = work.creator || "";
    typeset($("entry-title"), title, draft.titleLang, work);
    typeset($("entry-creator"), work.creator || "", draft.creatorLang, work);
    $("entry-year").value = /^\d{4}$/.test(work.year) ? work.year : "";
    $("entry-note").value = work.note || "";
    $("creator-label").textContent = types[active].creator;
    $("year-label").textContent = types[active].date;
    $("form-heading").textContent = editing ? "编辑作品" : "收录作品";
    $("save-work").textContent = editing ? "保存修改" : "收录作品";
    $("form-error").hidden = true;
    $("cover-status").textContent = "";
    $("remove-work").hidden = !editing;
    $("remove-check").hidden = true;
    $("confirm-remove").disabled = false;
    $("save-work").disabled = false;
    updatePreview();
    showPage("editor");
    $("entry-title").focus({ preventScroll: true });
    if (!editing && work.cover) readCover(work.cover, true);
  }

  function updatePreview() {
    if (!draft) return;
    const title = $("entry-title").value.trim();
    if (!draft.cover) draft.palette = archive.paperFor(title);
    setPoster($("form-poster"), { title, cover: draft.cover, palette: draft.palette });
    $("clear-cover").hidden = !draft.cover && !gettingCover;
    $("clear-cover").textContent = gettingCover ? "跳过图片" : "移除图片";
    $("cover-label").textContent = draft.cover ? "更换海报" : "上传海报";
    $("save-work").disabled = busy || gettingCover;
  }

  async function readCover(input, online) {
    const version = ++mediaVersion;
    gettingCover = true;
    $("cover-status").textContent = online ? "正在读取来源海报…" : "正在读取图片…";
    updatePreview();
    try {
      const media = online && browserCatalogue ? await (await import("./catalogue-net.mjs")).coverBlob(input) : input;
      const result = await archive.prepareCover(media);
      if (mediaVersion !== version || !draft) return;
      draft.cover = result.cover;
      draft.palette = result.palette;
      $("cover-status").textContent = "";
    } catch {
      if (mediaVersion !== version || !draft) return;
      $("cover-status").textContent = online ? "来源暂无可用海报，可自行上传。" : "未能读取图片，请选择可打开的 JPG、PNG 或 WebP。";
    } finally {
      if (mediaVersion === version && draft) {
        gettingCover = false;
        updatePreview();
      }
    }
  }

  function formError(message) {
    $("form-error").textContent = message;
    $("form-error").hidden = false;
  }

  async function saveEntry(event) {
    event.preventDefault();
    if (reading || busy || gettingCover || !draft) return;
    const title = $("entry-title").value.trim();
    if (!title) { $("entry-title").focus(); return formError("请填写作品原名。"); }
    const item = {
      id: draft.original?.id || crypto.randomUUID(), title, localTitle: $("entry-local").value.trim(),
      creator: $("entry-creator").value.trim(), year: $("entry-year").value.trim(), note: $("entry-note").value.trim(),
      sourceId: draft.sourceId, source: draft.source, sourceUrl: draft.sourceUrl,
      titleLang: draft.titleLang, creatorLang: draft.creatorLang,
      cover: draft.cover || "", palette: draft.cover ? draft.palette : archive.paperFor(title),
    };
    const { original, type } = draft;
    busy = true;
    $("save-work").disabled = true;
    $("form-error").hidden = true;
    try {
      await change(next => {
        const list = next.lists[type];
        if (list.items.some(other => other.id !== item.id && sameWork(other, item))) throw new Error("这部作品已经收录在选集中。");
        if (original) {
          const index = list.items.findIndex(other => other.id === original.id);
          if (index < 0) throw new Error("这部作品已从另一标签页移出。");
          if (Object.keys(original).some(key => key !== "palette" && list.items[index][key] !== original[key])) {
            throw new Error("另一标签页已修改这部作品。请重新打开后编辑。");
          }
          list.items[index] = item;
        } else {
          if (list.items.length >= list.limit) throw new Error("已收满 " + list.limit + " 部，可在顶栏增加收录数量。");
          list.items.push(item);
        }
      });
      if (original) showDetail(item.id);
      else {
        detailId = item.id;
        sheet.close();
        requestAnimationFrame(() => {
          const target = Array.from($("works").querySelectorAll(".work")).find(button => button.dataset.id === item.id);
          target?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reducedMotion.matches ? "instant" : "smooth" });
        });
        announce("已收录《" + item.title + "》", "sr");
      }
    } catch (error) { formError(error.message || "浏览器未能保存这部作品。"); }
    finally { busy = false; $("save-work").disabled = false; }
  }

  async function removeEntry() {
    if (busy || !draft?.original || reading) return;
    const { type, original } = draft;
    busy = true;
    $("confirm-remove").disabled = true;
    try {
      await change(next => {
        const list = next.lists[type];
        const index = list.items.findIndex(item => item.id === original.id);
        if (index < 0) throw new Error("这部作品已移出。");
        list.items.splice(index, 1);
      });
      sheet.close();
      announce("已从选集中移出《" + original.title + "》", "sr");
    } catch (error) { formError(error.message || "移出失败，请重试。"); }
    finally { busy = false; $("confirm-remove").disabled = false; }
  }

  function credit(label, value, language, work) {
    const group = element("div");
    group.append(element("dt", "sr", label), typeset(element("dd", "", value), value, language, work));
    return group;
  }

  function renderNote(note) {
    const target = $("detail-note");
    target.replaceChildren();
    if (!note || reducedMotion.matches) { target.textContent = note; return; }
    const chars = typeof Intl.Segmenter === "function"
      ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(note), part => part.segment)
      : Array.from(note);
    const text = element("span", "sr", note);
    const animated = element("span");
    animated.setAttribute("aria-hidden", "true");
    const fragment = document.createDocumentFragment();
    let delay = 0;
    for (const char of chars) {
      if (/^\s+$/u.test(char)) { fragment.append(char); continue; }
      const span = element("span", "ink-letter", char);
      span.style.setProperty("--delay", delay + "ms");
      fragment.append(span);
      delay += 250;
    }
    animated.append(fragment);
    target.append(text, animated);
  }

  function showDetail(id) {
    const item = findItem(id);
    if (!item) { if (sheet.open) sheet.close(); return; }
    draft = undefined;
    ++mediaVersion;
    detailId = id;
    const pair = colourPair(item);
    sheet.style.setProperty("--sheet-bg", pair.bg);
    sheet.style.setProperty("--sheet-ink", pair.ink);
    setPoster($("detail-poster"), item);
    $("detail-title").textContent = item.title;
    typeset($("detail-title"), item.title, item.titleLang, item);
    $("detail-local").textContent = item.localTitle;
    $("detail-local").hidden = !item.localTitle || item.localTitle === item.title;
    const fields = [];
    if (item.creator) fields.push(credit(types[active].creator, item.creator, item.creatorLang, item));
    if (item.year) fields.push(credit(types[active].date, item.year));
    $("credits").replaceChildren(...fields);
    $("credits").hidden = !fields.length;
    $("recommendation").hidden = !item.note && reading;
    $("detail-note").hidden = !item.note;
    $("write-note").hidden = Boolean(item.note) || reading;
    renderNote(item.note || "");
    const url = webLink(item.sourceUrl);
    const source = $("source-link");
    source.hidden = !url;
    if (url) source.href = url;
    else source.removeAttribute("href");
    $("detail-tools").hidden = reading && !url;
    showPage("detail");
    $("detail-title").focus({ preventScroll: true });
  }

  async function download() {
    if (reading || exporting || !hasWorks()) return;
    exporting = true;
    $("export").disabled = true;
    const label = $("export").querySelector("span");
    label.textContent = "正在装订…";
    let url;
    try {
      await writeQueue;
      const snapshot = durable ? await archive.load() : state;
      const blob = await archive.exportHTML({ ...snapshot, active });
      url = URL.createObjectURL(blob);
      const a = element("a");
      a.href = url;
      a.download = "年度私选集.html";
      document.body.append(a);
      a.click();
      a.remove();
      announce("已生成离线 HTML，四类作品均收在其中。", "sr");
    } catch (error) { announce(error.message || "导出失败，可重试。"); }
    finally {
      if (url) setTimeout(() => URL.revokeObjectURL(url), 30000);
      exporting = false;
      label.textContent = "导出 HTML";
      $("export").disabled = !hasWorks();
    }
  }

  function bind() {
    new ResizeObserver(measureDetailPoster).observe($("detail-poster"));
    $("detail-poster").addEventListener("load", measureDetailPoster, true);
    document.querySelector(".categories").addEventListener("click", event => {
      const type = event.target.closest("[data-type]")?.dataset.type;
      if (type) selectType(type);
    });
    $("works").addEventListener("click", event => {
      const button = event.target.closest(".work");
      if (button) showDetail(button.dataset.id);
    });
    $("close-sheet").addEventListener("click", () => { if (!busy) sheet.close(); });
    sheet.addEventListener("cancel", event => {
      if (busy || sheet.dataset.page === "detail") event.preventDefault();
      if (!busy && sheet.dataset.page === "detail") closeDetail();
    });
    const onDetailPage = target => target.closest(".detail-poster, .detail-copy");
    sheet.addEventListener("pointerdown", event => {
      startedOutsideDetail = sheet.dataset.page === "detail" && !onDetailPage(event.target);
    });
    sheet.addEventListener("click", event => {
      if (busy) return;
      if (sheet.dataset.page === "detail") {
        if (startedOutsideDetail && !onDetailPage(event.target)) closeDetail();
        return;
      }
      if (event.target !== sheet) return;
      const rect = sheet.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) sheet.close();
    });
    sheet.addEventListener("close", () => {
      if (sheet.open) return;
      delete sheet.dataset.spread;
      cancelLookup();
      ++mediaVersion;
      draft = undefined;
      gettingCover = false;
      focusAfterClose();
    });
    collection.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      const cards = Array.from(collection.querySelectorAll(".work"));
      if (!cards.length) return;
      event.preventDefault();
      const index = cards.indexOf(document.activeElement);
      const last = cards.length - 1;
      const columns = getComputedStyle(collection).gridTemplateColumns.split(" ").length;
      const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
      const next = event.key === "Home" ? 0 : event.key === "End" ? last : Math.max(0, Math.min(last, index + steps[event.key]));
      cards[next].focus({ preventScroll: true });
      cards[next].scrollIntoView({ block: "nearest", inline: "nearest", behavior: reducedMotion.matches ? "instant" : "smooth" });
    });
    if (reading) return;
    $("capacity").addEventListener("click", event => {
      const value = event.target.closest("[data-limit]")?.dataset.limit;
      if (value) setLimit(Number(value));
    });
    $("empty-add").addEventListener("click", () => showFinder());
    $("more-add").addEventListener("click", () => showFinder());
    $("export").addEventListener("click", download);
    $("query").addEventListener("compositionstart", () => { composing = true; cancelLookup(); });
    $("query").addEventListener("compositionend", () => { composing = false; scheduleSearch(); });
    $("query").addEventListener("input", scheduleSearch);
    $("search-form").addEventListener("submit", event => { event.preventDefault(); if (!composing) search(); });
    $("manual").addEventListener("click", () => showForm({ title: $("query").value.trim() }));
    $("edit-work").addEventListener("click", () => { const item = findItem(detailId); if (item) showForm(item, true); });
    $("write-note").addEventListener("click", () => {
      const item = findItem(detailId);
      if (item) { showForm(item, true); $("entry-note").focus(); }
    });
    $("entry-title").addEventListener("input", () => {
      if (!draft) return;
      draft.titleLang = "";
      typeset($("entry-title"), $("entry-title").value);
      if (!draft.cover) updatePreview();
    });
    $("entry-creator").addEventListener("input", () => {
      if (!draft) return;
      draft.creatorLang = "";
      typeset($("entry-creator"), $("entry-creator").value, "", { title: $("entry-title").value });
    });
    $("cover-input").addEventListener("change", event => {
      const file = event.currentTarget.files[0];
      if (file) readCover(file, false);
      event.currentTarget.value = "";
    });
    $("clear-cover").addEventListener("click", () => {
      if (!draft) return;
      ++mediaVersion;
      gettingCover = false;
      draft.cover = "";
      $("cover-status").textContent = "";
      updatePreview();
    });
    $("entry-form").addEventListener("submit", saveEntry);
    $("form-back").addEventListener("click", () => {
      if (!busy) draft?.original ? showDetail(draft.original.id) : showFinder(false);
    });
    $("remove-work").addEventListener("click", () => { $("remove-check").hidden = false; $("keep-work").focus(); });
    $("keep-work").addEventListener("click", () => { $("remove-check").hidden = true; $("remove-work").focus(); });
    $("confirm-remove").addEventListener("click", removeEntry);
  }

  async function boot() {
    if (reading) {
      try { state = JSON.parse(edition.textContent); }
      catch { announce("未能读取此 HTML 中的选集。"); return; }
    } else {
      try { state = await archive.load(); }
      catch { durable = false; }
      if (durable && typeof BroadcastChannel === "function") {
        channel = new BroadcastChannel("folio-selected-works");
        channel.onmessage = async () => {
          await writeQueue;
          try { state = await archive.load(); render(); }
          catch { announce("未能同步另一标签页的修改。"); }
        };
      }
    }
    active = Object.hasOwn(types, state.active) ? state.active : "anime";
    bind();
    render();
  }
  boot();
})();
