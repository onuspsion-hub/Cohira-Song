/**
 * @file Renderer UI message rendering module.
 * @description Markdown parsing, bubble HTML building, and tool details rendering.
 */

/**
 * Whether a URL is safe to use as an image `src`.
 * Only http(s), data:image, and the local song-media: scheme are allowed.
 * @param {string} url - Candidate URL.
 * @returns {boolean}
 */
function isSafeImageUrl(url) {
  if (!url) return false;
  return /^(https?:\/\/|data:image\/|song-media:)/i.test(url);
}

/**
 * Whether a URL looks like an image (by extension or scheme).
 * @param {string} url - Candidate URL.
 * @returns {boolean}
 */
function isImageUrl(url) {
  if (!url) return false;
  if (/^data:image\//i.test(url)) return true;
  if (/^song-media:/i.test(url)) return true;
  return /\.(png|jpe?g|gif|webp|svg)(\?.*)?$/i.test(url);
}

/**
 * Whether a URL is safe to use as a link `href`.
 * Only http(s), mailto, and the local song-media: scheme are allowed.
 * @param {string} url - Candidate URL.
 * @returns {boolean}
 */
function isSafeLinkUrl(url) {
  if (!url) return false;
  return /^(https?:\/\/|mailto:|song-media:)/i.test(url);
}

/**
 * Render message text into safe HTML with Markdown-like formatting.
 * Supports fenced code blocks, links, images, inline code, bold, italic, and auto-links.
 * @param {string} text - Raw message text.
 * @returns {string} HTML string safe for innerHTML insertion.
 */
function renderMessageContent(text) {
  // Ensure text is a string
  if (typeof text !== 'string') {
    console.warn('[renderMessageContent] Expected string, got:', typeof text, text);
    return String(text || '');
  }
  
  // Split on fenced code blocks
  const parts = text.split(/(```[\s\S]*?```)/g);
  return parts.map(part => {
    if (part.startsWith('```')) {
      const lines = part.slice(3).split('\n');
      const lang = lines[0].trim();
      const code = lines.slice(1).join('\n').replace(/```$/, '').trim();
      const langLabel = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : '';
      return `<pre>${langLabel}<code>${escapeHtml(code)}</code></pre>`;
    }
    // Stash generated <a>/<img> tags as placeholder tokens so the auto-link
    // pass below never re-matches a URL that's already inside a tag (which
    // would produce nested/broken markup).
    const tokens = [];
    const stash = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000${idx}\u0000`;
    };

    // Markdown images ![alt](url) — before links so the leading ! isn't split
    let html = part.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
      if (!isSafeImageUrl(url)) return `![${alt}](${url})`;
      return stash(`<img class="chat-image" src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async" title="Open full-size image">`);
    });
    // Markdown links [text](url)
    html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, url) => {
      if (!isSafeLinkUrl(url)) return `[${text}](${url})`;
      return stash(`<a class="chat-link" href="${escapeHtml(url)}" target="_blank">${escapeHtml(text)}</a>`);
    });
    // Auto-link raw URLs (http/https); image URLs become inline <img>
    html = html.replace(/(https?:\/\/[^\s<>"')\]]+)/g, (url) => {
      // Strip trailing punctuation that's unlikely part of the URL
      const clean = url.replace(/[.,;:!?)]+$/, '');
      if (isImageUrl(clean)) {
        return stash(`<img class="chat-image" src="${escapeHtml(clean)}" alt="${escapeHtml(clean)}" loading="lazy" decoding="async" title="Open full-size image">`);
      }
      return stash(`<a class="chat-link" href="${clean}" target="_blank">${clean}</a>`);
    });
    // Inline code
    html = html.replace(/`([^`]+)`/g, (_, c) => `<code>${escapeHtml(c)}</code>`);
    // Bold (markdown **text** or HTML <strong>text</strong> from model output)
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    // Italic (markdown *text*)
    html = html.replace(/(?<!\*)\*([^*_\n]+)\*(?!\*)/g, '<em>$1</em>');
    // Raw <br> tags (keep them as-is before we escape everything)
    html = html.replace(/<br\s*\/?>/gi, '\n');
    // Escape everything except the tags we just created
    html = html.split('\n').map(l => escapeHtml(l)).join('<br>');
    // Undo double-escape for tags we intentionally inserted.
    // After escapeHtml(), literal HTML tags become &lt;tag&gt; — match that form.
    html = html.replace(/&lt;(\/?)(code|strong|em|b|i|span|pre)&gt;/g, '<$1$2>');
    html = html.replace(/&lt;span class="code-lang"&gt;/g, '<span class="code-lang">');
    // Restore stashed <a>/<img> tags (loop to resolve any nesting).
    let prev;
    do {
      prev = html;
      html = html.replace(/\u0000(\d+)\u0000/g, (_, i) => tokens[Number(i)]);
    } while (html !== prev);
    return html;
  }).join('');
}


