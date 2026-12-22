// SPDX-License-Identifier: MIT
/**
 * @file Knocknock icon selection and local raster editing.
 * The application editor owns the draft until the administrator submits it.
 */
'use strict';
let catalog;

// #region Icon controls and search
/** Build the picker controls for the application editor. */
function iconPicker() {
  return (
    '<fieldset class="icon-picker"><legend>Application icon</legend>' +
    '<div class="bar"><div class="icon-sample"></div>' +
    btn('Use initial', 'resetIcon') +
    '</div>' +
    '<div class="image-tools" hidden><small>Checks indicate transparency. Preview changes before saving.</small><div class="actions">' +
    btn('Remove white border', 'clearWhite') +
    btn('Trim padding', 'trimPadding') +
    btn('Undo edits', 'undoIcon') +
    '</div></div>' +
    field(
      'Upload a PNG, JPEG or WebP (250 KB max)',
      'icon',
      '',
      'file',
      'accept="image/png,image/jpeg,image/webp"',
    ) +
    '<details><summary>Choose a Microsoft Fluent icon</summary>' +
    '<label>Search icons<input type="search" placeholder="Video, book, music…" autocomplete="off"></label>' +
    '<div class="icon-options"></div><div class="bar icon-pages"></div>' +
    '<small>Microsoft Fluent System Icons · <a href="/fluent-license.txt" target="_blank" rel="noopener">MIT license</a></small></details></fieldset>'
  );
}
/** Turn catalog identifiers into readable labels. */
function iconTitle(key) {
  return key.replaceAll('_', ' ');
}
/** Synchronize the draft image, selection state and available tools. */
function paintIcon(f) {
  const value = f.picked || '',
    name = f.elements.namedItem('name').value || 'A';
  const title = value.startsWith('fluent:')
    ? iconTitle(value.slice(7))
    : value
      ? 'Uploaded image'
      : 'Application initial';
  // Render draft values as nodes so form text never becomes markup.
  const label = document.createElement('small');
  label.textContent = title;
  const raster = /^data:image\/(png|jpeg|webp);base64,/i.test(value);
  const mark = document.createElement(raster ? 'img' : 'span');
  mark.className = 'mark';
  if (raster) {
    mark.alt = '';
    mark.src = value;
  } else if (/^fluent:[a-z0-9_]+$/.test(value)) {
    mark.className = 'mark fluent';
    mark.setAttribute('aria-hidden', 'true');
    const glyph = document.createElement('span');
    glyph.style.setProperty('--glyph', 'url(/fluent/' + value.slice(7) + '.svg)');
    mark.append(glyph);
  } else {
    mark.textContent = name[0].toUpperCase();
  }
  f.querySelector('.icon-sample').replaceChildren(mark, label);
  f.querySelector('.image-tools').hidden = !value.startsWith('data:image/');
  f.querySelector('[data-op="undoIcon"]').disabled = !f.originalIcon;
  for (const el of f.querySelectorAll('[data-op="pickIcon"]'))
    el.setAttribute('aria-pressed', String(value === 'fluent:' + el.dataset.id));
}
/** Filter the local catalog and render one page of glyphs. */
function showIcons(f, page = 0) {
  if (!catalog) return;
  const q = f
    .querySelector('[type="search"]')
    .value.trim()
    .toLowerCase()
    .split(/[ _-]+/);
  const matches = catalog.filter((name) => q.every((part) => name.includes(part)));
  if (!q[0]) {
    const top = [
      'video',
      'movies_and_tv',
      'play_circle',
      'music_note_2',
      'headphones',
      'book',
      'library',
      'image',
      'camera',
      'server',
      'folder',
      'cloud',
      'globe',
      'shield',
      'key',
      'home',
      'apps',
      'document',
      'settings',
      'calendar',
      'mail',
      'star',
      'person',
      'desktop',
    ];
    matches.sort(
      (a, b) => (top.includes(a) ? top.indexOf(a) : 999) - (top.includes(b) ? top.indexOf(b) : 999),
    );
  }
  const size = 24,
    start = page * size;
  f.page = page;
  f.querySelector('.icon-options').innerHTML = matches
    .slice(start, start + size)
    .map(
      (name) =>
        '<button type="button" data-op="pickIcon" data-id="' +
        esc(name) +
        '" aria-label="' +
        esc(iconTitle(name)) +
        '" title="' +
        esc(iconTitle(name)) +
        '">' +
        icon(name, 'fluent:' + name) +
        '</button>',
    )
    .join('');
  f.querySelector('.icon-pages').innerHTML =
    (page ? btn('Back', 'prevIcons') : '') +
    '<small>' +
    (matches.length
      ? start + 1 + '–' + Math.min(start + size, matches.length) + ' of ' + matches.length
      : 'No matching icons') +
    '</small>' +
    (start + size < matches.length ? btn('Next', 'nextIcons') : '');
  paintIcon(f);
}
// #endregion

// #region Editor interactions
/** Bind search, paging, file selection and undo to this editor instance. */
function startPicker(f, a) {
  f.picked = a.icon || '';
  paintIcon(f);
  const picker = f.querySelector('.icon-picker');
  f.elements.namedItem('name').addEventListener('input', () => paintIcon(f));
  picker.querySelector('[type=search]').addEventListener('input', () => showIcons(f));
  picker.querySelector('[type=search]').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.preventDefault();
  });
  picker.querySelector('details').addEventListener('toggle', async (e) => {
    if (!e.target.open) return;
    try {
      catalog ??= (await api('iconCatalog')).names;
      if (f.isConnected) showIcons(f);
    } catch (err) {
      problem(err, f);
    }
  });
  f.elements.namedItem('icon').addEventListener('change', async (e) => {
    const input = e.target,
      file = input.files[0];
    if (!file) return;
    const save = f.querySelector('button.primary');
    save.disabled = true;
    try {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
        throw Error('Use a PNG, JPEG or WebP');
      const data = await imageData(new FormData(f), 'icon');
      if (input.files[0] !== file) return;
      f.originalIcon = null;
      f.picked = data;
      paintIcon(f);
      f.querySelector('.error').textContent = '';
    } catch (err) {
      problem(err, f);
    } finally {
      input.value = '';
      save.disabled = false;
    }
  });
  picker.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const op = b.dataset.op;
    if (op === 'clearWhite' || op === 'trimPadding') {
      editImage(f, op === 'clearWhite').catch((err) => problem(err, f));
    } else if (op === 'undoIcon') {
      f.picked = f.originalIcon;
      f.originalIcon = null;
      f.querySelector('.error').textContent = '';
      paintIcon(f);
    } else if (op === 'pickIcon' || op === 'resetIcon') {
      f.originalIcon = null;
      f.elements.namedItem('icon').value = '';
      f.picked = op === 'pickIcon' ? 'fluent:' + b.dataset.id : '';
      f.querySelector('.error').textContent = '';
      paintIcon(f);
    } else if (op === 'prevIcons' || op === 'nextIcons') {
      showIcons(f, f.page + (op === 'nextIcons' ? 1 : -1));
    }
    e.stopPropagation();
  });
}

// #endregion

// #region Transparency and cropping
// Only remove near-white pixels connected to an edge. Interior white artwork is retained.
/**
 * Find the visible rectangle and optionally remove edge-connected white pixels in place.
 * @param {Uint8ClampedArray} data - Canvas RGBA pixels in row-major order.
 * @param {number} w - Canvas width.
 * @param {number} h - Canvas height.
 * @param {boolean} removeWhite
 * @returns {{left:number,top:number,width:number,height:number}}
 * @throws {Error} When no visible pixels would remain.
 */
function cropBounds(data, w, h, removeWhite) {
  if (removeWhite) {
    const seen = new Uint8Array(w * h),
      queue = new Uint32Array(w * h);
    let head = 0,
      tail = 0;
    function add(i) {
      if (seen[i]) return;
      seen[i] = 1;
      const k = i * 4;
      if (data[k + 3] && Math.min(data[k], data[k + 1], data[k + 2]) < 237) return;
      data[k + 3] = 0;
      queue[tail++] = i;
    }
    for (let x = 0; x < w; x++) {
      add(x);
      add((h - 1) * w + x);
    }
    for (let y = 0; y < h; y++) {
      add(y * w);
      add(y * w + w - 1);
    }
    while (head < tail) {
      const i = queue[head++];
      if (i % w) add(i - 1);
      if (i % w < w - 1) add(i + 1);
      if (i >= w) add(i - w);
      if (i + w < w * h) add(i + w);
    }
  }
  let left = w,
    top = h,
    right = -1,
    bottom = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (data[(y * w + x) * 4 + 3]) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
  if (right === -1) throw Error('That would remove the entire icon. Original kept.');
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}
/** Decode the current draft, crop it locally and retain the original for undo. */
async function editImage(f, removeWhite) {
  const source = f.picked,
    img = new Image();
  img.src = source;
  await img.decode();
  if (!f.isConnected || source !== f.picked) return;
  const canvas = document.createElement('canvas');
  const ratio = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = (canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio)));
  const h = (canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio)));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h);
  const { left, top, width, height } = cropBounds(pixels.data, w, h, removeWhite);
  ctx.putImageData(pixels, 0, 0);
  const output = document.createElement('canvas');
  const scale = Math.min(1, 240 / Math.max(width, height));
  output.width = Math.max(1, Math.round(width * scale));
  output.height = Math.max(1, Math.round(height * scale));
  output.getContext('2d').drawImage(canvas, left, top, width, height, 0, 0, output.width, output.height);
  const result = output.toDataURL('image/png');
  if (result.length > 350000) throw Error('Edited icon is too large. Choose a smaller image.');
  f.originalIcon ??= source;
  f.picked = result;
  f.querySelector('.error').textContent = '';
  paintIcon(f);
}

// #endregion
