const dns = require('dns/promises');
const net = require('net');

const MAX_REDIRECTS = 10;
const DEFAULT_TIMEOUT_MS = 15000;
const DOM_SETTLE_MS = 350;

function isPrivateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 10
      || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || a === 0;
  }
  const normalized = String(address || '').toLowerCase();
  return normalized === '::1'
    || normalized === '::'
    || normalized.startsWith('fc')
    || normalized.startsWith('fd')
    || normalized.startsWith('fe8')
    || normalized.startsWith('fe9')
    || normalized.startsWith('fea')
    || normalized.startsWith('feb')
    || normalized.startsWith('::ffff:127.')
    || normalized.startsWith('::ffff:10.')
    || normalized.startsWith('::ffff:192.168.');
}

async function validateResearchUrl(value) {
  if (!value || typeof value !== 'string') throw new Error('"url" is required');
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http:// and https:// URLs are supported');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs containing credentials are not supported');
  }
  const addresses = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(result => isPrivateAddress(result.address))) {
    throw new Error('Private, loopback, and link-local destinations are blocked');
  }
  return parsed;
}

const PAGE_EXTRACTOR = `(() => {
  const isVisible = element => {
    const style = window.getComputedStyle(element);
    return style && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0;
  };
  const roots = Array.from(document.querySelectorAll('main, article, [role="main"]'))
    .filter(isVisible);
  const source = roots.length ? roots[0] : document.body;
  const clone = source.cloneNode(true);
  clone.querySelectorAll('script, style, noscript, svg, canvas, nav, footer, form, [hidden], [aria-hidden="true"]').forEach(node => node.remove());
  const text = (clone.innerText || clone.textContent || '')
    .replace(/\\r/g, '')
    .replace(/[ \\t\\f\\v]+/g, ' ')
    .replace(/\\s*\\n\\s*/g, '\\n')
    .replace(/\\n{3,}/g, '\\n\\n')
    .trim();
  const description = document.querySelector('meta[name="description"]')?.content ||
    document.querySelector('meta[property="og:description"]')?.content || '';
  const links = Array.from(document.querySelectorAll('a[href]'))
    .filter(element => isVisible(element))
    .map(element => ({ text: (element.innerText || element.textContent || '').replace(/\\s+/g, ' ').trim(), url: element.href }))
    .filter(link => /^https?:/i.test(link.url));
  return {
    title: document.title || '',
    description,
    text,
    links,
    contentType: document.contentType || '',
    finalUrl: location.href
  };
})()`;

const SEARCH_EXTRACTOR = `(() => {
  const clean = value => String(value || '').replace(/\\s+/g, ' ').trim();
  const results = [];
  const seen = new Set();
  for (const anchor of document.querySelectorAll('.result a.result__a, [data-testid="result"] a[data-testid="result-title-a"], .react-results--main a[data-testid="result-title-a"], ol.react-results--main a[href]')) {
    const url = anchor.href;
    if (!/^https?:/i.test(url) || seen.has(url)) continue;
    const container = anchor.closest('.result, [data-testid="result"], li, article') || anchor.parentElement;
    const snippetNode = container?.querySelector('.result__snippet, [data-result="snippet"], [data-testid="result-snippet"]');
    const title = clean(anchor.textContent);
    if (!title) continue;
    seen.add(url);
    results.push({ title, url, snippet: clean(snippetNode?.textContent) });
  }
  const bodyText = clean(document.body?.innerText || document.body?.textContent);
  return { results, finalUrl: location.href, bodyText, title: document.title || '' };
})()`;

function abortError(message = 'Web research request was cancelled') {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function createWebResearchBrowser(options = {}) {
  const validateUrl = options.validateUrl || validateResearchUrl;
  const settleMs = options.settleMs ?? DOM_SETTLE_MS;
  const createView = options.createView || (() => {
    const { WebContentsView } = require('electron');
    if (typeof WebContentsView !== 'function') {
      throw new Error('WebContentsView is unavailable in this process');
    }
    return new WebContentsView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        partition: 'song-web-research',
      }
    });
  });

  let view = null;
  let queue = Promise.resolve();
  let lastResponse = null;

  function getView() {
    if (view && !view.webContents.isDestroyed()) return view;
    view = createView();
    view.setBounds?.({ x: -10000, y: -10000, width: 1, height: 1 });
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', event => event.preventDefault());
    view.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    view.webContents.session.on('will-download', (_event, _item, _webContents) => {
      // Downloads are not part of the research contract.
      _event.preventDefault();
    });
    view.webContents.session.webRequest?.onCompleted(
      { urls: ['http://*/*', 'https://*/*'] },
      details => {
        if (details.type !== 'mainFrame' || details.webContentsId !== view.webContents.id) return;
        lastResponse = {
          statusCode: details.statusCode,
          statusText: String(details.statusLine || '').replace(/^HTTP\/\S+\s+\d+\s*/, '').trim(),
        };
      }
    );
    return view;
  }

  function waitForDelay(milliseconds, signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const onAbort = () => {
        clearTimeout(timer);
        reject(abortError());
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, milliseconds);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function loadOnce(target, timeoutMs, signal) {
    const parsed = await validateUrl(target);
    if (signal?.aborted) throw abortError();
    const current = getView();

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        current.webContents.removeListener('did-finish-load', onLoad);
        current.webContents.removeListener('did-fail-load', onFailure);
        current.webContents.removeListener('will-redirect', onRedirect);
        if (error) reject(error);
        else resolve(value);
      };
      const onAbort = () => {
        current.webContents.stop();
        finish(abortError());
      };
      const onLoad = () => finish(null, { loaded: true, response: lastResponse });
      const onFailure = (_event, code, description, failedUrl, mainFrame) => {
        if (mainFrame === false || code === -3) return;
        finish(new Error(`Navigation failed for ${failedUrl}: ${description} (${code})`));
      };
      const onRedirect = (event, redirectUrl, _inPlace, mainFrame) => {
        if (mainFrame === false) return;
        event.preventDefault();
        finish(null, { redirectUrl });
      };

      lastResponse = null;
      const timeout = setTimeout(() => {
        current.webContents.stop();
        finish(new Error(`Web research timed out after ${timeoutMs}ms for ${parsed.toString()}`));
      }, timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      current.webContents.on('did-finish-load', onLoad);
      current.webContents.on('did-fail-load', onFailure);
      current.webContents.on('will-redirect', onRedirect);
      current.webContents.loadURL(parsed.toString()).catch(error => {
        if (error?.code === 'ERR_ABORTED' || error?.message?.includes('ERR_ABORTED')) return;
        finish(error);
      });
    });
  }

  async function navigate(url, request = {}) {
    const timeoutMs = Math.min(Math.max(Number(request.timeoutMs) || DEFAULT_TIMEOUT_MS, 1000), 30000);
    const operation = async () => {
      let target = String(url);
      let completed = false;
      let response = null;
      for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
        const result = await loadOnce(target, timeoutMs, request.signal);
        if (!result.redirectUrl) {
          completed = true;
          response = result.response;
          break;
        }
        target = result.redirectUrl;
      }
      if (!completed) throw new Error(`Web research exceeded ${MAX_REDIRECTS} redirects`);
      request.signal?.throwIfAborted();

      const finalUrl = await validateUrl(getView().webContents.getURL());
      await waitForDelay(settleMs, request.signal);
      const data = await getView().webContents.executeJavaScript(request.extractor || PAGE_EXTRACTOR, true);
      return {
        ...data,
        finalUrl: data?.finalUrl || finalUrl.toString(),
        statusCode: response?.statusCode,
        statusText: response?.statusText,
      };
    };

    const scheduled = queue.then(operation, operation);
    queue = scheduled.catch(() => {});
    return scheduled;
  }

  function cancel() {
    if (view && !view.webContents.isDestroyed()) view.webContents.stop();
  }

  function destroy() {
    cancel();
    if (view) {
      if (!view.webContents.isDestroyed()) view.webContents.close();
      view = null;
    }
  }

  const browser = { navigate, cancel, destroy };
  browser[Symbol.toStringTag] = 'WebResearchBrowser';
  return browser;
}

const browser = createWebResearchBrowser();

function isAvailable() {
  try {
    const { WebContentsView } = require('electron');
    return typeof WebContentsView === 'function';
  } catch (_) {
    return false;
  }
}

module.exports = {
  browser,
  createWebResearchBrowser,
  isAvailable,
  validateResearchUrl,
  isPrivateAddress,
  PAGE_EXTRACTOR,
  SEARCH_EXTRACTOR,
};
