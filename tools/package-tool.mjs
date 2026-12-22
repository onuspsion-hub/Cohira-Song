#!/usr/bin/env node
/**
 * package-tool.mjs — build a `.songtool` package from a tool directory.
 *
 * A `.songtool` is a gzipped tar whose ROOT contains the tool files plus a
 * `bridge_context.json` manifest (see SONG-RPC-TOOL-GUIDE.md §14). SONG
 * extracts it, validates the manifest, assigns a port, installs dependencies
 * and registers the service in one step.
 *
 * Usage:
 *   node tools/package-tool.mjs <tool-name> [--out <dir>]
 *
 *   <tool-name>  directory under tools/ (e.g. `spyder` → tools/spyder/)
 *   --out <dir>  write the package there instead of tools/
 *
 * The archive is deterministic: entries are sorted, ownership is stripped
 * (uid/gid 0) and mtimes are normalised, so rebuilding an unchanged tool
 * produces a byte-identical package.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tar = require('tar');

const toolsDir = path.dirname(fileURLToPath(import.meta.url));

// Never ship build/VCS noise (matches what the tools' own installers skip).
const SKIP_DIRS = new Set([
  '__pycache__', '.git', '.pytest_cache', 'node_modules', 'build', 'dist',
]);
const SKIP_SUFFIXES = ['.pyc', '.pyo', '.songtool', '.zip', '.egg-info', '.log'];

/** Fixed timestamp so rebuilds are byte-identical (1980-01-01, the zip epoch). */
const FIXED_MTIME = new Date(1980, 0, 1, 0, 0, 0);

function shouldSkip(rel) {
  const parts = rel.split(path.sep);
  if (parts.some((p) => SKIP_DIRS.has(p) || p.endsWith('.egg-info'))) return true;
  return SKIP_SUFFIXES.some((s) => rel.endsWith(s));
}

/** Collect every file and directory under `src`, sorted, skipping noise. */
function collect(src) {
  const entries = [];
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const relPath = rel ? path.join(rel, name) : name;
      if (shouldSkip(relPath)) continue;
      const st = statSync(full);
      if (st.isDirectory()) {
        entries.push(relPath);
        walk(full, relPath);
      } else if (st.isFile()) {
        entries.push(relPath);
      }
    }
  };
  walk(src, '');
  return entries.sort();
}

function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outDir = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : toolsDir;
  const positional = args.filter((_, i) => outIdx < 0 || (i !== outIdx && i !== outIdx + 1));
  const name = positional[0];

  if (!name) {
    console.error('Usage: node tools/package-tool.mjs <tool-name> [--out <dir>]');
    process.exit(2);
  }

  const src = path.join(toolsDir, name);
  if (!existsSync(src) || !statSync(src).isDirectory()) {
    console.error(`No tool directory: ${src}`);
    process.exit(1);
  }
  if (!existsSync(path.join(src, 'bridge_context.json'))) {
    console.error(`Missing bridge_context.json in ${src} — SONG requires it.`);
    process.exit(1);
  }

  const out = path.join(outDir, `${name}.songtool`);
  const entries = collect(src);
  if (!entries.length) {
    console.error(`No files to package in ${src}`);
    process.exit(1);
  }

  tar.c(
    {
      gzip: { level: 9 },
      file: out,
      cwd: src,
      portable: true,   // strip uid/gid/uname/gname, normalise mode
      mtime: FIXED_MTIME, // byte-identical rebuilds for an unchanged tool
      noPax: true,      // no extended headers: smaller, and SONG's tar.x reads them fine
      // We list every entry (dirs AND their files) ourselves, so tar must not
      // recurse into a listed directory — that would add the children twice.
      noDirRecurse: true,
    },
    entries,
  )
    .then(() => {
      const size = statSync(out).size;
      console.log(`${path.relative(process.cwd(), out)}: ${entries.length} entries, ${size} bytes`);
      for (const e of entries) console.log(`    ${e}`);
    })
    .catch((err) => {
      console.error(`Packaging failed: ${err.message}`);
      process.exit(1);
    });
}

main();
