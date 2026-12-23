/**
 * @file Web query internal tool.
 * @description Fetches a URL and returns bounded, model-readable page text and links.
 */

const dns = require('dns/promises');
const net = require('net');
const researchBrowser = require('../researchBrowser');

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_CHARS = 20000;
const MAX_OUTPUT_CHARS = 50000;
const USER_AGENT = 'Cohira Song/0.2 web tools (+https://cohira.ai)';
const WEATHER_INTENT_PATTERN = /\b(?:weather|forecast|rain|severe|alerts?|radar|storm|precipitation)\b/i;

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

async function normalizeUrl(url) {
  if (!url || typeof url !== 'string') {
    throw new Error('"url" is required');
  }

  const parsed = new URL(url);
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

function clampMaxChars(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MAX_CHARS;
  return Math.min(Math.max(Math.floor(parsed), 1000), MAX_OUTPUT_CHARS);
}

function createRequestController(signal, timeoutMs) {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

function decodeHtmlEntities(text) {
  if (!text) return '';
  const named = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' '
  };

  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1]?.toLowerCase() === 'x';
      const codePoint = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (Number.isFinite(codePoint)) {
        try {
          return String.fromCodePoint(codePoint);
        } catch (_) {
          return match;
        }
      }
      return match;
    }
    return Object.prototype.hasOwnProperty.call(named, entity) ? named[entity] : match;
  });
}

function extractFirst(pattern, html) {
  const match = html.match(pattern);
  return match ? cleanInlineText(match[1] || match[2] || '') : '';
}

function cleanInlineText(text) {
  return decodeHtmlEntities(String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim());
}

function stripHtml(text) {
  return cleanInlineText(text);
}

function decodeDuckDuckGoUrl(value) {
  const decoded = decodeHtmlEntities(value || '');
  try {
    const parsed = new URL(decoded, 'https://duckduckgo.com');
    const target = parsed.searchParams.get('uddg');
    return target ? decodeURIComponent(target) : parsed.toString();
  } catch (_) {
    return decoded;
  }
}

function htmlToText(html) {
  return decodeHtmlEntities(String(html || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|header|footer|main|aside|nav|h[1-6]|li|tr|table|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim());
}

function extractLinks(html, baseUrl, limit = 25) {
  const links = [];
  const seen = new Set();
  const anchorPattern = /<a\b[^>]*href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = anchorPattern.exec(html)) && links.length < limit) {
    const href = match[1] || match[2] || match[3] || '';
    const label = cleanInlineText(match[4] || '');
    if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:')) continue;

    try {
      const absolute = new URL(decodeHtmlEntities(href), baseUrl).toString();
      if (seen.has(absolute)) continue;
      seen.add(absolute);
      links.push({ text: label.slice(0, 120) || absolute, url: absolute });
    } catch (_) {
      // Ignore malformed links.
    }
  }

  return links;
}

function findQuerySnippets(text, query, maxSnippets = 8) {
  if (!query || typeof query !== 'string' || !query.trim()) return [];
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];

  const lower = text.toLowerCase();
  const positions = terms
    .map(term => lower.indexOf(term))
    .filter(position => position >= 0)
    .sort((a, b) => a - b);

  const snippets = [];
  const usedRanges = [];
  for (const position of positions) {
    const start = Math.max(0, position - 350);
    const end = Math.min(text.length, position + 650);
    if (usedRanges.some(range => start <= range.end && end >= range.start)) continue;
    usedRanges.push({ start, end });
    snippets.push(text.slice(start, end).replace(/\s+/g, ' ').trim());
    if (snippets.length >= maxSnippets) break;
  }

  return snippets;
}

function truncate(value, maxChars) {
  const text = String(value || '');
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n[truncated - ${text.length} chars total]`;
}

async function readResponseText(response) {
  const reader = response.body?.getReader?.();
  if (!reader) return response.text();

  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > MAX_RESPONSE_BYTES) {
      throw new Error(`Response exceeded ${MAX_RESPONSE_BYTES} byte limit`);
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('utf8');
}

async function toolWebSearch(args = {}, toolContext = null) {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return 'Error: "query" is required';

  const maxResults = Math.min(Math.max(Number(args.max_results) || 5, 1), 10);
  const timeoutMs = Math.min(Math.max(Number(args.timeout_ms) || 15000, 1000), 30000);
  const url = new URL('https://duckduckgo.com/html/');
  url.searchParams.set('q', query);
  let fallbackRequestController = null;

  try {
    if (researchBrowser.isAvailable()) {
      const page = await researchBrowser.browser.navigate(url.toString(), {
        timeoutMs,
        signal: toolContext?.signal,
        extractor: researchBrowser.SEARCH_EXTRACTOR,
      });
      const results = (page.results || []).map(result => ({
        title: stripHtml(result.title),
        url: decodeDuckDuckGoUrl(result.url),
        snippet: stripHtml(result.snippet),
      })).filter(result => /^https?:\/\//i.test(result.url)).slice(0, maxResults);

      if (!results.length && /captcha|anomaly-modal|unusual traffic|automated queries|enable javascript/i.test(page.bodyText || page.text || '')) {
        return 'Error: web_search was challenged by the search provider. Try again later or use another source.';
      }
      if (!results.length) {
        return /no results found for/i.test(page.bodyText || '')
          ? `Search query: ${query}\nNo search results were found.`
          : 'Error: web_search received an unrecognized response from the search provider.';
      }

      return formatSearchResults(query, results);
    }

    fallbackRequestController = createRequestController(toolContext?.signal, timeoutMs);
    const response = await fetch(url, {
      signal: fallbackRequestController.signal,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8'
      }
    });
    if (response.status === 202) {
      return 'Error: web_search was challenged by the search provider (HTTP 202). Try again later or use another source.';
    }
    if (!response.ok) {
      return `Error: web_search failed: HTTP ${response.status} ${response.statusText}`.trim();
    }

    const html = await readResponseText(response);
    const results = [];
    const resultPattern = /<div[^>]*class="[^"]*result[^"]*"[\s\S]*?<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<div[^>]*class="[^"]*result[^"]*"|$)/gi;
    for (const match of html.matchAll(resultPattern)) {
      const resultUrl = decodeDuckDuckGoUrl(match[1]);
      if (!/^https?:\/\//i.test(resultUrl)) continue;
      const title = stripHtml(match[2]);
      const snippetMatch = match[3].match(/<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i)
        || match[3].match(/<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      const snippet = snippetMatch ? stripHtml(snippetMatch[1]) : '';
      if (title) results.push({ title, url: resultUrl, snippet });
      if (results.length >= maxResults) break;
    }

    if (results.length === 0) {
      if (/captcha|anomaly-modal|unusual traffic|automated queries/i.test(html)) {
        return 'Error: web_search was challenged by the search provider. Try again later or use another source.';
      }
      if (/class=["'][^"']*no-results[^"']*["']|no results found for/i.test(html)) {
        return `Search query: ${query}\nNo search results were found.`;
      }
      return 'Error: web_search received an unrecognized response from the search provider.';
    }

    return formatSearchResults(query, results);
  } catch (error) {
    return `Error: web_search failed for "${query}": ${error.message || String(error)}`;
  } finally {
    fallbackRequestController?.cleanup();
  }
}

function formatSearchResults(query, results) {
  return [
    `Search query: ${query}`,
    '',
    ...results.flatMap((item, index) => [
      `${index + 1}. ${item.title}`,
      `URL: ${item.url}`,
      item.snippet ? `Snippet: ${item.snippet}` : '',
      ''
    ])
  ].filter(Boolean).join('\n');
}

function parseSearchResults(searchText) {
  const results = [];
  const lines = String(searchText || '').split(/\r?\n/);
  let current = null;

  for (const line of lines) {
    const titleMatch = line.match(/^\d+\.\s+(.+)$/);
    if (titleMatch) {
      if (current?.url) results.push(current);
      current = { title: titleMatch[1].trim(), url: '', snippet: '' };
      continue;
    }

    if (!current) continue;
    const urlMatch = line.match(/^URL:\s+(.+)$/);
    if (urlMatch) {
      current.url = urlMatch[1].trim();
      continue;
    }
    const snippetMatch = line.match(/^Snippet:\s+(.+)$/);
    if (snippetMatch) {
      current.snippet = snippetMatch[1].trim();
    }
  }

  if (current?.url) results.push(current);
  return results;
}

function buildResearchSearchQuery(query) {
  const text = String(query || '').trim();
  if (!text) return text;

  if (WEATHER_INTENT_PATTERN.test(text) && !/weather\.gov|forecast\.weather\.gov/i.test(text)) {
    return `National Weather Service ${text}`;
  }

  return text;
}

function buildResearchFetchQuery(query) {
  const text = String(query || '').trim();
  if (WEATHER_INTENT_PATTERN.test(text)) {
    return `Extended Forecast Current conditions Hourly Weather Forecast ${text}`;
  }
  return text;
}

function isLikelyUsefulFetchResult(text) {
  const value = String(text || '');
  if (/^Error:/i.test(value)) return false;
  if (/Status:\s+4\d\d|Status:\s+5\d\d/i.test(value)) return false;
  if (/Access Denied|captcha|enable javascript|temporarily unavailable/i.test(value)) return false;
  const lines = value.split(/\r?\n/);
  while (lines.length && /^(?:URL|Status|Content-Type|Title|Description|Query|Matched snippets):/i.test(lines[0])) {
    lines.shift();
  }
  return lines.join('\n').trim().length >= 300;
}

async function toolWebResearch(args = {}, toolContext = null) {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return 'Error: "query" is required';

  const maxResults = Math.min(Math.max(Number(args.max_results) || 5, 1), 10);
  const maxPages = Math.min(Math.max(Number(args.max_pages) || 2, 1), 4);
  const pageChars = Math.min(Math.max(Number(args.page_chars) || 8000, 2000), 20000);
  const searchQuery = buildResearchSearchQuery(query);
  const fetchQuery = buildResearchFetchQuery(query);
  const searchResult = await toolWebSearch(
    { query: searchQuery, max_results: maxResults, timeout_ms: args.timeout_ms },
    toolContext
  );
  if (/^Error:/i.test(searchResult)) return `Error: web_research failed: ${searchResult}`;
  const searchItems = parseSearchResults(searchResult);

  if (!searchItems.length) {
    return [
      `Research query: ${query}`,
      searchQuery !== query ? `Search query used: ${searchQuery}` : '',
      '',
      searchResult
    ].filter(Boolean).join('\n');
  }

  const fetched = [];
  for (const item of searchItems) {
    if (fetched.length >= maxPages) break;
    const page = await toolWebQuery({
      url: item.url,
      query: fetchQuery,
      max_chars: pageChars,
      timeout_ms: args.timeout_ms || 15000,
      include_links: false
    }, toolContext);
    if (!isLikelyUsefulFetchResult(page)) continue;
    fetched.push({
      title: item.title,
      url: item.url,
      snippet: item.snippet,
      page
    });
  }

  return [
    `Research query: ${query}`,
    searchQuery !== query ? `Search query used: ${searchQuery}` : '',
    '',
    'Search results:',
    searchItems.slice(0, maxResults).map((item, index) => [
      `${index + 1}. ${item.title}`,
      `URL: ${item.url}`,
      item.snippet ? `Snippet: ${item.snippet}` : ''
    ].filter(Boolean).join('\n')).join('\n\n'),
    '',
    fetched.length
      ? [
          'Fetched source pages:',
          ...fetched.map((item, index) => [
            `Source ${index + 1}: ${item.title}`,
            `URL: ${item.url}`,
            item.page
          ].join('\n'))
        ].join('\n\n')
      : 'Fetched source pages: No usable source page text could be fetched from the search results.'
  ].filter(Boolean).join('\n');
}

async function toolWebQuery(args = {}, toolContext = null) {
  const maxChars = clampMaxChars(args.max_chars);
  const includeLinks = args.include_links !== false;
  const timeoutMs = Math.min(Math.max(Number(args.timeout_ms) || 15000, 1000), 30000);
  const requestController = createRequestController(toolContext?.signal, timeoutMs);
  let parsedUrl;

  try {
    if (researchBrowser.isAvailable()) {
      const page = await researchBrowser.browser.navigate(args.url, {
        timeoutMs,
        signal: toolContext?.signal,
        extractor: researchBrowser.PAGE_EXTRACTOR,
      });
      const snippets = findQuerySnippets(page.text || '', args.query);
      const bodyText = snippets.length ? snippets.join('\n\n---\n\n') : (page.text || '');
      const links = args.include_links === false ? [] : (page.links || []).slice(0, 25);
      const sections = [
        `URL: ${page.finalUrl || args.url}`,
        `Status: ${page.statusCode || 200} ${page.statusText || (page.statusCode >= 400 ? 'Error' : 'OK')}`.trim(),
        page.contentType ? `Content-Type: ${page.contentType}` : '',
        page.title ? `Title: ${cleanInlineText(page.title)}` : '',
        page.description ? `Description: ${cleanInlineText(page.description)}` : '',
        args.query ? `Query: ${args.query}` : '',
        snippets.length ? `Matched snippets: ${snippets.length}` : '',
        '',
        truncate(bodyText, maxChars)
      ].filter(section => section !== '').join('\n');
      if (!links.length) return sections;
      const linkLines = links.map(link => `- ${cleanInlineText(link.text) || link.url}: ${link.url}`).join('\n');
      return `${sections}\n\nLinks:\n${linkLines}`;
    }

    parsedUrl = await normalizeUrl(args.url);
    const response = await fetch(parsedUrl, {
      redirect: 'follow',
      signal: requestController.signal,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8'
      }
    });

    const contentType = response.headers.get('content-type') || '';
    const finalUrl = response.url || parsedUrl.toString();
    const raw = await readResponseText(response);
    const isHtml = /html|xml/i.test(contentType) || /<\/?[a-z][\s\S]*>/i.test(raw.slice(0, 4096));
    const text = isHtml ? htmlToText(raw) : raw.trim();
    const title = isHtml ? extractFirst(/<title\b[^>]*>([\s\S]*?)<\/title>/i, raw) : '';
    const description = isHtml
      ? extractFirst(/<meta\b[^>]*name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']+)["'][^>]*>/i, raw) ||
        extractFirst(/<meta\b[^>]*content\s*=\s*["']([^"']+)["'][^>]*name\s*=\s*["']description["'][^>]*>/i, raw)
      : '';
    const snippets = findQuerySnippets(text, args.query);
    const bodyText = snippets.length ? snippets.join('\n\n---\n\n') : text;
    const links = includeLinks && isHtml ? extractLinks(raw, finalUrl) : [];

    const sections = [
      `URL: ${finalUrl}`,
      `Status: ${response.status} ${response.statusText}`.trim(),
      contentType ? `Content-Type: ${contentType}` : '',
      title ? `Title: ${title}` : '',
      description ? `Description: ${description}` : '',
      args.query ? `Query: ${args.query}` : '',
      snippets.length ? `Matched snippets: ${snippets.length}` : '',
      '',
      truncate(bodyText, maxChars)
    ].filter(section => section !== '').join('\n');

    if (!links.length) return sections;

    const linkLines = links.map(link => `- ${link.text}: ${link.url}`).join('\n');
    return `${sections}\n\nLinks:\n${linkLines}`;
  } catch (error) {
    if (error.name === 'AbortError') {
      return `Error: web_query timed out after ${timeoutMs}ms for ${parsedUrl || args.url}`;
    }
    return `Error: web_query failed for ${parsedUrl || args.url || 'URL'}: ${error.message || String(error)}`;
  } finally {
    requestController.cleanup();
  }
}

module.exports = {
  toolWebSearch,
  toolWebResearch,
  toolWebQuery,
  parseSearchResults,
  buildResearchSearchQuery,
  buildResearchFetchQuery
};
