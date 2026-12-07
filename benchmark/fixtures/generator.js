'use strict';

/**
 * DION Benchmark — Fixture generator
 *
 * Generates the test data for each comparison profile.
 * Every fixture is deterministic (fixed seed).
 *
 * Profiles:
 *   Profile A — JSON-compatible: null, bool, number, string, array, object
 *   Profile B — Config: + datetime, nested sections
 *   Profile C — Tabular: homogeneous arrays of objects (500 rows)
 *   Profile D — Extended DION: set, map, blob, route, metadata (DION-only)
 */

// ── Deterministic data ─────────────────────────────────────────

const NAMES = ['Maria Silva', 'João Santos', 'Ana Oliveira', 'Pedro Costa', 'Lucia Ferreira',
  'Carlos Souza', 'Beatriz Lima', 'Rafael Alves', 'Fernanda Rocha', 'Marcos Pereira'];

const CITIES = ['São Paulo', 'Rio de Janeiro', 'Belo Horizonte', 'Salvador', 'Fortaleza',
  'Curitiba', 'Manaus', 'Recife', 'Porto Alegre', 'Goiânia'];

const CATEGORIES = ['electronics', 'clothing', 'food', 'furniture', 'sports'];

function seeded(i, max) { return i % max; }

// ── Profile A — JSON-compatible ────────────────────────────────

function generateProfileA(count = 100) {
  const items = [];
  for (let i = 0; i < count; i++) {
    items.push({
      id: i + 1,
      name: NAMES[seeded(i, NAMES.length)],
      active: i % 3 !== 0,
      score: parseFloat((Math.sin(i) * 100 + 100).toFixed(2)),
      tags: ['tag' + (i % 5), 'category' + (i % 3)],
      meta: {
        created: null,
        version: i % 10,
        description: `Item number ${i + 1} for benchmark tests`,
      },
    });
  }
  return { items };
}

// ── Profile B — Config ─────────────────────────────────────────

function generateProfileB() {
  return {
    app: {
      name: 'DION Benchmark App',
      version: '2.0.0',
      environment: 'production',
      debug: false,
      started: '2026-07-30T00:00:00Z',
    },
    database: {
      host: 'db.example.com',
      port: 5432,
      name: 'dion_db',
      ssl: true,
      pool: {
        min: 2,
        max: 20,
        timeout: 30000,
        idle: 10000,
      },
    },
    cache: {
      type: 'redis',
      host: 'cache.example.com',
      port: 6379,
      ttl: 3600,
      prefix: 'dion:',
    },
    security: {
      jwt_expiration: 86400,
      bcrypt_rounds: 12,
      cors_origins: ['https://app.example.com', 'https://admin.example.com'],
      rate_limit: {
        window: 60000,
        max: 100,
        skip_successful: false,
      },
    },
    services: {
      email: {
        provider: 'smtp',
        host: 'smtp.example.com',
        port: 587,
        tls: true,
        user: 'noreply@example.com',
      },
      storage: {
        provider: 's3',
        bucket: 'dion-assets',
        region: 'us-east-1',
        cdn: 'https://cdn.example.com',
      },
    },
    monitoring: {
      enabled: true,
      interval: 5000,
      alerts: {
        cpu_threshold: 80,
        memory_threshold: 85,
        disk_threshold: 90,
      },
    },
  };
}

// ── Profile C — Tabular ────────────────────────────────────────

function generateProfileC(count = 500) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      id: i + 1,
      name: NAMES[seeded(i, NAMES.length)],
      city: CITIES[seeded(i, CITIES.length)],
      category: CATEGORIES[seeded(i, CATEGORIES.length)],
      price: parseFloat((50 + (i % 950) + (i * 0.37 % 1)).toFixed(2)),
      stock: (i * 7 + 3) % 200,
      active: i % 4 !== 0,
      rating: parseFloat((1 + (i % 40) / 10).toFixed(1)),
    });
  }
  return rows;
}

// ── Profile D — Extended DION ──────────────────────────────────

function generateProfileD() {
  // This profile has no direct JSON equivalent.
  // Used only to show what DION represents natively.
  return {
    route: { method: 'POST', endpoint: '/api/v1/orders', version: '1' },
    sign: { algo: 'sha256', hash: 'abc123def456' },
    data: {
      order_id: 9001,
      customer: 'Maria Silva',
      created: '2026-07-30T00:00:00-03:00',
      items: ['product-1', 'product-2', 'product-3'],
      groups: ['premium', 'beta', 'premium'],  // a set dedupes
      permissions: { admin: 'rw', user: 'r', guest: 'none' },
    },
  };
}

module.exports = {
  generateProfileA,
  generateProfileB,
  generateProfileC,
  generateProfileD,
};
