(() => {
  "use strict";

  const categories = ["anime", "manga", "novel", "film"];
  // Half-scale JIS B6 dimensions also give an exact, compact sampling grid.
  const sampleWidth = 64, sampleHeight = 91;
  const coverRatio = sampleWidth / sampleHeight;
  const paletteVersion = 2;
  const legacyColours = new Map();
  const storeName = "editions";
  const recordKey = "annual-selection";
  let connection;

  function defaults() {
    const lists = Object.fromEntries(categories.map(key => [key, { limit: 10, items: [] }]));
    return { version: 1, active: "anime", lists };
  }

  function checkState(state) {
    if (state?.version !== 1 || !categories.includes(state.active) || !categories.every(key => {
      const list = state.lists?.[key];
      return Number.isSafeInteger(list?.limit) && list.limit > 0 && Array.isArray(list.items);
    })) {
      throw new Error("无法识别这份年选存档的格式。");
    }
    return state;
  }

  function openDatabase() {
    if (connection) return connection;
    const pending = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("此浏览器无法使用本地存储。"));
        return;
      }
      const request = indexedDB.open("folded-folio", 1);
      let blocked = false;
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
      };
      request.onblocked = () => {
        blocked = true;
        reject(new Error("请关闭其他旧版年选窗口，再重新打开此页。"));
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) {
          db.close();
          return;
        }
        db.onversionchange = () => {
          db.close();
          if (connection === pending) connection = undefined;
        };
        db.onclose = () => {
          if (connection === pending) connection = undefined;
        };
        resolve(db);
      };
    });
    connection = pending;
    pending.catch(() => {
      if (connection === pending) connection = undefined;
    });
    return pending;
  }

  async function access(mode, mutator) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const store = transaction.objectStore(storeName);
      const request = store.get(recordKey);
      let state;
      let reason;
      request.onsuccess = () => {
        try {
          state = request.result === undefined ? defaults() : checkState(request.result);
          if (mutator) {
            const result = mutator(state);
            if (typeof result?.then === "function") throw new Error("存档更新须同步完成。");
            store.put(checkState(state), recordKey);
          }
        } catch (error) {
          reason = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve(state);
      transaction.onabort = () => {
        const error = reason || transaction.error;
        reject(error?.name === "QuotaExceededError"
          ? new Error("浏览器存储空间已满，本次修改未保存。")
          : error || new Error("未能读取或保存本地年选。"));
      };
    });
  }

  function load() {
    return access("readonly").then(refreshCoverColours);
  }

  function change(mutator) {
    if (typeof mutator !== "function") return Promise.reject(new TypeError("缺少存档更新操作。"));
    // The read, mutation and write share a readwrite transaction, including across tabs.
    return access("readwrite", mutator).then(refreshCoverColours);
  }

  const linear = Array.from({ length: 256 }, (_, index) => {
    const value = index / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });

  function rgbToLab(red, green, blue) {
    const [r, g, b] = [linear[red], linear[green], linear[blue]];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
  }

  function labToLinearRgb(lightness, a, b) {
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ];
  }

  function luminance(hex) {
    const r = linear[parseInt(hex.slice(1, 3), 16)];
    const g = linear[parseInt(hex.slice(3, 5), 16)];
    const b = linear[parseInt(hex.slice(5, 7), 16)];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function withInk(bg) {
    const light = luminance(bg);
    const contrast = hex => {
      const ink = luminance(hex);
      return (Math.max(light, ink) + 0.05) / (Math.min(light, ink) + 0.05);
    };
    const dark = "#191a16";
    const pale = "#fffcf4";
    let ink = contrast(dark) >= contrast(pale) ? dark : pale;
    if (contrast(ink) < 4.5) ink = contrast("#000000") >= contrast("#ffffff") ? "#000000" : "#ffffff";
    return { bg, ink, crop: coverRatio, version: paletteVersion };
  }

  const papers = ["#e4d5bb", "#bfd0c0", "#bfd2de", "#e5c4b8", "#d7cfb8", "#d5dfca", "#d9c7d2", "#e5cba6"];
  function paperFor(title) {
    let hash = 2166136261;
    for (const character of String(title || "").normalize("NFKC")) {
      hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
    }
    return withInk(papers[(hash >>> 0) % papers.length]);
  }

  function lightPaper(lightness, a, b, hasColour) {
    const paperLight = 0.74 + 0.18 * lightness;
    const chroma = Math.hypot(a, b);
    const paperChroma = hasColour ? Math.min(0.14, 0.012 + chroma) : Math.min(0.012, chroma);
    const scale = chroma ? paperChroma / chroma : 0;
    const inGamut = rgb => rgb.every(channel => channel >= 0 && channel <= 1);
    let rgb = labToLinearRgb(paperLight, a * scale, b * scale);
    if (!inGamut(rgb)) {
      // Keep the chosen hue and lightness at the boundary of the display gamut.
      let low = 0, high = scale;
      for (let i = 0; i < 9; i++) {
        const mid = (low + high) / 2;
        if (inGamut(labToLinearRgb(paperLight, a * mid, b * mid))) low = mid;
        else high = mid;
      }
      rgb = labToLinearRgb(paperLight, a * low, b * low);
    }
    const hex = rgb.map(channel => {
      const value = channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055;
      return Math.round(255 * value).toString(16).padStart(2, "0");
    }).join("");
    return withInk("#" + hex);
  }

  function samplePalette(image, width, height) {
    const sample = document.createElement("canvas");
    sample.width = sampleWidth;
    sample.height = sampleHeight;
    const context = sample.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("浏览器无法处理海报色彩。");
    const cropWidth = Math.min(width, height * coverRatio);
    const cropHeight = Math.min(height, width / coverRatio);
    context.drawImage(image, (width - cropWidth) / 2, (height - cropHeight) / 2,
      cropWidth, cropHeight, 0, 0, sample.width, sample.height);
    const { data } = context.getImageData(0, 0, sample.width, sample.height);
    const families = Array.from({ length: 18 }, () => ({ area: 0, weight: 0, light: 0, a: 0, b: 0 }));
    const mean = [0, 0, 0];
    let mass = 0;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3] / 255;
      if (alpha < 0.35) continue;
      const [lightness, a, b] = rgbToLab(data[i], data[i + 1], data[i + 2]);
      mass += alpha;
      mean[0] += alpha * lightness;
      mean[1] += alpha * a;
      mean[2] += alpha * b;
      const chroma = Math.hypot(a, b);
      if (chroma < 0.018 || lightness < 0.14 || lightness > 0.985) continue;
      // Pool neighbouring hues across highlights and shadows, including the red wraparound.
      const hue = Math.atan2(b, a) * families.length / (2 * Math.PI);
      const nearest = Math.round(hue);
      const salience = Math.min(chroma, 0.14) * (0.48 + 0.52 * lightness);
      for (let slot = nearest - 1; slot <= nearest + 1; slot++) {
        const area = alpha * (1 - Math.abs(hue - slot) / 1.5);
        const family = families[(slot + families.length) % families.length];
        const weight = area * salience;
        family.area += area;
        family.weight += weight;
        family.light += weight * lightness;
        family.a += weight * a;
        family.b += weight * b;
      }
    }
    if (!mass) return withInk("#e5e2da");
    let best;
    for (const family of families) {
      // A small logo on a monochrome cover cannot supply a whole page of colour.
      if (family.area >= mass * 0.04 && (!best || family.weight > best.weight)) best = family;
    }
    if (best) return lightPaper(best.light / best.weight, best.a / best.weight, best.b / best.weight, true);
    return lightPaper(mean[0] / mass, mean[1] / mass, mean[2] / mass, false);
  }

  function sameOrigin(ref, base) {
    const url = new URL(ref, base);
    if (url.origin !== location.origin || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("资源须来自本机年选站点。");
    }
    return url;
  }

  // Earlier selections keep the whole image, so their new ink colours can be
  // read from the local cover without fetching, recompressing or rewriting it.
  async function refreshCoverColours(state) {
    for (const type of categories) {
      for (const work of state.lists[type].items) {
        if (work.palette?.version === paletteVersion && work.palette.crop === coverRatio) continue;
        if (!work.cover) { work.palette = paperFor(work.title); continue; }
        if (!/^data:image\/(?:webp|jpe?g|png|avif|gif);base64,/i.test(work.cover)) continue;
        if (!legacyColours.has(work.cover)) {
          if (legacyColours.size >= categories.length * 30) legacyColours.delete(legacyColours.keys().next().value);
          const image = new Image();
          image.src = work.cover;
          legacyColours.set(work.cover, image.decode()
            .then(() => samplePalette(image, image.naturalWidth, image.naturalHeight))
            .catch(() => null));
        }
        const palette = await legacyColours.get(work.cover);
        if (palette) work.palette = palette;
      }
    }
    return state;
  }

  function asDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error("无法读取文件。"));
      reader.readAsDataURL(blob);
    });
  }

  async function decode(blob) {
    if (typeof createImageBitmap === "function") {
      try {
        const image = await createImageBitmap(blob);
        return { image, release: () => image.close() };
      } catch {
        // Some formats are supported by the image element before ImageBitmap.
      }
    }
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      return { image, release: () => URL.revokeObjectURL(url) };
    } catch {
      URL.revokeObjectURL(url);
      throw new Error("浏览器无法解码这张图片。");
    }
  }

  async function compressedCover(image, width, height) {
    const maxBytes = 500 * 1024;
    const canvas = document.createElement("canvas");
    let scale = Math.min(1, 1440 / Math.max(width, height));
    for (;;) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("浏览器无法读取海报图像。");
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(result => result ? resolve(result) : reject(new Error("海报压缩失败。")), "image/webp", 0.83);
      });
      if (blob.size <= maxBytes || Math.max(canvas.width, canvas.height) <= 256) return asDataURL(blob);
      scale *= Math.min(0.84, Math.sqrt(maxBytes / blob.size) * 0.94);
    }
  }

  async function prepareCover(input) {
    let blob = input;
    if (typeof input === "string") {
      if (!input.trim()) throw new Error("缺少海报地址。");
      const url = sameOrigin(input, document.baseURI);
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(25000) });
      if (!response.ok) throw new Error("未能读取来源海报。");
      blob = await response.blob();
    }
    if (!(blob instanceof Blob) || !blob.size || blob.type === "image/svg+xml" ||
        (blob.type && !blob.type.startsWith("image/"))) {
      throw new Error("请选择浏览器支持的位图海报，如 JPEG、PNG 或 WebP。");
    }
    if (blob.size > 40 * 1024 * 1024) throw new Error("单张原始海报须小于 40 MB。");
    const { image, release } = await decode(blob);
    try {
      const width = image.naturalWidth || image.width;
      const height = image.naturalHeight || image.height;
      if (!width || !height) throw new Error("海报尺寸无效。");
      const palette = samplePalette(image, width, height);
      return { cover: await compressedCover(image, width, height), palette };
    } finally {
      release();
    }
  }

  async function exportHTML(state) {
    checkState(state);
    const edition = defaults();
    edition.active = state.active;
    for (const key of categories) {
      const { limit, items } = state.lists[key];
      edition.lists[key] = { limit, items: items.slice() };
      for (const item of edition.lists[key].items) {
        if (item.cover && !/^data:image\/(?:webp|png|jpe?g|avif|gif);base64,[a-z\d+/]+=*$/iu.test(item.cover)) {
          throw new Error("《" + item.title + "》的海报尚未保存到本机。");
        }
      }
    }
    const templateURL = sameOrigin("./index.html", document.baseURI);
    async function fetchAsset(url) {
      const response = await fetch(url, { redirect: "error" });
      if (!response.ok) throw new Error("无法打包资源 " + url.pathname + "。");
      return response;
    }
    const doc = new DOMParser().parseFromString(await (await fetchAsset(templateURL)).text(), "text/html");
    const assets = new Map();
    function embed(ref, base) {
      const value = ref.trim();
      if (/^(?:data:|#)/iu.test(value)) return Promise.resolve(value);
      const url = sameOrigin(value, base);
      const suffix = url.hash;
      url.hash = "";
      if (!assets.has(url.href)) {
        assets.set(url.href, fetchAsset(url).then(response => response.blob()).then(asDataURL));
      }
      return assets.get(url.href).then(data => data + suffix);
    }
    async function packCSS(css, base) {
      const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/giu;
      const matches = [...css.matchAll(pattern)];
      const replacements = await Promise.all(matches.map(async match => {
        const value = (match[1] ?? match[2] ?? match[3]).trim();
        if (/^(?:data:|#)/iu.test(value)) return match[0];
        return 'url("' + await embed(value, base) + '")';
      }));
      let i = 0;
      return css.replace(pattern, () => replacements[i++]);
    }

    const json = doc.createElement("script");
    json.type = "application/json";
    json.id = "edition-data";
    const escapes = { "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029" };
    json.textContent = JSON.stringify(edition).replace(/[<>&\u2028\u2029]/gu, character => escapes[character]);
    const scripts = [...doc.querySelectorAll("script[src]")];
    if (scripts.length) scripts[0].before(json);
    else doc.body.append(json);

    await Promise.all([
      ...Array.from(doc.querySelectorAll('link[rel~="stylesheet"]'), async link => {
        const url = sameOrigin(link.getAttribute("href"), templateURL);
        const css = await (await fetchAsset(url)).text();
        const style = doc.createElement("style");
        if (link.media) style.media = link.media;
        style.textContent = await packCSS(css, url);
        link.replaceWith(style);
      }),
      ...Array.from(doc.querySelectorAll("style"), async style => {
        style.textContent = await packCSS(style.textContent, templateURL);
      }),
      ...Array.from(doc.querySelectorAll('img[src], feImage[href], link[rel~="icon"][href], link[rel~="license"][href]'), async element => {
        const attribute = element.localName === "img" ? "src" : "href";
        element.setAttribute(attribute, await embed(element.getAttribute(attribute), templateURL));
      }),
      ...scripts.map(async script => {
        const url = sameOrigin(script.getAttribute("src"), templateURL);
        const code = await (await fetchAsset(url)).text();
        script.removeAttribute("src");
        script.textContent = code.replace(/<\/script/giu, "<\\/script");
      }),
    ]);
    return new Blob(["<!doctype html>\n", doc.documentElement.outerHTML], { type: "text/html;charset=utf-8" });
  }

  window.FolioArchive = Object.freeze({ defaults, load, change, prepareCover, paperFor, exportHTML, coverRatio });
})();
