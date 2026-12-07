'use strict';

// Informational gate: only compares measurements from the same runtime/platform and
// never fails CI because of variation between machines. The raw result stays in the
// benchmark-results/ directory for auditing and later analysis.
const fs = require('node:fs');
const path = require('node:path');

const profile = process.argv.includes('--profile')
  ? process.argv[process.argv.indexOf('--profile') + 1]
  : undefined;
const directory = path.join(__dirname, '..', 'benchmark-results');
const files = fs.existsSync(directory)
  ? fs.readdirSync(directory).filter((file) => file.endsWith('.json')).sort()
  : [];
if (files.length === 0) {
  console.log('Benchmark gate: no result available to compare.');
  process.exit(0);
}

const reports = files.map((file) => ({ file, report: JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8')) }));
const current = reports.at(-1);
const previous = reports.slice(0, -1).reverse().find(({ report }) =>
  report.meta.profile === (profile || report.meta.profile)
  && report.environment.node === current.report.environment.node
  && report.environment.platform === current.report.environment.platform
  && report.environment.arch === current.report.environment.arch
);
if (!previous) {
  console.log('Benchmark gate: no comparable baseline exists yet; result validated and saved.');
  process.exit(0);
}

const oldCases = new Map(previous.report.profiles.flatMap((item) => item.cases).map((item) => [item.name, item]));
for (const item of current.report.profiles.flatMap((profileItem) => profileItem.cases)) {
  const old = oldCases.get(item.name);
  if (old && item.parse.median > old.parse.median * 1.25) {
    console.log(`::warning::Benchmark: ${item.name} was ${Math.round((item.parse.median / old.parse.median - 1) * 100)}% above the previous comparable median.`);
  }
}
console.log(`Benchmark gate: compared ${current.file} with ${previous.file}; warning only, no blocking threshold.`);
