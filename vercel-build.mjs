// Only browser assets belong in the public output. The imported workbook and invoice
// fixtures are server inputs; Vercel bundles them with the functions that use them.
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';

mkdirSync('dist/lib', { recursive: true });
for (const file of ['index.html', 'app.js', 'invoice.js', 'style.css', 'tracking.css', 'invoice.css']) {
  copyFileSync(file, `dist/${file}`);
}
for (const file of readdirSync('lib')) {
  if (file.endsWith('.js')) copyFileSync(`lib/${file}`, `dist/lib/${file}`);
}
