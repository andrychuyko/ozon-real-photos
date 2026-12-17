(() => {
  const jobs = new Map();
  const targets = new Map();
  const navs = new Map();
  const step = new WeakMap();
  const cache = new Map();
  const prefix = 'buyerPhoto:2:';
  const day = 86400000;
  let enabled = false;
  let running = false;
  let wakeTimer;
  let nextRequest = 0;
  let sequence = 0;

  function photoUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && /(^|\.)(ozone|ozon)\.ru$/.test(url.hostname)) return url.href;
    } catch {}
  }

  function productId(path) {
    return path.match(/^\/product\/(?:[^/]+-)?(\d+)(?:\/|$)/)?.[1];
  }

  // Next reviews-page URL from a widget's paging ("" or undefined when last page).
  function nextLink(widget) {
    return widget.nextPage || widget.paging?.nextButton ||
      widget.paging?.links?.find(l => Number(l.urlParams.match(/[?&]page=(\d+)/)?.[1]) === widget.paging.page + 1)?.urlParams || '';
  }

  // DFS through the layout JSON for an async widget by component name.
  function findAsyncWidget(data, name) {
    const stack = Array.isArray(data) ? [...data] : data ? [data] : [];
    while (stack.length) {
      const item = stack.pop();
      if (!item || typeof item !== 'object') continue;
      if (item.component === name && item.asyncData) return item;
      if (Array.isArray(item.widgets)) stack.push(...item.widgets);
      if (Array.isArray(item.placeholders)) {
        for (const ph of item.placeholders) if (Array.isArray(ph.widgets)) stack.push(...ph.widgets);
      }
    }
  }

  function summarize(pool) {
    const byVotes = [...pool.values()].sort((a, b) => b.votes - a.votes);
    const urls = [];
    for (const {urls: next} of byVotes) for (const url of next) if (!urls.includes(url)) urls.push(url);
    return urls.length ? {votes: byVotes[0].votes, urls: urls.slice(0, 10)} : null;
  }

  function paint(job) {
    if (!job.ready) return;
    const urls = job.ready.urls;
    step.set(job, 0);
    for (const img of job.visible) {
      img.style.setProperty('--buyer-photo', 'url("' + urls[0] + '")');
      img.dataset.buyerCover = String(job.ready.votes);
      frame(img, true);
      if (urls.length > 1) attach(img, job);
    }
  }

  function attach(img, job) {
    const host = img.parentElement?.parentElement?.parentElement;
    if (!host || navs.get(img)) return;
    if (hasOzonArrows(img)) return; // own carousel arrows exist — delegated handler flips photos
    const flip = delta => {
      const urls = job.ready?.urls;
      if (!urls || urls.length < 2) return;
      const i = (step.get(job) + delta + urls.length) % urls.length;
      step.set(job, i);
      for (const im of job.visible) im.style.setProperty('--buyer-photo', 'url("' + urls[i] + '")');
    };
    const mk = dir => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = dir;
      b.style.cssText = 'position:absolute;top:50%;' + (dir === '<' ? 'left:2px' : 'right:2px') +
        ';transform:translateY(-50%);z-index:3;background:rgba(0,0,0,.45);color:#fff;border:0;border-radius:50%;width:24px;height:24px;font:700 14px/1 sans-serif;cursor:pointer;padding:0';
      b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); flip(dir === '<' ? -1 : 1); });
      return b;
    };
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const prev = mk('<'), next = mk('>');
    navs.set(img, [{el: prev, own: true}, {el: next, own: true}]);
    host.append(prev, next);
  }

  // Direction of a card arrow relative to the cover image: -1 left, 1 right, 0 none.
  // Buttons may overlap the image edges (favorites carousels), so compare centers.
  function arrowDir(b, ib) {
    const bb = b.getBoundingClientRect();
    if (!bb.width || !bb.height) return 0;
    const bx = bb.left + bb.width / 2, by = bb.top + bb.height / 2;
    const ix = ib.left + ib.width / 2, iy = ib.top + ib.height / 2;
    if (Math.abs(by - iy) > Math.max(ib.height, 140) / 2 + bb.height) return 0;
    if (bx < ix) return bx >= ib.left - 140 ? -1 : 0;
    return bx <= ib.right + 140 ? 1 : 0;
  }

  // The card's own carousel arrows (left and right of the cover image).
  function hasOzonArrows(img) {
    const card = img.closest('[data-index], article, [data-product-id]');
    if (!card) return false;
    const ib = img.getBoundingClientRect();
    const ours = new Set((navs.get(img) ?? []).map(n => n.el));
    let l = 0, r = 0;
    for (const b of card.querySelectorAll('button')) {
      if (ours.has(b)) continue;
      const d = arrowDir(b, ib);
      if (d < 0) l++;
      else if (d > 0) r++;
    }
    return l > 0 && r > 0;
  }

  // Flip buyer photos when any card arrow is clicked; swallow the click so the
  // card's own carousel does not navigate.
  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const card = b.closest('[data-index], article, [data-product-id]');
    if (!card) return;
    const img = card.querySelector('img[data-buyer-cover]');
    if (!img) return;
    const job = targets.get(img);
    const urls = job?.ready?.urls;
    if (!urls || urls.length < 2) return;
    // Our own drawn buttons have their own handler; avoid double-flip.
    if ((navs.get(img) ?? []).some(n => n.own && n.el === b)) return;
    const delta = arrowDir(b, img.getBoundingClientRect());
    if (!delta) return;
    const i = (step.get(job) + delta + urls.length) % urls.length;
    step.set(job, i);
    for (const im of job.visible) im.style.setProperty('--buyer-photo', 'url("' + urls[i] + '")');
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  function frame(img, on) {
    const host = img.parentElement?.parentElement?.parentElement;
    if (host) host.style.outline = on ? '2px solid #ff8c00' : '';
  }

  function display(job, candidate) {
    const image = new Image();
    image.onload = () => {
      if (job.best !== candidate) return;
      job.ready = candidate;
      paint(job);
      const entry = { ...candidate, time: Date.now(), complete: !job.next };
      cache.set(job.id, entry);
      chrome.storage.local.set({ [prefix + job.id]: entry }).catch(() => {});
    };
    image.onerror = () => {
      if (job.best !== candidate) return;
      job.best = job.ready;
      if (job.fromCache) {
        job.fromCache = false;
        job.next = job.start;
        cache.delete(job.id);
        chrome.storage.local.remove(prefix + job.id).catch(() => {});
        pump();
      }
    };
    image.src = candidate.urls[0];
  }

  async function parse(data, job) {
    let rows;
    let next = data.nextPage;
    for (const [key, value] of Object.entries(data.widgetStates || {})) {
      if (!/review|paginator/i.test(key)) continue;
      let widget;
      try { widget = typeof value === 'string' ? JSON.parse(value) : value; } catch { continue; }
      if (!widget) continue;
      if (Array.isArray(widget.reviews)) rows = widget.reviews;
      next ||= nextLink(widget);
    }
    // Ozon renders reviews as an async widget: the shell returns reviews: [] and the
    // content loads via a widgetStateId request from the layout (entry.webListReviews).
    if (!rows?.length) {
      const widget = findAsyncWidget(data.layout, 'webListReviews');
      if (widget) {
        const id = encodeURIComponent(widget.stateId);
        const response = await fetch('/api/composer-api.bx/widget/json/v2?widgetStateId=' + id,
          {method: 'POST', headers: {'content-type': 'application/json', 'x-o3-app-name': 'dweb_client'},
            body: JSON.stringify({asyncData: widget.asyncData}), signal: AbortSignal.timeout(10000)});
        if (!response.ok) throw Error('widget ' + response.status);
        const state = await response.json();
        const widgetState = state && (state.state ?? state.widgetState ?? state.data);
        if (Array.isArray(widgetState?.reviews)) rows = widgetState.reviews;
        else if (Array.isArray(state?.reviews)) rows = state.reviews;
        next ||= nextLink(widgetState ?? state);
      }
    }
    if (!rows) throw Error('Missing review list');
    for (const row of rows) {
      if (row.itemId && String(row.itemId) !== job.id) continue;
      const votes = Number(row.usefulness?.useful ?? row.likesCount ?? row.likes ?? 0);
      if (!Number.isFinite(votes)) continue;
      const photos = row.content?.photos ?? row.photos;
      if (!Array.isArray(photos)) continue;
      const urls = [];
      for (const photo of photos) {
        const url = photoUrl(typeof photo === 'string' ? photo : photo?.url || photo?.previewUrl || photo?.image);
        if (url && !urls.includes(url)) urls.push(url);
      }
      if (!urls.length) continue;
      // uuid — уникальный ID отзыва; id/itemId могут совпадать у всех отзывов (SKU товара)
      const key = row.uuid ?? (row.id && String(row.id) !== String(row.itemId) ? row.id : urls[0]);
      job.pool.set(key, {votes, urls});
    }
    const following = next && new URL(next, new URL(job.next, location.origin));
    job.seen.add(job.next);
    const path = following && following.pathname + following.search;
    job.next = following && following.origin === location.origin &&
      productId(following.pathname) === job.id && !job.seen.has(path) ? path : null;
    const summary = summarize(job.pool);
    if (summary && summary.urls.join() !== (job.best?.urls ?? []).join()) {
      job.best = summary;
      display(job, summary);
    } else if (!job.next && summary && job.ready === job.best) {
      const entry = { ...summary, time: Date.now(), complete: true };
      cache.set(job.id, entry);
      chrome.storage.local.set({ [prefix + job.id]: entry }).catch(() => {});
    }
  }

  async function pump() {
    if (running || !enabled) return;
    clearTimeout(wakeTimer);
    const jobsInView = [...jobs.values()].filter(job => job.next && job.visible.size);
    if (!jobsInView.length) return;
    const earliest = Math.max(nextRequest, Math.min(...jobsInView.map(job => job.retryAt)));
    if (earliest > Date.now()) {
      wakeTimer = setTimeout(pump, earliest - Date.now());
      return;
    }
    const job = jobsInView.filter(job => job.retryAt <= Date.now()).sort((a,b) => a.turn - b.turn)[0];
    running = true;
    job.turn = ++sequence;
    try {
      const response = await fetch('/api/entrypoint-api.bx/page/json/v2?url=' + encodeURIComponent(job.next),
        {headers: {'x-o3-app-name': 'dweb_client'}, signal: AbortSignal.timeout(10000)});
      if ([403, 429].includes(response.status) || (response.ok && response.headers.get('content-type')?.includes('text/html'))) {
        nextRequest = Date.now() + Math.max(90000, (Number(response.headers.get('Retry-After')) || 0) * 1000);
        return;
      }
      if (!response.ok) throw Error(String(response.status));
      await parse(await response.json(), job);
      job.errors = 0;
    } catch (error) {
      job.retryAt = Date.now() + Math.min(60000, 1500 * 2 ** Math.min(job.errors++, 5));
      console.debug('Ozon Real Photos', job.id, error.message);
    } finally {
      running = false;
      nextRequest = Math.max(nextRequest, Date.now() + 220);
      pump();
    }
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const job = targets.get(entry.target);
      if (!job) continue;
      if (entry.isIntersecting) {
        job.visible.add(entry.target);
        if (!job.triedCache) {
          job.triedCache = true;
          const cached = cache.get(job.id);
          if (cached && cached.time > Date.now() - day) {
            job.fromCache = true;
            job.best = cached;
            if (cached.complete) job.next = null;
            display(job, cached);
          }
        }
        paint(job);
      } else job.visible.delete(entry.target);
    }
    pump();
  }, {rootMargin: '160px 0px'});

  function scan() {
    const found = new Map();
    if (enabled && /^\/(search|category)(\/|$)|^\/my\/favorites(\/|$)/.test(location.pathname)) {
      for (const link of document.querySelectorAll('a[href*="/product/"]')) {
        const id = productId(link.pathname);
        if (!id || link.origin !== location.origin) continue;
        let scope = link;
        // Some cards have a separate overlay link and a sibling picture.
        if (!link.querySelector('img')) {
          scope = link.closest('[data-index], article, [data-product-id]');
          const foreign = scope && [...scope.querySelectorAll('a[href*="/product/"]')].some(a => productId(a.pathname) !== id);
          // Favorites tiles carry no data-index/article: walk up from the link to
          // the card root — the nearest ancestor holding this card's image and
          // only this product's links.
          if (!scope || foreign) {
            scope = null;
            let node = link;
            while (node && node !== document.body) {
              node = node.parentElement;
              if (!node) break;
              const links = [...node.querySelectorAll('a[href*="/product/"]')];
              const big = [...node.querySelectorAll('img')].some(im => im.width >= 85 || im.height >= 85 || im.naturalWidth >= 85);
              if (big && links.length && links.every(a => productId(a.pathname) === id)) { scope = node; break; }
            }
          }
          if (!scope) continue;
        }
        let best = null, bestArea = 0;
        for (const img of scope.querySelectorAll('img')) {
          const w = img.width || img.naturalWidth, h = img.height || img.naturalHeight;
          if (w < 85 || h < 85) continue;
          const area = w * h;
          if (area > bestArea) { best = img; bestArea = area; }
        }
        if (best) {
          if (!jobs.has(id)) {
            const start = link.pathname.split('/').slice(0,3).join('/') + '/reviews/?reviewsVariantMode=1&sort=usefulness_desc';
            jobs.set(id, {id, start, next:start, turn:0, retryAt:0, errors:0, visible:new Set(), seen:new Set(), pool:new Map()});
          }
          found.set(best, jobs.get(id));
        }
      }
    }
    for (const [img, job] of targets) {
      if (found.get(img) === job) continue;
      observer.unobserve(img);
      job.visible.delete(img);
      img.removeAttribute('data-buyer-cover');
      img.style.removeProperty('--buyer-photo');
      frame(img, false);
      for (const b of navs.get(img) ?? []) if (b.own) b.el.remove();
      navs.delete(img);
      targets.delete(img);
    }
    for (const [img, job] of found) {
      if (targets.has(img)) continue;
      targets.set(img, job);
      observer.observe(img);
    }
    if (jobs.size > 300) {
      const live = new Set(found.values());
      for (const [id, job] of jobs) if (!live.has(job)) jobs.delete(id);
    }
  }

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {scheduled = false; scan();}, 55);
  }
  new MutationObserver(schedule).observe(document.body, {childList:true, subtree:true, attributes:true, attributeFilter:['href','src','srcset']});
  document.addEventListener('load', schedule, true);
  window.addEventListener('resize', schedule);
  window.addEventListener('popstate', schedule);
  chrome.storage.onChanged.addListener(changes => {
    if (changes.on) { enabled = changes.on.newValue; scan(); }
  });
  chrome.storage.local.get(null).then(settings => {
    const expired = [];
    for (const [key, entry] of Object.entries(settings)) {
      if (!key.startsWith(prefix)) continue;
      if (entry?.time > Date.now() - day && Array.isArray(entry.urls) && entry.urls.every(photoUrl)) cache.set(key.slice(prefix.length), entry);
      else expired.push(key);
    }
    if (expired.length) chrome.storage.local.remove(expired).catch(() => {});
    enabled = settings.on ?? true;
    scan();
  });
})();
