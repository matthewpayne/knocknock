// SPDX-License-Identifier: MIT
/**
 * @file Single-process activity history. Only management queries read full pages.
 * Audit failures after startup must not change a completed authorization decision.
 */
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const defaults = { limit: 10000, days: 90, pageSize: 50, renewals: true, debugRenewals: false, failures: true };
const successful = new Set(['login', 'adminSignInPasskey', 'signInPasskey', 'knock', 'enroll', 'apiRenew']);
let db, settings, timer, insert, unhealthy = false;

function transaction(work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    work();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Remove expired rows even when there are no new events. */
function expire(days = settings.days) {
  db.prepare('DELETE FROM events WHERE at <= ?').run(Date.now() - days * 86400000);
}

function prune(policy) {
  expire(policy.days);
  db.prepare('DELETE FROM events WHERE id IN (SELECT id FROM events ORDER BY id DESC LIMIT -1 OFFSET ?)')
    .run(policy.limit);
}

function append(entry) {
  const outcome = entry.event.endsWith('Failed') ? 'failed' :
    successful.has(entry.event) ? 'success' : '';
  const search = [entry.who, entry.ip, entry.actor, entry.device, entry.method, entry.passkey,
    entry.grantIp, entry.previousIp, entry.event].join(' ').toLowerCase();
  insert.run(entry.at, entry.event, outcome, search, JSON.stringify({ ...entry, outcome }));
}

/** Commit migration before the caller empties the legacy array. Retry safely after interruption. */
function init(dir, legacy) {
  if (!db) {
    const file = path.join(dir, 'audit.sqlite');
    fs.closeSync(fs.openSync(file, 'a', 0o600));
    db = new (require('node:sqlite').DatabaseSync)(file);
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY, at INTEGER NOT NULL, event TEXT NOT NULL,
        outcome TEXT NOT NULL, search TEXT NOT NULL, payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS by_time ON events(at);
      CREATE INDEX IF NOT EXISTS by_event ON events(event);
    `);
    insert = db.prepare('INSERT INTO events(at,event,outcome,search,payload) VALUES(?,?,?,?,?)');
    const saved = db.prepare("SELECT value FROM meta WHERE name='settings'").get();
    settings = { ...defaults, ...(saved ? JSON.parse(saved.value) : {}) };
    timer = setInterval(() => {
      try { expire(); } catch { warn(); }
    }, 3600000);
    timer.unref();
  }
  transaction(() => {
    if (legacy.length) {
      const digest = require('./app').hash(JSON.stringify(legacy));
      const previous = db.prepare("SELECT value FROM meta WHERE name='import'").get();
      if (previous?.value !== digest) {
        for (const entry of legacy.slice().reverse()) append(entry);
        db.prepare("INSERT OR REPLACE INTO meta VALUES('import',?)").run(digest);
      }
    }
    prune(settings);
  });
}

function warn() {
  if (!unhealthy) console.warn('Audit history unavailable. Check storage and permissions.');
  unhealthy = true;
}

/** Only known fields from the server may reach disk. Never store a raw request or credential. */
function record(event, ip, who = '', details = {}) {
  if ((event === 'apiRenew' && (!settings.renewals || (details.routine && !settings.debugRenewals))) ||
      (event.endsWith('Failed') && !settings.failures)) return;
  const { actor, device, method, grantIp, previousIp, until, passkey, previousAt, gapMs } = details;
  try {
    transaction(() => {
      append({ at: Date.now(), event, ip, who, actor, device, method, grantIp, previousIp, until, passkey, previousAt, gapMs });
      // IDs increase by one per insert. Deleting old rows by ID avoids scanning the history.
      db.prepare('DELETE FROM events WHERE id <= last_insert_rowid() - ?').run(settings.limit);
      expire();
    });
  } catch { warn(); }
}

/** Apply stricter limits and record the change atomically. Caller validates and authenticates. */
function configure(policy, ip, who) {
  transaction(() => {
    db.prepare("INSERT OR REPLACE INTO meta VALUES('settings',?)").run(JSON.stringify(policy));
    append({ at: Date.now(), event: 'auditSettings', ip, who });
    prune(policy);
  });
  settings = policy;
}

function clear(ip, who) {
  transaction(() => {
    db.exec('DELETE FROM events');
    append({ at: Date.now(), event: 'auditCleared', ip, who });
  });
}

function summary() {
  try {
    const rows = db.prepare('SELECT payload FROM events WHERE at > ? ORDER BY id DESC LIMIT 6')
      .all(Date.now() - settings.days * 86400000);
    return { audit: rows.map(x => JSON.parse(x.payload)), auditSettings: settings, auditWarning: unhealthy };
  } catch {
    warn();
    return { audit: [], auditSettings: settings, auditWarning: true };
  }
}

/** Query with bound values. Only an explicit export returns all matching events. */
function query({ search, event, outcome, from, to, page }, download = false) {
  expire();
  const filters = [], values = [];
  for (const [condition, value] of [
    ['instr(search, ?) > 0', search.toLowerCase()], ['event = ?', event], ['outcome = ?', outcome],
    ['at >= ?', from], ['at < ?', to],
  ]) {
    if (value !== '' && value != null) {
      filters.push(condition);
      values.push(value);
    }
  }
  const where = filters.length ? ' WHERE ' + filters.join(' AND ') : '';
  const { total, oldest } = db.prepare('SELECT count(*) total, min(at) oldest FROM events').get();
  const count = db.prepare('SELECT count(*) n FROM events' + where).get(...values).n;
  const pages = Math.max(1, Math.ceil(count / settings.pageSize));
  page = Math.min(page, pages);
  const rows = db.prepare('SELECT payload FROM events' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(...values, download ? -1 : settings.pageSize, download ? 0 : (page - 1) * settings.pageSize);
  const events = db.prepare('SELECT DISTINCT event FROM events ORDER BY event').all().map(x => x.event);
  return { rows: rows.map(x => JSON.parse(x.payload)), page, pages, count, total, oldest, events };
}

function close() {
  clearInterval(timer);
  db?.close();
  db = undefined;
}

module.exports = { init, record, configure, clear, query, summary, close };
