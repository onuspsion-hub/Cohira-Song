/**
 * @file Backward-compatible shim for the tool system.
 * @description Re-exports everything from ./tools/ so existing require() paths keep working.
 * @deprecated Use ./tools/index.js instead.
 */

module.exports = require('./tools');
