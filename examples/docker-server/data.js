'use strict';

/**
 * Generates the same list of customers on the server and on the client, so the
 * client can check that what arrived is exactly what was sent. Deterministic: it
 * depends only on n.
 */

const NAMES = ['Ana', 'Bruno', 'Cecília', 'João', 'Márcia', 'Pedro', 'Luísa', 'Tomé'];
const CITIES = ['São Paulo', 'Belo Horizonte', 'Curitiba', 'Recife', 'Porto Alegre', 'Belém'];

function generateCustomers(n) {
  const rows = new Array(n);
  let s = 12345;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < n; i++) {
    const name = `${NAMES[i % NAMES.length]} ${i}`;
    rows[i] = {
      id: i + 1,
      name,
      email: `customer${i + 1}@example.com`,
      city: CITIES[Math.floor(rnd() * CITIES.length)],
      active: rnd() > 0.3,
      balance: i % 17 === 0 ? null : Math.round(rnd() * 1e6) / 100,
      orders: Math.floor(rnd() * 500),
    };
  }
  return rows;
}

module.exports = { generateCustomers };
