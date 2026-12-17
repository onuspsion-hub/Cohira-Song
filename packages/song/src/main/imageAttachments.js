const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_REQUEST_IMAGES = 8;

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

function providerMessages(messages, { root, workspaceId, nativeOllama }) {
  let totalBytes = 0;
  let imageCount = 0;
  return messages.map(message => {
    const { _songImages, ...copy } = message;
    if (!Array.isArray(_songImages) || _songImages.length === 0) return copy;
    const images = _songImages.map(attachment => {
      if (++imageCount > MAX_REQUEST_IMAGES) throw new Error('The active conversation contains more than eight images. Start a new conversation or reduce the working context.');
      const image = readStoredImage(attachment, root, workspaceId);
      totalBytes += image.size;
      if (totalBytes > MAX_REQUEST_IMAGE_BYTES) throw new Error('Images in the active conversation exceed the 20 MB request limit. Start a new conversation or reduce the working context.');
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

module.exports = { MAX_IMAGE_BYTES, imageType, readImage, storeImage, readStoredImage, imageUrl, visionEnabled, isRemoteEndpoint, isLocalOllamaModel, providerMessages, redactedMessages };