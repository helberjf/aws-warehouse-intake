import { CameraScanner } from './scanner.js';
import { deployment } from './runtime-config.js';

const isPreview = deployment.mode === 'preview';
const preview = isPreview ? await import('./preview.js') : null;

const root = document.querySelector('#app');
const icons = {
  stock: '<path d="M3 8 12 3l9 5v12H3Z"/><path d="M7 20v-9h10v9M7 15h10M7 17h10"/>',
  box: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="M3 8v10l9 5 9-5V8M12 13v10M7 5.8l10 5.4"/>',
  receive: '<path d="M12 3v12m-4-4 4 4 4-4M4 14v6h16v-6"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  barcode: '<path d="M3 7V3h4M17 3h4v4M21 17v4h-4M7 21H3v-4M7 7v10M10 7v10M14 7v10M17 7v10"/>',
  camera: '<path d="M3 7h4l2-3h6l2 3h4v13H3Z"/><circle cx="12" cy="13" r="4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',
  check: '<path d="m5 12 4 4L20 5"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.2 7a8 8 0 0 1 13-2L20 7M4 17l1.8 2a8 8 0 0 0 13-2"/>',
  logout: '<path d="M9 4H4v16h5M13 7l5 5-5 5M8 12h12"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] ?? icons.box}</svg>`;
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const number = (value) => new Intl.NumberFormat('en-US').format(value ?? 0);
const date = (value) =>
  value
    ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
    : '—';
const nameOf = (actor) => actor?.displayName || actor?.subject || 'Recorded before auditing';
const state = {
  user: null,
  csrfToken: null,
  warehouses: [],
  warehouseId: '',
  products: [],
  productCursor: undefined,
  view: 'stock',
  stock: [],
  stockCursor: undefined,
  history: [],
  historyCursor: undefined,
  stockFilter: '',
  entryProduct: null,
  receipt: null,
  result: null,
  sequence: 0,
};
const isAdmin = () => state.user?.roles.includes('admin');
const canInspectProducts = () => isPreview || isAdmin();
const warehouseName = () =>
  state.warehouses.find((w) => w.warehouseId === state.warehouseId)?.name ||
  state.warehouseId ||
  'No warehouse';
const productName = (sku) => state.products.find((p) => p.skuId === sku)?.name || sku;
const scanner = new CameraScanner(document.querySelector('#camera-video'));
const cameraDialog = document.querySelector('#camera-dialog');
let toastTimer;

function toast(message, error = false) {
  const element = document.querySelector('#toast');
  element.textContent = message;
  element.classList.toggle('error', error);
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    element.hidden = true;
  }, 6500);
}
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const errors = {
  400: 'Check the fields you filled in.',
  401: 'Your session expired. Sign in again.',
  403: 'You are not allowed to do this.',
  404: 'We could not find that record.',
  409: 'This conflicts with an existing record. Check the code, the reference and the tracking type.',
  413: 'The data is larger than allowed.',
  429: 'Too many attempts. Wait a few minutes before trying again.',
};
async function api(path, options = {}) {
  if (isPreview) return preview.previewRequest(path, options);
  let response;
  try {
    response = await fetch(path, {
      ...options,
      credentials: 'same-origin',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(state.csrfToken ? { 'X-CSRF-Token': state.csrfToken } : {}),
        ...options.headers,
      },
      signal: AbortSignal.timeout(25000),
    });
  } catch {
    throw new ApiError(0, 'We could not confirm the response. Check your connection and try again.');
  }
  if (!response.ok)
    throw new ApiError(
      response.status,
      errors[response.status] || 'The service did not respond as expected. Try again in a moment.',
    );
  if (response.status === 204) return null;
  return response.json();
}
function showFailure(error, element) {
  if (element) {
    element.textContent = error.message;
    element.hidden = false;
  } else toast(error.message, true);
  if (error.status === 401 && state.user) {
    state.user = null;
    state.csrfToken = null;
    closeCamera();
    renderLogin('Your session expired. Sign in again to continue.');
  }
}
function setButton(button, busy, text) {
  button.disabled = busy;
  button.textContent = text;
}
function empty(title, message, action = '') {
  return `<div class="empty"><div class="empty-icon">${icon('box')}</div><h3>${esc(title)}</h3><p>${esc(message)}</p>${action}</div>`;
}
function badge(status) {
  const map = {
    ACCEPTED: ['Processing', 'badge-warn'],
    APPLIED: ['Completed', ''],
    REJECTED: ['Not applied', 'badge-error'],
  };
  const [text, cls] = map[status] ?? [status, 'badge-neutral'];
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}
function pageHeader(kicker, title, description, action = '') {
  return `<div class="page-heading"><div><p class="eyebrow">${esc(kicker)}</p><h1>${esc(title)}</h1><p class="muted">${esc(description)}</p></div>${action}</div>`;
}
function rememberReceipt() {
  if (isPreview) return;
  if (state.receipt) sessionStorage.setItem('warehouse-pending-receipt', JSON.stringify(state.receipt));
  else sessionStorage.removeItem('warehouse-pending-receipt');
}
function restoreReceipt() {
  if (isPreview) return;
  try {
    const saved = JSON.parse(sessionStorage.getItem('warehouse-pending-receipt') || 'null');
    if (
      saved?.subject === state.user.subject &&
      saved?.organizationId === state.user.organizationId &&
      state.user.warehouseIds.includes(saved.warehouseId) &&
      saved.key &&
      saved.body
    ) {
      state.receipt = saved;
    }
  } catch {
    sessionStorage.removeItem('warehouse-pending-receipt');
  }
}

function renderLogin(message = '') {
  if (isPreview) return renderPreviewLanding(message);
  state.sequence++;
  document.title = 'Sign in · Armazém';
  root.innerHTML = `<div class="login-layout"><section class="login-story" aria-label="Armazém"><div class="brand"><span class="brand-mark">A</span><div>armazém<div class="brand-subtitle">RECEIVING MANAGEMENT</div></div></div><div class="login-story-content"><p class="eyebrow">FROM ARRIVAL TO STOCK</p><h1>Every receipt.<br>Every product.<br><span>All in place.</span></h1><p>A clear view of your warehouses, with organized receiving and a name on every record.</p><div class="login-feature">${icon('barcode')}Scan the code. Find the product.</div><div class="login-feature">${icon('stock')}Follow stock by warehouse.</div><div class="login-feature">${icon('shield')}Know who recorded each receipt.</div></div><div class="login-footer">ARMAZÉM / CONTROL THAT KEEPS UP WITH OPERATIONS</div></section><main id="main" class="login-pane"><div class="login-box"><div class="brand login-mobile-brand"><span class="brand-mark">A</span><div>armazém<div class="brand-subtitle">RECEIVING MANAGEMENT</div></div></div><span class="login-label">${icon('shield')} OPERATIONS ACCESS</span><h2>Welcome back</h2><p class="muted">Sign in to access your organization's warehouses.</p><form id="login-form"><div id="login-error" class="alert alert-error" role="alert" ${message ? '' : 'hidden'}>${esc(message)}</div><div class="field"><label for="organization">Organization</label><input id="organization" name="organizationId" autocomplete="organization" required maxlength="64" placeholder="Organization code" /></div><div class="field"><label for="username">Username</label><input id="username" name="username" autocomplete="username" required maxlength="128" placeholder="Your username" /></div><div class="field"><label for="password">Password</label><div class="password-toggle"><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="128" placeholder="Your password" /><button type="button" id="show-password" class="icon-button" aria-label="Show password">${icon('eye')}</button></div></div><button id="login-submit" class="button button-primary" type="submit">Sign in ${icon('arrow')}</button></form><p class="login-note">No access yet, or forgot your password?<br>Ask your organization's administrator.</p></div></main></div>`;
  document.querySelector('#show-password').addEventListener('click', () => {
    const input = document.querySelector('#password');
    const hidden = input.type === 'password';
    input.type = hidden ? 'text' : 'password';
    document
      .querySelector('#show-password')
      .setAttribute('aria-label', hidden ? 'Hide password' : 'Show password');
  });
  document.querySelector('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = document.querySelector('#login-submit');
    setButton(button, true, 'Signing in…');
    document.querySelector('#login-error').hidden = true;
    try {
      const data = Object.fromEntries(new FormData(event.currentTarget));
      await api('/auth/login', { method: 'POST', body: JSON.stringify(data) });
      await startSession();
    } catch (error) {
      if (error.status === 401) error.message = 'Invalid organization, username or password.';
      showFailure(error, document.querySelector('#login-error'));
      setButton(button, false, 'Sign in');
    }
  });
}
async function startSession() {
  const session = isPreview ? { user: preview.previewVisitor, csrfToken: null } : await api('/auth/session');
  state.user = session.user;
  state.csrfToken = session.csrfToken;
  const [warehouses, products] = await Promise.all([api('/warehouses'), api('/products?limit=50')]);
  state.warehouses = warehouses.items;
  state.products = products.items;
  state.productCursor = products.cursor;
  if (!state.warehouses.some((w) => w.warehouseId === state.warehouseId))
    state.warehouseId = state.warehouses[0]?.warehouseId || '';
  restoreReceipt();
  await navigate('stock');
}

function renderPreviewLanding(message = '') {
  state.sequence++;
  document.title = 'Demo · Armazém';
  root.innerHTML = `<div class="login-layout preview-mode"><section class="login-story" aria-label="Armazém"><div class="brand"><span class="brand-mark">A</span><div>armazém<div class="brand-subtitle">RECEIVING MANAGEMENT</div></div></div><div class="login-story-content"><p class="eyebrow">EXPLORE THE INTERFACE</p><h1>A clear view.<br>Of every product.<br><span>In every warehouse.</span></h1><p>Explore the catalog, receiving and stock in a sample environment built to show how the operation works.</p><div class="login-feature">${icon('stock')}16 warehouses to explore</div><div class="login-feature">${icon('barcode')}Barcode lookup</div><div class="login-feature">${icon('user')}History with fictional operators</div></div><div class="login-footer">DEMO · FICTIONAL DATA · READ-ONLY</div></section><main id="main" class="login-pane"><div class="login-box"><div class="brand login-mobile-brand"><span class="brand-mark">A</span><div>armazém<div class="brand-subtitle">RECEIVING MANAGEMENT</div></div></div><span class="login-label">${icon('eye')} INTERFACE DEMO</span><h2>Meet Armazém</h2><p class="muted">Browse the warehouses, look up products and see how receiving works. All the data shown is fictional.</p>${message ? `<div class="alert alert-error" role="alert">${esc(message)}</div>` : ''}<button id="explore-preview" class="button button-primary" type="button">Explore the demo ${icon('arrow')}</button><div class="preview-landing-note"><strong>No account, no password, nothing saved.</strong><p>This preview is read-only. Real sign-in, product registration and receiving are available when the app is connected to AWS.</p></div></div></main></div>`;
  document.querySelector('#explore-preview').addEventListener('click', async () => {
    const button = document.querySelector('#explore-preview');
    setButton(button, true, 'Opening the demo…');
    try {
      await startSession();
    } catch (error) {
      renderPreviewLanding(error.message);
    }
  });
}
function shell() {
  const pages = {
    stock: 'Stock',
    receiving: 'Receiving',
    products: 'Products',
    account: isPreview ? 'About this preview' : 'My account',
  };
  root.innerHTML = `<div class="app-layout${isPreview ? ' preview-mode' : ''}"><aside class="sidebar" aria-label="Main menu"><div class="brand"><span class="brand-mark">A</span><div>armazém<div class="brand-subtitle">OPERATIONS CONTROL</div></div></div><p class="nav-caption">WORKSPACE</p><nav class="nav-list">${[
    ['stock', 'stock', 'Stock'],
    ['receiving', 'receive', 'Receiving'],
    ['products', 'box', 'Products'],
    ['account', 'user', isPreview ? 'About this preview' : 'My account'],
  ]
    .map(
      ([view, symbol, label]) =>
        `<button type="button" class="nav-button" data-view="${view}" ${state.view === view ? 'aria-current="page"' : ''}>${icon(symbol)}<span>${label}</span></button>`,
    )
    .join(
      '',
    )}</nav><div class="sidebar-bottom"><p class="sidebar-help">A well-run operation<br>starts with good records.</p><div class="profile"><div class="avatar">${esc((state.user.displayName || state.user.subject).slice(0, 2).toUpperCase())}</div><div><div class="profile-name">${esc(state.user.displayName || state.user.subject)}</div><div class="profile-role">${isPreview ? 'Visitor · read-only' : isAdmin() ? 'Administrator' : 'Receiving operator'}</div></div></div></div></aside><div class="workspace">${isPreview ? `<div class="preview-banner" role="note">${icon('eye')}<span>Demo · fictional data · read-only</span></div>` : ''}<header class="topbar"><div class="breadcrumb"><span>${esc(state.user.organizationId)}</span><span class="separator">/</span><strong>${pages[state.view]}</strong></div><div class="topbar-actions"><span class="session-tag"><span class="status-dot"></span>${isPreview ? 'Static preview' : 'Secure session'}</span><label class="warehouse-switch">${icon('stock')}<select id="warehouse-select" aria-label="Selected warehouse">${state.warehouses.length ? state.warehouses.map((w) => `<option value="${esc(w.warehouseId)}" ${w.warehouseId === state.warehouseId ? 'selected' : ''}>${esc(w.name || w.warehouseId)}${w.active ? '' : ' · Inactive'}</option>`).join('') : '<option value="">No warehouse</option>'}</select></label><button type="button" class="icon-button" id="logout" aria-label="${isPreview ? 'Back to the introduction' : 'Sign out'}" title="${isPreview ? 'Back to the introduction' : 'Sign out'}">${icon('logout')}</button></div></header><main id="main" class="content" tabindex="-1"></main></div></div>`;
  document
    .querySelectorAll('[data-view]')
    .forEach((button) => button.addEventListener('click', () => navigate(button.dataset.view)));
  document.querySelector('#warehouse-select').addEventListener('change', (event) => {
    state.warehouseId = event.target.value;
    state.stockFilter = '';
    state.result = null;
    if (!state.receipt) state.entryProduct = null;
    navigate(state.view);
  });
  document.querySelector('#logout').addEventListener('click', async () => {
    try {
      if (!isPreview) await api('/auth/logout', { method: 'POST', body: '{}' });
      closeCamera();
      state.user = null;
      state.csrfToken = null;
      state.entryProduct = null;
      state.result = null;
      state.products = [];
      state.receipt = null;
      renderLogin();
    } catch (error) {
      showFailure(error);
    }
  });
}
async function navigate(view) {
  closeCamera();
  state.view = view;
  state.sequence++;
  const sequence = state.sequence;
  shell();
  document.title = `${{ stock: 'Stock', receiving: 'Receiving', products: 'Products', account: isPreview ? 'About this preview' : 'My account' }[view]} · Armazém`;
  if (view === 'stock') {
    renderStock();
    await loadStock(false, sequence);
  }
  if (view === 'products') renderProducts();
  if (view === 'receiving') {
    renderReceiving();
    await loadHistory(false, sequence);
  }
  if (view === 'account') renderAccount();
}
function renderStock() {
  document.querySelector('#main').innerHTML =
    pageHeader(
      'OPERATIONS VISIBILITY',
      'Stock by warehouse',
      'See the available products and the balance of each lot.',
      `<button class="button button-primary" id="new-receipt">${icon(isPreview ? 'eye' : 'plus')} ${isPreview ? 'Explore receiving' : 'Record receipt'}</button>`,
    ) +
    `<div class="stats"><article class="stat-card"><div><div class="stat-label">Selected warehouse</div><div class="stat-value" id="stock-warehouse">${esc(state.warehouseId || '—')}</div><div class="stat-detail">${esc(warehouseName())}</div></div><div class="stat-icon">${icon('stock')}</div></article><article class="stat-card"><div><div class="stat-label">Units listed</div><div class="stat-value" id="stock-units">—</div><div class="stat-detail">Sum of the loaded rows</div></div><div class="stat-icon">${icon('box')}</div></article><article class="stat-card"><div><div class="stat-label">Rows in this view</div><div class="stat-value" id="stock-lines">—</div><div class="stat-detail">One record per product and lot</div></div><div class="stat-icon">${icon('barcode')}</div></article></div><section class="panel"><div class="panel-header"><div><h2>Products in stock</h2><p>${esc(warehouseName())} · Pick another warehouse in the selector above</p></div><button class="button button-secondary" id="refresh-stock">${icon('refresh')} Refresh</button></div><div class="toolbar"><form id="stock-search" class="search-form"><div class="search-wrap">${icon('search')}<input class="input" name="skuId" id="stock-sku" aria-label="Search stock by SKU" placeholder="Filter by exact SKU" value="${esc(state.stockFilter)}" maxlength="64" /></div><button class="button button-secondary" type="submit">Search</button></form><p class="inventory-caption">Balance by product and lot</p></div><div id="stock-table"><div class="loading" role="status">Loading stock…</div></div></section><p class="section-note">${icon('info')}The balance counts completed receipts. A new receipt can take a moment to appear in this view.</p>`;
  document.querySelector('#new-receipt').addEventListener('click', () => navigate('receiving'));
  document.querySelector('#refresh-stock').addEventListener('click', () => loadStock());
  document.querySelector('#stock-search').addEventListener('submit', (event) => {
    event.preventDefault();
    state.stockFilter = document.querySelector('#stock-sku').value.trim();
    loadStock();
  });
}
async function loadStock(more = false, sequence = state.sequence) {
  const request = (state.stockRequest = (state.stockRequest || 0) + 1);
  const table = document.querySelector('#stock-table');
  if (!table) return;
  if (!state.warehouseId) {
    table.innerHTML = empty(
      'No warehouse available',
      'Ask your administrator for access to a warehouse to see its stock.',
    );
    return;
  }
  if (!more) {
    state.stock = [];
    state.stockCursor = undefined;
    table.innerHTML = '<div class="loading" role="status">Loading stock…</div>';
  }
  const moreButton = document.querySelector('#more-stock');
  if (moreButton) moreButton.disabled = true;
  try {
    const endpoint = `/warehouses/${encodeURIComponent(state.warehouseId)}/stock${state.stockFilter ? `/${encodeURIComponent(state.stockFilter)}` : ''}?limit=50${more && state.stockCursor ? `&cursor=${encodeURIComponent(state.stockCursor)}` : ''}`;
    const page = await api(endpoint);
    if (sequence !== state.sequence || request !== state.stockRequest) return;
    state.stock.push(...page.items);
    state.stockCursor = page.cursor;
    document.querySelector('#stock-units').textContent = number(
      state.stock.reduce((sum, row) => sum + row.quantity, 0),
    );
    document.querySelector('#stock-lines').textContent = number(state.stock.length);
    table.innerHTML = state.stock.length
      ? `<div class="table-scroll"><table><thead><tr><th>Product</th><th>SKU</th><th>Lot</th><th>Quantity</th><th>Warehouse</th></tr></thead><tbody>${state.stock.map((row) => `<tr><td><div class="product-cell"><span class="product-symbol">${icon('box')}</span><div class="primary-text">${esc(productName(row.skuId))}</div></div></td><td class="mono">${esc(row.skuId)}</td><td>${esc(row.lotCode || 'No lot')}</td><td><span class="quantity">${number(row.quantity)}</span><span class="secondary-text"> units</span></td><td><span class="badge badge-neutral">${esc(state.warehouseId)}</span></td></tr>`).join('')}</tbody></table></div><div class="table-footer"><span>${number(state.stock.length)} rows loaded${page.cursor ? ' · More results available' : ''}</span>${page.cursor ? '<button type="button" id="more-stock" class="button button-quiet">Load more</button>' : '<span>End of results</span>'}</div>`
      : empty(
          'This stock is still empty',
          state.stockFilter
            ? 'No balance for that SKU in this warehouse.'
            : 'Record a receipt to start tracking products in this warehouse.',
        );
    document.querySelector('#more-stock')?.addEventListener('click', () => loadStock(true));
  } catch (error) {
    if (sequence === state.sequence && request === state.stockRequest) {
      table.innerHTML = empty('Could not load stock', error.message);
      showFailure(error);
    }
  }
}
function renderProducts(formProduct) {
  const main = document.querySelector('#main');
  main.innerHTML =
    pageHeader(
      'ORGANIZATION CATALOG',
      'Products',
      isPreview
        ? 'Explore eight fictional products and see the registration form.'
        : 'Register a product once. Identify it by SKU or barcode.',
      canInspectProducts()
        ? `<button id="new-product" class="button button-primary">${icon(isPreview ? 'eye' : 'plus')} ${isPreview ? 'View registration form' : 'Register product'}</button>`
        : '',
    ) +
    `<section id="product-editor" class="panel" ${formProduct ? '' : 'hidden'}><div class="panel-header"><div><h2>${formProduct?.skuId ? 'Edit product' : 'New product'}</h2><p>The user who registers the product is recorded automatically.</p></div><button type="button" id="close-product" class="icon-button" aria-label="Close form">×</button></div><div class="panel-body"><form id="product-form"><div id="product-error" class="alert alert-error" role="alert" hidden></div><div class="form-grid"><div class="field"><label for="product-name">Product name</label><input id="product-name" name="name" required maxlength="128" placeholder="E.g. Storage box 40 L" value="${esc(formProduct?.name || '')}" /></div><div class="field"><label for="product-sku">SKU / internal code</label><input id="product-sku" name="skuId" required maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9._-]*" placeholder="E.g. BX-0040" value="${esc(formProduct?.skuId || '')}" ${formProduct?.skuId ? 'readonly' : ''} /><p class="hint">Use letters, numbers, periods, hyphens or underscores.</p></div><div class="field"><label for="product-barcode">Barcode <span class="muted small">(optional)</span></label><input id="product-barcode" name="barcode" maxlength="128" placeholder="Scan or type the product code" value="${esc(formProduct?.barcode || '')}" /><p class="hint">Use a USB/Bluetooth scanner or enter the code on the package.</p></div><div class="field"><label for="product-mode">Receiving control</label><select id="product-mode" name="trackingMode" ${formProduct?.skuId ? 'disabled' : ''}><option value="BULK" ${formProduct?.trackingMode === 'BULK' ? 'selected' : ''}>By quantity</option><option value="SERIALIZED" ${formProduct?.trackingMode === 'SERIALIZED' ? 'selected' : ''}>By serial number</option></select><p class="hint">The tracking type cannot change after registration.</p></div></div><div class="form-actions"><label class="check-label"><input id="product-active" type="checkbox" ${formProduct?.active === false ? '' : 'checked'} /> Active product</label><button type="button" class="button button-secondary" id="cancel-product">Cancel</button><button type="submit" id="save-product" class="button button-primary">${formProduct?.skuId ? 'Save changes' : 'Register product'}</button></div></form></div></section><section class="panel"><div class="panel-header"><div><h2>Product catalog</h2><p>Products shared by the organization's warehouses</p></div><span class="badge badge-neutral">${number(state.products.length)} loaded</span></div><div id="products-table">${productsTable()}</div></section><p class="section-note">${icon('shield')}The original author stays on record even when another user edits the product.</p>`;
  if (isPreview) {
    const editor = document.querySelector('#product-editor');
    editor.querySelector('h2').textContent = formProduct?.skuId ? 'Sample product' : 'Registration form';
    editor.querySelector('.panel-header p').textContent =
      'Read-only view. No product will be created or changed.';
    editor.querySelectorAll('input, select').forEach((input) => {
      input.disabled = true;
    });
    const save = document.querySelector('#save-product');
    save.disabled = true;
    save.textContent = 'Saving is disabled in the demo';
    document.querySelector('#main > .section-note').textContent =
      'The authors and dates in this catalog are fictional. In the connected app, the author is the signed-in user.';
  }
  document.querySelector('#new-product')?.addEventListener('click', () => {
    renderProducts({});
    document.querySelector('#product-editor').hidden = false;
    document.querySelector('#product-name').focus();
  });
  for (const id of ['close-product', 'cancel-product'])
    document.querySelector(`#${id}`)?.addEventListener('click', () => renderProducts());
  document.querySelectorAll('[data-edit-product]').forEach((button) =>
    button.addEventListener('click', () => {
      renderProducts(state.products.find((p) => p.skuId === button.dataset.editProduct));
      document.querySelector('#product-name').focus();
    }),
  );
  document.querySelector('#more-products')?.addEventListener('click', loadMoreProducts);
  document.querySelector('#product-barcode').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      document.querySelector('#save-product').focus();
    }
  });
  document.querySelector('#product-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isPreview) {
      toast(preview.readOnlyMessage);
      return;
    }
    const subject = state.user.subject;
    const organization = state.user.organizationId;
    const button = document.querySelector('#save-product');
    setButton(button, true, 'Saving…');
    document.querySelector('#product-error').hidden = true;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const body = {
      name: values.name.trim(),
      trackingMode: formProduct?.trackingMode || values.trackingMode,
      active: document.querySelector('#product-active').checked,
      ...(values.barcode.trim() ? { barcode: values.barcode.trim() } : {}),
    };
    try {
      const saved = await api(`/products/${encodeURIComponent(values.skuId.trim())}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      if (state.user?.subject !== subject || state.user?.organizationId !== organization) return;
      const index = state.products.findIndex((p) => p.skuId === saved.skuId);
      if (index >= 0) state.products[index] = saved;
      else state.products.unshift(saved);
      if (state.view === 'products') renderProducts();
      toast('Product saved. Its author was recorded.');
    } catch (error) {
      showFailure(error, document.querySelector('#product-error'));
      setButton(button, false, 'Save product');
    }
  });
}
function productsTable() {
  if (!state.products.length)
    return empty('Your catalog starts here', 'Register products to look up their codes and record receipts.');
  return `<div class="table-scroll"><table><thead><tr><th>Product</th><th>Barcode</th><th>Tracking</th><th>Registered by</th><th>Status</th>${canInspectProducts() ? '<th><span class="sr-only">Actions</span></th>' : ''}</tr></thead><tbody>${state.products.map((product) => `<tr><td><div class="product-cell"><span class="product-symbol">${icon('box')}</span><div><div class="primary-text">${esc(product.name || product.skuId)}</div><div class="secondary-text mono">${esc(product.skuId)}</div></div></div></td><td class="mono">${esc(product.barcode || '—')}</td><td>${product.trackingMode === 'SERIALIZED' ? 'Serial number' : 'Quantity'}</td><td><div class="primary-text">${esc(nameOf(product.createdBy))}</div><div class="secondary-text">${date(product.createdAt)}</div></td><td><span class="badge ${product.active ? '' : 'badge-neutral'}">${product.active ? 'Active' : 'Inactive'}</span></td>${canInspectProducts() ? `<td><button class="button button-quiet" data-edit-product="${esc(product.skuId)}" aria-label="${isPreview ? 'View details of' : 'Edit'} ${esc(product.name || product.skuId)}">${isPreview ? 'View details' : 'Edit'}</button></td>` : ''}</tr>`).join('')}</tbody></table></div><div class="table-footer"><span>${number(state.products.length)} products loaded</span>${state.productCursor ? '<button id="more-products" class="button button-quiet">Load more</button>' : '<span>End of catalog</span>'}</div>`;
}
async function loadMoreProducts() {
  const sequence = state.sequence;
  const button = document.querySelector('#more-products');
  if (button) button.disabled = true;
  try {
    const page = await api(`/products?limit=50&cursor=${encodeURIComponent(state.productCursor)}`);
    if (sequence !== state.sequence) return;
    for (const product of page.items)
      if (!state.products.some((p) => p.skuId === product.skuId)) state.products.push(product);
    state.productCursor = page.cursor;
    if (sequence === state.sequence) renderProducts();
  } catch (error) {
    showFailure(error);
    if (button) button.disabled = false;
  }
}

function renderReceiving() {
  const main = document.querySelector('#main');
  main.innerHTML =
    pageHeader(
      'GOODS RECEIVING',
      isPreview ? 'See how receiving works' : 'Record receipt',
      isPreview
        ? 'Try the code lookup and explore the form, without recording receipts.'
        : 'Scan the product code and confirm the receipt in the selected warehouse.',
    ) +
    `<div class="split-layout"><section class="panel"><div class="panel-header"><div><h2>New receipt · ${esc(state.warehouseId || 'Select a warehouse')}</h2><p>${esc(warehouseName())}</p></div><span class="badge badge-neutral">${icon('receive')} Receiving</span></div><div class="panel-body" id="receiving-form-area"></div></section><aside class="panel receiving-guide"><div class="guide"><div class="guide-icon">${icon('barcode')}</div><h2>From code to record</h2><p>Use the camera or a connected scanner, or type the code. The product details are filled in automatically.</p><ol class="steps"><li>Select the warehouse receiving the products.</li><li>Scan the code and check the product found.</li><li>Enter the quantity or the serial number and confirm.</li></ol><hr class="form-divider"/><p class="section-note">${icon('shield')}Date, time and user are recorded with the receipt.</p></div></aside></div><section class="panel"><div class="panel-header"><div><h2>Receiving history</h2><p>Follow the processing and who recorded each receipt</p></div><button id="refresh-history" class="button button-secondary">${icon('refresh')} Refresh</button></div><div id="history-table"><div class="loading" role="status">Loading receipts…</div></div></section>`;
  renderReceiptForm();
  if (isPreview) {
    document.querySelector('.receiving-guide .steps li:last-child').textContent =
      'Look at the quantity or serial number fields. Saving is disabled in this preview.';
    document.querySelector('.receiving-guide .section-note').textContent =
      'In the connected app, date, time and user are recorded with each receipt.';
  }
  document.querySelector('#refresh-history').addEventListener('click', () => loadHistory());
}
function renderReceiptForm() {
  const area = document.querySelector('#receiving-form-area');
  if (!area) return;
  if (!state.warehouseId) {
    area.innerHTML = empty('Select a warehouse', 'You need access to a warehouse to record a receipt.');
    return;
  }
  if (state.result && state.result.warehouseId !== state.warehouseId) state.result = null;
  if (state.result) {
    renderReceiptResult();
    return;
  }
  const pending = state.receipt;
  if (pending && pending.warehouseId !== state.warehouseId) {
    area.innerHTML = `<div class="alert">There is a receipt waiting for confirmation in warehouse <strong>${esc(pending.warehouseId)}</strong>. Resolve it before starting another one.</div><button class="button button-primary" id="resume-warehouse">Go to that warehouse</button>`;
    document.querySelector('#resume-warehouse').addEventListener('click', () => {
      state.warehouseId = pending.warehouseId;
      navigate('receiving');
    });
    return;
  }
  if (pending) {
    area.innerHTML = `<div class="alert" role="status">The response still needs to be confirmed. The same record will be sent again with its original reference, so the receipt is not duplicated.</div><div class="metadata"><div class="meta-row"><span>Product</span><strong>${esc(pending.body.skuId)}</strong></div><div class="meta-row"><span>Quantity</span><strong>${number(pending.body.mode === 'SERIALIZED' ? 1 : pending.body.quantity)}</strong></div><div class="meta-row"><span>Reference</span><strong class="mono">${esc(pending.body.externalReference)}</strong></div><div class="meta-row"><span>Date and time</span><strong>${date(pending.body.occurredAt)}</strong></div></div><div id="receipt-error" class="alert alert-error" role="alert" hidden></div><button id="retry-receipt" class="button button-primary">Confirm the same record</button>`;
    document.querySelector('#retry-receipt').addEventListener('click', submitReceipt);
    return;
  }
  const product = state.entryProduct;
  const warehouse = state.warehouses.find((w) => w.warehouseId === state.warehouseId);
  if (warehouse && !warehouse.active) {
    area.innerHTML = empty(
      'This warehouse is inactive',
      'Earlier receipts stay in the history. Select an active warehouse to continue.',
    );
    return;
  }
  area.innerHTML = `<div class="scan-box"><div class="scan-heading">${icon('barcode')}<h3>Identify the product</h3></div><form id="lookup-form"><label for="scan-code" class="sr-only">Barcode or SKU</label><div class="input-row"><input id="scan-code" class="input" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="128" required placeholder="Barcode or SKU" value="${esc(product?.barcode || product?.skuId || '')}" /><button type="submit" class="button button-primary" id="lookup-submit">Find</button></div></form><div class="scan-buttons"><button type="button" class="button button-secondary" id="open-camera">${icon('camera')} Scan with the camera</button><button type="button" class="button button-quiet" id="focus-scanner">${icon('barcode')} Use a connected scanner</button></div><p class="hint">USB/Bluetooth scanners work like a keyboard. Scan the code and press Enter if needed.</p></div><div id="lookup-error" class="alert alert-error" role="alert" hidden></div>${product ? `<div class="found-product"><div><h3>${esc(product.name || product.skuId)}</h3><p>${esc(product.skuId)} · ${product.trackingMode === 'SERIALIZED' ? 'Tracked by serial number' : 'Tracked by quantity'}</p></div><span class="badge">Found</span></div><form id="receipt-form"><div id="receipt-error" class="alert alert-error" role="alert" hidden></div><div class="form-grid">${product.trackingMode === 'SERIALIZED' ? '<div class="field span-full"><label for="receipt-serial">Unit serial number</label><input id="receipt-serial" name="serialNumber" required maxlength="128" autocomplete="off" placeholder="Scan or type the serial number"/><p class="hint">The product code identifies the model. The serial number identifies this unit.</p></div>' : '<div class="field"><label for="receipt-quantity">Quantity received</label><input id="receipt-quantity" name="quantity" type="number" min="1" max="1000000" step="1" value="1" required /></div><div class="field"><label for="receipt-lot">Lot <span class="muted small">(optional)</span></label><input id="receipt-lot" name="lotCode" maxlength="128" placeholder="E.g. LOT-001" /></div>'}</div><div class="metadata"><div class="meta-row"><span>Received by</span><strong>${esc(state.user.displayName || state.user.subject)}</strong></div><div class="meta-row"><span>Destination warehouse</span><strong>${esc(warehouseName())}</strong></div><div class="meta-row"><span>Date, time and reference</span><strong>Filled in on confirmation</strong></div></div><div class="form-actions"><button id="clear-entry" class="button button-secondary" type="button">Clear</button><button id="save-receipt" class="button button-primary" type="submit">${icon('check')} Confirm receipt</button></div></form>` : empty('Ready to receive', 'Scan a code to fill in the product automatically.')}`;
  if (isPreview) {
    area.insertAdjacentHTML(
      'afterbegin',
      `<div class="preview-notice"><strong>Demo lookup</strong><p>Find one of the sample products. No receipt will be saved.</p><div class="preview-examples"><button type="button" class="button button-secondary" data-preview-code="${preview.previewExampleCodes.bulk}">Sample by quantity</button><button type="button" class="button button-secondary" data-preview-code="${preview.previewExampleCodes.serialized}">Sample with serial number</button></div><p class="mono">Sample code: ${preview.previewExampleCodes.bulk}</p></div>`,
    );
    area
      .querySelectorAll('[data-preview-code]')
      .forEach((button) => button.addEventListener('click', () => lookupProduct(button.dataset.previewCode)));
    area.querySelectorAll('#receipt-form input').forEach((input) => {
      input.disabled = true;
    });
    const save = document.querySelector('#save-receipt');
    if (save) {
      save.disabled = true;
      save.textContent = 'Saving is disabled in the demo';
    }
    const metadataLabels = area.querySelectorAll('#receipt-form .meta-row');
    if (metadataLabels.length) {
      metadataLabels[0].querySelector('span').textContent = 'Sample profile';
      metadataLabels[2].querySelector('strong').textContent = 'Available in the connected app';
    }
  }
  document.querySelector('#lookup-form').addEventListener('submit', (event) => {
    event.preventDefault();
    lookupProduct(document.querySelector('#scan-code').value.trim());
  });
  document.querySelector('#focus-scanner').addEventListener('click', () => {
    document.querySelector('#scan-code').focus();
    document.querySelector('#scan-code').select();
  });
  document.querySelector('#open-camera').addEventListener('click', openCamera);
  document.querySelector('#clear-entry')?.addEventListener('click', () => {
    state.entryProduct = null;
    renderReceiptForm();
    document.querySelector('#scan-code')?.focus();
  });
  document.querySelector('#receipt-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (isPreview) {
      toast(preview.readOnlyMessage);
      return;
    }
    if (submitting || state.receipt) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const body = {
      mode: product.trackingMode,
      skuId: product.skuId,
      externalReference: `RECEB-${crypto.randomUUID()}`,
      occurredAt: new Date().toISOString(),
      ...(product.trackingMode === 'SERIALIZED'
        ? { serialNumber: values.serialNumber.trim() }
        : {
            quantity: Number(values.quantity),
            ...(values.lotCode.trim() ? { lotCode: values.lotCode.trim() } : {}),
          }),
    };
    state.receipt = {
      subject: state.user.subject,
      organizationId: state.user.organizationId,
      warehouseId: state.warehouseId,
      key: crypto.randomUUID(),
      body,
    };
    rememberReceipt();
    submitReceipt();
  });
}
async function lookupProduct(code) {
  if (!code) return;
  const request = (state.lookupRequest = (state.lookupRequest || 0) + 1);
  const sequence = state.sequence;
  const button = document.querySelector('#lookup-submit');
  if (button) setButton(button, true, 'Finding…');
  const errorBox = document.querySelector('#lookup-error');
  if (errorBox) errorBox.hidden = true;
  try {
    const product = await api(`/products/lookup?code=${encodeURIComponent(code)}`);
    if (sequence !== state.sequence || request !== state.lookupRequest) return;
    if (!product.active) throw new ApiError(409, 'This product is inactive and cannot receive new stock.');
    state.entryProduct = product;
    if (!state.products.some((p) => p.skuId === product.skuId)) state.products.push(product);
    renderReceiptForm();
    document
      .querySelector(product.trackingMode === 'SERIALIZED' ? '#receipt-serial' : '#receipt-quantity')
      ?.focus();
  } catch (error) {
    if (sequence !== state.sequence || request !== state.lookupRequest) return;
    state.entryProduct = null;
    renderReceiptForm();
    if (error.status === 404)
      error.message = isPreview
        ? 'Code not found in the demo catalog. Use one of the sample codes.'
        : 'Code not found. Register the product and link its barcode before receiving.';
    showFailure(error, document.querySelector('#lookup-error'));
    if (error.status === 404 && isAdmin()) {
      const create = document.createElement('button');
      create.type = 'button';
      create.className = 'button button-quiet';
      create.textContent = 'Register a product with this code';
      create.addEventListener('click', async () => {
        await navigate('products');
        renderProducts({ barcode: code });
        document.querySelector('#product-name').focus();
      });
      document.querySelector('#lookup-error').append(create);
    }
  }
}
let submitting = false;
async function submitReceipt() {
  if (isPreview) {
    toast(preview.readOnlyMessage);
    return;
  }
  if (submitting || !state.receipt) return;
  submitting = true;
  const pending = state.receipt;
  for (const button of document.querySelectorAll('#receiving-form-area button')) button.disabled = true;
  try {
    const entry = await api(`/warehouses/${encodeURIComponent(pending.warehouseId)}/receiving-entries`, {
      method: 'POST',
      headers: { 'Idempotency-Key': pending.key },
      body: JSON.stringify(pending.body),
    });
    if (state.user?.subject !== pending.subject || state.user?.organizationId !== pending.organizationId)
      return;
    state.receipt = null;
    rememberReceipt();
    state.result = entry;
    state.entryProduct = null;
    if (state.view === 'receiving') {
      renderReceiptForm();
      await loadHistory();
      if (state.warehouseId === pending.warehouseId)
        pollEntry(entry.entryId, pending.warehouseId, state.sequence);
    }
    toast(`Receipt recorded in warehouse ${pending.warehouseId}. Watch for the stock confirmation.`);
  } catch (error) {
    // A network/5xx failure can occur after commit. Preserve the exact original request for safe replay.
    if (error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 429) {
      state.receipt = null;
      rememberReceipt();
    }
    if (state.view === 'receiving') {
      renderReceiptForm();
      showFailure(error, document.querySelector('#receipt-error') || document.querySelector('#lookup-error'));
    } else showFailure(error);
  } finally {
    submitting = false;
  }
}
function renderReceiptResult() {
  const result = state.result;
  if (!result || !document.querySelector('#receiving-form-area')) return;
  const terminal = result.status !== 'ACCEPTED';
  document.querySelector('#receiving-form-area').innerHTML =
    `<div class="success-card"><div class="success-heading">${icon(result.status === 'REJECTED' ? 'info' : 'check')}<h2>${result.status === 'APPLIED' ? 'Receipt completed' : result.status === 'REJECTED' ? 'Receipt not applied' : 'Receipt recorded'}</h2></div><p>${result.status === 'APPLIED' ? 'The receipt was applied to the warehouse stock.' : result.status === 'REJECTED' ? 'The stock did not change. See the reason below.' : 'Your record was saved. The stock will update after processing.'}</p><div class="metadata"><div class="meta-row"><span>Product</span><strong>${esc(productName(result.entry.skuId))}</strong></div><div class="meta-row"><span>Quantity</span><strong>${number(result.quantity)} units</strong></div><div class="meta-row"><span>Recorded by</span><strong>${esc(nameOf(result.recordedBy))}</strong></div><div class="meta-row"><span>Date and time</span><strong>${date(result.acceptedAt)}</strong></div><div class="meta-row"><span>Status</span><strong>${badge(result.status)}</strong></div>${result.rejectionReason ? `<div class="meta-row"><span>Reason</span><strong>${esc(result.rejectionReason === 'SERIAL_ALREADY_RECEIVED' ? 'Serial number already received' : result.rejectionReason)}</strong></div>` : ''}</div><div class="form-actions"><button id="check-entry" class="button button-secondary">${icon('refresh')} ${terminal ? 'Check again' : 'Check status'}</button><button id="another-entry" class="button button-primary">${icon('plus')} New receipt</button></div></div>`;
  document.querySelector('#another-entry').addEventListener('click', () => {
    state.result = null;
    state.entryProduct = null;
    renderReceiptForm();
    document.querySelector('#scan-code')?.focus();
  });
  document.querySelector('#check-entry').addEventListener('click', async () => {
    const sequence = state.sequence;
    try {
      const updated = await api(
        `/warehouses/${encodeURIComponent(result.warehouseId)}/receiving-entries/${result.entryId}`,
      );
      if (sequence !== state.sequence || state.result?.entryId !== result.entryId) return;
      state.result = updated;
      renderReceiptResult();
      loadHistory();
    } catch (error) {
      showFailure(error);
    }
  });
}
async function pollEntry(id, warehouse, sequence) {
  for (let attempt = 0; attempt < 15; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    if (sequence !== state.sequence || state.result?.entryId !== id) return;
    try {
      const entry = await api(`/warehouses/${encodeURIComponent(warehouse)}/receiving-entries/${id}`);
      if (sequence !== state.sequence || state.result?.entryId !== id) return;
      state.result = entry;
      renderReceiptResult();
      if (entry.status !== 'ACCEPTED') {
        await loadHistory();
        return;
      }
    } catch (error) {
      if (error.status === 401) showFailure(error);
      return;
    }
  }
}
async function loadHistory(more = false, sequence = state.sequence) {
  const request = (state.historyRequest = (state.historyRequest || 0) + 1);
  const table = document.querySelector('#history-table');
  if (!table) return;
  if (!state.warehouseId) {
    table.innerHTML = empty('No warehouse selected', 'Select a warehouse to see its receipts.');
    return;
  }
  if (!more) {
    state.history = [];
    state.historyCursor = undefined;
    table.innerHTML = '<div class="loading" role="status">Loading receipts…</div>';
  }
  const button = document.querySelector('#more-history');
  if (button) button.disabled = true;
  try {
    const page = await api(
      `/warehouses/${encodeURIComponent(state.warehouseId)}/receiving-entries?limit=20${more && state.historyCursor ? `&cursor=${encodeURIComponent(state.historyCursor)}` : ''}`,
    );
    if (sequence !== state.sequence || request !== state.historyRequest) return;
    for (const entry of page.items)
      if (!state.history.some((e) => e.entryId === entry.entryId)) state.history.push(entry);
    state.historyCursor = page.cursor;
    table.innerHTML = state.history.length
      ? `<div class="table-scroll"><table><thead><tr><th>Product</th><th>Quantity</th><th>Recorded by</th><th>Received</th><th>Status</th></tr></thead><tbody>${state.history.map((entry) => `<tr><td><div class="primary-text">${esc(productName(entry.entry.skuId))}</div><div class="secondary-text mono">${esc(entry.entry.skuId)}${entry.entry.serialNumber ? ` · ${esc(entry.entry.serialNumber)}` : ''}</div></td><td><span class="quantity">${number(entry.quantity)}</span></td><td><div class="primary-text">${esc(nameOf(entry.recordedBy))}</div></td><td>${date(entry.acceptedAt)}</td><td>${badge(entry.status)}</td></tr>`).join('')}</tbody></table></div><div class="table-footer"><span>${number(state.history.length)} receipts loaded</span>${page.cursor ? '<button id="more-history" class="button button-quiet">Load more</button>' : '<span>End of history</span>'}</div>`
      : empty(
          'No receipts here yet',
          'Receipts for this warehouse will appear here, with the responsible user and the status.',
        );
    document.querySelector('#more-history')?.addEventListener('click', () => loadHistory(true));
  } catch (error) {
    if (sequence === state.sequence && request === state.historyRequest) {
      table.innerHTML = empty('Could not load the history', error.message);
      showFailure(error);
    }
  }
}
function renderAccount() {
  if (isPreview) {
    document.querySelector('#main').innerHTML =
      pageHeader(
        'ABOUT THIS PREVIEW',
        'A tour of the interface',
        'Explore Armazém without creating an account or giving personal data.',
      ) +
      `<section class="panel account-card"><div class="panel-header"><div><h2>Demo visitor</h2><p>This is a sample profile, not a signed-in session.</p></div><span class="avatar">DV</span></div><div class="panel-body"><div class="preview-notice"><strong>Demo · fictional data · read-only</strong><p>The products, balances, operators and receipts only exist to show the interface. Nothing is sent to an API or saved in the browser.</p></div><h3>What you can explore</h3><p class="muted">See the stock of 16 warehouses, browse the catalog, check the sample history and try identifying products by code. The camera is optional and images are processed in your browser.</p><h3>When the app is connected</h3><p class="muted">Sign-in, product registration, receiving and authorship are available with the AWS backend. They are disabled in this deployment.</p><button id="preview-return-stock" class="button button-primary" type="button">${icon('stock')} Back to the sample stock</button></div></section>`;
    document.querySelector('#preview-return-stock').addEventListener('click', () => navigate('stock'));
    return;
  }
  document.querySelector('#main').innerHTML =
    pageHeader(
      'ACCESS AND IDENTITY',
      'My account',
      'Your identity goes with the products you register and the receipts you record.',
    ) +
    `<section class="panel account-card"><div class="panel-header"><div><h2>${esc(state.user.displayName || state.user.subject)}</h2><p>${esc(state.user.organizationId)} · ${isAdmin() ? 'Administrator' : 'Operator'}</p></div><span class="avatar">${esc((state.user.displayName || state.user.subject).slice(0, 2).toUpperCase())}</span></div><div class="panel-body"><div class="metadata"><div class="meta-row"><span>User ID</span><strong>${esc(state.user.subject)}</strong></div><div class="meta-row"><span>Authorized warehouses</span><strong>${esc(state.user.warehouseIds.join(', ') || 'None')}</strong></div></div><h3>Change password</h3><p class="muted">Use a unique password with at least 12 characters. You will need to sign in again afterwards.</p><form id="password-form"><div id="password-error" class="alert alert-error" role="alert" hidden></div><div class="field"><label for="current-password">Current password</label><input id="current-password" name="currentPassword" type="password" autocomplete="current-password" required maxlength="128"/></div><div class="field"><label for="new-password">New password</label><input id="new-password" name="newPassword" type="password" autocomplete="new-password" required minlength="12" maxlength="128"/></div><div class="field"><label for="confirm-password">Confirm new password</label><input id="confirm-password" type="password" autocomplete="new-password" required minlength="12" maxlength="128"/></div><div class="form-actions"><button id="change-password" class="button button-primary" type="submit">Change password</button></div></form></div></section>`;
  document.querySelector('#password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = document.querySelector('#password-error');
    errorBox.hidden = true;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (values.newPassword !== document.querySelector('#confirm-password').value) {
      showFailure(new Error('The two new passwords must match.'), errorBox);
      return;
    }
    const button = document.querySelector('#change-password');
    setButton(button, true, 'Changing…');
    try {
      await api('/auth/password', { method: 'POST', body: JSON.stringify(values) });
      state.user = null;
      state.csrfToken = null;
      renderLogin();
      toast('Password changed. Sign in again with your new password.');
    } catch (error) {
      showFailure(error, errorBox);
      setButton(button, false, 'Change password');
    }
  });
}
let cameraAttempt = 0;
function closeCamera() {
  cameraAttempt++;
  scanner.stop();
  if (cameraDialog.open) cameraDialog.close();
}
async function openCamera() {
  const attempt = ++cameraAttempt;
  document.querySelector('#camera-message').textContent =
    'Allow camera access and keep the code inside the frame.';
  cameraDialog.showModal();
  try {
    await scanner.start((code) => {
      closeCamera();
      if (state.view === 'receiving' && !state.receipt) lookupProduct(code);
    });
  } catch (error) {
    if (attempt !== cameraAttempt) return;
    scanner.stop();
    document.querySelector('#camera-message').textContent =
      error.name === 'NotAllowedError'
        ? 'Camera access was denied. Allow it in the browser or use a connected scanner.'
        : error.name === 'NotFoundError'
          ? 'No camera was found. Use a connected scanner or type the code.'
          : error.message || 'Could not open the camera. Use a connected scanner or type the code.';
  }
}
document.querySelector('#camera-close').addEventListener('click', closeCamera);
document.querySelector('#camera-cancel').addEventListener('click', closeCamera);
cameraDialog.addEventListener('cancel', closeCamera);
cameraDialog.addEventListener('close', () => scanner.stop());
window.addEventListener('pagehide', () => scanner.stop());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) closeCamera();
});

if (isPreview) renderPreviewLanding();
else {
  try {
    await startSession();
  } catch (error) {
    renderLogin(error.status === 401 ? '' : error.message);
  }
}
