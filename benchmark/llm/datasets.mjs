/**
 * Datasets for the LLM format benchmark — deterministic
 * (fixed seed) and representative of real prompt usage:
 *   users    — uniform table (best case for tabular formats)
 *   metrics  — time series with repeated values
 *   config   — nested struct (application configuration)
 *   orders   — API response with nested lists (items inside orders)
 */

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ['Maria Silva', 'João Santos', 'Ana Oliveira', 'Pedro Costa', 'Lucia Ferreira',
  'Carlos Souza', 'Beatriz Lima', 'Rafael Alves', 'Fernanda Rocha', 'Marcos Pereira',
  'Juliana Martins', 'Bruno Carvalho', 'Camila Ribeiro', 'Diego Gomes', 'Patrícia Nunes'];
const CITIES = ['São Paulo', 'Rio de Janeiro', 'Belo Horizonte', 'Salvador', 'Curitiba',
  'Recife', 'Porto Alegre', 'Fortaleza'];
const SERVICES = ['api-gateway', 'auth', 'payments', 'catalog', 'search'];
const STATUS = ['paid', 'shipped', 'delivered', 'cancelled'];
const SKUS = ['SKU-TV-55', 'SKU-CABLE-2M', 'SKU-HEADSET-BT', 'SKU-MOUSE', 'SKU-KEYBOARD', 'SKU-HD-1T'];

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`;
const money = (x) => Math.round(x * 100) / 100;
const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, '.');

export function users(n = 100) {
  const r = rng(101);
  const base = Date.UTC(2025, 0, 1);
  return Array.from({ length: n }, (_, i) => {
    const name = NAMES[Math.floor(r() * NAMES.length)];
    return {
      id: i + 1,
      name,
      email: `${slug(name)}${i + 1}@example.com`,
      city: CITIES[Math.floor(r() * CITIES.length)],
      age: 18 + Math.floor(r() * 60),
      active: r() < 0.7,
      signup: iso(new Date(base + Math.floor(r() * 600) * 86400000)),
      balance: money(r() * 5000),
    };
  });
}

export function metrics(n = 200) {
  const r = rng(202);
  const base = Date.UTC(2026, 10, 1, 0, 0, 0);
  return Array.from({ length: n }, (_, i) => ({
    ts: iso(new Date(base + i * 60000)),
    service: SERVICES[i % SERVICES.length],
    latency_ms: 20 + Math.floor(r() * 300),
    errors: r() < 0.85 ? 0 : 1 + Math.floor(r() * 5),
    cpu: Math.round(r() * 1000) / 10,
  }));
}

export function config() {
  return {
    app: { name: 'online-store', version: '3.12.0', environment: 'production', debug: false, port: 8080 },
    database: {
      host: 'db.internal.example.com', port: 5432, name: 'store', ssl: true,
      pool: { min: 2, max: 40, timeout_ms: 30000, idle_ms: 10000 },
      replica: { host: 'db-replica.internal.example.com', port: 5432, read_only: true },
    },
    cache: { type: 'redis', host: 'cache.internal.example.com', port: 6379, ttl_s: 3600, prefix: 'store:' },
    payments: {
      provider: 'easypay', currency: 'BRL', max_installments: 12, monthly_interest: 1.99,
      antifraud: { active: true, score_limit: 75, manual_review_above: 5000 },
    },
    features: { new_checkout: true, recommendations: true, support_chat: false, shipping_coupon: true },
    limits: { requests_per_minute: 600, upload_size_mb: 10, items_per_order: 50 },
  };
}

export function orders(n = 30) {
  const r = rng(303);
  const base = Date.UTC(2026, 9, 1);
  return Array.from({ length: n }, (_, i) => {
    const name = NAMES[Math.floor(r() * NAMES.length)];
    const items = Array.from({ length: 1 + Math.floor(r() * 4) }, () => ({
      sku: SKUS[Math.floor(r() * SKUS.length)],
      qty: 1 + Math.floor(r() * 3),
      price: money(20 + r() * 2000),
    }));
    return {
      id: 1000 + i,
      date: iso(new Date(base + Math.floor(r() * 40) * 86400000)),
      customer: { name, email: `${slug(name)}@example.com`, city: CITIES[Math.floor(r() * CITIES.length)] },
      items,
      total: money(items.reduce((a, it) => a + it.qty * it.price, 0)),
      status: STATUS[Math.floor(r() * STATUS.length)],
    };
  });
}

/** One order with a customer and 25 items — a record with a list of records inside (decision 3.2). */
export function singleOrder() {
  const r = rng(404);
  const items = Array.from({ length: 25 }, () => ({
    sku: SKUS[Math.floor(r() * SKUS.length)],
    qty: 1 + Math.floor(r() * 3),
    price: money(20 + r() * 2000),
    gift: r() < 0.2,
  }));
  return {
    id: 5001,
    date: '2026-10-15T14:30:00Z',
    customer: { name: 'Maria Silva', email: 'maria.silva@example.com', city: 'São Paulo' },
    items,
    total: money(items.reduce((a, it) => a + it.qty * it.price, 0)),
    status: 'paid',
  };
}

/** Every dataset, each one as a top-level object { name: data }. */
export function allDatasets() {
  return {
    users: { users: users() },
    metrics: { metrics: metrics() },
    config: config(),
    orders: { orders: orders() },
    order: { order: singleOrder() },
  };
}
