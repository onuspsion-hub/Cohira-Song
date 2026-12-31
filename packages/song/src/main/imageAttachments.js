const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_REQUEST_IMAGES = 8;
const MAX_REQUEST_IMAGES_CEILING = 64;
const MAX_REQUEST_MEGABYTES_CEILING = 200;

function imageType(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6))) return 'image/gif';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  throw new Error('Unsupported image format. Use PNG, JPEG, GIF, or WebP.');
}

function readImage(filePath, { workingDir, restrictToWorkingDir = false } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('An image path is required.');
  if (restrictToWorkingDir && !workingDir) throw new Error('Set a workspace working directory before opening images.');
  const resolved = fs.realpathSync(path.resolve(workingDir || process.cwd(), filePath));
  if (restrictToWorkingDir) {
    const root = fs.realpathSync(workingDir);
    const relative = path.relative(root, resolved);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error('Image must be inside the workspace working directory.');
    }
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new Error('Image path must be a regular file.');
  if (stat.size > MAX_IMAGE_BYTES) throw new Error('Image exceeds the 10 MB limit.');
  const data = fs.readFileSync(resolved);
  if (data.length > MAX_IMAGE_BYTES) throw new Error('Image exceeds the 10 MB limit.');
  return { path: resolved, name: path.basename(resolved), mimeType: imageType(data), size: data.length, data };
}

function workspaceImageDir(root, workspaceId) {
  if (!workspaceId) throw new Error('A workspace is required for images.');
  return path.join(root, 'chat-images', crypto.createHash('sha256').update(String(workspaceId)).digest('hex'));
}

function storeImage(filePath, { root, workspaceId, workingDir, restrictToWorkingDir = false }) {
  const image = readImage(filePath, { workingDir, restrictToWorkingDir });
  const directory = workspaceImageDir(root, workspaceId);
  fs.mkdirSync(directory, { recursive: true });
  const extension = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' }[image.mimeType];
  const storedPath = path.join(directory, crypto.createHash('sha256').update(image.data).digest('hex') + extension);
  try {
    fs.writeFileSync(storedPath, image.data, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stored = readImage(storedPath, { workingDir: directory, restrictToWorkingDir: true });
    if (!stored.data.equals(image.data)) throw new Error('Stored image does not match its content identifier.');
  }
  const attachment = { path: storedPath, name: image.name, mimeType: image.mimeType, size: image.size };
  return { ...attachment, url: imageUrl(attachment) };
}

function readStoredImage(attachment, root, workspaceId) {
  return readImage(attachment?.path, { workingDir: workspaceImageDir(root, workspaceId), restrictToWorkingDir: true });
}

function imageUrl(attachment) {
  return pathToFileURL(attachment.path).toString().replace(/^file:/, 'song-media:');
}

function visionEnabled(workspace, providerId, model) {
  return workspace.modelGenSettings?.[`${providerId}::${model}`]?.visionEnabled === true;
}

/**
 * Per-model image limits for a single request. Falls back to the defaults
 * (8 images / 20 MB) when the model has no saved overrides, and clamps
 * absurd values so a malformed workspace cannot disable the guardrails.
 */
function visionLimits(workspace, providerId, model) {
  const settings = workspace?.modelGenSettings?.[`${providerId}::${model}`] || {};
  const requestedImages = Number(settings.visionMaxImages);
  const maxImages = Number.isFinite(requestedImages) && requestedImages > 0
    ? Math.max(1, Math.min(MAX_REQUEST_IMAGES_CEILING, Math.floor(requestedImages)))
    : MAX_REQUEST_IMAGES;
  const requestedMegabytes = Number(settings.visionMaxImageMegabytes);
  const maxImageBytes = Number.isFinite(requestedMegabytes) && requestedMegabytes > 0
    ? Math.max(1, Math.min(MAX_REQUEST_MEGABYTES_CEILING, Math.floor(requestedMegabytes))) * 1024 * 1024
    : MAX_REQUEST_IMAGE_BYTES;
  return { maxImages, maxImageBytes };
}

function isRemoteEndpoint(endpoint) {
  try {
    return !['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(endpoint).hostname.toLowerCase());
  } catch (_) {
    return true;
  }
}

async function isLocalOllamaModel(endpoint, model) {
  if (typeof model !== 'string' || /(?:^|:|-)cloud$/i.test(model)) return false;
  try {
    const response = await fetch(new URL('/api/tags', endpoint), { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return false;
    const data = await response.json();
    const normalize = name => {
      if (typeof name !== 'string') return '';
      const lower = name.toLowerCase();
      return lower.split('/').pop().includes(':') ? lower : `${lower}:latest`;
    };
    const match = Array.isArray(data.models) && data.models.find(entry =>
      normalize(entry.name) === normalize(model) || normalize(entry.model) === normalize(model));
    return !!match && !match.remote_host && !match.remote_model;
  } catch (_) {
    return false;
  }
}

function imagePlaceholder(attachment) {
  const name = typeof attachment?.name === 'string' && attachment.name ? attachment.name : 'image';
  const mimeType = typeof attachment?.mimeType === 'string' && attachment.mimeType ? attachment.mimeType : 'image';
  const size = Number.isFinite(Number(attachment?.size)) ? `, ${Number(attachment.size)} bytes` : '';
  return `[Image "${name}" (${mimeType}${size}) was viewed earlier in this conversation; its pixels are not re-sent. Rely on descriptions already in the conversation; re-open the file if you need to view it again.]`;
}

/**
 * Decide which image payloads are sent in this request. Protected messages
 * (the current turn, including synthetic image messages produced by
 * image_open during the active tool loop) always keep their images. Older
 * image-bearing messages are kept newest-first while the request stays within
 * the count/byte limits; once a limit would be exceeded the images are
 * dropped and a text placeholder is appended so the model keeps the context
 * of what it already saw.
 *
 * Returns new message objects; the input array is never mutated.
 */
function retainImages(messages, { maxImages = MAX_REQUEST_IMAGES, maxImageBytes = MAX_REQUEST_IMAGE_BYTES } = {}) {
  const isImageMessage = message => Array.isArray(message?._songImages) && message._songImages.length > 0;
  // Current turn starts at the last real (non-synthetic) user message.
  let protectedFrom = messages.length;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === 'user' && !messages[index]?._songSyntheticImage) {
      protectedFrom = index;
      break;
    }
  }
  const attachmentBytes = attachment => {
    const size = Number(attachment?.size);
    return Number.isFinite(size) && size > 0 ? size : 0;
  };
  let imageCount = 0;
  let totalBytes = 0;
  // keptImages: message index -> array of retained indices into _songImages.
  const keptImages = new Map();
  // Reserve images newest-first so the most recently opened image is the first
  // to survive when the count/byte limits are hit. This applies to the
  // protected current turn too: a turn that opens many images no longer
  // escapes pruning only to overrun the provider-level hard cap later.
  const reserve = index => {
    const message = messages[index];
    if (!isImageMessage(message) || keptImages.has(index)) return;
    const kept = [];
    for (let i = message._songImages.length - 1; i >= 0; i--) {
      const bytes = attachmentBytes(message._songImages[i]);
      if (imageCount + 1 > maxImages || totalBytes + bytes > maxImageBytes) break;
      imageCount += 1;
      totalBytes += bytes;
      kept.push(i);
    }
    if (kept.length) keptImages.set(index, kept);
  };
  // Reserve the protected turn first (newest message first, newest image first),
  // then older turns newest-first with whatever budget is left.
  for (let index = messages.length - 1; index >= protectedFrom; index--) reserve(index);
  for (let index = protectedFrom - 1; index >= 0; index--) reserve(index);
  return messages.map((message, index) => {
    const { _songImages, _songSyntheticImage, ...copy } = message;
    if (!isImageMessage(message)) return copy;
    const kept = keptImages.get(index);
    if (kept && kept.length === _songImages.length) {
      return { ...copy, _songImages, ...(_songSyntheticImage ? { _songSyntheticImage: true } : {}) };
    }
    // Some or all of this message's images were dropped: keep the retained
    // subset (in original order) and append placeholders for the rest so the
    // model keeps the context of what it already saw.
    const keptSet = new Set(kept || []);
    const retained = _songImages.filter((_, i) => keptSet.has(i));
    const dropped = _songImages.filter((_, i) => !keptSet.has(i));
    const placeholders = dropped.map(imagePlaceholder).join('\n');
    const content = typeof copy.content === 'string'
      ? (copy.content ? `${copy.content}\n${placeholders}` : placeholders)
      : Array.isArray(copy.content)
        ? [...copy.content, { type: 'text', text: placeholders }]
        : placeholders;
    if (retained.length) {
      return { ...copy, _songImages: retained, content, ...(_songSyntheticImage ? { _songSyntheticImage: true } : {}) };
    }
    return { ...copy, content };
  });
}

function providerMessages(messages, { root, workspaceId, nativeOllama, maxImages = MAX_REQUEST_IMAGES, maxImageBytes = MAX_REQUEST_IMAGE_BYTES }) {
  let totalBytes = 0;
  let imageCount = 0;
  const countError = maxImages === MAX_REQUEST_IMAGES
    ? 'The active conversation contains more than eight images. Start a new conversation or reduce the working context.'
    : `The active conversation contains more than ${maxImages} images. Start a new conversation or reduce the working context.`;
  const bytesError = maxImageBytes === MAX_REQUEST_IMAGE_BYTES
    ? 'Images in the active conversation exceed the 20 MB request limit. Start a new conversation or reduce the working context.'
    : `Images in the active conversation exceed the ${Math.round(maxImageBytes / (1024 * 1024))} MB request limit. Start a new conversation or reduce the working context.`;
  return messages.map(message => {
    const { _songImages, _songSyntheticImage, ...copy } = message;
    if (!Array.isArray(_songImages) || _songImages.length === 0) return copy;
    const images = _songImages.map(attachment => {
      if (++imageCount > maxImages) throw new Error(countError);
      const image = readStoredImage(attachment, root, workspaceId);
      totalBytes += image.size;
      if (totalBytes > maxImageBytes) throw new Error(bytesError);
      return image;
    });
    if (nativeOllama) {
      copy.images = images.map(image => image.data.toString('base64'));
    } else {
      copy.content = [
        { type: 'text', text: typeof copy.content === 'string' ? copy.content : '' },
        ...images.map(image => ({ type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.data.toString('base64')}` } }))
      ];
    }
    return copy;
  });
}

function redactedMessages(messages) {
  return messages.map(message => ({
    ...message,
    ...(Array.isArray(message.images) ? { images: message.images.map(() => '[image omitted]') } : {}),
    ...(Array.isArray(message.content) ? {
      content: message.content.map(part => part?.type === 'image_url' ? { type: 'image_url', image_url: { url: '[image omitted]' } } : part)
    } : {})
  }));
}

module.exports = {
  MAX_IMAGE_BYTES,
  MAX_REQUEST_IMAGES,
  MAX_REQUEST_IMAGE_BYTES,
  imageType,
  readImage,
  storeImage,
  readStoredImage,
  imageUrl,
  visionEnabled,
  visionLimits,
  isRemoteEndpoint,
  isLocalOllamaModel,
  imagePlaceholder,
  retainImages,
  providerMessages,
  redactedMessages
};