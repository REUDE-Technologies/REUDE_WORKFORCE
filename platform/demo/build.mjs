// Generate a static-only Cloudflare Pages site in a NEW output folder.
// From platform: node demo/build.mjs <empty-output-directory>
import { build } from 'esbuild';
import { readFile, writeFile, copyFile, mkdir, readdir } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = fileURLToPath(new URL('.', import.meta.url));
const platform = resolve(here, '..');
const web = join(platform, 'frontend', 'public');
const entry = join(here, 'guest.mjs');
if (!process.argv[2]) throw new Error('Choose a new output directory outside the staff assets.');
const output = resolve(process.argv[2]);
const relativePath = relative(web, output);
assert(relativePath.startsWith('..') || isAbsolute(relativePath));
await mkdir(output, { recursive:true });
assert.equal((await readdir(output)).length, 0, 'Use an empty output directory');

function replaceBlock(code, from, until, replacement) {
  const start = code.indexOf(from);
  const end = code.indexOf(until, start+from.length);
  if (start < 0 || end < start) throw new Error(`Review changed sample interface: ${from}`);
  return code.slice(0,start) + replacement + code.slice(end);
}
const practiceOnly = {
  name: 'reude-practice-only',
  setup(builder) {
    builder.onResolve({ filter:/\/data\.mjs$/ }, () => ({path:entry}));
    builder.onLoad({ filter:/[\\/]js[\\/](app|actions|pages)\.mjs$/ }, async (args) => {
      let code = await readFile(args.path,'utf8');
      if (args.path.endsWith('app.mjs')) {
        code = replaceBlock(code, 'function gate() {', 'async function trackPage(key)',
          `function gate() { location.replace(location.origin + '/'); }\n`);
        code = code.replace('Demo with made-up data. See it as','Practice only · View as')
          .replaceAll(' · REUDE platform',' · REUDE demo')
          .replace('Link copied. Anyone with it can see this order’s progress.',
            'Practice link copied. It is available only in this tab.');
        code = replaceBlock(code, 'const pref = {', "if (pref.get('reude-3d')",
          `const prefs = new Map();\nconst pref = {get:k=>prefs.get(k), set:(k,v)=>prefs.set(k,v)};\n`);
      } else if (args.path.endsWith('actions.mjs')) {
        code = code.replace(/^  importOld: .*$/m, '')
          .replace(/^  password: .*$/m, '')
          .replace(/^const showPw = .*$/m,
            `const showPw = () => info('Sample account','This demonstration does not issue staff logins.');`)
          .replace("'Password reset'", "'Practice only · No real password changed'");
      } else {
        code = code.replace(/<a class="btn" href="\/api\/export">[^<]*<\/a>/g, '');
      }
      assert(!code.includes('/api/') && !code.includes('fetch('), 'Unexpected live route in demo UI');
      return {contents:code, loader:'js', resolveDir:resolve(args.path, '..')};
    });
  }
};
const result = await build({
  absWorkingDir:platform,entryPoints:{guest:entry},outdir:output,
  format:'esm',bundle:true,splitting:true,chunkNames:'part-[hash]',
  sourcemap:false,minify:true,metafile:true,write:false,legalComments:'inline',
  target:'es2022',charset:'utf8',plugins:[practiceOnly]
});
for (const name of Object.keys(result.metafile.inputs)) {
  const path = name.replaceAll('\\','/');
  assert(/^(frontend\/public\/(js|core|vendor)\/[^/]+\.(mjs|js)|tests\/(sample|store-memory)\.mjs|demo\/guest\.mjs)$/.test(path), `Disallowed source: ${name}`);
  assert(!path.endsWith('/js/data.mjs'));
}
for (const file of result.outputFiles) {
  assert(!/workforce\.reude\.tech|\.workers\.dev|\/api\/|DATABASE_URL|reude-office-v1|cloudflare:workers|__Host-reude|REUDE_TRANSFER_SECRET/i.test(file.text), 'Live app reference not allowed');
  await writeFile(file.path,file.contents,{flag:'wx'});
}
await mkdir(join(output,'assets'));
await copyFile(join(here,'index.html'),join(output,'index.html'));
for (const asset of ['app.css','assets/icon.png','assets/reude-logo.png']) {
  await copyFile(join(web,asset),join(output,asset));
}
await copyFile(join(web,'vendor','three-LICENSE.txt'),join(output,'three-LICENSE.txt'));
await writeFile(join(output,'404.html'),
  '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>REUDE demo</title><p>No such demo page. <a href="/">Return to the sample workspace</a>.</p></html>');
await writeFile(join(output,'_headers'), `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  X-Robots-Tag: noindex, nofollow
  Cross-Origin-Opener-Policy: same-origin
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'none'
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Cache-Control: no-cache, must-revalidate
`);
console.log(JSON.stringify({modules:Object.keys(result.metafile.inputs).length, chunks:result.outputFiles.length, staticOnly:true}));
