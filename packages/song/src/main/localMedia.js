const fs = require('fs');
const os = require('os');
const path = require('path');

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg']);
const registeredFiles = new Set();

function isPathInside(parentDir, candidate) {
  const relative = path.relative(parentDir, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function canonicalPath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return null;
  if (!IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return null;
  try {
    const resolved = fs.realpathSync(path.resolve(filePath));
    return fs.statSync(resolved).isFile() ? resolved : null;
  } catch (_) {
    return null;
  }
}

function registerFile(filePath) {
  const resolved = canonicalPath(filePath);
  if (!resolved) return false;
  registeredFiles.add(resolved);
  return true;
}

function imagePathsFromText(text) {
  if (typeof text !== 'string') return [];
  const paths = [];
  const patterns = [
    /(?:[A-Za-z]:[\\/][^"'<>\r\n\t,}\]]+\.(?:png|jpe?g|gif|webp|bmp|ico|svg))/gi,
    /(?:\/[^"'<>\r\n\t,}\]]+\.(?:png|jpe?g|gif|webp|bmp|ico|svg))/gi,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) paths.push(match[0].trim().replace(/[.)]+$/, ''));
  }
  return paths;
}

function registerFromValue(value) {
  const found = [];
  const visit = current => {
    if (typeof current === 'string') {
      for (const filePath of imagePathsFromText(current)) {
        if (registerFile(filePath)) found.push(filePath);
      }
      return;
    }
    if (!current || typeof current !== 'object') return;
    if (Array.isArray(current)) {
      current.forEach(visit);
      return;
    }
    Object.values(current).forEach(visit);
  };
  visit(value);
  return found;
}

function allowedRoots(app) {
  const roots = [];
  try { roots.push(path.resolve(app.getPath('userData'))); } catch (_) {}
  roots.push(path.resolve(os.tmpdir()));
  return roots.filter(Boolean);
}

function isAllowed(filePath, app) {
  const resolved = canonicalPath(filePath);
  if (!resolved) return false;
  if (registeredFiles.has(resolved)) return true;
  return allowedRoots(app).some(root => {
    try { return isPathInside(fs.realpathSync(root), resolved); } catch (_) { return false; }
  });
}

function parseUrlPath(url, platform = process.platform) {
  const parsed = new URL(url);
  let rawPath = decodeURIComponent(parsed.pathname || '');
  if (parsed.host && parsed.host !== 'localhost') {
    rawPath = platform === 'win32' && /^[A-Za-z]:$/.test(parsed.host)
      ? `${parsed.host}${rawPath}`
      : `/${parsed.host}${rawPath}`;
  }
  if (platform === 'win32' && /^\/[A-Za-z]:\//.test(rawPath)) rawPath = rawPath.slice(1);
  if (rawPath.startsWith('/~/')) rawPath = path.join(os.homedir(), rawPath.slice(3));
  return rawPath;
}

function clear() {
  registeredFiles.clear();
}

module.exports = {
  parseUrlPath,
  registerFile,
  registerFromValue,
  isAllowed,
  canonicalPath,
  isPathInside,
  imagePathsFromText,
  clear,
};
