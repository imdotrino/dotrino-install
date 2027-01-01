// Lo que se publica en install.dotrino.com, sin navegador: construye en una carpeta temporal y mira
// los archivos. Y corre install.sh con un npx de mentira.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { BUILTIN_SOURCES, installCommand } from '@dotrino/update/sources'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const WEB = join(ROOT, 'web')
const tmp = mkdtempSync(join(tmpdir(), 'dotrino-install-web-'))
after(() => rmSync(tmp, { recursive: true, force: true }))

const out = join(tmp, 'dist')
const modules = new Set()
await build({
  root: WEB,
  logLevel: 'error',
  build: { outDir: out, emptyOutDir: true },
  plugins: [{ name: 'seen', moduleParsed: (m) => { modules.add(m.id) } }]
})
const files = readdirSync(out, { recursive: true, encoding: 'utf8' }).filter((f) => statSync(join(out, f)).isFile())
const page = readFileSync(join(out, 'index.html'), 'utf8')
const command = installCommand('@dotrino/vaultd', { sources: BUILTIN_SOURCES })
const registry = command.match(/--@dotrino:registry=\S+/)[0]

test('no output file names jsDelivr', () => {
  assert.ok(files.some((f) => f.endsWith('.js')) && files.some((f) => f.endsWith('.css')), files.join())
  assert.deepEqual(files.filter((f) => /jsdelivr/i.test(readFileSync(join(out, f), 'latin1'))), [])
})

test('the page loads nothing from outside Dotrino', () => {
  const loaded = [...page.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="(https?:\/\/[^"]+)"/g)].map((m) => new URL(m[1]).hostname)
  assert.deepEqual(loaded.filter((h) => !h.endsWith('.dotrino.com')), [])
})

test('the forge publishes this folder: package.json points to it', () => {
  const { dotrino } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(dotrino.site, 'install')
  assert.equal(dotrino.dist, 'web/dist')
  assert.equal(dotrino.build, undefined) // la de la forja por defecto: npm ci, type-check y build
})

test('the scripts and the static files keep their address and their content', () => {
  for (const f of ['install.sh', 'install.ps1', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'og.jpg', 'robots.txt', 'sitemap.xml']) {
    assert.ok(readFileSync(join(out, f)).equals(readFileSync(join(WEB, f))), f)
  }
  assert.match(page, /<link rel="icon" type="image\/svg\+xml" href="icon\.svg"/)
  assert.match(page, /<link rel="apple-touch-icon" href="icon-192\.png"/)
})

test('the page ships the exact versions of package.json, one copy of each', () => {
  const { devDependencies } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const used = {}
  for (const dir of new Set([...modules].map((id) => id.match(/^.*\/node_modules\/@dotrino\/[^/]+/)?.[0]).filter(Boolean))) {
    const { name, version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.equal(used[name], undefined, `two copies of ${name}`)
    used[name] = version
  }
  for (const name of ['@dotrino/identity', '@dotrino/store', '@dotrino/theme', '@dotrino/topbar']) {
    assert.equal(used[name], devDependencies[name], name)
  }
})

test('the npm command is the one of @dotrino/update, in both languages', () => {
  assert.equal(page.split(`<code>${command}</code>`).length - 1, 2)
  assert.doesNotMatch(page, /npx -y|VITE_/)
})

test('install.sh --run-once asks the Dotrino registry', { skip: process.platform === 'win32' }, () => {
  const fake = join(tmp, 'npx')
  writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@"\n')
  chmodSync(fake, 0o755)
  const said = execFileSync('sh', [join(WEB, 'install.sh'), '--run-once', '@dotrino/inspector', 'a b'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, PATH: tmp + delimiter + process.env.PATH, DOTRINO_HOME: join(tmp, 'home') }
  })
  assert.deepEqual(said.trim().split('\n'), ['-y', registry, '@dotrino/inspector', 'a b'])
})

// Sin PowerShell en Linux: se mira el texto.
test('install.ps1 --run-once asks the Dotrino registry', () => {
  const ps1 = readFileSync(join(WEB, 'install.ps1'), 'utf8')
  const set = ps1.indexOf(`$dotrinoRegistry = '${registry}'`)
  const use = ps1.indexOf('& npx.cmd -y $dotrinoRegistry $Pkg @Rest')
  assert.ok(set > 0 && use > set, `${set} ${use}`)
})
