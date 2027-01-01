// SPDX-License-Identifier: MIT
/**
 * @file Knocknock browser interface shared by both portal hostnames.
 * Server checks enforce permissions. Previews and hidden controls affect only presentation.
 * The icon picker shares this page's classic script scope.
 */
'use strict';
const root = document.querySelector('#root'),
  dialog = document.querySelector('dialog');
let current,
  tab = 'Overview',
  noticeTimer,
  invite = null;


// #region Invitation fragments
// Navigating to an invitation in an already-open tab changes only the fragment.
/** Consume the invitation fragment once and remove it from the displayed URL. */
function readInvitation() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (!params.has('invite')) return;
  invite = params.get('invite') || null;
  history.replaceState(null, '', '/');
  if (current && !current.admin) refresh().catch(problem);
  if (!invite) notice('Incomplete invitation. Open the full link from your administrator.');
}
window.addEventListener('hashchange', readInvitation);
readInvitation();
// #endregion

// #region Shared HTML controls
/** Escape text for HTML content and quoted attributes. URLs need separate validation. */
const esc = (x) =>
  String(x ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const when = (t) => (t ? new Date(t).toLocaleString() : '—');
/** Emit a non-submit button for delegated action handling. */
const btn = (name, op, id = '', cls = '') =>
  '<button type="button" class="' +
  cls +
  '" data-op="' +
  op +
  '" data-id="' +
  esc(id) +
  '">' +
  esc(name) +
  '</button>';
const submit = (t) => '<button class="primary">' + esc(t) + '</button>';
/** Render a labeled input. Field names and attribute markup come from trusted callers. */
const field = (label, key, value = '', type = 'text', attrs = '') =>
  '<label>' +
  esc(label) +
  '<input name="' +
  key +
  '" type="' +
  type +
  '" value="' +
  esc(value) +
  '" ' +
  attrs +
  '></label>';
const number = (label, key, value, min, max) =>
  field(label, key, value, 'number', 'required min="' + min + '" max="' + max + '"');
const toggle = (label, key, yes) =>
  '<label><input type="checkbox" name="' +
  key +
  '" ' +
  (yes ? 'checked' : '') +
  '>' +
  esc(label) +
  '</label>';
/** Build options from trusted keys and already escaped display labels. */
const select = (label, name, v, options) =>
  '<label>' +
  esc(label) +
  '<select name="' +
  name +
  '">' +
  Object.entries(options)
    .map(
      ([k, title]) => '<option value="' + k + '" ' + (k === v ? 'selected' : '') + '>' + title + '</option>',
    )
    .join('') +
  '</select></label>';
const section = (title, content) => '<section><h2>' + esc(title) + '</h2>' + content + '</section>';
/** Attach an action and optional record ID for the shared submission handler. */
const form = (op, fields, label, id = '') =>
  '<form data-action="' +
  op +
  '" data-id="' +
  esc(id) +
  '">' +
  fields +
  '<span class="error" role="alert"></span>' +
  submit(label) +
  '</form>';
const grid = (...children) => '<div class="grid">' + children.join('') + '</div>';
/** Escape text while preserving prebuilt controls and leading markup. */
const row = (label, detail, actions = '', leading = '') =>
  '<div class="row">' +
  leading +
  '<div class="row-copy"><strong>' +
  esc(label) +
  '</strong><br><small>' +
  esc(detail) +
  '</small></div><div class="actions">' +
  actions +
  '</div></div>';
const pin = (label = 'Six-digit PIN', required = true) =>
  field(
    label,
    'pin',
    '',
    'password',
    'inputmode="numeric" autocomplete="off" maxlength="6" pattern="[0-9]{6}" ' + (required ? 'required' : ''),
  );
const password = (label, key = 'password', attrs = 'required') =>
  field(label, key, '', 'password', attrs + ' minlength="14" maxlength="128"');
const code = (required = false) =>
  field(
    'Authenticator code' + (required ? '' : ' (if enabled)'),
    'code',
    '',
    'text',
    'inputmode="numeric" autocomplete="one-time-code" maxlength="6" ' + (required ? 'required' : ''),
  );
/** Render a catalog glyph, uploaded image or initial. */
const icon = (name, img) =>
  /^fluent:[a-z0-9_]+$/.test(img || '')
    ? '<span aria-hidden="true" class="mark fluent"><span style="--glyph:url(/fluent/' +
      img.slice(7) +
      '.svg)"></span></span>'
    : img
      ? '<img class="mark" alt="" src="' + esc(img) + '">'
      : '<span class="mark">' + esc(name[0]?.toUpperCase()) + '</span>';
const brand = (b) => '<div class="brand">' + icon(b.title, b.logo) + esc(b.title) + '</div>';
/** Compose a local mail draft. The portal does not send the message. */
const mail = (email, subject, body, label) =>
  '<a class="button" href="mailto:' +
  esc(email) +
  '?subject=' +
  encodeURIComponent(subject) +
  '&amp;body=' +
  encodeURIComponent(body) +
  '">' +
  esc(label) +
  '</a>';
// #endregion

// #region Theme presets and live previews
const fallback = { title: 'Knocknock', accent: '#12765b', theme: 'light' };
const paletteLabels = {
  soft: 'Page and inputs', paper: 'Cards and tiles', ink: 'Main text',
  mute: 'Secondary text', line: 'Borders', accent: 'Icons and highlights', button: 'Primary buttons', chrome: 'Browser theme',
};
const presets = {
  Default: {
    light: ['#f2f5f3','#ffffff','#162825','#526962','#dbe4df','#12765b','#12765b','#12765b'],
    dark: ['#0a1816','#142421','#e9f5f0','#a6bdb6','#2e433e','#12765b','#12765b','#12765b'],
  },
  Ocean: {
    light: ['#edf5fc','#ffffff','#102943','#48617a','#c9dceb','#036b86','#175ab0'],
    dark: ['#081626','#11263d','#eef7ff','#afcbe1','#304e6a','#56d4e7','#80baff'],
  },
  Violet: {
    light: ['#f5f2fc','#ffffff','#261d3c','#615475','#ded5ee','#7e399e','#603abb'],
    dark: ['#171224','#251d36','#f6f1ff','#cabcde','#493c61','#e2a6ff','#bda5ff'],
  },
  Copper: {
    light: ['#f8f3eb','#fffdf9','#37271f','#735747','#e1d3c4','#a44314','#883717'],
    dark: ['#1b1614','#2c231f','#fff5e8','#d9c3ae','#594539','#ffb471','#ffa273'],
  },
};
/** Map ordered swatches to named palette fields for one mode. */
function preset(name, mode) {
  return Object.fromEntries(Object.keys(paletteLabels).map((key, i) => [key, presets[name][mode][i] || presets[name][mode][5]]));
}
/** Start with the legacy accent and layer saved mode overrides over the defaults. */
function colours(b, mode) {
  const accent = b.accent || fallback.accent;
  return { ...preset('Default', mode), accent, button: accent, chrome: accent, ...b.palettes?.[mode] };
}
/** Convert sRGB to relative luminance for contrast checks. */
function luminance(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(pair => {
    const c = parseInt(pair, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Apply scoped CSS variables and choose contrasting button and icon text. */
function paint(el, palette) {
  for (const key of Object.keys(paletteLabels)) el.style.setProperty('--' + key, palette[key]);
  const contrast = hex => luminance(hex) > 0.179 ? '#000000' : '#ffffff';
  el.style.setProperty('--contrast', contrast(palette.accent));
  el.style.setProperty('--button-text', contrast(palette.button));
}
/** Render independent preset controls and a preview for one colour mode. */
function paletteEditor(b, mode) {
  const values = colours(b, mode);
  const label = mode === 'light' ? 'Light' : 'Dark';
  const choices = Object.keys(presets).slice(1).map(name => {
    const set = preset(name, mode);
    const dots = [set.paper, set.accent, set.button].map(c => '<i style="background:' + c + '"></i>').join('');
    return '<button type="button" data-preset="' + name + '">' + dots + name + '</button>';
  }).join('');
  return '<fieldset class="palette" data-mode="' + mode + '"><legend>' + label + ' colours</legend>' +
    '<div class="actions">' + choices + '<button type="button" data-preset="Default">Reset ' + label + '</button></div>' +
    '<div class="palette-layout"><div class="swatches">' +
    Object.entries(paletteLabels).map(([key, title]) =>
      field(title, mode + '_' + key, values[key], 'color')).join('') +
    '</div><div><div class="sample"><section><div class="brand">' + icon(b.title || 'K', b.logo) + '<strong>' +
    esc(b.title) + '</strong></div><p>' + esc(b.message) +
    '</p><span class="button primary">Renew access</span></section></div>' +
    '<small class="contrast-note" role="status"></small></div></div></fieldset>';
}
/** Collect one palette from the form without overwriting the other mode. */
function paletteValues(form, mode) {
  return Object.fromEntries(Object.keys(paletteLabels).map(k => [k, form.elements[mode + '_' + k].value]));
}
/** Refresh the draft preview and flag low text contrast before saving. */
function previewPalette(fieldset) {
  const f = fieldset.form;
  const values = paletteValues(f, fieldset.dataset.mode);
  const sample = fieldset.querySelector('.sample');
  paint(sample, values);
  sample.querySelector('strong').textContent = f.elements.title.value;
  sample.querySelector('p').textContent = f.elements.message.value;
  const low = ['ink', 'mute'].some(k => ['paper', 'soft'].some(bg => {
    const a = luminance(values[k]), b = luminance(values[bg]);
    return (Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05) < 4.5;
  }));
  fieldset.querySelector('.contrast-note').textContent = low
    ? 'Low text contrast. Try lighter text or a darker background, or the reverse.'
    : 'Live preview · Button text adjusts automatically.';
}
document.addEventListener('input', event => {
  const fieldset = event.target.closest('.palette');
  if (fieldset) previewPalette(fieldset);
  else if (['title','message'].includes(event.target.name))
    event.target.form?.querySelectorAll('.palette').forEach(previewPalette);
});
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-preset]');
  if (!button) return;
  const fieldset = button.closest('.palette');
  const mode = fieldset.dataset.mode;
  for (const [key,value] of Object.entries(preset(button.dataset.preset, mode)))
    fieldset.form.elements[mode + '_' + key].value = value;
  previewPalette(fieldset);
});
const browserTheme = window.matchMedia?.('(prefers-color-scheme: dark)');
browserTheme?.addEventListener?.('change', () => {
  const b = current?.data?.brand || current?.brand;
  if (b?.theme === 'auto') style(b);
});
/** Apply the selected palette. Only the public page uses the background image. */
function style(b) {
  const e = document.documentElement;
  document.title = b.pageTitle || b.title;
  const dark = b.theme === 'dark' || (b.theme === 'auto' && browserTheme?.matches);
  e.classList.toggle('dark', !!dark);
  const mode = dark ? 'dark' : 'light';
  const palette = colours(b, mode);
  paint(e, palette);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', palette.chrome);
  document.body.style.background =
    b.background && !current.admin
      ? 'linear-gradient(#10282866,#10282888),url(' + b.background + ') center/cover fixed'
      : '';
}
// #endregion

// #region Dialogs and requests
/** Replace the current transient message and restart its dismissal timer. */
function notice(msg) {
  const n = document.querySelector('#notice');
  n.textContent = msg;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (n.textContent = ''), 4500);
}
/** Reuse the dialog with an escaped title and trusted body markup. */
function modal(title, html) {
  dialog.innerHTML =
    '<div class="bar"><h2>' +
    esc(title) +
    '</h2>' +
    btn('Close', 'close') +
    '</div>' +
    html +
    '<div class="error" role="alert"></div>';
  if (!dialog.open) dialog.showModal();
}
dialog.addEventListener('close', () => {
  // A queued close event can arrive after the next result has already opened.
  if (dialog.open) return;
  dialog.classList.remove('preview');
  dialog.replaceChildren();
});
/**
 * Submit an action to this origin and surface server errors to the caller.
 * @param {string} action
 * @param {object} [params] - Action-specific fields.
 * @returns {Promise<object>} Parsed server response.
 */
async function api(action, params = {}) {
  const r = await fetch('/portal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Knock-UI': '1' },
    body: JSON.stringify({ ...params, action }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(data.error || 'Request failed (' + r.status + ')');
  return data;
}
// #endregion

// #region Public portal and enrollment
/** Use native WebAuthn JSON conversion when available. Keep invitation and PIN fallback. */
function supportsPasskeys() {
  const api = window.PublicKeyCredential;
  return window.isSecureContext && api?.parseCreationOptionsFromJSON &&
    api.parseRequestOptionsFromJSON && api.prototype.toJSON;
}

/** The server verifies the signed challenge before issuing a replacement browser cookie. */
async function usePasskey(action, fields) {
  const register = action === 'registerPasskey' || action === 'adminRegisterPasskey';
  const options = await api(action.replace('Passkey', 'Options'), register ? fields : {});
  const credential = register
    ? await navigator.credentials.create({
        publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
      })
    : await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
      });
  await api(action, {
    challenge: options.challenge, credential: credential.toJSON(),
    code: action === 'adminSignInPasskey' ? fields.code : undefined,
  });
  await refresh();
}

/** Mount the portal shell or an inert sample inside the administrator preview. */
function gate(b, html, wide = false, preview = false) {
  const markup =
    '<main class="gate ' +
    (wide ? 'launch' : '') +
    '"><section>' +
    brand(b) +
    html +
    '</section><footer>' +
    esc(b.footer) +
    '</footer></main>';
  if (!preview) {
    root.innerHTML = markup;
    return;
  }
  dialog.classList.add('preview');
  modal(
    'Preview · ' + preview.name,
    '<p>Sample IP and dates. No access is granted. Links and account controls are disabled.</p><div class="preview-body">' +
      markup +
      '</div>',
  );
  const body = dialog.querySelector('.preview-body');
  paint(body, colours(b, document.documentElement.classList.contains('dark') ? 'dark' : 'light'));
  if (b.background)
    body.style.background = 'linear-gradient(#10282866,#10282888),url(' + b.background + ') center/cover';
  body.querySelectorAll('a').forEach((a) => {
    a.removeAttribute('href');
    a.setAttribute('aria-disabled', 'true');
  });
  body.querySelectorAll('button:not([data-op="layout"]),input').forEach((el) => (el.disabled = true));
}
/** Choose the view from setup, pause, invitation, device and grant state. */
function portal(s, preview = false) {
  const b = s.brand,
    u = s.account;
  const help = b.support
    ? mail(
        b.support,
        'Access request',
        'Please send me a private invitation to ' + b.title + '.',
        'Request an invitation',
      )
    : '';
  let html = '<p>' + esc(b.message) + '</p>';
  if (s.paused)
    html +=
      '<h1>Access paused</h1><p>Your administrator has temporarily paused access. Check back later.</p>' +
      btn('Check again', 'refresh');
  else if (!s.ready) html += '<h2>Setup in progress</h2>';
  else if (invite && !preview) {
    html +=
      '<h1>Enroll this browser</h1><p>Use the PIN your administrator gave you, or choose one if you were invited to set it. Only enroll a device you trust.</p>' +
      form(
        'enroll',
        field('Device name', 'name', s.deviceHint || 'My browser', 'text', 'maxlength="50" required') + pin(),
        'Enroll and authorize',
      ) +
      btn('Cancel', 'cancelInvite');
  } else if (!u)
    html +=
      (supportsPasskeys() && !preview
        ? '<h1>Welcome back</h1><p>Restore your remembered browser, then knock to authorize this network.</p>' +
          '<p>Signing in ends access for the previous browser using this passkey.</p>' +
          form('signInPasskey', '', 'Sign in with a passkey')
        : '<h1>Invitation required</h1>') +
      '<p>New here or lost your passkey? Open your private invitation link on this device. Contact your administrator if you need a new link.</p>' +
      help;
  else {
    html += '<div class="eyebrow">' + esc(s.ip) + '</div>';
    if (u.expires) {
      html +=
        '<h1>Access granted</h1><p>Expires ' +
        esc(when(u.expires)) +
        '</p><div class="bar launcher-heading"><strong>Applications (' +
        u.apps.length +
        ')</strong>' +
        (u.apps.length ? btn('List view', 'layout') : '') +
        '</div><div class="launcher">' +
        (u.apps.length
          ? grid(
              ...u.apps.map(
                (a) =>
                  '<a class="tile" href="' +
                  esc(a.url) +
                  '" ' +
                  (a.newTab ? 'target="_blank" rel="noopener noreferrer"' : '') +
                  '>' +
                  icon(a.name, a.icon) +
                  '<div><strong>' +
                  esc(a.name) +
                  '</strong><small>' +
                  esc(a.description) +
                  '</small></div></a>',
              ),
            )
          : '<p>No visible applications assigned.</p>') +
        '</div>';
    } else
      html +=
        '<h1>Welcome, ' + esc(u.name) + '</h1><p>Authorizing this network replaces your previous IP.</p>';
    const renew = form(
      'knock',
      u.policy === 'pin' ? pin() : '',
      u.expires ? 'Renew for this network' : 'Knock',
    );
    html +=
      u.policy === 'invite'
        ? '<p>A new invitation is required for the next authorization.</p>' + help
        : renew;
    if (u.policy !== 'invite' && !preview && (u.hasPasskey || supportsPasskeys())) {
      html += '<details' + (u.hasPasskey ? '' : ' open') + '><summary>' +
        (u.hasPasskey ? 'Manage passkey' : 'Create a passkey') + '</summary>' +
        (u.hasPasskey
          ? '<p>Remove recovery for this browser and keep using your usual knock.</p>' +
            form('removePasskey', pin(), 'Remove passkey')
          : '<p>Recover this browser if its cookie expires or disappears. Confirm your Knocknock PIN to continue.</p>' +
            form('registerPasskey', pin(), 'Create a passkey')) + '</details>';
    }
    html +=
      '<p><small>Device expires ' + esc(when(u.rememberUntil)) + '</small></p>' +
      '<details class="access-controls"><summary>Manage access</summary>' +
      (u.expires ? btn('Stop for this network', 'disconnect', '', 'primary stop-network') : '') +
      btn('Forget this browser', 'forget', '', 'primary forget-browser') +
      '</details>';
  }
  if (s.prompt && !u && !invite && !preview) html+='<details><summary>Request access</summary>'+
    form('request','<div class="contact-extra" aria-hidden="true"><label>Leave empty<input name="website" tabindex="-1" autocomplete="off"></label></div>'+field('Email','email','','email','required')+field('Device (optional)','device')+
      field('Message (optional)','message','','text','maxlength="240"')+field(s.prompt,'answer','','text','required'),'Send request')+'</details>';
  gate(b, html, !!u?.expires, preview ? u : false);
}
/** Render fields shared by the setup wizard and the administrator settings. */
function portalSettings(b, url, days, max) {
  return (
    field(
      'Public portal URL including HTTPS port if needed',
      'url',
      url,
      'url',
      'required placeholder="https://knock.example.com"',
    ) +
    field('Portal name', 'title', b.title, 'text', 'required maxlength="60"') +
    field('Page title (browser tab)', 'pageTitle', b.pageTitle, 'text', 'maxlength="100" placeholder="Leave blank to use the portal name"') +
    field('Contact for invitation requests (optional)', 'support', b.support, 'email') +
    grid(
      number('Remember devices (days)', 'days', days, 1, 365),
      number('Device limit per user', 'daysMax', max, 1, 50),
    )
  );
}
// #endregion

// #region Administrator setup and editors
/** Let the browser suggest discoverable credentials without interrupting password entry. */
async function offerAdminPasskey(f) {
  if (f.autofillRequest || f.selectedPasskey || !f.isConnected || f.querySelector('.primary').disabled)
    return;
  const controller = new AbortController();
  f.autofillRequest = controller;
  // The server expires challenges after two minutes. Never reuse one after a long idle period.
  const expires = Date.now() + 110000;
  const timer = setTimeout(() => controller.abort(), 110000);
  try {
    if (!await PublicKeyCredential.isConditionalMediationAvailable() || controller.signal.aborted) return;
    const options = await api('adminSignInOptions');
    if (controller.signal.aborted || !f.isConnected) return;
    const credential = await navigator.credentials.get({
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
      mediation: 'conditional', signal: controller.signal,
    });
    if (!credential || controller.signal.aborted || !f.isConnected || Date.now() >= expires) return;
    // Hold the assertion only on this form while the administrator completes the shared MFA field.
    f.selectedPasskey = { challenge: options.challenge, credential: credential.toJSON() };
    for (const input of [f.elements.username, f.elements.password]) {
      input.disabled = true;
      input.closest('label').hidden = true;
    }
    f.querySelector('.login-passkey').hidden = true;
    f.querySelector('.error').textContent = '';
    const otp = f.elements.code;
    if (otp && current.requiresPasskeyCode === false) {
      otp.disabled = true;
      otp.closest('label').hidden = true;
    }
    if (!otp || otp.disabled || /^\d{6}$/.test(otp.value)) return f.requestSubmit();
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'login-back';
    back.textContent = 'Use password instead';
    back.addEventListener('click', () => adminGate(current));
    f.append(back);
    otp.pattern = '[0-9]{6}';
    f.querySelector('.primary').textContent = 'Finish passkey sign-in';
    otp.focus();
    f.selectionTimer = setTimeout(() => {
      if (!f.isConnected) return;
      adminGate(current);
      notice('Passkey request expired. Sign in again.');
    }, expires - Date.now());
  } catch {
    // Conditional UI is optional. Explicit passkey and password sign-in remain available.
  } finally {
    clearTimeout(timer);
    if (f.autofillRequest === controller) delete f.autofillRequest;
  }
}

function stopAdminAutofill() {
  const f = root.querySelector('form[data-action="login"]');
  f?.autofillRequest?.abort();
  clearTimeout(f?.selectionTimer);
}

function passkeyPolicy(strict) {
  return select('Passkey sign-in', 'passkeyMfa', strict ? 'strict' : 'verified', {
    verified: 'Device verification only',
    strict: 'Device verification plus authenticator code',
  }) + blank('Password sign-in always requires a code while the authenticator is enabled.');
}

/** Keep password MFA required even when a verified passkey can sign in directly. */
function adminLogin(s) {
  const passkey = supportsPasskeys() && s.hasAdminPasskeys;
  return '<form data-action="login">' +
    field('Administrator name', 'username', '', 'text',
      passkey ? 'required autocomplete="username webauthn"' : 'required autocomplete="username"') +
    password('Password', 'password', 'required autocomplete="current-password"') +
    (s.requiresAdminCode ? code(true) : '') +
    (passkey && s.requiresAdminCode && s.requiresPasskeyCode === false
      ? blank('The code is only needed for password sign-in.') : '') +
    '<span class="error" role="alert"></span>' + submit('Sign in') +
    (passkey
      ? '<button type="submit" class="login-passkey" formnovalidate>Sign in with a passkey</button>'
      : '') +
    '</form>';
}

/** Show first-run setup or administrator sign-in with recovery. */
function adminGate(s) {
  stopAdminAutofill();
  if (s.setup) {
    gate(
      fallback,
      '<h1>Set up Knocknock</h1><p>Use the one-time setup key from the container shell. You can change these settings later.</p><pre>cat /data/setup.json</pre>' +
        form(
          'setup',
          '<fieldset><legend>1 · Administrator</legend>' +
            field('Setup key', 'setup', '', 'password', 'required') +
            field('Administrator name', 'username', '', 'text', 'required') +
            password('Password · 14 characters minimum') +
            '</fieldset><fieldset><legend>2 · Portal and device defaults</legend>' +
            portalSettings(fallback, s.origin, 90, 5) +
            '</fieldset>',
          'Create administrator',
        ),
    );
  } else
    gate(
      s.brand || fallback,
      '<h1>Administrator sign-in</h1><p>Private network only</p>' +
        adminLogin(s) +
        '<details><summary>Recover administrator access</summary>' +
        '<p>Generate a single-use key in the container shell. It expires in 10 minutes. Resetting your password removes all administrator passkeys.</p>' +
        '<pre>node /app/app.js reset-admin</pre>' +
        '<p>Only if you lost your authenticator, add <code>--reset-mfa</code> to that command. This also removes MFA when you save the password.</p>' +
        form('recoverAdmin',
          field('Recovery key', 'recoveryKey', '', 'password', 'required autocomplete="off" maxlength="64"') +
          password('New password (14–128 characters)', 'password', 'required autocomplete="new-password"') +
          password('Confirm new password', 'confirmPassword', 'required autocomplete="new-password"'),
          'Reset password') + '</details>',
    );
  const f = root.querySelector('form[data-action="login"]');
  if (f?.querySelector('.login-passkey') && window.PublicKeyCredential.isConditionalMediationAvailable) {
    const offer = () => offerAdminPasskey(f);
    f.elements.username.addEventListener('focus', offer);
    f.elements.username.addEventListener('pointerdown', offer);
    offer();
  }
}
const tabs = ['Overview', 'Users', 'Apps', 'Devices', 'API keys', 'Access', 'Requests', 'Settings', 'Audit'];
if (tabs.includes(history.state?.tab)) tab = history.state.tab;
const blank = (t) => '<p>' + esc(t) + '</p>';
const assetField = (label, key, src) =>
  field(label, key, '', 'file', 'accept="image/png,image/jpeg,image/webp"') +
  (src ? toggle('Remove existing image', 'clear' + key, false) : '');
/** Build permission checkboxes from the latest application catalog. */
function scopes(selected = []) {
  return (
    '<fieldset><legend>Application permissions</legend>' +
    current.data.apps
      .map(
        (a) =>
          '<label><input type="checkbox" name="apps" value="' +
          esc(a.slug) +
          '" ' +
          (selected.includes(a.slug) ? 'checked' : '') +
          '>' +
          esc(a.name) +
          '</label>',
      )
      .join('') +
    '</fieldset>'
  );
}
/** Shared permissions editor for domain and automation credentials. */
function credentialFields(item) {
  const users = current.data.users;
  const choices = {'':'Independent'};
  for (const u of users) choices[u.id] = esc(u.name + (u.enabled ? '' : ' · Disabled'));
  if (item.uid && !choices[item.uid]) choices[item.uid] = 'Deleted user · Reassign to resume';
  return '<div class="credential">' + select('Associated user','uid',item.uid || '',choices) +
    toggle('Inherit all current and future user applications','inherit',item.inherit ?? true) +
    scopes(item.apps) + '</div>';
}
function syncCredential(f) {
  const uid = f.elements.uid.value;
  const user = current.data.users.find(u=>u.id===uid);
  const inherit = f.elements.inherit;
  inherit.disabled = !uid;
  inherit.closest('label').hidden = !uid;
  for (const box of f.querySelectorAll('input[name=apps]')) {
    box.disabled = !!uid && (inherit.checked || !user?.apps.includes(box.value));
    if (uid && inherit.checked) box.checked = !!user?.apps.includes(box.value);
    if (uid && !user?.apps.includes(box.value)) box.checked = false;
  }
  if (f.elements.never) f.elements.expires.disabled = f.elements.never.checked;
}
function knockUrl() {
  return new URL('/api/v1/knock', current.origin || current.data.url).href;
}

function keyResult(token, url = knockUrl()) {
  return '<label>API destination<input readonly value="' + esc(url) + '"></label>' +
    '<label>Bearer key · shown once<textarea readonly rows="3">' + esc(token) + '</textarea></label>' +
    btn('Copy key', 'copyNow');
}

function keyEditor(item={}) {
  if (!current.data.apps.length) return modal('Create an application first',btn('Add application','editApp'));
  modal(item.name ? 'Edit key · ' + item.name : 'New automation key',
    form(item.name ? 'editKey' : 'key', (item.name ?
      field('API key name','name',item.name,'text','required maxlength="48"') +
      blank('Renaming keeps the token. Changing permissions ends the current grant.') :
      field('Key name','name','','text','required')) + credentialFields(item),
      item.name ? 'Save permissions' : 'Generate key', item.name));
  syncCredential(dialog.querySelector('form'));
}
// #region Companion provisioning
function wifiFields(index, saved = '') {
  return '<fieldset data-slot="' + (saved ? index : 0) + '"><legend>2.4 GHz network ' + index + '</legend>' +
    field('Wi-Fi name', 'ssid', saved, 'text', 'required maxlength="32" autocomplete="off"') +
    field(saved ? 'New password (optional)' : 'Wi-Fi password', 'wifi', '', 'password',
      (saved ? '' : 'required ') + 'minlength="8" maxlength="63" autocomplete="new-password"') +
    '<div class="actions">' + btn('Move up','wifiUp') + btn('Move down','wifiDown') +
    btn('Remove network','removeWifi') + '</div></fieldset>';
}

// Saved passwords and bearer keys never appear in the editor. The encrypted
// snapshot contains the profile names and an opaque version for slot matching.
async function deviceKey(password, salt, use) {
  if (!globalThis.crypto?.subtle) throw Error('Use HTTPS to edit the device.');
  const base = await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:100000},
    base,{name:'AES-GCM',length:256},false,[use]);
}

function packFields(values) {
  const enc = new TextEncoder();
  return values.map(v => enc.encode(v).length + ':' + v).join('');
}

function unpackFields(bytes) {
  const result = [], decoder = new TextDecoder('utf-8',{fatal:true});
  for (let at=0; at<bytes.length;) {
    const colon = bytes.indexOf(58,at);
    if (colon <= at || colon-at > 4) throw Error('Invalid device settings');
    const count = Number(decoder.decode(bytes.subarray(at,colon)));
    at = colon+1;
    if (!Number.isInteger(count) || count < 0 || at+count > bytes.length) throw Error('Invalid device settings');
    result.push(decoder.decode(bytes.subarray(at,at+count)));
    at += count;
  }
  return result;
}

function editCompanion(item) {
  const c = item.companion;
  const pending = c.command && !c.command.sentAt && c.command.until > Date.now();
  modal('Edit device',form('editDevice',
    field('Device name','deviceName',item.deviceName || item.name,'text','required maxlength="64"') +
    field('API key name','name',item.name,'text','required maxlength="48"') +
    btn('Use device name for key','matchKey') +
    blank('Renaming keeps the bearer key. Key names allow letters, numbers, underscores and hyphens.') +
    '<details><summary>User and application permissions</summary>' + credentialFields(item) +
    blank('Permission changes end the current grant immediately.') + '</details>' +
    '<h3>Device settings</h3><div id="boardEdit">' +
    (pending ? blank('Cancel the pending command or wait for delivery before editing board settings.') :
      !c.preview ? blank('Full editing requires a check-in from firmware 0.7.0 or newer.') :
      field('Current device setup password','unlock','','password','maxlength="63" autocomplete="off"') +
      btn('Unlock settings','unlockSettings',item.name) +
      blank('Unlock to change Wi-Fi priority, schedule, DNS, device login and API connection.')) +
    '</div>', 'Save changes',item.name));
  syncCredential(dialog.querySelector('form'));
}

async function unlockSettings(f,c) {
  const password = f.elements.unlock.value;
  const bytes = Uint8Array.from(atob(c.preview),ch=>ch.charCodeAt(0));
  const key = await deviceKey(password,bytes.subarray(0,16),'decrypt');
  const clear = await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(16,28),
    additionalData:new TextEncoder().encode('Knocknock/view/v1')},key,bytes.subarray(28))
    .catch(()=>{throw Error('Check the current device setup password or refresh the device list.');});
  const [version,url,user,rootMode,primary,secondary,...names] = unpackFields(new Uint8Array(clear));
  if (names.length !== c.profiles || !version || !url) throw Error('Refresh the device list before editing.');
  if (!f.isConnected || !dialog.open) return;
  f.querySelector('#boardEdit').innerHTML =
    blank('The board tries networks from top to bottom. Leave passwords blank to keep them. Changing a network name requires its password.') +
    '<div id="networks">' + names.map((name,i)=>wifiFields(i+1,name)).join('') + '</div>' +
    btn('Add Wi-Fi network','addWifi') + scheduleSelect(c.hours) + resolverFields(c.dns,c.fallback) +
    '<h3>Local device login</h3>' +
    field('Device username','deviceUser',user,'text','required maxlength="32"') +
    field('New device and setup Wi-Fi password','devicePass','','password','minlength="12" maxlength="63" autocomplete="new-password"') +
    '<h3>API connection</h3>' + field('API destination','endpoint',url,'url','required maxlength="256"') +
    field('Replacement bearer key (blank keeps current)','existing','','password','maxlength="64" autocomplete="off"') +
    select('Root certificate','rootMode','keep',{keep:'Keep current · ' + (rootMode==='custom'?'custom':'ISRG Root X1'),
      default:'Use ISRG Root X1',replace:'Replace with PEM certificate'}) +
    '<label hidden>New root CA in PEM format<textarea name="ca" maxlength="4096"></textarea></label>' +
    blank('Names and permissions apply immediately. The board restarts at its next check-in and tests the connection before saving. A failed test restores the previous board settings.');
  f.elements.dns1.value = primary;
  f.elements.dns2.value = secondary;
  f.elements.rootMode.onchange = () => f.elements.ca.closest('label').hidden = f.elements.rootMode.value !== 'replace';
  bindResolver(f);
  orderNetworks(f);
  f.edit = {version,url,names,password};
  f.edit.original = editRecord(f,new FormData(f));
}

function editRecord(f,fd) {
  const get = name=>fd.get(name);
  const url = new URL(get('endpoint')), token = get('existing'), pass = get('devicePass');
  if (url.protocol !== 'https:' || url.pathname !== '/api/v1/knock' || url.search || url.hash ||
      url.username || url.password || url.href !== get('endpoint')) throw Error('Use an HTTPS destination ending in /api/v1/knock.');
  if (url.href !== f.edit.url && !token) throw Error('Enter a new bearer key for a different destination.');
  if (token && !/^[0-9a-f]{64}$/i.test(token)) throw Error('Enter a 64-character hexadecimal bearer key.');
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(get('deviceUser')) || (pass && !/^[ -~]{12,63}$/.test(pass)))
    throw Error('Check the device username and password. Use 12–63 printable ASCII characters for a new password.');
  const ca = get('rootMode') === 'replace' ? get('ca').trim() : '';
  if (get('rootMode') === 'replace' && !/^-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----$/.test(ca))
    throw Error('Paste a public PEM certificate.');
  const values = [f.edit.version,get('hours'),...resolverValues(fd),url.href,token,get('deviceUser'),pass,get('rootMode'),ca];
  const seen = new Set(), enc = new TextEncoder();
  for (const row of f.querySelectorAll('#networks fieldset')) {
    const slot = row.dataset.slot, name = row.querySelector('[name=ssid]').value, wifi = row.querySelector('[name=wifi]').value;
    if (!name || seen.has(name) || enc.encode(name).length > 32 || enc.encode(wifi).length > 63 ||
        (wifi ? enc.encode(wifi).length < 8 : name !== f.edit.names[Number(slot)-1]))
      throw Error('Use unique Wi-Fi names up to 32 bytes. Enter an 8–63 byte password for each new or renamed network.');
    seen.add(name);
    values.push(slot,name,wifi);
  }
  if (!seen.size || seen.size > 4) throw Error('Keep one to four Wi-Fi networks.');
  return packFields(values);
}

async function saveCompanion(f,fd) {
  const data = {id:f.dataset.id,name:fd.get('name'),deviceName:fd.get('deviceName'),
    uid:fd.get('uid'),inherit:fd.has('inherit'),apps:fd.getAll('apps')};
  if (f.edit) {
    const record = editRecord(f,fd);
    if (record !== f.edit.original) {
      if ((fd.get('existing') || fd.get('endpoint') !== f.edit.url) &&
          !confirm('Switch the device to the replacement key at ' + fd.get('endpoint') +
            '? Successful check-ins will appear under that key.')) return;
      data.payload = await sealDevice(f.edit.password,'Knocknock/edit/v1',record);
    }
  }
  if (!dialog.open || !f.isConnected) return;
  await api('editDevice',data);
  dialog.close();
  await refresh();
  notice(data.payload ? 'Saved · board settings queued for next check-in' : 'Device details saved');
}

function orderNetworks(f) {
  const rows = f.querySelectorAll('#networks fieldset');
  rows.forEach((row,i)=>{
    row.querySelector('legend').textContent = '2.4 GHz network ' + (i+1) + (!i?' · First choice':'');
    row.querySelector('[data-op=wifiUp]').disabled = !i;
    row.querySelector('[data-op=wifiDown]').disabled = i === rows.length-1;
    row.querySelector('[data-op=removeWifi]').disabled = rows.length === 1;
  });
  f.querySelector('[data-op=addWifi]').hidden = rows.length === 4;
}



// Only the board and the operator know the device setup password.
async function encryptNetwork(fd) {
  if (!globalThis.crypto?.subtle) throw Error('Use HTTPS to add a network.');
  const enc = new TextEncoder();
  const ssid = fd.get('ssid'), wifi = fd.get('wifi'), password = fd.get('setupPassword');
  const n = enc.encode(ssid).length, p = enc.encode(wifi).length;
  if (!n || n > 32 || p < 8 || p > 63 || (ssid + wifi).includes('\0'))
    throw Error('Use a Wi-Fi name of 1–32 bytes and password of 8–63 bytes.');
  if (!/^[ -~]{12,63}$/.test(password)) throw Error('Check the device setup password.');
  return sealDevice(password,'Knocknock/wifi/v1',n + ':' + ssid + p + ':' + wifi);
}

async function sealDevice(password,context,record) {
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deviceKey(password,salt,'encrypt');
  const sealed = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(context)},key,enc.encode(record));
  return btoa(String.fromCharCode(...salt,...iv,...new Uint8Array(sealed)));
}

function resolverFields(mode = 'auto', fallbackDns = 'cloudflare') {
  return '<h3>DNS resolution</h3>' +
    select('API hostname resolver', 'dnsMode', mode, {
      auto: 'Automatic · DHCP', cloudflare: 'Cloudflare · 1.1.1.1 / 1.0.0.1 (HTTPS)',
      google: 'Google · 8.8.8.8 / 8.8.4.4 (HTTPS)', custom: 'Custom · IPv4 servers',
    }) +
    '<div id="customDns" hidden>' +
    field('Primary DNS', 'dns1', '', 'text', 'maxlength="15"') +
    field('Secondary DNS (optional)', 'dns2', '', 'text', 'maxlength="15"') +
    blank('Custom servers use standard DNS without encryption.') + '</div>' +
    '<div id="secureRetry">' + select('Secure fallback on connection failure', 'dnsFallback', fallbackDns, {
      off: 'Off', cloudflare: 'Cloudflare over HTTPS', google: 'Google over HTTPS',
    }) + blank('Sends the API hostname to the selected provider if local DNS or the HTTPS connection fails. No retry after an HTTP response.') + '</div>';
}

function bindResolver(f) {
  f.elements.dnsMode.addEventListener('change', () => {
    const mode = f.elements.dnsMode.value;
    f.querySelector('#customDns').hidden = mode !== 'custom';
    f.querySelector('#secureRetry').hidden = !['auto','custom'].includes(mode);
  });
  f.elements.dnsMode.dispatchEvent(new Event('change'));
}

function resolverValues(fd) {
  const mode = fd.get('dnsMode');
  const fallbackDns = ['auto','custom'].includes(mode) ? fd.get('dnsFallback') : 'off';
  const primary = mode === 'custom' ? fd.get('dns1').trim() : '';
  const secondary = mode === 'custom' ? fd.get('dns2').trim() : '';
  const ipv4 = ip => ip.split('.').length === 4 && ip.split('.').every(part =>
    /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255) &&
    Number(ip.split('.')[0]) > 0 && Number(ip.split('.')[0]) < 224;
  if (mode === 'custom' && (!ipv4(primary) || (secondary && !ipv4(secondary))))
    throw Error('Enter a primary IPv4 DNS address and an optional secondary address.');
  return [mode,primary,secondary,fallbackDns];
}

// USB flashing runs entirely in the browser. Serial permission and final write
// approval are separate so the operator can inspect the detected chip first.
function firmwareDialog(mode, item) {
  const update = mode === 'update', version = current.data.firmware;
  const supported = navigator.serial && globalThis.crypto?.subtle && version;
  modal(update ? 'Update firmware over USB' : 'Install firmware on a blank board',
    row('ESP32-C3 SuperMini · 4 MB', version ? 'Bundled firmware ' + version : 'No firmware package installed') +
    (item ? blank((item.deviceName || item.name) + ' last reported ' + item.companion.firmware +
      '. Verify the physical USB board before writing. The portal cannot match a USB port to a device name.') : '') +
    blank(update ? 'Writes the inactive application slot and keeps saved settings. Check the bundled version before replacing newer firmware.' :
      'First installation uses the built-in bootloader and requires completely blank flash. Configure Wi-Fi and access after installation. Hardware key programming is separate.') +
    (supported ? blank('Use a USB data cable and close Serial Monitor. Connecting restarts the board. Keep it plugged in until verification finishes.') +
      '<div id="flashStatus" role="status">Ready to check hardware</div>' +
      '<progress id="flashProgress" aria-label="Firmware installation" max="100" value="0" hidden></progress>' +
      '<div class="actions">' + btn('Choose USB board','startFlash',mode,'primary') + '</div>' +
      '<details id="manualBoot"><summary>Manual BOOT mode · USB keeps reconnecting?</summary>' +
      blank('Hold BOOT, tap RESET and release BOOT. Then choose the Espressif USB port below to connect without another reset. Tap RESET after flashing if needed.') +
      btn('Connect without reset','manualFlash',mode) + '</details>' :
      blank(version ? 'Use desktop Edge or Chrome over HTTPS with Web Serial enabled.' :
        'Deploy an image containing the firmware package or build it locally.')));
}

async function flashBoard(mode,manual=false) {
  const status = dialog.querySelector('#flashStatus'), bar = dialog.querySelector('#flashProgress');
  const close = dialog.querySelector('[data-op=close]');
  const prevent = e => e.preventDefault();
  const unload = e => { e.preventDefault(); e.returnValue = ''; };
  const controls = dialog.querySelectorAll('[data-op=startFlash], [data-op=manualFlash]');
  controls.forEach(button => button.disabled = true);
  let approved = false, stage = 'Opening USB port';
  close.disabled = true;
  dialog.addEventListener('cancel',prevent);
  window.addEventListener('beforeunload',unload);
  try {
    const port = await navigator.serial.requestPort({filters:[c3Filter]});
    const {install,checkBoot} = await import('/firmware/installer.mjs');
    const progress = (label,percent) => {
      stage = label;
      status.textContent = label + (percent ? ' · ' + Math.floor(percent) + '%' : '…');
      bar.hidden = false;
      if (percent) bar.value = percent;
      else bar.removeAttribute('value');
    };
    const result = await install(port,mode,progress,({mac,version})=>{
      const target = 'ESP32-C3 · 4 MB · ' + mac;
      status.textContent = target;
      approved = confirm(target + '\n\n' + (mode === 'factory' ?
        'Install Knocknock ' + version + ' on this blank SuperMini?' :
        'Write Knocknock ' + version + ' to the inactive slot and restart this board? Saved settings will be kept.'));
      return approved;
    },manual);
    if (!result) {
      bar.hidden = true;
      status.textContent = 'Cancelled before writing.';
      return;
    }
    progress('Flash verified · checking restart',100);
    const boot = result.reset && await checkBoot(port,result.version);
    const message = boot === 'locked' ? 'Firmware started but saved settings are locked. Check the hardware key configuration before continuing.' :
      boot ? 'Firmware ' + result.version + ' started on the board.' :
      'Flash verified. Startup was not confirmed over USB. Tap RESET if needed.';
    modal('Firmware written',blank(message) +
      (mode === 'factory' ? blank('Wait for the board to restart, then connect it again to send settings.') +
        btn('Configure device','newDevice','','primary') :
        blank('Refresh Devices after the next successful check-in to verify the running version and Wi-Fi profile.') +
        btn('Refresh devices','finishFlash','','primary')));
  } catch (error) {
    bar.hidden = true;
    const panic = /Guru Meditation|illegal instruction/i.test(error.message);
    const recovery = dialog.querySelector('#manualBoot');
    if (panic && !approved && recovery) recovery.open = true;
    status.textContent = error.name === 'NotFoundError' && !approved ? 'No USB board selected.' :
      (approved ? 'Write interrupted. Check the board before retrying. ' : 'No firmware written. ') +
      stage + ' failed. ' + error.message +
      (panic && !approved ? (manual ? ' Report this step and the board model before retrying.' :
        ' Try manual BOOT mode below.') : '');
  } finally {
    controls.forEach(button => button.disabled = false);
    close.disabled = false;
    dialog.removeEventListener('cancel',prevent);
    window.removeEventListener('beforeunload',unload);
  }
}

function deviceEditor() {
  if (!current.data.apps.length) return modal('Create an application first', btn('Add application','editApp'));
  modal('Add IoT device', form('provision',
    '<div class="actions">' + btn('Install on blank board','firmware','factory') +
    btn('Update firmware','firmware','update') + '</div>' +
    blank('Use a USB data cable and close Serial Monitor. For an existing device, hold BOOT for three seconds first.') +
    (navigator.serial ? btn('Connect device', 'connectBoard') + toggle('Show all ports', 'allPorts', false)
      : blank('For USB, use desktop Chrome or Edge over HTTPS. For QR, enter the pairing code from Serial Monitor.')) +
    '<p id="boardStatus" role="status"></p>' +
    select('Transfer', 'transport', navigator.serial ? 'usb' : 'qr',
      {usb:'Send over USB', qr:'Scan encrypted QR with a phone'}) +
    '<details><summary>Manual QR pairing</summary>' +
    field('Pairing code from USB serial', 'pair', '', 'password', 'autocomplete="off" maxlength="32"') + '</details>' +
    '<h3>Device access</h3>' +
    '<div id="newDeviceKey">' +
    field('Device name and API key name','name','','text','required pattern="[a-zA-Z0-9_\\-]{1,48}" maxlength="48"') +
    credentialFields({}) + '</div>' +
    field('API destination','endpoint',knockUrl(),'url','required maxlength="256"') +
    blank('A new key is issued for this device. To reuse a dedicated key, enter it below. Existing permissions stay unchanged.') +
    '<details><summary>Existing key or custom root certificate</summary>' +
    field('Existing bearer key','existing','','password','autocomplete="off" maxlength="64"') +
    '<label>Root CA in PEM format (blank uses ISRG Root X1)<textarea name="ca" rows="4" maxlength="4096"></textarea></label></details>' +
    '<h3>Local device login</h3>' +
    field('Device username','deviceUser','knock','text','required maxlength="32" autocomplete="off"') +
    field('Device password and setup Wi-Fi password','devicePass','','password','required minlength="12" maxlength="63" autocomplete="new-password"') +
    blank('Use a unique device password. Keep your Knocknock administrator password separate.') +
    '<div id="networks">' + wifiFields(1) + '</div>' + btn('Add Wi-Fi network','addWifi') +
    scheduleSelect(0) +
    resolverFields() +
    blank('Wi-Fi and device passwords stay in this browser until encrypted for the board.'), 'Send settings'));
  const f = dialog.querySelector('form');
  syncCredential(f);
  orderNetworks(f);
  bindResolver(f);
  f.elements.existing.addEventListener('input', () => {
    const reuse = !!f.elements.existing.value.trim();
    f.querySelector('#newDeviceKey').hidden = reuse;
    f.elements.namedItem('name').disabled = reuse;
  });
  f.elements.transport.addEventListener('change', () => {
    f.querySelector('.primary').textContent = f.elements.transport.value === 'usb' ? 'Send settings' : 'Generate QR';
  });
  f.elements.transport.dispatchEvent(new Event('change'));
  if (navigator.serial) navigator.serial.getPorts().then(ports => {
    const count = ports.filter(isCompanionPort).length;
    const status = dialog.querySelector('#boardStatus');
    if (status && count && !deviceLink) status.textContent = count + ' previously approved Espressif port(s) detected.';
  }).catch(() => {});
}

const c3Filter = { usbVendorId: 0x303a, usbProductId: 0x1001 };
function isCompanionPort(port) {
  const info = port.getInfo();
  return info.usbVendorId === c3Filter.usbVendorId && info.usbProductId === c3Filter.usbProductId;
}

let deviceLink;
async function releaseBoard() {
  const link = deviceLink;
  deviceLink = null;
  if (!link) return;
  if (link.onDisconnect) link.port.removeEventListener('disconnect', link.onDisconnect);
  try { await link.reader.cancel(); } catch {}
  link.reader.releaseLock();
  link.writer.releaseLock();
  await link.port.close().catch(() => {});
}
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  if (dialog.querySelector('form[data-action="editDevice"]')) dialog.replaceChildren();
  void releaseBoard();
});

/** Read only the versioned setup protocol. Ignore boot messages and never log serial data. */
async function exchange(link, command, expected) {
  const timeout = setTimeout(() => link.reader.cancel().catch(() => {}), 8000);
  try {
    await link.writer.write(new TextEncoder().encode(command + '\n'));
    let pending = '';
    while (link === deviceLink) {
      const { value, done } = await link.reader.read();
      if (done) break;
      const lines = (pending + new TextDecoder().decode(value)).split('\n');
      pending = lines.pop().slice(-256);
      for (const line of lines) {
        if (line.trim() === 'KNOCK/1 ERROR') throw Error('Device rejected settings. Check the setup window and reconnect.');
        if (expected.test(line.trim())) return line.trim();
      }
    }
    throw Error('No reply from Knocknock. Check the firmware, close Serial Monitor and reconnect during setup.');
  } finally { clearTimeout(timeout); }
}

async function connectBoard(f) {
  const status = f.querySelector('#boardStatus');
  status.textContent = 'Choose the companion port…';
  let port;
  try {
    port = await navigator.serial.requestPort(f.elements.allPorts.checked ? {} : { filters: [c3Filter] });
  } catch (error) {
    status.textContent = deviceLink ? 'Still connected to the previous board.' : 'No port selected.';
    if (error.name === 'NotFoundError') return;
    throw error;
  }
  await releaseBoard();
  try { await port.open({ baudRate: 115200 }); }
  catch { status.textContent = 'Disconnected'; throw Error('Cannot open port. Close Serial Monitor and retry.'); }
  if (!f.isConnected) return port.close();
  deviceLink = { port, reader: port.readable.getReader(), writer: port.writable.getWriter() };
  try {
    const reply = await exchange(deviceLink, 'KNOCK/1 HELLO', /^KNOCK\/1 READY [0-9a-f]{32}$/);
    deviceLink.pair = reply.split(' ')[2];
    deviceLink.onDisconnect = () => {
      if (deviceLink?.port === port) {
        status.textContent = 'Device disconnected. Connect again.';
        void releaseBoard();
      }
    };
    port.addEventListener('disconnect', deviceLink.onDisconnect, {once:true});
    status.textContent = 'Connected · Knocknock companion v1';
  } catch (err) {
    status.textContent = 'Disconnected';
    await releaseBoard();
    throw err;
  }
}

// Only follow newly issued keys. An existing key might report a check-in
// from a different board, so it cannot confirm this provisioning operation.
async function waitForFirstRenewal(name, status) {
  for (let attempt=0; attempt<12 && status.isConnected; attempt++) {
    await new Promise(resolve=>setTimeout(resolve,5000));
    if (!status.isConnected || !dialog.open) return;
    try {
      const state = await api('state');
      const companion = state.data?.keys.find(k=>k.name===name)?.companion;
      if (companion) {
        status.textContent = 'Connected · firmware ' + companion.firmware + ' · Wi-Fi profile ' + companion.profile;
        return;
      }
    } catch { break; }
  }
  status.textContent = 'Check-in not confirmed yet. Refresh Devices after the board connects.';
}

/** Lengths count UTF-8 bytes, matching the ESP32 record. Never post the whole form to the portal. */
async function provision(f, fd) {
  const usb = fd.get('transport') === 'usb';
  const pair = deviceLink?.pair || fd.get('pair').trim();
  if ((usb && !deviceLink?.pair) || !/^[a-f0-9]{32}$/i.test(pair))
    throw Error('Connect the board first, or choose QR and paste the current pairing code.');
  const url = new URL(fd.get('endpoint'));
  if (url.protocol !== 'https:' || url.pathname !== '/api/v1/knock' || url.search || url.hash ||
      url.username || url.password || url.href.length > 256 || url.href !== fd.get('endpoint'))
    throw Error('Use an HTTPS URL ending in /api/v1/knock.');
  const username = fd.get('deviceUser'), password = fd.get('devicePass'), ca = fd.get('ca').trim();
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(username) || !/^[ -~]{12,63}$/.test(password))
    throw Error('Use letters, digits, underscores or hyphens for the username and 12–63 printable ASCII characters for the device password.');
  if (ca.length > 4096) throw Error('Root certificate must be at most 4096 bytes.');
  if (ca && !/^-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----$/.test(ca))
    throw Error('Paste a single public PEM root certificate or leave it blank.');
  const enc = new TextEncoder();
  const ssids = fd.getAll('ssid'), passwords = fd.getAll('wifi');
  if (ssids.length > 4 || new Set(ssids).size !== ssids.length ||
      ssids.some((s,i) => !s || enc.encode(s).length > 32 || enc.encode(passwords[i]).length > 63))
    throw Error('Use distinct Wi-Fi names up to 32 bytes and passwords up to 63 bytes.');
  const dns = ['dns1', ...resolverValues(fd)];
  const sleep = fd.get('hours') === '0' ? [] : ['sleep1',fd.get('hours')];
  const apps = fd.getAll('apps'), uid = fd.get('uid'), inherit = fd.has('inherit');
  let token = fd.get('existing').trim();
  if (token && !/^[a-f0-9]{64}$/i.test(token)) throw Error('Check the 64 hexadecimal characters in your device key.');
  if (!token && !apps.length && !(uid && inherit)) throw Error('Choose an application or inherit user permissions.');
  if (url.origin !== new URL(knockUrl()).origin &&
      !confirm('This device will send its bearer key to ' + url.origin + '. Trust this destination?')) return;
  // The ten-minute setup window can end while the operator is entering Wi-Fi details.
  if (deviceLink?.pair) {
    const link = deviceLink;
    try {
      const ready = await exchange(link, 'KNOCK/1 HELLO', /^KNOCK\/1 READY [0-9a-f]{32}$/);
      if (ready !== 'KNOCK/1 READY ' + pair) throw Error('Setup session changed. Connect the device again.');
      if (sleep.length) await exchange(link, 'KNOCK/1 SLEEP', /^KNOCK\/1 SLEEP1$/);
      await exchange(link, 'KNOCK/1 DNS', /^KNOCK\/1 DNS1$/);
    } catch (error) {
      f.querySelector('#boardStatus').textContent = 'Disconnected';
      await releaseBoard();
      throw error;
    }
  }
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(pair.match(/../g), x => parseInt(x,16)), 'AES-GCM', false, ['encrypt']);
  if (!f.isConnected) return;
  const issued = !token;
  if (issued) {
    const result = await api('key', { name: fd.get('name'), uid, inherit, apps });
    token = result.token;
    if (!token) throw Error('Key unavailable. Check the key list before retrying.');
  }
  try {
    const fields = [...sleep,...dns,url.href,token,username,password,ca,...ssids.flatMap((s,i) => [s,passwords[i]])];
    const bytes = enc.encode(fields.map(x => enc.encode(x).length + ':' + x).join(''));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, key, bytes);
    const payload = btoa(String.fromCharCode(...iv,...new Uint8Array(sealed)))
      .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
    let html;
    if (usb) {
      const link = deviceLink;
      if (!link || link.pair !== pair) throw Error('Device disconnected.');
      await exchange(link, 'KNOCK/1 BEGIN', /^KNOCK\/1 ACK$/);
      for (const chunk of payload.match(/.{1,128}/g))
        await exchange(link, 'KNOCK/1 DATA ' + chunk, /^KNOCK\/1 ACK$/);
      await exchange(link, 'KNOCK/1 SAVE', /^KNOCK\/1 SAVED$/);
      html = blank('Settings saved. The board will restart.') +
        (issued ? '<p role="status" id="firstRenewal">Waiting for the first check-in…</p>' :
          blank('Check Devices for a successful renewal.'));
    } else {
      const {images} = await api('deviceQr', {payload});
      html = blank('Keep the board powered. Join its Knock-XXXX Wi-Fi and stay connected without internet. Scan in order with the phone camera. Wait for each confirmation. The last scan saves and restarts.') +
        images.map((src,i) => '<h3>Scan ' + (i+1) + ' of ' + images.length + '</h3><img class="device-qr" width="420" alt="Encrypted setup QR" src="' + esc(src) + '">').join('') +
        '<details><summary>Camera or DNS problems?</summary>' + blank('Open http://192.168.4.1/pair on the setup network and paste this encrypted transfer.') +
        '<textarea readonly>' + payload + '</textarea></details>';
    }
    modal(usb ? 'Device configured' : 'Pair device', html + (issued ? '<details><summary>View key once</summary>' + keyResult(token,url.href) + '</details>' : ''));
    if (usb && issued) void waitForFirstRenewal(fd.get('name').trim(),dialog.querySelector('#firstRenewal'));
  } catch (error) {
    modal('Transfer incomplete', blank(error.message) +
      (issued ? blank('The key was created. Copy it for a retry or revoke it before creating another.') + keyResult(token,url.href) : ''));
  } finally { await releaseBoard(); }
  await refresh().catch(() => notice('Refresh the key list when ready.'));
}
// #endregion

function domainEditor(d={}) {
  const date = new Date(d.expires || Date.now()+90*86400000);
  const local = new Date(date.getTime() - date.getTimezoneOffset()*60000).toISOString().slice(0,16);
  modal(d.id ? 'Edit domain' : 'Add domain', form('domain',
    field('Friendly name','name',d.name,'text','required maxlength="80"') +
    field('Domain name','host',d.host,'text','required placeholder="home.example.com"') +
    toggle('Enabled','enabled',d.enabled ?? true) +
    grid(select('Record type','family',d.family || 'both',{both:'A and AAAA',A:'A · IPv4',AAAA:'AAAA · IPv6'}),
      select('Access policy','mode',d.mode || 'standard',{standard:'Standard',trusted:'Trusted',monitor:'Monitor only'})) +
    blank('Standard respects all enforced denials. Trusted bypasses denials unless they override permanent allows. Monitor only records changes without granting access.') +
    credentialFields(d) +
    number('Refresh every (minutes, 0 uses DNS TTL)','interval',d.interval || 0,0,1440) +
    toggle('Allow private addresses (RFC1918 and IPv6 ULA)','private',d.private) +
    field('Expires in your local time','expires',local,'datetime-local','required') +
    toggle('Never expires','never',d.expires===null) +
    blank('Use only hostnames you control. Every matching address shares access. Saving rechecks DNS.'),
    'Save and resolve',d.id));
  syncCredential(dialog.querySelector('form'));
}
function dnsSettings(c) {
  return section('Domain resolution',form('dnsSettings',
    select('DNS resolver','provider',c.provider,{
      secure:'Encrypted · Cloudflare with Google fallback',
      system:'Container DNS · standard DNS',custom:'Custom servers · standard DNS'}) +
    blank('Encrypted mode sends domain lookups to public providers over HTTPS. Use container or custom DNS for private names.') +
    field('Custom server IPs, comma separated','servers',c.servers.join(', ')) +
    grid(number('Minimum TTL (minutes)','min',c.min,1,1440),
      number('Maximum TTL (minutes)','max',c.max,1,1440),
      number('Retry (minutes)','retry',c.retry,1,1440),
      number('Failure grace (hours)','grace',c.grace,0,168),
      number('Max addresses per domain','limit',c.limit,1,256),
      number('History (days)','retention',c.retention,1,365)) +
    blank('Saving clears cached domain grants and starts fresh lookups. History keeps up to 1,000 changes.'),
    'Save DNS settings'));
}
function domainRow(d) {
  const actions = btn('Edit','editDomain',d.id) + btn('Resolve now','resolveDomain',d.id) +
    btn('History','dnsHistory',d.id) + btn('Delete','removeDomain',d.id,'danger');
  const counts = ['A','AAAA'].filter(k=>d.records[k]).map(k =>
    d.records[k].ips.filter(ip=>d.addresses.includes(ip)).length + (k==='A'?' IPv4':' IPv6'));
  return '<details class="domain-entry"><summary><strong>' + esc(d.name + ' · ' + d.status) +
    '</strong><br><small>' + esc([d.host,d.owner || 'Independent',d.mode,...counts].join(' · ')) +
    '</small></summary>' +
    row('Applications',d.effective.join(', ') || 'None') +
    row('Expiration',d.expires ? when(d.expires) : 'Never') +
    row('Next lookup', ['Expired','Disabled','Suspended'].includes(d.status) ? 'Paused' :
      d.next ? when(d.next) : 'Pending') +
    Object.entries(d.records).map(([family,r])=>row(family + ' · ' +
      (r.ips.filter(ip=>d.addresses.includes(ip)).join(', ') || 'No current addresses'),
      [r.success ? 'Last success ' + when(r.success) : 'No successful lookup',r.error,
      r.failedAt && r.ips.length && r.validUntil>Date.now() ? 'Grace until ' + when(r.validUntil) : ''].filter(Boolean).join(' · '))).join('') +
    '<div class="actions">' + actions + '</div></details>';
}
function domainsSection(d) {
  return section('Allow · Domain names',
    blank('Each resolved address can reach the assigned apps. New entries expire after 90 days unless you choose another date or Never expires.') +
    '<div class="actions">' + btn('Add domain','editDomain','','primary') + btn('Refresh all','resolveAll') +
    btn('History','dnsHistory') + '</div>' +
    (d.domains.map(domainRow).join('') || blank('No domains configured.')));
}
const badge = (text, kind = '') => '<span class="health-status ' + kind + '">' + esc(text) + '</span>';
function elapsed(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return Math.floor(seconds) + 's';
  if (minutes < 60) return minutes + 'm';
  const hours = Math.floor(minutes / 60);
  return (hours >= 24 ? Math.floor(hours / 24) + 'd ' : '') + hours % 24 + 'h ' + minutes % 60 + 'm';
}

const schedules = {0:'Always connected · 5 minutes', 1:'Deep sleep · 1 hour', 4:'Deep sleep · 4 hours',
  6:'Deep sleep · 6 hours', 12:'Deep sleep · 12 hours', 24:'Deep sleep · 24 hours'};
function scheduleSelect(hours) {
  return select('Check-in schedule', 'hours', String(hours), schedules);
}

function companionCard(key) {
  const c = key.companion, command = c.command, now = Date.now();
  const pending = command && !command.sentAt && command.until > now;
  const overdue = now >= (c.nextAt ?? c.seenAt + 300000) + 600000;
  const label = !key.effective.length ? 'Suspended' : overdue ? 'Overdue' : 'Recent check-in';
  const requested = command?.action.startsWith('interval-') ? Number(command.action.slice(9)) : undefined;
  const awaiting = requested !== undefined && command.sentAt && c.seenAt <= command.sentAt;
  const dnsChange = command?.action.startsWith('dns:');
  const expanded = [...root.querySelectorAll('details.companion[open]')].some(el => el.dataset.key === key.name);
  return '<details class="companion" data-key="' + esc(key.name) + '"' + (expanded ? ' open' : '') + '>' +
    '<summary><strong>' + esc((key.owner || 'Independent') + ' · ' + (key.deviceName || key.name)) + '</strong> ' +
    badge(label, overdue || !key.effective.length ? 'review' : 'ok') +
    (pending ? ' · Command queued' : awaiting ? ' · Awaiting schedule confirmation' : '') +
    '<br><small>Last check-in ' + esc(when(c.seenAt) + ' · ' + c.ip) + '</small></summary>' +
    row('ESP32-C3 · firmware ' + c.firmware + (current.data.firmware ? ' · Bundled ' + current.data.firmware : ''), 'Uptime at check-in ' + elapsed(c.uptime) +
      ' · Wi-Fi ' + c.signal + ' dBm · Profile ' + c.profile + (c.profiles ? ' · ' + c.profiles + '/4 networks saved' : '')) +
    (!c.preview && c.profiles && c.profiles < 4 && !pending && key.effective.length ?
      btn('Add Wi-Fi network','deviceWifi',key.name) : '') +
    row('DNS · ' + c.dns, 'Secure fallback ' + c.fallback + ' · Settings ' +
      (c.storage === 'hardware' ? 'encrypted with hardware key' : 'unencrypted')) +
    row('API key · ' + key.name, (key.effective.join(', ') || 'None') +
      (key.until ? ' · Grant expires ' + when(key.until) : ' · No active grant')) +
    (c.hours !== undefined ? row('Last reported · ' + schedules[c.hours], 'Next check-in expected ' + when(c.nextAt)) +
      (!c.preview && !pending && key.effective.length ? scheduleSelect(awaiting ? requested : c.hours) + btn('Queue schedule','scheduleDevice',key.name) : '') : '') +
    (command?.action === 'settings' ? row('Device settings', !command.sentAt ?
      (pending ? 'Queued until ' : 'Expired ') + when(command.until) :
      ({saved:'Confirmed by device',rollback:'Connection test failed · old settings restored',
        invalid:'Rejected · refresh and unlock again'}[c.editOutcome] || 'Sent · awaiting check-in')) :
    command?.action === 'wifi-add' ? row('Add Wi-Fi network', !command.sentAt ?
      (pending ? 'Queued until ' : 'Expired ') + when(command.until) :
      ({added:'Saved as a backup · connection untested',duplicate:'Already saved · unchanged',
        full:'All four slots are in use',invalid:'Rejected · check the device setup password and network details',
        failed:'Could not save on device'}[c.wifiOutcome] || 'Sent · awaiting confirmation')) :
    dnsChange ? row('DNS test · ' + command.action.split(':')[1], !command.sentAt ?
      (pending ? 'Queued until ' : 'Expired ') + when(command.until) :
      ({trial:'Testing connection',saved:'Saved on device',rollback:'Test failed · previous DNS retained'}[c.dnsOutcome] ||
        'Sent · awaiting confirmation')) :
    requested !== undefined ? row('Requested · ' + schedules[requested],
      !command.sentAt ? (pending ? 'Queued for next check-in · expires ' : 'Expired ') + when(command.until) :
      awaiting ? 'Sent · refresh after the device checks in again' :
      c.hours === requested ? 'Confirmed by device ' + when(c.seenAt) : 'Device reported a different schedule · check the device log') :
    command ? row('Command · ' + command.action, command.sentAt ? 'Sent ' + when(command.sentAt) :
      (pending ? 'Queued until ' : 'Expired ') + when(command.until)) : '') +
    '<div class="actions">' + (pending ? btn('Cancel command','cancelDevice',key.name) :
      key.effective.length ? (!c.preview && c.dnsResult ? btn('Change DNS','deviceDns',key.name) : '') + btn('Identify','identifyDevice',key.name) + btn('Restart','restartDevice',key.name) : '') +
      btn('Edit device','editDevice',key.name) + btn('Update via USB','updateBoard',key.name) + '</div></details>';
}

function keyRow(x) {
  return row(x.name + ' · ' + (x.owner || 'Independent'),
    (x.effective.join(', ') || 'Suspended') + ' · ' + (x.ip ? x.ip + ' until ' + when(x.until) : 'Inactive'),
    btn('Edit','editKey',x.name) + btn('Revoke','revoke',x.name,'danger'));
}
function linkedAccess(u, d = current.data, inline = false) {
  const linked = items=>items.filter(x=>x.uid===u.id);
  const devices = linked(d.devices), keys = linked(d.keys), domains = linked(d.domains), invites = linked(d.invites);
  const passkeys = linked(d.passkeys);
  const live = u.enabled && u.grant?.until>Date.now() && devices.find(x=>x.id===u.grant.device);
  const ips = new Map();
  function add(ip, source) {
    if (!ip || !u.enabled) return;
    if (!ips.has(ip)) ips.set(ip, []);
    ips.get(ip).push(source);
  }
  if (live) add(u.grant.ip,'Browser · ' + live.name + ' until ' + when(u.grant.until));
  for (const k of keys) add(k.ip,'API key · ' + k.name + ' until ' + when(k.until));
  for (const x of domains) {
    if (x.mode==='monitor' || !['Active','DNS error','Resolving'].includes(x.status)) continue;
    for (const ip of x.addresses) add(ip,'DNS · ' + x.host);
  }
  const group = (title,count,body) => '<details class="user-group"><summary>' + title +
    ' (' + count + ')</summary>' + (body || blank('None')) + '</details>';
  const groups =
    group('Applications',u.apps.length,u.apps.map(slug=>{
      const app = d.apps.find(a=>a.slug===slug);
      return row(app?.name || slug, slug + (app && !app.enabled ? ' · Hidden from launcher' : ''));
    }).join('')) +
    group('Registered devices',devices.length,devices.map(x=>row(x.name,
      x.ip + ' · Last used ' + when(x.last) + ' · Expires ' + when(x.until),btn('Revoke','device',x.id,'danger'))).join('')) +
    group('Passkeys', passkeys.length, passkeys.map(x => row(x.name,
      'Created ' + when(x.created) + (x.last ? ' · Last sign-in ' + when(x.last) : ' · Never used'),
      btn('Revoke passkey and device', 'revokePasskey', x.id, 'danger'))).join('')) +
    group('API keys',keys.length,btn('New linked key','linkedKey',u.id) + keys.map(keyRow).join('')) +
    group('Domain names',domains.length,btn('Add linked domain','linkedDomain',u.id) + domains.map(domainRow).join('')) +
    group('Active grant addresses',ips.size,ips.size ? blank('Network policies and emergency pause still apply.') +
      [...ips].map(([ip,sources])=>row(ip,sources.join(' / '),btn('Diagnose','checkAddress',ip))).join('') +
      (live ? btn('Disconnect browser','disconnect',u.id) : '') : '') +
    group('Outstanding links',invites.length,invites.map(i=>row(i.device || 'Invitation',
      'Expires ' + when(i.until),btn('Cancel link','cancel',i.id,'danger'))).join(''));
  if (!inline) return groups;
  return '<details class="user-links"><summary>Linked access <small>' +
    [u.apps.length+' apps',devices.length+' devices',keys.length+' keys',domains.length+' domains',
      ips.size+' IPs',invites.length+' links'].join(' · ') + '</small></summary>' + groups + '</details>';
}
/** Edit account permissions and optional PIN changes without displaying stored verifiers. */
function userForm(u = {}) {
  if (!current.data.apps.length)
    return modal('Create an application first', btn('Add application', 'editApp'));
  modal(u.id ? 'Edit user' : 'New user', form('user', userFields(u), 'Save user', u.id) + (u.id ? linkedAccess(u) : ''));
}

/** Share account settings between the regular editor and request approval. */
function userFields(u, fromRequest = false) {
  return (
      field('Display name', 'name', u.name, 'text', 'required') +
        (fromRequest ? field('Request email', 'email', u.email, 'email', 'readonly') :
          field('Email for invitation drafts (optional)', 'email', u.email, 'email') +
          toggle('Enabled', 'enabled', u.enabled ?? true)) +
        select('Returning browser', 'policy', u.policy || 'pin', {
          pin: 'Six-digit PIN',
          tap: 'One tap',
          invite: 'New invitation each time',
        }) +
        pin(
          u.hasPin ? 'Replace PIN (blank keeps current PIN)' : 'Assign PIN (blank lets the user choose)',
          false,
        ) +
        (u.hasPin ? toggle('Clear PIN so user chooses on re-enrollment', 'resetPin', false) : '') +
        (fromRequest ? '' : '<p>Changing a PIN or return policy revokes remembered devices and passkeys. Send the invitation separately.</p>') +
        scopes(u.apps) +
        number('Remember days · 0 inherits default', 'days', u.days || 0, 0, 365) +
        number('Access hours · 0 inherits default', 'hours', u.hours || 0, 0, 720)
  );
}

/** Show the selected account's current grant and enrollment limits before approval. */
function accountSummary(d, u) {
  const devices = d.devices.filter(x => x.uid === u.id);
  const active = u.grant?.until > Date.now() && devices.find(x => x.id === u.grant.device);
  const pending = d.invites.find(x => x.uid === u.id && x.until > Date.now());
  return row('Enrolled devices', devices.length + ' of ' + d.daysMax) +
    row('Active authorization', active
      ? u.grant.ip + ' · ' + active.name + ' · expires ' + when(u.grant.until)
      : 'None') +
    (devices.length >= d.daysMax
      ? blank('Device limit reached. Remove an old device in Devices before enrolling another browser.') : '') +
    (pending ? blank('Approval replaces the unused invitation expiring ' + when(pending.until) +
      '. Enrolled devices stay registered.') : '');
}

/** Email suggests an account. The administrator still verifies the requester. */
function reviewRequest(d, q) {
  const matches = d.users.filter(u => u.email?.toLowerCase() === q.email.toLowerCase());
  const selected = !matches.length ? 'new' : matches.length === 1 && matches[0].enabled ? matches[0].id : '';
  const message = !matches.length ? 'Unknown email' : matches.length > 1
    ? 'Multiple accounts match. Choose the correct account.'
    : matches[0].enabled ? 'Email on file' : 'Matching account disabled. Review it in Users.';
  const options = Object.fromEntries(d.users.filter(u => u.enabled).map(u =>
    [u.id, esc([u.name, u.email, u.apps.join(', ')].filter(Boolean).join(' · '))]));
  modal('Review ' + q.ref, row(q.email, [message, q.ip, q.device, q.message].filter(Boolean).join(' · ')) +
    select('Account to invite', 'account', selected, {'':'Select account', new:'Create new user', ...options}) +
    '<div class="approval"></div>');
  const picker = dialog.querySelector('select[name="account"]');
  const panel = dialog.querySelector('.approval');
  function update() {
    const create = picker.value === 'new';
    const u = d.users.find(x => x.enabled && x.id === picker.value);
    panel.replaceChildren();
    if (!create && !u) return;
    if (create && !d.apps.length) {
      panel.textContent = 'Add an application in Apps before creating a user.';
      return;
    }
    const fields = create ? userFields({email:q.email}, true) : accountSummary(d, u);
    panel.innerHTML = form(create ? 'approveNew' : 'approve',
      '<input type="hidden" name="ref" value="' + esc(q.ref) + '">' + fields +
      field('Suggested device name', 'device', (q.device || '').slice(0, 50), 'text', 'maxlength="50"') +
      toggle('I verified the requester independently', 'verified', false),
      create ? 'Create user and generate invitation' : 'Approve and generate invitation', u?.id);
  }
  picker.addEventListener('change', update);
  update();
}
/** Edit launcher metadata while retaining the existing scope ID. */
function appForm(a = {}) {
  modal(
    a.id ? 'Edit application' : 'Add application',
    form(
      'app',
      field('Application name', 'name', a.name, 'text', 'required') +
        field(
          'Scope used in /verify/…',
          'slug',
          a.slug,
          'text',
          a.id ? 'readonly' : 'required placeholder="jellyfin"',
        ) +
        field('Launch URL', 'url', a.url, 'url', 'required placeholder="https://media.example.com"') +
        field('Description', 'description', a.description) +
        iconPicker() +
        number('Sort order', 'order', a.order ?? 10, 0, 999) +
        toggle('Show in launcher', 'enabled', a.enabled ?? true) +
        toggle('Open in new tab', 'newTab', a.newTab ?? true),
      'Save application',
      a.id,
    ),
  );
  startPicker(dialog.querySelector('form'), a);
}
// #endregion

// #region Build and network tools
/** Display request observations only. A successful LAN request cannot confirm WAN isolation. */
function managementPanel(d) {
  const h = d.management;
  if (!h) return '';

  const count = h.forwardedCount;
  const passkeyCount = d.adminPasskeys.length;
  const lastUsed = Math.max(0, ...d.adminPasskeys.map(k => k.last || 0));
  const findings = h.warnings.map(w => row(w.range, w.message, badge('Review', 'review'))).join('');
  return section('Proxy and management health',
    blank('Current admin connection. Refresh to check the latest request.') +
    row('Trusted proxy', h.proxy ? h.proxy + ' · ' + h.peer : h.peer,
      h.proxy ? badge('Peer matched', 'ok') : badge('Unverified')) +
    row('Administrator IP', h.client + ' · Matches ' + h.matching.join(', '), badge('Allowed', 'ok')) +
    row('Management ranges', h.ranges.join(', '),
      findings ? badge('Review ranges', 'review') : badge('Private ranges', 'ok')) +
    findings +
    row('Forwarded addresses', count > 1
      ? count + ' addresses. Knocknock uses the last one (' + h.client + '). Check for another proxy.'
      : count === 1 ? 'Traefik reported ' + h.client + '. One address is expected with a direct proxy.'
        : 'No forwarded address reported.',
      count === 1 ? badge('1 address', 'info') : badge('Review', 'review')) +
    '<details><summary>Is this my device or my router?</summary>' +
    blank('Compare Administrator IP with your device’s local IP. If it matches your router instead, hairpin NAT or another proxy may be hiding the device address. The address count alone cannot tell.') +
    '</details>' +
    row('Management HTTPS', 'Protocol reported by the trusted proxy',
      h.https ? badge('HTTPS', 'ok') : badge('Unverified')) +
    row('Administrator MFA', d.mfa
      ? (d.requiresPasskeyCode ? 'Code required for passwords and passkeys.' : 'Code required for passwords. Passkeys use device verification.')
      : 'Password sign-in has no second factor. Enable in Settings → Credentials → Authenticator.',
      d.mfa ? badge('Enabled', 'ok') : badge('Off', 'review')) +
    row('Administrator passkeys', passkeyCount
      ? (lastUsed ? 'Last passkey sign-in · ' + when(lastUsed) : 'No passkey sign-ins yet.') +
        ' Device verification required. Manage in Settings → Credentials.'
      : 'Add a passkey in Settings → Credentials.',
      passkeyCount ? badge(passkeyCount + ' registered', 'ok') : badge('None', 'review')) +
    row('External isolation', 'Check the firewall and admin router separately. This page cannot verify internet reachability.',
      badge('Not tested')));
}
/** Show image metadata and a placeholder for the registry comparison. */
function buildPanel(build) {
  if (!build) return '';
  const ref = build.revision?.slice(0, 8) || 'Local build';
  return section(
    'System information',
    '<div class="row"><div><strong>Knocknock ' +
      esc(build.version) +
      '</strong><br><small>' +
      esc(
        [ref, build.architecture, build.created ? 'Built ' + when(build.created) : '']
          .filter(Boolean)
          .join(' · '),
      ) +
      '</small></div>' +
      btn('Check for updates', 'checkUpdates') +
      '</div><div id="update-status" role="status" aria-live="polite">Checking for updates…</div>',
  );
}
/** Update the overview if it is still mounted when the registry lookup completes. */
async function updateStatus(force = false) {
  const area = document.querySelector('#update-status');
  if (!area) return;
  const button = document.querySelector('[data-op="checkUpdates"]');
  button.disabled = true;
  area.textContent = 'Checking for updates…';
  try {
    const { status, remote, checked } = await api('checkUpdates', { force });
    const build = current.data?.build;
    if (!area.isConnected || !build) return;
    const labels = {
      local: 'Local build · no published revision to compare',
      unknown: 'The latest image does not include version information.',
      error: 'Cannot reach the registry. Try again later.',
      available: 'Update available · ' + remote?.version,
      current: 'Up to date',
      ahead: 'Installed version is newer than the latest published image.',
      different: 'Same version, different commit · ' + remote?.revision?.slice(0, 8),
    };
    let html = '<strong>' + esc(labels[status] || 'Unknown version') + '</strong>';
    if (checked) html += '<br><small>Checked ' + esc(when(checked)) + '</small>';
    if (status === 'available' || status === 'different') {
      html +=
        '<p>Back up /data. In TrueNAS, pull this image and redeploy the existing app.</p><code>' +
        esc('ghcr.io/' + build.repository + ':' + remote.revision) +
        '</code>';
    }
    area.innerHTML = html;
  } catch (e) {
    area.textContent = e.message;
  } finally {
    button.disabled = false;
  }
}
/** Show the switch state. Checked means enforcement, the inverse of monitor. */
function enforcement(on, name, id = '') {
  return '<label class="enforcement"><input type="checkbox" role="switch" name="enforced" ' +
    'aria-label="Enforce ' + esc(name) + '" ' + (on ? 'checked ' : '') +
    (id ? 'data-rule="' + esc(id) + '"' : '') +
    '><span class="on">Enforced</span><span class="off">Monitoring</span></label>';
}
/** Template IDs select the saved page and its status together. */
function responseChoices(d) {
  return {
    standard: 'Standard · 403 Forbidden', stealth: 'Stealth · 404 Not Found',
    ...Object.fromEntries(d.denials.templates.map(t => [t.id, 'Custom · ' + esc(t.name) + ' · ' + t.status])),
  };
}

function responseFields(d, rule) {
  const choices = responseChoices(d);
  return '<div class="rule-response"' + (rule?.scope?.startsWith('app:') ? ' hidden' : '') + '>' +
    select('Knock portal response', 'response', rule?.response || 'inherit', {
      inherit: 'Use portal default · ' + choices[d.denials.response], ...choices,
    }) +
    field('Public reason for %reason% (optional)', 'publicReason', rule?.publicReason, 'text', 'maxlength="240"') +
    blank('Custom pages can show this reason. The internal rule name stays private.') + '</div>';
}

function denialSettings(d) {
  const policy = d.denials;
  return section('Knock portal responses',
    '<details class="user-group"><summary>Default · ' + responseChoices(d)[policy.response] +
    ' · ' + policy.templates.length + (policy.templates.length === 1 ? ' custom page' : ' custom pages') + '</summary>' +
    blank('Choose what visitors see when a network or country rule blocks the Knock portal. Standard and Stealth hide branding. Custom pages identify your site, even with a 404.') +
    form('denialSettings', select('Default response', 'response', policy.response, responseChoices(d)) +
      toggle('Audit blocked portal requests (rate limited)', 'audit', policy.audit), 'Save default') +
    '<h3>Custom pages</h3>' + btn('New custom page', 'newDenial') +
    policy.templates.map(t => row(t.name, 'HTTP ' + t.status + ' · ' + t.heading,
      btn('Edit or preview', 'editDenial', t.id) + btn('Delete', 'deleteDenial', t.id, 'danger'))).join('') +
    blank('Assign a saved page here or on a deny rule. An explicit rule beats the default. For overlapping rules, Stealth wins, then Standard, then the first custom rule.') +
    '</details>');
}

function denialEditor(t) {
  modal(t ? 'Edit custom page' : 'New custom page',
    form('saveDenial', field('Internal name', 'name', t?.name, 'text', 'required maxlength="60"') +
      select('HTTP status', 'status', String(t?.status || 403), { 403: '403 Forbidden', 404: '404 Not Found' }) +
      field('Heading', 'heading', t?.heading || 'Access denied', 'text', 'required maxlength="100"') +
      '<label>Message<textarea name="message" rows="4" maxlength="1500" required>' +
      esc(t?.message || '%reason%') + '</textarea></label>' +
      blank('Use %site%, %status%, %reason%, %ip%, %country% or %support% in the heading or message. Values are public. Country is a two-letter code or Unknown.') +
      btn('Preview with sample data', 'previewDenial') +
      '<iframe class="denial-preview" sandbox title="Denial page preview" hidden></iframe>',
    'Save custom page', t?.id || ''));
}

/** Show scope, lifetime, allow precedence and enforcement for one rule. */
function networkRow(r) {
  const expired = r.until && r.until <= Date.now();
  const scope = !r.scope ? 'All public routes' : r.scope === 'public' ? 'Portal and API' : 'App · ' + r.scope.slice(4);
  const detail = [
    r.entries.length === 1 ? r.entries[0] : r.entries.length + ' entries',
    scope,
    r.scope?.startsWith('app:') ? '' : (responseChoices(current.data)[r.response] || 'Portal default'),
    r.until ? (expired ? 'Expired ' : 'Until ') + when(r.until) : 'Permanent',
  ].filter(Boolean).join(' · ');
  const override = '<label class="enforcement override-switch">' +
    '<input type="checkbox" role="switch" name="override" data-rule="' + esc(r.id) +
    '" aria-label="Override permanent allows for ' + esc(r.name) + '" ' +
    (r.override ? 'checked ' : '') + (expired ? 'disabled ' : '') +
    '><span class="on">Override on</span><span class="off">Override off</span></label>';
  return row(r.name, detail, override +
    (expired ? '<strong>Expired</strong>' : enforcement(!r.monitor, r.name, r.id)) +
    btn('Edit', 'editBlock', r.id) + btn('Remove', 'removeBlock', r.id, 'danger'));
}
/** Edit an address or list. An empty duration preserves the original expiry. */
function blockEditor(d, op, id) {
  const rule = op === 'editBlock' ? d.blocks.find(r => r.id === id) : null;
  const bulk = op === 'importBlock';
  const scopes = {'': 'All public routes', public: 'Portal and API',
    ...Object.fromEntries(d.apps.map(a => ['app:' + a.slug, esc(a.name)]))};
  if (rule?.scope && !Object.hasOwn(scopes, rule.scope)) scopes[rule.scope] = esc(rule.scope);
  const addresses = rule || bulk
    ? '<label>IPs and CIDRs, one per line<textarea rows="5" name="entries">' +
      esc(rule?.entries.join('\n')) + '</textarea></label>'
    : field('IP or CIDR', 'entries', '', 'text', 'required');
  const expiry = rule?.until ? when(rule.until) : 'permanent';
  return modal(rule ? 'Edit network rule' : bulk ? 'Import deny list' : 'Block IP or CIDR',
    form('block', field('Reason or list name', 'name', rule?.name, 'text', 'required') +
      (bulk ? '<label>Text file<input type="file" name="file" accept=".txt,.csv"></label>' : '') +
      addresses + select('Scope', 'scope', rule?.scope || '', scopes) +
      responseFields(d, rule) +
      (rule ? blank('Current expiry · ' + expiry + '. Leave duration blank to keep it.') : '') +
      field('Hours from now (0 for permanent)', 'hours', rule ? '' : 0, 'number', 'min="0" max="87600"') +
      toggle('Override permanent allows', 'override', rule?.override) +
      enforcement(rule ? !rule.monitor : !bulk, 'deny rule'), 'Save rule', rule?.id || ''));
}
let settingsPage = history.state?.settingsPage || 'Appearance';
function rememberPage() {
  history.replaceState({ tab, settingsPage }, '');
}
/** Offer the scope catalog, all scopes or a manually entered ID. */
function diagnosticForm(d) {
  const domains = d.domains.map(x=>'<option value="' + esc(x.id) + '">' +
    esc(x.name + ' · ' + x.host + ' (' + x.addresses.length + ' IPs)') + '</option>').join('');
  const options = (d.diagnosticApps || d.apps).map(a =>
    '<option value="' + esc(a.slug) + '">' + esc(a.name === a.slug ? a.slug : a.name + ' · ' + a.slug) + '</option>').join('');
  return section('Network diagnostics', blank('Any checks all configured applications and assigned API scopes. It does not grant access.') +
    form('diagnose', '<label>Check an IP or saved domain<select name="domainId">' +
      '<option value="">Enter an IP address</option>' + domains + '</select></label>' +
      (domains ? blank('Saved domains use all cached IPv4 and IPv6 addresses. This check does not refresh DNS.') :
        blank('Add a domain under Access → Allow · Domain names to check it here.')) +
      grid(field('IP address', 'ip', '', 'text', 'required'),
      '<label>Application<select name="app"><option value="*">Any</option>' + options +
      '<option value="?">Other application ID…</option></select></label>') +
      '<div hidden>' + field('Application ID', 'customApp', '', 'text', 'maxlength="48"') + '</div>', 'Run diagnostics'));
}
// Store two-letter codes only. Browser region names keep labels local and searchable.
const regionNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const regionCodes = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT ' +
  'JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY ' +
  'MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ ' +
  'OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ ' +
  'TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'
).split(' ');
function countryLabel(code) {
  if (!/^[A-Z]{2}$/.test(code)) return 'Unknown location';
  return (regionNames.of(code) || 'Unknown region') + ' (' + code + ')';
}
function countryPicker(selected) {
  const codes = [...new Set([...regionCodes, ...selected])];
  const labels = new Map(codes.map(code => [code, countryLabel(code)]));
  codes.sort((a, b) => labels.get(a).localeCompare(labels.get(b), 'en'));
  return '<div class="country-picker"><label>Search countries or territories' +
    '<input type="search" autocomplete="off" placeholder="Canada or CA"></label>' +
    '<div class="country-selected" aria-live="polite"></div>' +
    '<div class="country-options" role="group" aria-label="Countries and territories">' +
    codes.map(code => '<label><input type="checkbox" name="countries" value="' + esc(code) + '"' +
      (selected.includes(code) ? ' checked' : '') + '>' + esc(labels.get(code)) + '</label>').join('') +
    '<p hidden role="status">No countries found</p></div></div>';
}
function renderSelectedCountries(picker) {
  const buttons = Array.from(picker.querySelectorAll('input:checked'), input => {
    const button = document.createElement('button');
    const label = countryLabel(input.value);
    button.type = 'button';
    button.dataset.removeCountry = input.value;
    button.setAttribute('aria-label', 'Remove ' + label);
    button.textContent = label + ' ×';
    return button;
  });
  const selected = picker.querySelector('.country-selected');
  if (buttons.length) selected.replaceChildren(...buttons);
  else selected.textContent = 'No countries selected';
}
document.addEventListener('input', ({target}) => {
  if (!target.matches('.country-picker input[type=search]')) return;
  const list = target.closest('.country-picker').querySelector('.country-options');
  const normalize = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const query = normalize(target.value.trim());
  let count = 0;
  for (const label of list.querySelectorAll('label')) {
    const exact = label.firstChild.value.toLowerCase() === query;
    label.hidden = !normalize(label.textContent).includes(query);
    label.style.order = exact ? '-1' : '';
    if (!label.hidden) count++;
  }
  list.querySelector('p').hidden = count > 0;
  list.scrollTop = 0;
});
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.target.matches('.country-picker input[type=search]')) event.preventDefault();
});
document.addEventListener('change', ({target}) => {
  if (!target.matches('.country-picker input[type=checkbox]')) return;
  renderSelectedCountries(target.closest('.country-picker'));
});
document.addEventListener('click', ({target}) => {
  const button = target.closest('[data-remove-country]');
  if (!button) return;
  const picker = button.closest('.country-picker');
  const input = [...picker.querySelectorAll('input:checked')].find(i => i.value === button.dataset.removeCountry);
  if (input) input.click();
  picker.querySelector('input[type=search]').focus();
});

const diagnosticScope = 'These checks cover knocknock only. They do not test your router, firewall, reverse proxy or the application itself.';
function domainReport(report, app) {
  const rows = report.addresses.map(a=>{
    const verdict = !a.total ? 'No apps configured' : !a.allowed ? 'BLOCK' : a.allowed===a.total ? 'ALLOW' : 'MIXED';
    return row(a.ip, [countryLabel(a.country),verdict,a.allowed+' of '+a.total+' allowed'].join(' · '),
      btn('Details','checkAddress',a.ip));
  }).join('');
  modal('Domain diagnostics',row(report.name, report.host + ' · ' + report.status + ' · ' + report.mode) +
    blank('Last lookup · ' + (when(report.checked) || 'Never') + ' · ' + (app==='*'?'All apps':app)) +
    blank('Results include all grants for each IP, even when this domain grants no access.') +
    (rows || blank('No current addresses to check. Review the domain under Access and use Resolve now if enabled.')) +
    blank(diagnosticScope));
  dialog.querySelectorAll('[data-op="checkAddress"]').forEach(button=>{
    button.onclick = async event=>{
      event.stopPropagation();
      button.disabled = true;
      const ip = button.dataset.id;
      try {
        const result = await api('diagnose',{ip,app});
        if (!button.isConnected || !dialog.open) return;
        diagnosticResults(ip,result);
        const back = document.createElement('button');
        back.type = 'button';
        back.textContent = 'Back to addresses';
        back.onclick = () => domainReport(report,app);
        dialog.querySelector('.bar').after(back);
        dialog.scrollTop = 0;
      } catch(err) { problem(err); }
      finally { button.disabled = false; }
    };
  });
}
/** Group decisions by outcome and show grant sources without implying identity. */
function diagnosticResults(ip, result) {
  const apps = result.results || [result];
  const first = apps[0];
  if (!first) return modal('Application access', row(ip, countryLabel(result.country)) +
    blank('No configured applications. Add one in Apps or enter an application ID.') + blank(diagnosticScope));

  function checkLine(checked, title, detail, status, tone = '') {
    return '<div class="diag-check ' + tone + '">' +
      '<span class="diag-box" aria-hidden="true">' + (checked ? '✓' : '') + '</span>' +
      '<div><strong>' + esc(title) + '</strong><small>' + esc(detail) + '</small></div>' +
      '<b>' + esc(status) + '</b></div>';
  }
  function match(r) {
    const title = r.kind === 'ip' ? 'Deny IP · ' + r.name : 'Country policy';
    const scope = r.scope ? ' · ' + r.scope.slice(4) : '';
    const mode = !r.enforced ? 'Monitor only' : !r.blocks ? 'Enforced · ' + r.result :
      r.override ? 'Enforced · Overrides permanent and trusted allows' : 'Enforced';
    const detail = r.kind === 'country' && first.country ?
      r.detail.replace(/^[A-Z]{2}\b/, countryLabel(first.country)) : r.detail;
    return checkLine(true, title + scope, detail + ' · ' + mode,
      r.blocks ? 'BLOCK' : 'Matched', r.blocks ? 'fail' : '');
  }
  const globalRules = first.reasons.filter(r => r.kind === 'ip' && !r.scope);
  const country = first.reasons.find(r => r.kind === 'country');
  const countryMode = first.countryMode === 'off' ? 'Off' :
    (first.countryMode === 'allow' ? 'Allow list' : 'Deny list') +
    (first.countryMonitor ? ' · Monitor only' : ' · Enforced');
  const dnsMatches = [...new Set(apps.flatMap(a => a.domains.map(d =>
    [d.host,d.mode,d.owner].filter(Boolean).join(' · '))))];
  const mixedTrust = apps.some(a => a.domains.some(d=>d.mode==='trusted')) &&
    apps.some(a => !a.domains.some(d=>d.mode==='trusted'));
  const globalMatch = r => mixedTrust && r.enforced && !r.override && !first.permanent ?
    checkLine(true,r.name,'Enforced · See individual application results','Matched') : match(r);
  const checks = checkLine(first.permanent, 'Permanent IP allow',
    first.permanent ? 'IP or CIDR matched' : 'No matching address or range',
    first.permanent ? 'Matched' : 'No match', first.permanent ? 'pass' : '') +
    checkLine(!!dnsMatches.length,'Domain name allow',dnsMatches.join(' / ') || 'No matching DNS address',
      dnsMatches.length ? 'Matched' : 'No match') +
    (globalRules.map(globalMatch).join('') || checkLine(false, 'Deny IP', 'All-app rules', 'No match')) +
    (country ? globalMatch(country) : checkLine(false, 'Country policy', countryMode,
      first.countryMode === 'off' ? 'Off' : 'No match')) +
    checkLine(first.paused, 'Emergency pause', 'All applications', first.paused ? 'BLOCK' : 'Off',
      first.paused ? 'fail' : '');

  // A trusted domain may bypass a global rule for only a subset of applications.
  const universal = r => r.blocks && (!mixedTrust || r.override);
  const blockers = globalRules.filter(universal).map(r => 'IP rule “' + r.name + '”');
  if (country && universal(country)) blockers.push('Country policy');
  if (first.paused) blockers.push('Emergency pause');
  const hasAccessSource = a => a.permanent || a.users.length || a.keys.length || a.domains.some(d=>d.mode!=='monitor');
  const relevant = apps.filter(a => hasAccessSource(a) || a.reasons.some(r => r.scope || r.blocks));
  function application(a) {
    const grants = [];
    if (a.permanent) grants.push('Permanent IP allow');
    for (const d of a.domains) if (d.mode!=='monitor')
      grants.push(['DNS',d.name,d.host,d.owner].filter(Boolean).join(' · '));
    for (const name of a.users) grants.push('Portal user · ' + name);
    for (const name of a.keys) grants.push('API key · ' + name);
    const scoped = a.reasons.filter(r => r.scope || (mixedTrust && r.enforced && !r.override));
    return '<article class="diag-app"><header><h4>' + esc(a.name) + '</h4>' +
      (a.name === a.slug ? '' : '<small>' + esc(a.slug) + '</small>') + '</header>' +
      scoped.map(match).join('') +
      checkLine(!!grants.length, 'Access source', grants.join(' / ') || 'No active grant',
        grants.length ? 'Present' : 'Missing', grants.length ? 'pass' : 'fail') +
      '<div class="diag-summary ' + (a.allowed ? 'pass' : 'fail') + '">Result · ' +
      (a.allowed ? 'ALLOW' : 'BLOCK') + '</div></article>';
  }
  const allowed = apps.filter(a => a.allowed).length;
  const verdict = !allowed ? 'BLOCK' : allowed === apps.length ? 'ALLOW' : 'MIXED';
  const noGrant = apps.length - relevant.length;
  let access = '';
  let summary = allowed + ' of ' + apps.length + ' allowed';
  if (blockers.length) {
    summary = blockers.join(' · ') + '. This IP is blocked for every application.';
  } else if (!relevant.length) {
    summary = 'Network checks passed. No permanent allow or active grant for ' +
      (apps.length === 1 ? first.name : 'any checked application') + ' at this IP.';
  } else {
    access = '<h3>Applications and grants</h3>' +
      blank('Grants apply to this IP. Anyone sharing it can reach an allowed app’s sign-in page.') +
      relevant.map(application).join('') +
      (noGrant ? blank('Blocked without an active grant · ' +
        apps.filter(a => !relevant.includes(a)).map(a => a.name).join(', ')) : '');
  }
  modal('Network diagnostics', '<div class="diagnostics">' +
    row(ip, 'Country · ' + countryLabel(result.country)) +
    '<h3>Network checks</h3>' + blank('A checkmark means the condition matched. Only BLOCK prevents access.') +
    '<div class="diag-app">' + checks + '</div>' + access +
    '<div class="diag-app"><div class="diag-summary ' + (allowed === apps.length ? 'pass' : 'fail') +
    '"><strong>Result · ' + verdict + '</strong><div>' + esc(summary) + '</div></div></div>' +
    blank(diagnosticScope) + '</div>');
}
// #endregion

// #region Administration panels
/** Mirror ForwardAuth for a protected app. The separate management listener stays LAN-only. */
function accessGuide() {
  const steps = [
    ['Valid request from Traefik?', 'Check the proxy, client IP and protected application route.', 'No → Deny'],
    ['Emergency pause on?', 'Pause stops every grant, including permanent networks.', 'Yes → Deny'],
    ['Which allows match?', 'Check permanent IPs and CIDRs, then active DNS records for this app. Permanent and trusted DNS matches get priority.', 'Continue ↓'],
    ['Does an enforced deny apply?', 'Check IP, network and country rules. Only an override can block a permanent or trusted match. Monitor rules never block.', 'Yes → Deny'],
    ['Is there a grant for this IP and app?', 'Check permanent allows, standard or trusted DNS, active API keys and live browser grants. Monitor-only domains grant nothing.', 'No → Deny'],
  ];
  return '<details class="access-guide"><summary>How access works · Decision order</summary>' +
    '<p>Traefik asks Knocknock about each protected request. Follow the arrows until a decision is reached.</p>' +
    '<ol>' + steps.map(([title, detail, exit], index) =>
      '<li><span aria-hidden="true">' + (index + 1) + '</span><div><strong>' + esc(title) +
      '</strong><br><small>' + esc(detail) + '</small></div><b>' + esc(exit) + '</b></li>').join('') +
    '<li><span aria-hidden="true">✓</span><div><strong>Allow through to the app</strong><br>' +
    '<small>The application still applies its own sign-in rules.</small></div></li></ol>' +
    '<p>Use Settings → Network diagnostics to check a specific IP or domain. ' +
    'Administrator sign-in uses separate private network checks.</p></details>';
}

/** Keep overlapping grants distinct so an operator can remove one source at a time. */
function allowRows(d) {
  return d.activeIPs.map(ip => row(ip, 'Permanent allow · All applications', 'Read-only')).join('') +
    (d.activeAllows.length
      ? blank('Unexpired grants are shown even while paused or blocked. Other grants can still allow the same IP.') +
        d.activeAllows.map(x => row(x.ip + ' · ' + x.kind + ' · ' +
          (x.kind === 'Browser' ? '' : (x.owner || 'Independent') + ' · ') + x.name,
          x.apps.join(', ') + ' · Expires ' + when(x.until),
          x.permanent ? 'Permanent network' : btn('Revoke', 'revokeAllow', x.ref, 'danger'))).join('')
      : blank('No temporary grants.'));
}

/** Keep stored event codes stable and give older records readable titles too. */
const auditTitles = {
  portalDenied: 'Knock portal blocked by a rule', denialSettings: 'Portal response settings updated',
  saveDenial: 'Custom denial page saved', deleteDenial: 'Custom denial page deleted',
  auditSettings: 'Audit retention settings updated', auditCleared: 'Audit history cleared',
  loginFailed: 'Administrator password sign-in failed',
  adminSignInPasskeyFailed: 'Administrator passkey sign-in failed',
  enrollFailed: 'Browser enrollment denied', knockFailed: 'Remembered browser authorization denied',
  signInPasskeyFailed: 'Browser passkey sign-in failed', apiRenewFailed: 'API renewal denied',
  setup: 'Administrator account created', login: 'Administrator signed in',
  logout: 'Administrator signed out', credentials: 'Administrator credentials updated',
  adminPasswordReset: 'Administrator password reset through recovery',
  adminPasswordAndMfaReset: 'Administrator password and MFA reset through recovery',
  adminRegisterOptions: 'Administrator started passkey enrollment',
  adminRegisterPasskey: 'Administrator added a passkey',
  adminSignInPasskey: 'Administrator signed in with a passkey',
  removeAdminPasskey: 'Administrator removed a passkey',
  passkeyMfa: 'Administrator changed passkey verification',
  mfaConfirm: 'Administrator enabled authenticator MFA',
  enroll: 'Invitation accepted and network access granted',
  knock: 'Remembered browser authorized a network',
  apiRenew: 'API key authorized a network',
  deviceCommand: 'Device command changed', commandSent: 'Device command sent',
  signInPasskey: 'Browser restored with a passkey · Knock still required',
  registerPasskey: 'Browser passkey created', removePasskey: 'Browser passkey removed',
  forget: 'Browser enrollment removed', disconnect: 'Browser network access stopped',
  revokeAllow: 'Network grant revoked', device: 'Device revoked',
  revokePasskey: 'Passkey and device revoked', pause: 'Protected access paused',
  resume: 'Protected access resumed', access: 'Permanent allows or limits updated',
  invite: 'Invitation issued', cancel: 'Invitation canceled', copyInvite: 'Invitation link retrieved',
  approve: 'Access request approved', approveNew: 'Request approved and user created',
  reject: 'Access request rejected', requestGate: 'Registration secret settings updated',
  user: 'User settings saved', deleteUser: 'User deleted', app: 'Application saved',
  deleteApp: 'Application deleted', key: 'API key issued', editKey: 'API key updated', editDevice: 'Device updated',
  revoke: 'API key revoked', domain: 'Domain rule saved', removeDomain: 'Domain rule removed',
  dnsSettings: 'DNS settings updated', block: 'Network rule saved', removeBlock: 'Network rule removed',
  setOverride: 'Network override changed', setEnforcement: 'Rule enforcement changed',
  countryPolicy: 'Country rules updated', geoConfig: 'Country database settings saved',
  geoUpload: 'Country database uploaded', geoUpdate: 'Country database updated',
  settings: 'Portal settings saved', saveIcons: 'Portal icons saved', defaultIcon: 'Default icon restored',
};

/** The requesting IP may differ from a revoked grant. Never infer device identity from an IP. */
function auditRow(x) {
  const title = Object.hasOwn(auditTitles, x.event) ? auditTitles[x.event] : x.event;
  const details = [
    when(x.at),
    x.ip === 'system' ? 'System task' :
      x.ip && (x.grantIp === x.ip ? 'Client and grant IP ' : 'Client IP ') + x.ip,
    x.actor && 'Administrator ' + x.actor,
    x.device && 'Device ' + x.device,
    x.method,
    x.passkey && 'Passkey ' + x.passkey,
    x.grantIp && x.grantIp !== x.ip && 'Grant IP ' + x.grantIp,
    x.previousAt && 'Previous renewal ' + when(x.previousAt),
    x.gapMs > 0 && 'Check-in gap ' + elapsed(x.gapMs / 1000),
    x.previousIp && x.previousIp !== x.ip && 'Previous IP ' + x.previousIp,
    x.until && (x.event === 'signInPasskey' ? 'Remembered until ' : 'Expires ') + when(x.until),
  ];
  return row(title + (x.who ? ' · ' + x.who : ''), details.filter(Boolean).join(' · '));
}

let auditFilters = {}, auditPage = 1;

/** Interpret both selected days in the browser's timezone, including daylight saving transitions. */
function auditParams(filters) {
  const { start, end, ...query } = filters;
  if (start) query.from = new Date(start + 'T00:00:00').getTime();
  if (end) {
    const date = new Date(end + 'T00:00:00');
    query.to = date.setDate(date.getDate() + 1);
  }
  return query;
}

function auditControls(d) {
  const a = d.auditSettings;
  return section('Audit & retention',
    blank('Events are removed when either limit is reached. Lower limits apply immediately.') +
    form('auditSettings', grid(
      number('Maximum events', 'limit', a.limit, 100, 50000),
      number('Retention days', 'days', a.days, 1, 3650),
      number('Events per page', 'pageSize', a.pageSize, 10, 200)) +
      select('Successful API renewals', 'renewalMode', !a.renewals ? 'off' : a.debugRenewals ? 'debug' : 'major', {
        major:'Major events only', debug:'Debug · every renewal', off:'Off',
      }) + blank('Major events include first access, address changes, expired grants, device restarts and check-ins resuming at least 10 minutes late.') +
      toggle('Record failed sign-ins and renewals', 'failures', a.failures), 'Save audit settings') +
    '<details><summary>Delete all retained events</summary>' +
      blank('Export any records you need first. Only a record of this action will remain.') +
      form('clearAudit', field('Type CLEAR to confirm', 'confirm', '', 'text',
        'required pattern="CLEAR" autocomplete="off"') + password('Current password', 'current') +
        (d.mfa ? code(true) : ''), 'Clear audit history') + '</details>');
}

function auditResults(result) {
  const f = auditFilters;
  const types = { '': 'All events' };
  for (const key of new Set([...result.events, f.event])) {
    if (key) types[esc(key)] = esc(Object.hasOwn(auditTitles, key) ? auditTitles[key] : key);
  }
  const nav = '<div class="actions">' +
    (result.page > 1 ? btn('Previous', 'auditPage', result.page - 1) : '') +
    '<strong>Page ' + result.page + ' of ' + result.pages + '</strong>' +
    (result.page < result.pages ? btn('Next', 'auditPage', result.page + 1) : '') + '</div>';
  return form('auditFilter',
    field('Search by name, device, passkey or IP', 'search', f.search, 'search', 'maxlength="128"') +
    grid(select('Event type', 'event', f.event, types),
      select('Authentication', 'outcome', f.outcome, {
        '': 'All activity', success: 'Successful', failed: 'Failed',
      }),
      field('From', 'start', f.start, 'date'), field('Through', 'end', f.end, 'date')) +
    btn('Reset filters', 'auditReset'), 'Apply filters') +
    row(result.count + ' matching · ' + result.total + ' retained',
      result.oldest ? 'Oldest retained event · ' + when(result.oldest) : 'No stored events',
      result.count ? btn('Export CSV', 'auditExport', 'csv') + btn('Export JSON', 'auditExport', 'json') : '') +
    nav + (result.rows.map(auditRow).join('') || blank('No matching events.')) +
    (result.rows.length > 10 ? nav : '');
}

/** Quote all columns and neutralize spreadsheet formulas in user-controlled labels. */
function auditCsv(rows) {
  const fields = ['at', 'event', 'outcome', 'who', 'actor', 'ip', 'device', 'method',
    'passkey', 'grantIp', 'previousIp', 'until', 'previousAt', 'gapMs'];
  const quote = value => {
    const text = String(value ?? '');
    return '"' + (/^\s*[=+@-]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
  };
  return [fields.join(','), ...rows.map(x => fields.map(k =>
    quote((k === 'at' || k === 'until' || k === 'previousAt') && x[k] ? new Date(x[k]).toISOString() : x[k])
  ).join(','))].join('\r\n');
}

async function downloadAudit(format) {
  const { rows } = await api('auditExport', auditParams(auditFilters));
  const csv = format === 'csv';
  const file = new Blob([csv ? auditCsv(rows) : JSON.stringify(rows, null, 2)], {
    type: csv ? 'text/csv;charset=utf-8' : 'application/json',
  });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = 'knocknock-audit-' + new Date().toISOString().slice(0, 10) + '.' + format;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

/** Render the selected tab and keep the settings subpages mounted together. */
function panel(d) {
  const user = (uid) => d.users.find((x) => x.id === uid)?.name || 'Unknown';
  const active = d.users.filter(
    (u) => u.grant?.until > Date.now() && d.devices.some((x) => x.id === u.grant.device),
  );
  const audit = (n) =>
    d.audit
      .slice(0, n)
      .map(auditRow)
      .join('');
  switch (tab) {
    case 'Overview': {
      const subnets = d.activeIPs.filter(ip => ip.includes('/') && !ip.endsWith(ip.includes(':') ? '/128' : '/32')).length;
      const serviceIPs = new Set(d.activeAllows.filter(entry => entry.kind !== 'Browser').map(entry => entry.ip));
      const counts = (...items) => grid(...items.map(([label, count]) =>
        section(label, '<div class="count">' + count + '</div>')));
      return (
        counts(
          ['Users', d.users.length],
          ['Remembered devices', d.devices.length],
          ['Active user IPs', new Set(active.map(u => u.grant.ip)).size],
        ) +
        counts(
          ['Permanent subnets', subnets],
          ['Permanent IPs', d.activeIPs.length - subnets],
          ['API and DNS IPs', serviceIPs.size],
        ) +
        buildPanel(d.build) +
        managementPanel(d) +
        (!d.apps.length
          ? section(
              'Start with your first application',
              blank('Choose the scope used by Traefik, then create a user and issue an invitation.') +
                btn('Add application', 'editApp', '', 'primary'),
            )
          : '') +
        section(
          'Active portal access',
          active
            .map((u) =>
              row(
                u.name,
                u.grant.ip + ' · until ' + when(u.grant.until),
                btn('Disconnect', 'disconnect', u.id),
              ),
            )
            .join('') || blank('No active user grants.'),
        ) +
        section('Recent activity', audit(6))
      );
    }
    case 'Requests':
      return section('Pending review',blank('Requests expire after 24 hours. Verify the requester independently. For a new contact, create a user first.')+
        (d.requests.map(q=>row(q.ref+' · '+q.email,[d.users.some(u=>u.email?.toLowerCase()===q.email)?'Email on file':'Unknown email',q.ip,when(q.at),q.device,q.message,...(q.related||[]).map(x=>x.ref+" · "+x.ip)].filter(Boolean).join(' · '),
          btn('Review','review',q.ref)+btn('Reject','reject',q.ref,'danger'))).join('')||blank('No pending requests.')));
    case 'Users':
      return (
        section(
          'Portal users',
          btn('New user', 'editUser', '', 'primary') +
            d.users
              .map((u) =>
                row(
                  u.name + (u.enabled ? '' : ' · disabled'),
                  u.apps.join(', ') + ' · ' + (u.hasPin ? 'PIN set' : 'User chooses PIN') + ' · ' + u.policy,
                  btn('Edit', 'editUser', u.id) +
                    btn('Preview home', 'preview', u.id) +
                    (u.enabled ? invitationButtons(d, u) : '') +
                    btn('Delete', 'deleteUser', u.id, 'danger'),
                ) + linkedAccess(u,d,true),
              )
              .join(''),
        ) +
        section(
          'Outstanding links',
          d.invites
            .map((x) =>
              row(
                user(x.uid),
                'Expires ' +
                  when(x.until) +
                  (x.recoverable ? '' : ' · Legacy link. Replace it to enable copying.'),
                btn('Cancel link', 'cancel', x.id),
              ),
            )
            .join('') || blank('No pending invitations.'),
        )
      );
    case 'Apps':
      return section(
        'Application launcher',
        blank(
          'Hiding a tile does not revoke access. Remove a user’s permission to deny their portal grant.',
        ) +
          btn('Add application', 'editApp', '', 'primary') +
          d.apps
            .map((a) =>
              row(
                a.name,
                a.slug + ' · ' + a.url,
                btn('Edit', 'editApp', a.id) + btn('Delete', 'deleteApp', a.id, 'danger'),
                icon(a.name, a.icon),
              ),
            )
            .join(''),
      );
    case 'Devices':
      return section('IoT devices', '<div class="actions">' + btn('Add IoT device', 'newDevice') +
        btn('Install firmware','firmware','factory') + btn('Update via USB','firmware','update') + '</div>' +
        blank('Changes arrive at the next successful check-in. Sleeping devices wake at least 20 minutes before access expires. Overdue means 10 minutes late. Commands expire one hour after the expected check-in or one hour after queuing, whichever is later. Sent means issued at check-in, without confirmation from the board.') +
        (d.keys.filter(k => k.companion).map(companionCard).join('') ||
          blank('Devices appear after their first successful check-in with firmware 0.3.1 or later.'))) +
        section(
        'Remembered browsers',
        d.devices
          .map((x) =>
            row(
              user(x.uid) + ' · ' + x.name,
              x.ip + ' · last used ' + when(x.last) + ' · expires ' + when(x.until),
              btn('Revoke', 'device', x.id, 'danger'),
            ),
          )
          .join('') || blank('No enrolled devices.'),
      );
    case 'API keys':
      return section(
        'Automation keys',
        blank('Keys can be independent or inherit a user’s permissions. Each key keeps its own address.') +
          '<label>API destination<input readonly value="' + esc(knockUrl()) + '"></label>' +
          '<div class="actions key-actions">' + btn('New key', 'newKey', '', 'primary') + btn('Add IoT device', 'newDevice') + '</div>' +
          d.keys.map(keyRow).join(''),
      );
    case 'Access': {
      const p = d.countryPolicy || {};
      return (
        section(
          'Active allows and limits',
          allowRows(d) +
            blank(
              'Hours · ' +
                d.effective.authorization_hours +
                ' / Failed attempts · ' +
                d.effective.max_failed_attempts +
                ' / Window · ' +
                d.effective.lockout_minutes +
                ' min',
            ),
        ) +
        '<h1>Access Rules</h1>' +
        accessGuide() +
        section(
          'Allow · Permanent IPs and networks',
          blank(
            'These addresses can reach every app without a knock. They take priority over denies unless a rule explicitly overrides permanent allows. Environment settings take priority over saved values.',
          ) +
            form(
              'access',
              '<label>Permanent addresses and CIDRs<textarea name="ips" rows="4">' +
                esc(d.ips.join('\n')) +
                '</textarea></label>' +
                grid(
                  number('Grant hours', 'hours', d.settings.authorization_hours, 1, 720),
                  number('API failure limit', 'limit', d.settings.max_failed_attempts, 1, 100),
                  number('API lockout minutes', 'lock', d.settings.lockout_minutes, 1, 1440),
                ),
              'Save access policy',
            ),
        ) +
        domainsSection(d) +
        section('Deny · IPs and networks',
          blank('Enforced rules block matching traffic, including temporary grants. Permanent allows take priority unless Override is on. Monitoring shows matches in diagnostics without blocking.') +
          '<div class="actions">' + btn('Block IP or CIDR', 'newBlock', '', 'primary') +
          btn('Import list', 'importBlock') + '</div>' +
          (d.blocks.map(networkRow).join('') || blank('No deny rules configured.'))) +
        section('Country rules',blank('Applies to the portal, API and all protected apps. Manage the country database in Settings. Disabled policies have no effect.')+
          form('countryPolicy',select('Policy','mode',p.mode||'off',{off:'Disabled',allow:'Allow only selected countries',deny:'Block selected countries'})+
          responseFields(d, p) +
          countryPicker(p.countries || ['CA'])+
          toggle('Block unknown locations','unknown',p.unknown??true)+enforcement(!p.monitor && !!p.mode, 'country rules')+
          toggle('Override permanent allows','override',p.override),'Save country policy'))
      );
    }
    case 'Settings': {
      const g = d.geo;
      const pages = {
        'Appearance': section(
          'Appearance and enrollment',
          form(
            'settings',
            portalSettings(d.brand, d.url, d.days, d.daysMax) +
              field('Welcome message', 'message', d.brand.message) +
              field('Footer', 'footer', d.brand.footer) +
              select('Portal theme', 'theme', d.brand.theme, { auto: 'Follow browser', dark: 'Dark', light: 'Light' }) +
              blank('Choose a preset or customise each palette. Save portal settings to publish both. A background image covers the page colour.') +
              paletteEditor(d.brand, 'light') + paletteEditor(d.brand, 'dark') +
              grid(
                assetField('Logo', 'logo', d.brand.logo),
                assetField('Background', 'background', d.brand.background),
              ) +
              '<p>PNG, JPEG or WebP up to 250 KB. Update router and DNS separately for URL changes.</p>',
            'Save portal settings',
          ),
        ) + section('Browser and home screen icon',
          '<div class="row"><img class="mark" alt="Current icon" src="/icon-192.png">' +
          (d.brand.logo ? btn('Use saved portal logo','useLogo') : '') + '</div>' +
          form('saveIcons', '<label>PNG, JPEG or WebP (512 px recommended)<input type="file" name="iconFile" accept="image/png,image/jpeg,image/webp" required></label>', 'Save icon') +
          '<details><summary>Reset icon</summary>' + btn('Restore default icon','defaultIcon') + '</details>',
        ),
        'Security': section('Registration Secret',
          form('requestGate', toggle('Accept requests, including unknown addresses', 'enabled', d.requestGate.enabled) +
            field('Challenge shown to visitors', 'prompt', d.requestGate.prompt || 'What is our shared word?') +
            field('Answer (blank keeps current answer)', 'answer', '', 'password', 'autocomplete="new-password"'),
          'Save form')) + denialSettings(d) + auditControls(d),
        'Network diagnostics': diagnosticForm(d),
        'DNS': dnsSettings(d.dns),
        'Country database': section('Country database · GeoLite2',row(g.build?'Database installed '+when(g.build):'No database installed',
        (g.error?'Update failed · ':'')+'Last attempt '+when(g.last),btn('Update now','geoUpdate'))+
        form('geoConfig',grid(field('MaxMind account ID','account',g.account),field('License key (blank keeps saved key)','secret','','password','autocomplete="new-password"'))+
          toggle('Check for a new database daily','automatic',g.automatic),'Save credentials')+
        form('uploadGeo','<label>GeoLite2 Country CSV ZIP<input required type="file" name="database" accept=".zip"></label>','Install database')),
        'Credentials': section('Passkeys (' + d.adminPasskeys.length + ')',
          '<p>Use a passkey instead of your administrator name and password. ' +
          'Your private network restrictions and authenticator settings still apply.</p>' +
          '<p>Adding or removing a passkey signs out other administrator sessions.</p>' +
          (d.adminPasskeys.map(k => '<details><summary>' + esc(k.label) + '</summary>' +
            '<p>Created ' + esc(when(k.created)) + ' · ' +
            (k.last ? 'Last used ' + esc(when(k.last)) : 'Never used') + '</p>' +
            form('removeAdminPasskey', password('Current password', 'current') +
              (d.mfa ? code(true) : ''), 'Remove administrator passkey', k.ref) +
            '</details>').join('') || blank('No administrator passkeys registered.')) +
          '<h3>Add a passkey</h3>' + (supportsPasskeys()
            ? form('adminRegisterPasskey',
                field('Passkey name', 'label', '', 'text', 'required maxlength="50"') +
                password('Current password', 'current') + (d.mfa ? code(true) : ''),
                'Create administrator passkey')
            : blank('Use a browser with passkey support to register a passkey.'))) +
        section('Username and password',
          '<p>Changing your password removes all administrator passkeys.</p>' +
          form(
            'credentials',
            field('Username', 'username', d.username, 'text', 'required') +
              password('Current password', 'current') +
              password('New password (optional)', 'password', '') +
              (d.mfa ? code(true) + '<details><summary>Disable authenticator</summary>' +
                toggle('Disable when saving credentials', 'disable', false) + '</details>' : ''),
            'Save credentials',
          ),
        ) +
        section('Authenticator', d.mfa
          ? blank('Authenticator enabled.') +
              form('passkeyMfa', passkeyPolicy(d.requiresPasskeyCode) +
                blank('Saving signs out other administrator sessions and invalidates pending recovery keys.') +
                password('Current password', 'current') + code(true), 'Save passkey policy')
          : blank('Add a time-based code to password sign-in and choose whether passkeys need one too.') +
              form('mfaStart', password('Current password', 'current'), 'Show setup QR code')),
      };
      if (typeof settingsPage !== 'string' || !Object.hasOwn(pages, settingsPage)) settingsPage = 'Appearance';
      return menuToggle('settings-sections', settingsPage) +
        '<nav id="settings-sections" class="settings-menu admin-menu" aria-label="Settings sections">' +
        Object.keys(pages).map(label => btn(label, 'settingPage', label, label === settingsPage ? 'active' : '')).join('') +
        '</nav>' + Object.entries(pages).map(([label, content]) =>
          '<div data-setting="' + label + '"' + (label === settingsPage ? '' : ' hidden') + '>' + content + '</div>').join('');
    }
    case 'Audit':
      return section('Audit history',
        '<details><summary>Why do several devices show the same IP?</summary>' +
        blank('Client IP is the last address forwarded by the trusted Traefik proxy. A router using hairpin NAT or another proxy can make several devices appear at one address. Compare Overview → Proxy and management health with your device’s IP.') +
        blank('Grant IP is the address affected by the action. Devices sharing that IP can share access. Device names are enrollment labels. Older events may have fewer details.') +
        '</details>' + (d.history ? auditResults(d.history) : blank('Unable to load audit history.')));
  }
}
/** Offer copying only when the existing link is recoverable. */
function invitationButtons(d, u) {
  const pending = d.invites.find((x) => x.uid === u.id && x.until > Date.now());
  if (!pending) return btn('Invite', 'invite', u.id);
  return (
    (pending.recoverable ? btn('Copy link', 'copyInvite', pending.id) : '') +
    btn('Replace link', 'invite', u.id)
  );
}
/** Fall back to selectable text if clipboard access is unavailable. */
async function copyLink(value) {
  try {
    await navigator.clipboard.writeText(value);
    notice('Invitation link copied');
  } catch {
    modal(
      'Copy invitation link',
      '<p>Copy the selected link manually. Its expiry is unchanged.</p><textarea readonly rows="4">' +
        esc(value) +
        '</textarea>',
    );
    dialog.querySelector('textarea').select();
  }
}
/** Mobile disclosures use the same section buttons as the desktop navigation. */
function menuToggle(id, label) {
  return '<button type="button" class="menu-toggle" aria-expanded="false" aria-controls="' + id +
    '"><span>' + esc(label) + '</span></button>';
}

function closeMenu(toggle, focus = false) {
  toggle.setAttribute('aria-expanded', 'false');
  document.getElementById(toggle.getAttribute('aria-controls')).classList.remove('expanded');
  if (focus) toggle.focus();
}

// Close on selection, outside click, Escape or a switch back to desktop layout.
function dismissMenus(focus = false) {
  for (const toggle of root.querySelectorAll('.menu-toggle[aria-expanded="true"]'))
    closeMenu(toggle, focus);
}

document.addEventListener('click', event => {
  const toggle = event.target.closest('.menu-toggle');
  const open = toggle?.getAttribute('aria-expanded') === 'true';
  dismissMenus(!!event.target.closest('.admin-menu button'));
  if (!toggle || open) return;
  toggle.setAttribute('aria-expanded', 'true');
  document.getElementById(toggle.getAttribute('aria-controls')).classList.add('expanded');
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') dismissMenus(true);
});
window.matchMedia?.('(max-width: 800px)').addEventListener('change', () => dismissMenus());

/** Render navigation, pause state and the selected management view. */
function admin(d) {
  const actions =
    (d.paused
      ? btn('Resume access', 'resume', '', 'primary')
      : btn('Pause all access', 'pause', '', 'emergency')) +
    btn('Refresh', 'refresh') + btn('Sign out', 'logout');
  root.innerHTML =
    '<header class="admin-header">' + brand(d.brand) +
    '<div class="actions"><small>Administration</small>' + actions + '</div>' +
    menuToggle('admin-sections', 'Menu') + '</header><main>' +
    (d.paused
      ? '<div class="paused" role="alert"><strong>All protected access is paused</strong><br>Permanent IPs, domains, user grants and API keys are blocked. Administration remains available.</div>'
      : '') +
    '<nav id="admin-sections" class="admin-menu" aria-label="Administration">' +
    tabs.map((t) => btn(t==='Requests'&&d.requests.length?t+' ('+d.requests.length+')':t, 'tab', t, t === tab ? 'active' : '')).join('') +
    '<div class="menu-actions">' + actions + '</div>' +
    '</nav><h1>' +
    tab +
    '</h1>' +
    (d.auditWarning ? blank('Audit storage reported an error. Check disk space and permissions.') : '') +
    panel(d) +
    '</main>';
  rememberPage();
  root.querySelectorAll('.palette').forEach(previewPalette);
  root.querySelectorAll('.country-picker').forEach(renderSelectedCountries);
  if (tab === 'Overview' && d.build) void updateStatus();
}
// #endregion

// #region Refresh and file handling
/** Fetch a fresh response model and render the appropriate portal and session state. */
async function refresh() {
  current = await api('state', invite ? { invite } : {});
  const b = current.data?.brand || current.brand || { ...fallback, pageTitle: current.pageTitle };
  style(b);
  if (current.admin) {
    if (current.data) {
      if (tab === 'Audit') {
        const state = current;
        const result = await api('auditPage', { ...auditParams(auditFilters), page: auditPage });
        if (current !== state || tab !== 'Audit') return;
        state.data.history = result;
        auditPage = result.page;
      }
      admin(current.data);
    } else {
      tab = 'Overview';
      settingsPage = 'Appearance';
      history.replaceState(null, '');
      auditFilters = {};
      auditPage = 1;
      adminGate(current);
    }
  } else portal(current);
}
// Refresh the public palette on return without replacing an in-progress PIN or request form.
document.addEventListener('visibilitychange', async () => {
  const page = current;
  if (document.visibilityState !== 'visible' || !page?.brand || page.admin) return;
  try {
    const state = await api('state');
    if (current !== page || !state.brand) return;
    page.brand = state.brand;
    style(page.brand);
  } catch {
    // Keep the last good palette if the browser is offline.
  }
});
/** Show failures near the submitting form when possible. */
function problem(e, form) {
  const el = form?.querySelector('.error') || dialog.querySelector('.error');
  if (el && el.isConnected) el.textContent = e.message;
  else notice(e.message);
}
/** Fit artwork into square canvases and save all PNG sizes together. */
async function saveIcon(file) {
  const image = await createImageBitmap(file);
  try {
    const scale = Math.max(image.width, image.height);
    const icons = {};
    for (const size of [16,32,180,192,512]) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const w = size * image.width / scale, h = size * image.height / scale;
      canvas.getContext('2d').drawImage(image, (size-w)/2, (size-h)/2, w, h);
      icons[size] = canvas.toDataURL('image/png').split(',')[1];
    }
    await api('saveIcons', { icons });
    return location.reload();
  } finally { image.close(); }
}
/** Keep the saved asset unless a replacement or explicit removal was requested. */
async function imageData(fd, k, previous = '') {
  const file = fd.get(k);
  if (!file?.size) return fd.has('clear' + k) ? '' : previous;
  if (file.size > 256000) throw Error('Choose an image under 250 KB.');
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(Error('Cannot read image'));
    r.readAsDataURL(file);
  });
}
// #endregion

// #region Delegated form and button events
document.addEventListener('change', async (event) => {
  const control = event.target;
  if (control.form?.dataset.action === 'block' && control.name === 'scope') {
    control.form.querySelector('.rule-response').hidden = control.value.startsWith('app:');
    return;
  }
  if (control.form?.dataset.action === 'diagnose' && control.name === 'domainId') {
    const ip = control.form.elements.ip;
    ip.disabled = !!control.value;
    ip.closest('label').hidden = ip.disabled;
    return;
  }
  if (control.form?.querySelector('.credential') && ['uid','inherit','never'].includes(control.name)) syncCredential(control.form);
  if (control.form?.dataset.action === 'diagnose' && control.name === 'app') {
    const custom = control.form.elements.customApp;
    custom.required = control.value === '?';
    custom.closest('div').hidden = !custom.required;
    return;
  }
  const id = control.dataset.rule;
  if (!id) return;
  const isOverride = control.name === 'override';
  const checked = control.checked;
  const rule = current.data?.blocks.find(r => r.id === id);
  if (isOverride && checked && !confirm('Enable override for ' + (rule?.name || 'this rule') +
      '? When enforced, this rule will block matching traffic even from permanently allowed addresses.')) {
    control.checked = false;
    return;
  }
  control.disabled = true;
  try {
    if (isOverride) {
      await api('setOverride', { id, override: checked });
      if (rule) rule.override = checked;
      notice(checked ? 'Override enabled' : 'Override disabled');
    } else {
      await api('setEnforcement', { id, monitor: !checked });
      if (rule) rule.monitor = !checked;
      notice(checked ? 'Rule is enforced' : 'Rule is monitoring');
    }
  } catch (err) {
    control.checked = !checked;
    problem(err);
  } finally {
    control.disabled = false;
  }
});
// Handle file uploads separately from ordinary JSON actions.
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target,
    fd = new FormData(f),
    action = f.dataset.action === 'login' && (f.selectedPasskey || e.submitter?.classList.contains('login-passkey'))
      ? 'adminSignInPasskey' : f.dataset.action,
    button = f.querySelector('button.primary'),
    passkeyButton = f.querySelector('.login-passkey');
  const needsCode = current.requiresPasskeyCode !== false;
  if (action === 'adminSignInPasskey' && needsCode && f.elements.code && !f.elements.code.reportValidity()) return;
  if (action === 'adminSignInPasskey' && !needsCode) fd.delete('code');
  if (f.dataset.action === 'login' || action === 'recoverAdmin') stopAdminAutofill();
  button.disabled = true;
  if (passkeyButton) passkeyButton.disabled = true;
  try {
    if (action === 'editDevice') return await saveCompanion(f,fd);
    if (action === 'deviceWifi') {
      const payload = await encryptNetwork(fd);
      if (!f.isConnected || !dialog.open) return;
      await api('deviceCommand', {id:f.dataset.id, command:'wifi-add', payload});
      f.reset();
      dialog.close();
      await refresh();
      return notice('Wi-Fi network queued for next check-in');
    }
    if (action === 'deviceDns') {
      await api('deviceCommand', {id:f.dataset.id, command:['dns', ...resolverValues(fd)].join(':')});
      dialog.close();
      await refresh();
      return notice('DNS test queued for next check-in');
    }
    if (action === 'provision') {
      const connect = f.querySelector('[data-op=connectBoard]');
      if (connect) connect.disabled = true;
      try { return await provision(f, fd); }
      finally { if (connect) connect.disabled = false; }
    }
    if (f.selectedPasskey) {
      const back = f.querySelector('.login-back');
      if (back) back.disabled = true;
      await api('adminSignInPasskey', { ...f.selectedPasskey, code: fd.get('code') });
      return await refresh();
    }
    if (action === 'saveIcons') {
      const file = fd.get('iconFile');
      if (file.size > 2000000 || !['image/png','image/jpeg','image/webp'].includes(file.type))
        throw Error('Choose a PNG, JPEG or WebP up to 2 MB.');
      return await saveIcon(file);
    }
    const b = action === 'adminSignInPasskey' ? { code: fd.get('code') } : Object.fromEntries(fd);
    if (action === 'auditFilter') {
      if (b.start && b.end && b.start > b.end) throw Error('Check the date range.');
      auditFilters = b;
      auditPage = 1;
      return await refresh();
    }
    if (action === 'clearAudit' && !confirm('Permanently delete all audit events?')) return;
    if (action === 'credentials' && fd.has('disable') &&
      !confirm('Disable administrator authenticator verification?')) return;
    if (action === 'removeAdminPasskey' &&
      !confirm('Remove this passkey and sign out other administrator sessions?')) return;
    if (['registerPasskey', 'signInPasskey', 'adminRegisterPasskey', 'adminSignInPasskey'].includes(action)) {
      if (action !== 'adminSignInPasskey') f.reset();
      try {
        return await usePasskey(action, b);
      } catch (err) {
        if (err.name === 'NotAllowedError')
          throw Error(current.admin
            ? 'Passkey request canceled or unavailable. Try again or use your password.'
            : 'Passkey request canceled or unavailable. Try again or use an invitation.');
        throw err;
      }
    }
    b.id = f.dataset.id;
    for (const input of f.querySelectorAll('input[type=number]')) b[input.name] = Number(input.value);
    if (action === 'auditSettings') {
      const old = current.data.auditSettings;
      if ((b.limit < old.limit || b.days < old.days) &&
        !confirm('Lowering retention can permanently delete older events. Apply these limits?')) return;
      b.failures = fd.has('failures');
      b.renewals = b.renewalMode !== 'off';
      b.debugRenewals = b.renewalMode === 'debug';
    }
    for (const k of ['enabled', 'disable', 'newTab', 'resetPin']) b[k] = fd.has(k);
    b.apps = fd.getAll('apps');
    if (['domain','key','editKey'].includes(action)) b.inherit = fd.has('inherit');
    if (action === 'domain') {
      b.never = fd.has('never');
      b.private = fd.has('private');
      if (!b.never) b.expires = new Date(b.expires).getTime();
    }
    if (action === 'enroll') b.invite = invite;
    if (action === 'access')
      b.settings = { authorization_hours: b.hours, max_failed_attempts: b.limit, lockout_minutes: b.lock };
    if (['settings', 'setup'].includes(action)) {
      const old = current.data?.brand || fallback;
      b.brand = {
        title: b.title,
        pageTitle: b.pageTitle,
        support: b.support,
        theme: b.theme || old.theme,
        accent: action === 'settings' ? fd.get((b.theme === 'dark' ? 'dark' : 'light') + '_accent') : old.accent,
        palettes: action === 'settings'
          ? { light: paletteValues(f, 'light'), dark: paletteValues(f, 'dark') } : undefined,
        message: b.message ?? 'Secure access to your applications',
        footer: b.footer || '',
        logo: await imageData(fd, 'logo', old.logo),
        background: await imageData(fd, 'background', old.background),
      };
      delete b.logo;
      delete b.background;
    }
    for(const k of ['override','monitor','automatic','verified','unknown']) b[k]=fd.has(k);
    if (action === 'countryPolicy') b.countries = fd.getAll('countries').join(',');
    if (action === 'denialSettings') b.audit = fd.has('audit');
    if (action === 'block' || action === 'countryPolicy') b.monitor = !fd.has('enforced');
    if (action === 'block' && fd.get('hours') === '') delete b.hours;
    if(action==='uploadGeo'){
      const response=await fetch('/country',{method:'POST',headers:{'x-knock-ui':'1'},body:fd.get('database')});
      if(!response.ok)throw Error((await response.json()).error);
      await refresh();return notice('Database installed');
    }
    if (['approve', 'approveNew'].includes(action) && !b.verified)
      throw Error('Verify the requester independently before approving.');
    if(action==='block'&&fd.get('file')?.size){
      if(fd.get('file').size>600000)throw Error('Choose a file under 600 KB');
      b.entries+='\n'+await fd.get('file').text();
    }
    if (action === 'app') b.icon = f.picked;
    if (action === 'recoverAdmin') {
      if (b.password !== b.confirmPassword) throw Error('Passwords must match');
      const result = await api(action, b);
      f.reset();
      f.closest('details').open = false;
      await refresh();
      const login = root.querySelector('form[data-action="login"]');
      login.reset();
      login.elements.username.value = result.username;
      login.elements.password.focus();
      modal('Password reset', blank(result.resetMfa
        ? 'Sign in with the new password, then re-enable MFA in Settings → Credentials → Authenticator.'
        : 'Sign in with the new password and your authenticator code if enabled.'));
      return;
    }
    if (action === 'diagnose') {
      if (!b.domainId) b.ip = b.ip.trim();
      if (b.app === '?') b.app = b.customApp.trim();
    }
    const r = await api(action, b);
    if (action === 'clearAudit') {
      auditFilters = {};
      auditPage = 1;
    }
    if(action==='request'){
      f.reset();return modal('Request received',row(r.ref,'Share this reference with your administrator. It expires in 24 hours and grants no access.'));
    }
    if (action === 'diagnose') return b.domainId ? domainReport(r,b.app) : diagnosticResults(b.ip, r);
    if (action === 'enroll') invite = null;
    if (action === 'setup') tab = 'Apps';
    if (action === 'mfaStart') {
      f.reset();
      modal(
        'Scan in your authenticator',
        '<img alt="Authenticator enrollment QR code" width="240" src="' +
          esc(r.qr) +
          '">' +
          form('mfaConfirm', passkeyPolicy(false) + code(true), 'Enable authenticator'),
      );
      return;
    }
    if (r.token) {
      modal('Copy this key now', keyResult(r.token));
      try { await refresh(); } catch { notice('Key created. Refresh the list after copying it.'); }
      return;
    }
    if (dialog.open) dialog.close();
    await refresh();
    if(r.invitation)return modal('Send privately to the verified user','<textarea readonly rows="4">'+esc(r.invitation)+'</textarea>');
    if (current.data) notice('Saved');
  } catch (err) {
    if (f.selectedPasskey && f.isConnected) {
      adminGate(current);
      problem(err, root.querySelector('form[data-action="login"]'));
    } else problem(err, f);
  } finally {
    button.disabled = false;
    if (passkeyButton) passkeyButton.disabled = false;
  }
});
// Resolve the button even if the click landed on a child icon.
document.addEventListener('click', async (e) => {
  const button = e.target.closest('button[data-op]');
  if (!button) return;
  const { op, id } = button.dataset,
    d = current.data;
  button.disabled = true;
  try {
    if (op === 'newDenial' || op === 'editDenial')
      return denialEditor(d.denials.templates.find(t => t.id === id));
    if (op === 'previewDenial') {
      const frame = button.form.querySelector('iframe');
      const result = await api(op, Object.fromEntries(new FormData(button.form)));
      frame.srcdoc = result.html;
      frame.hidden = false;
      return;
    }
    if (op === 'deleteDenial' && !confirm('Delete this custom page?')) return;
    if (['newBlock', 'importBlock', 'editBlock'].includes(op)) return blockEditor(d, op, id);
    if (op === 'review') return reviewRequest(d, d.requests.find(x => x.ref === id));
    if(['removeBlock','reject','geoUpdate'].includes(op)){
      if(op!=='geoUpdate'&&!confirm('Apply this change?'))return;
      await api(op,{id});return await refresh();
    }
    if (op === 'useLogo') {
      const [prefix, encoded] = d.brand.logo.split(',');
      const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
      return await saveIcon(new Blob([bytes], {type: prefix.slice(5, -7)}));
    }
    if (op === 'defaultIcon') {
      if (!confirm('Replace the custom icon with the Knocknock icon?')) return;
      await api(op);
      return location.reload();
    }
    if (op === 'close') return dialog.close();
    if (op === 'auditExport') return await downloadAudit(id);
    if (op === 'auditPage' || op === 'auditReset') {
      if (op === 'auditReset') auditFilters = {};
      auditPage = Number(id) || 1;
      return await refresh();
    }
    if (op === 'cancelInvite') {
      invite = null;
      return refresh();
    }
    if (op === 'settingPage') {
      settingsPage = id;
      rememberPage();
      root.querySelector('[aria-controls="settings-sections"] span').textContent = id;
      for (const page of root.querySelectorAll('[data-setting]')) page.hidden = page.dataset.setting !== id;
      for (const item of root.querySelectorAll('[data-op="settingPage"]')) {
        item.classList.toggle('active', item.dataset.id === id);
        item.setAttribute('aria-pressed', String(item.dataset.id === id));
      }
      return;
    }
    if (op === 'tab') {
      tab = id;
      return await refresh();
    }
    if (op === 'checkUpdates') return await updateStatus(true);
    if (op === 'refresh') return await refresh();
    if (op === 'editApp') return appForm(d.apps.find((a) => a.id === id));
    if (op === 'editUser') return userForm(d.users.find((u) => u.id === id));
    if (op === 'checkAddress') return diagnosticResults(id,await api('diagnose',{ip:id,app:'*'}));
    if (['identifyDevice','restartDevice','cancelDevice','scheduleDevice'].includes(op)) {
      const command = op === 'scheduleDevice' ? 'interval-' + button.closest('.companion').querySelector('select').value :
        {identifyDevice:'identify',restartDevice:'restart',cancelDevice:'cancel'}[op];
      if (command === 'restart' && !confirm('Restart ' + id + ' at its next successful check-in?')) return;
      await api('deviceCommand', {id, command});
      await refresh();
      return notice(command === 'cancel' ? 'Command cancelled' : 'Queued for next check-in');
    }
    if (op === 'editDevice') return editCompanion(d.keys.find(k=>k.name===id));
    if (op === 'matchKey') {
      button.form.elements.namedItem('name').value = button.form.elements.deviceName.value.trim().replace(/[^a-zA-Z0-9_-]+/g,'-').slice(0,48);
      return;
    }
    if (op === 'unlockSettings') return await unlockSettings(button.form,d.keys.find(k=>k.name===id).companion);
    if (op === 'deviceWifi') {
      const c = d.keys.find(k => k.name === id).companion;
      return modal('Add Wi-Fi network · ' + id, form('deviceWifi',
        blank('Adds a 2.4 GHz backup at the next check-in. The device stays connected and tries this network only if earlier profiles fail.') +
        field('Wi-Fi name','ssid','','text','required maxlength="32" autocomplete="off"') +
        field('Wi-Fi password','wifi','','password','required minlength="8" maxlength="63" autocomplete="new-password"') +
        field('Device setup password','setupPassword','','password','required minlength="12" maxlength="63" autocomplete="new-password"') +
        blank('Your browser encrypts these details with the password you set on the device.') +
        (c.storage === 'hardware' ? '' : blank('This device saves credentials in unencrypted flash.')),
        'Queue network', id));
    }
    if (op === 'deviceDns') {
      const c = d.keys.find(k => k.name === id).companion;
      modal('Change DNS · ' + id, form('deviceDns', resolverFields(c.dns,c.fallback) +
        blank('At the next check-in the device restarts and tests the resolver without fallback. It saves the change only after a successful HTTPS check-in. Otherwise it keeps the previous settings.'), 'Queue DNS test', id));
      return bindResolver(dialog.querySelector('form'));
    }
    if (op === 'firmware' || op === 'updateBoard') {
      if (button.form && !confirm('Leave setup and discard any unsent settings?')) return;
      await releaseBoard();
      return firmwareDialog(op === 'updateBoard' ? 'update' : id,op === 'updateBoard' ? d.keys.find(k=>k.name===id) : null);
    }
    if (op === 'startFlash' || op === 'manualFlash') return await flashBoard(id,op === 'manualFlash');
    if (op === 'finishFlash') { dialog.close(); tab = 'Devices'; return await refresh(); }
    if (op === 'newDevice') return deviceEditor();
    if (op === 'connectBoard') return await connectBoard(button.form);
    if (op === 'addWifi') {
      const list = dialog.querySelector('#networks');
      if (list.children.length >= 4) throw Error('Up to four Wi-Fi networks are supported.');
      list.insertAdjacentHTML('beforeend', wifiFields(list.children.length + 1));
      orderNetworks(button.form);
      return;
    }
    if (['wifiUp','wifiDown','removeWifi'].includes(op)) {
      const row = button.closest('fieldset'), f = button.form;
      if (op === 'removeWifi') row.remove();
      else if (op === 'wifiUp') row.previousElementSibling?.before(row);
      else row.nextElementSibling?.after(row);
      orderNetworks(f);
      return;
    }
    if (op === 'newKey') return keyEditor();
    if (op === 'editKey') return keyEditor(d.keys.find(k=>k.name===id));
    if (op === 'linkedKey') return keyEditor({uid:id});
    if (op === 'linkedDomain') return domainEditor({uid:id});
    if (op === 'editDomain') return domainEditor(d.domains.find(x=>x.id===id));
    if (op === 'dnsHistory') {
      const {history} = await api(op,{id});
      return modal('DNS changes',history.map(h=>row(h.host + ' · ' + when(h.at),
        (h.before.join(', ') || 'None') + ' → ' + (h.after.join(', ') || 'None'))).join('') || blank('No address changes recorded.'));
    }
    if (op === 'removeDomain' && !confirm('Delete this domain and stop granting access?')) return;
    if (op === 'layout') {
      const list = button.closest('section').querySelector('.launcher').classList.toggle('list');
      button.textContent = list ? 'Grid view' : 'List view';
      return;
    }
    if (op === 'preview') return portal(await api('preview', { id }), true);
    if (op === 'copyInvite') {
      const result = await api('copyInvite', { id });
      return await copyLink(result.invitation);
    }
    if (op === 'copyNow') {
      try {
        await navigator.clipboard.writeText(button.parentElement.querySelector('textarea').value);
        button.textContent = 'Copied';
      } catch {
        button.parentElement.querySelector('textarea').select();
        button.textContent = 'Text selected · copy manually';
      }
      return;
    }
    if (op === 'pause' || op === 'resume') {
      const question =
        op === 'pause'
          ? 'Block new requests to every Knocknock-protected app, including permanent IPs, domains and API renewals? Existing streams may continue. Administration stays available.'
          : 'Resume access for permanent IPs, domains and all unexpired grants?';
      if (!confirm(question)) return;
      await api(op);
      return await refresh();
    }
    if (op === 'invite') {
      const u = d.users.find((u) => u.id === id);
      if (d.invites.some((i) => i.uid === id) && !confirm('Replace the outstanding link?')) return;
      const { invitation } = await api('invite', { id });
      await refresh();
      const msg =
        'Open this private link on your device within 24 hours. ' +
        (u.hasPin ? 'Enter the PIN you received separately.' : 'Choose a six-digit PIN.') +
        '\n\n' +
        invitation;
      modal(
        'Invite ' + u.name,
        '<p>Single use. You can copy this link again under Users. Do not include a PIN in your message.</p><textarea readonly rows="4">' +
          esc(invitation) +
          '</textarea>' +
          btn('Copy link', 'copyNow') +
          (u.email ? mail(u.email, 'Your invitation to ' + d.brand.title, msg, 'Open email draft') : ''),
      );
      return;
    }
    if (op === 'revokeAllow') {
      const entry = d.activeAllows.find(x => x.ref === id);
      const effect = {
        Browser: 'The browser stays enrolled and can knock again.',
        'API key': 'The API key stays valid and can renew access.',
        DNS: 'The next DNS refresh can restore this address.',
      };
      if (!confirm('Revoke ' + entry.name + ' at ' + entry.ip + '? ' + effect[entry.kind] +
        ' Other grants are unaffected.')) return;
    } else if (op === 'disconnect' && !current.admin) {
      const next = current.account?.policy === 'invite'
        ? 'You will need a new invitation to regain access.'
        : 'This browser will stay enrolled so you can knock again.';
      if (!confirm('Stop your access on this network? ' + next)) return;
    } else if (op === 'device' || op === 'forget' || op === 'revokePasskey') {
      if (!confirm('Remove this browser, its passkey and any network access it granted?')) return;
    } else if (
      ['deleteUser', 'deleteApp', 'revoke', 'cancel', 'disconnect'].includes(op) &&
      !confirm('Confirm ' + button.textContent.toLowerCase() + '?')
    )
      return;
    await api(op, { id, name: id });
    if (dialog.open) dialog.close();
    await refresh();
  } catch (err) {
    problem(err);
  } finally {
    button.disabled = false;
    if (button.form && ['wifiUp','wifiDown'].includes(op)) orderNetworks(button.form);
  }
});
refresh().catch((e) => {
  root.innerHTML = '<main><h1>Unable to connect</h1><p>' + esc(e.message) + '</p></main>';
});
setInterval(() => {
  if (current?.account?.expires && current.account.expires <= Date.now())
    refresh().catch(() => location.reload());
}, 15000);

// #endregion
