// SPDX-License-Identifier: MIT
/**
 * @file Public portal denial responses. Called only after network policy has blocked a request.
 * The renderer needs no portal scripts, cookies, stylesheets or external assets.
 */
'use strict';
const history = require('./audit');
const defaults = { response: 'standard', audit: true, templates: [] };
const recent = new Map();

/** Explicit rules beat inheritance. Prefer less disclosure on overlapping explicit rules. */
function choose(decision, settings) {
  const blocked = decision.reasons.filter(r => r.blocks);
  const rule = blocked.find(r => r.response === 'stealth') ||
    blocked.find(r => r.response === 'standard') ||
    blocked.find(r => r.response && r.response !== 'inherit') || blocked[0];
  const mode = rule.response && rule.response !== 'inherit' ? rule.response : settings.response;
  return { rule, mode, template: settings.templates.find(t => t.id === mode) };
}

function escape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

/** SECURITY: Substitute only visitor-facing fields once, then encode all resulting text. */
function render(brand, template, ip, country, reason) {
  const values = {
    site: brand.title, status: template.status, ip, country: country || 'Unknown',
    support: brand.support || '', reason,
  };
  const expand = text => escape(text.replace(/%(site|status|ip|country|support|reason)%/gi,
    (_, key) => values[key.toLowerCase()]));
  const heading = expand(template.heading);
  const logo = brand.logo ? '<img alt="" src="' + escape(brand.logo) + '">' : '';
  const colours = dark => {
    const p = brand.palettes?.[dark ? 'dark' : 'light'];
    return '--paper:' + (p?.paper || (dark ? '#142421' : '#ffffff')) +
      ';--ink:' + (p?.ink || (dark ? '#e9f5f0' : '#162825')) +
      ';--soft:' + (p?.soft || (dark ? '#0a1816' : '#f2f5f3')) +
      ';--accent:' + (p?.accent || brand.accent);
  };
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + heading + '</title><style>:root{' + colours(brand.theme === 'dark') + '}' +
    (brand.theme === 'auto' ? '@media(prefers-color-scheme:dark){:root{' + colours(true) + '}}' : '') +
    'body{margin:0;display:grid;place-items:center;min-height:100vh;background:var(--soft);' +
    'color:var(--ink);font:16px/1.55 system-ui}main{box-sizing:border-box;width:min(92vw,30rem);' +
    'padding:clamp(20px,6vw,36px);background:var(--paper);border-radius:18px;overflow-wrap:anywhere;' +
    'border-top:5px solid var(--accent)}header{display:flex;align-items:center;gap:12px;font-weight:700}' +
    'img{max-width:100px;max-height:48px}small{margin-left:auto}h1{line-height:1.2;font-size:1.7rem}' +
    'p{white-space:pre-wrap;margin-bottom:0}</style></head><body><main><header>' +
    logo + escape(brand.title) + '<small>HTTP ' + template.status + '</small></header>' +
    '<h1>' + heading + '</h1><p>' + expand(template.message) + '</p></main></body></html>';
}

/** Bound disk writes during repeated scans. Never persist query strings or forwarded chains. */
function record(ip, rule, status, mode) {
  const now = Date.now();
  const key = ip + '/' + (rule.id || 'country') + '/' + status;
  if (recent.get(key) > now) return;
  if (recent.size >= 120) {
    for (const [k, until] of recent) if (until <= now) recent.delete(k);
    if (recent.size >= 120) return;
  }
  recent.set(key, now + 60000);
  history.record('portalDenied', ip, rule.name, { method: mode + ' · HTTP ' + status });
}

function notFound(res) {
  res.statusCode = 404;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end('404 page not found\n');
}

/** A custom 404 intentionally identifies the portal. Stealth never renders a template. */
function respond(req, res, s, ip, decision) {
  const settings = s.denials || defaults;
  const { rule, mode, template } = choose(decision, settings);
  const stealth = mode === 'stealth';
  const status = stealth ? 404 : template?.status || 403;
  if (settings.audit) record(ip, rule, status, stealth ? 'Stealth' : template ? 'Custom' : 'Standard');
  if (stealth) return notFound(res);
  res.statusCode = status;
  const document = (req.method === 'GET' || req.method === 'HEAD') && req.url.split('?')[0] === '/';
  if (template && document) {
    const reason = rule.publicReason || (rule.kind === 'country'
      ? 'Access is restricted for this location.' : 'Access is restricted for this network.');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
    return res.end(render(s.brand, template, ip, decision.country, reason));
  }
  if (document) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('Forbidden\n');
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ error: status === 404 ? 'Not found.' : 'Access denied.' }));
}

module.exports = { defaults, render, respond, notFound };
