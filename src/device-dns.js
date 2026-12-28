// SPDX-License-Identifier: MIT
'use strict';
const {isIPv4} = require('node:net');

// Validate at both queue and delivery boundaries before writing an HTTP header.
module.exports = function dnsCommand(value) {
  if (typeof value !== 'string' || value.length > 71) return false;
  const parts = value.split(':');
  if (parts.length !== 5 || parts[0] !== 'dns') return false;
  const [,mode,primary,secondary,fallback] = parts;
  if (!['off','cloudflare','google'].includes(fallback)) return false;
  const valid = ip => isIPv4(ip) && +ip.split('.')[0] > 0 && +ip.split('.')[0] < 224;
  if (mode === 'custom') return valid(primary) && (!secondary || valid(secondary));
  return !primary && !secondary &&
    (mode === 'auto' || (['google','cloudflare'].includes(mode) && fallback === 'off'));
};
