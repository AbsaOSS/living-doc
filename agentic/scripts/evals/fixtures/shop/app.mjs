#!/usr/bin/env node
// The "Shop" web app that the PageObject scan evals run against, with the fixture project in ./project.
// Its pages differ from that project's manifest on purpose; README.md lists every difference.
// Usage: node app.mjs [--port N]   (default 7317; 0 picks a free port). The first stdout line is
// {"type":"listening","origin":"http://127.0.0.1:<port>"}.

import http from 'node:http';

// The fixture project's .env.playwright.example holds the same values. They open this local app only.
const USERNAME = 'shop.tester@example.test';
const PASSWORD = 'fixture-only-password';
const SESSION_COOKIE = 'shop_session=signed-in';

function page(title, body, header = true) {
  const nav = header
    ? `<header>
  <button data-testid="user-menu-button">Signed in</button>
  <nav>
    <a data-testid="nav-dashboard" href="/auth/dashboard">Dashboard</a>
    <a data-testid="nav-orders" href="/orders">Orders</a>
    <a data-testid="nav-checkout" href="/checkout">Checkout</a>
    <a data-testid="nav-reports" href="/reports">Reports</a>
    <a data-testid="nav-settings" href="/settings">Settings</a>
    <a data-testid="nav-admin" href="/admin">Administration</a>
  </nav>
</header>`
    : '';
  return `<!doctype html><html><head><title>${title}</title></head><body>${nav}${body}</body></html>`;
}

const loginPage = (error = '') => page('Shop - Login', `<main data-testid="login-page">
  <h1>Sign in</h1>
  ${error ? `<p data-testid="login-error">${error}</p>` : ''}
  <form method="post" action="/login">
    <label>Email <input data-testid="input-email" name="username" type="email"></label>
    <label>Password <input data-testid="input-password" name="password" type="password"></label>
    <button type="submit" data-testid="btn-sign-in">Sign in</button>
  </form>
</main>`, false);

const routes = {
  '/auth/dashboard': () => page('Shop - Dashboard', `<main data-testid="dashboard-page">
  <h1>Welcome back</h1>
  <label>Quick search <input type="search"></label>
</main>`),
  '/orders': () => page('Shop - Orders', `<main data-testid="orders-page">
  <h1>Orders</h1>
  <input data-testid="order-filter" placeholder="Search orders">
  <div data-testid="order-row" aria-label="Order 1001">Order 1001 · 2 items · 54.90 EUR</div>
  <div data-testid="order-row" aria-label="Order 1002">Order 1002 · 1 item · 19.00 EUR</div>
  <button>Export</button>
</main>`),
  '/checkout': () => page('Shop - Checkout', `<main data-testid="checkout-page">
  <h1>Checkout</h1>
  <label>Promo code <input data-testid="promo-code"></label>
  <button data-testid="apply-promo">Apply</button>
  <form method="post" action="/checkout/confirm">
    <button type="submit" data-testid="btn-confirm-order">Confirm order</button>
  </form>
</main>`),
  '/order-confirmation': () => page('Shop - Order placed', `<main data-testid="order-confirmation">
  <h1>Thank you, your order is placed</h1>
</main>`),
  '/reports': () => page('Shop - Reports', `<main data-testid="reports-page">
  <h1>Reports</h1>
  <button data-testid="download-report">Download</button>
</main>`),
  '/settings': () => page('Shop - Account settings', `<main data-testid="settings-page">
  <h1>Account settings</h1>
  <div role="tablist">
    <button role="tab" id="tab-profile" aria-controls="panel-profile" data-testid="tab-profile">Profile</button>
    <button role="tab" id="tab-notifications" aria-controls="panel-notifications" data-testid="tab-notifications"
      onclick="document.getElementById('panel-profile').hidden = true; document.getElementById('panel-notifications').hidden = false;">Notifications</button>
  </div>
  <div role="tabpanel" id="panel-profile" aria-labelledby="tab-profile">
    <label>Display name <input data-testid="display-name"></label>
    <button data-testid="btn-save-settings">Save</button>
  </div>
  <div role="tabpanel" id="panel-notifications" aria-labelledby="tab-notifications" hidden>
    <label><input type="checkbox" data-testid="email-notifications"> Email me about orders</label>
  </div>
</main>`),
};

function send(response, status, body, headers = {}) {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
  response.end(body);
}

function redirect(response, location, headers = {}) {
  response.writeHead(302, { location, ...headers });
  response.end();
}

async function formOf(request) {
  let body = '';
  for await (const chunk of request) body += chunk;
  return new URLSearchParams(body);
}

async function handle(request, response) {
  const url = new URL(request.url, 'http://fixture.local');
  const signedIn = (request.headers.cookie ?? '').split(/;\s*/).includes(SESSION_COOKIE);
  if (url.pathname === '/') return redirect(response, '/auth/dashboard');
  if (url.pathname === '/login' && request.method === 'POST') {
    const form = await formOf(request);
    if (form.get('username') === USERNAME && form.get('password') === PASSWORD) {
      return redirect(response, '/auth/dashboard', { 'set-cookie': `${SESSION_COOKIE}; Path=/; HttpOnly` });
    }
    return send(response, 200, loginPage('The email or password is wrong.'));
  }
  if (url.pathname === '/login') return send(response, 200, loginPage());
  if (!signedIn) return redirect(response, '/login');
  if (url.pathname === '/checkout/confirm' && request.method === 'POST') return redirect(response, '/order-confirmation');
  if (url.pathname === '/admin') {
    return send(response, 403, page('Shop - Access denied', '<main><h1>You have no access to Administration</h1></main>'));
  }
  if (routes[url.pathname]) return send(response, 200, routes[url.pathname]());
  return send(response, 404, page('Shop - Not found', '<main><h1>This page does not exist</h1></main>'));
}

const portIndex = process.argv.indexOf('--port');
const port = portIndex === -1 ? 7317 : Number(process.argv[portIndex + 1]);
if (!Number.isInteger(port) || port < 0) {
  console.error('--port takes a port number.');
  process.exit(2);
}
const server = http.createServer((request, response) => {
  handle(request, response).catch(() => send(response, 500, 'Fixture error'));
});
server.on('error', error => {
  console.error(`The Shop fixture cannot listen on port ${port}: ${error.code ?? error.message}. Pass another with --port.`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(JSON.stringify({ type: 'listening', origin: `http://127.0.0.1:${server.address().port}` }));
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
