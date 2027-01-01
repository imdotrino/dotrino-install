// Qué comando deja cada paquete, por los dos caminos del instalador: desde cero (en ~/.dotrino) y al
// actualizar lo que ya estaba en el npm global. Paquetes inventados, un registro falso en esta
// máquina, y HOME, caché y prefijo de npm en una carpeta temporal.
//
// El ámbito inventado no es @dotrino a propósito: el instalador fija el registro de @dotrino, y así
// nada sale a la red. install.ps1 necesita Windows (npm.cmd); en los demás sistemas se salta.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const WEB = fileURLToPath(new URL('../web/', import.meta.url))
const WINDOWS = process.platform === 'win32'
const tmp = mkdtempSync(join(tmpdir(), 'dotrino-install-commands-'))
const VERSION = '1.0.0'

// `commands`: los que tiene que dejar, en orden. El primero es el que se arranca.
const CASES = [
  { id: 'text', title: 'bin as text', bin: 'text.js', commands: ['acme-text'] },
  { id: 'one', title: 'bin with one command', bin: { solo: 'solo.js' }, commands: ['solo'] },
  { id: 'many', title: 'bin with several commands', bin: { zeta: 'zeta.js', alfa: 'alfa.js' }, commands: ['zeta', 'alfa'] },
  { id: 'none', title: 'no bin', commands: [] },
  // npm necesita leerlo para instalar: se estropea al final, en su propio postinstall.
  { id: 'broken', title: 'unreadable package.json', bin: { broken: 'broken.js' }, broken: true, commands: [] }
]
const PACKAGES = CASES.flatMap((c) => ['', '@acme/'].map((scope) => ({ ...c, name: `${scope}acme-${c.id}` })))

/** @type {Map<string, Buffer>} */
const tarballs = new Map()
/** @type {string[]} */
const unknown = []
let registry = ''

const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).slice(1)
  if (path.endsWith('.tgz') && tarballs.has(path.slice(0, -4))) return res.end(tarballs.get(path.slice(0, -4)))
  const tgz = tarballs.get(path)
  if (!tgz) { unknown.push(path); res.statusCode = 404; return res.end('{}') }
  const { manifest } = PACKAGES.find((p) => p.name === path)
  const integrity = 'sha512-' + createHash('sha512').update(tgz).digest('base64')
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({
    name: path,
    'dist-tags': { latest: VERSION },
    versions: { [VERSION]: { ...manifest, hasInstallScript: !!manifest.scripts, dist: { integrity, tarball: `${registry}/${path}.tgz` } } }
  }))
})

before(async () => {
  for (const [i, p] of PACKAGES.entries()) {
    const dir = join(tmp, 'src', String(i))
    mkdirSync(join(dir, 'package'), { recursive: true })
    p.manifest = { name: p.name, version: VERSION }
    if (p.bin) p.manifest.bin = p.bin
    if (p.broken) p.manifest.scripts = { postinstall: 'node break.js' }
    const put = (file, text) => writeFileSync(join(dir, 'package', file), text)
    put('package.json', JSON.stringify(p.manifest))
    if (p.broken) put('break.js', 'require("fs").writeFileSync("package.json", "{ half")')
    for (const file of typeof p.bin === 'string' ? [p.bin] : Object.values(p.bin ?? {})) {
      put(file, `#!/usr/bin/env node\nconsole.log(${JSON.stringify('ran ' + file)}, JSON.stringify(process.argv.slice(2)))\n`)
    }
    execFileSync('tar', ['-czf', 'package.tgz', 'package'], { cwd: dir })
    tarballs.set(p.name, readFileSync(join(dir, 'package.tgz')))
  }
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  registry = `http://127.0.0.1:${server.address().port}`
})

after(() => {
  server.close()
  rmSync(tmp, { recursive: true, force: true })
})

/** Una máquina nueva: su HOME, su npm global y nada del entorno de quien corre la prueba. */
function machine () {
  const root = mkdtempSync(join(tmp, 'machine-'))
  const home = join(root, 'home')
  const globalPrefix = join(root, 'global')
  const globalModules = WINDOWS ? join(globalPrefix, 'node_modules') : join(globalPrefix, 'lib', 'node_modules')
  for (const d of [home, globalModules, join(root, 'temp')]) mkdirSync(d, { recursive: true })
  const system = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'ComSpec', 'PROCESSOR_ARCHITECTURE']
  const env = {
    ...Object.fromEntries(system.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'appdata'),
    LOCALAPPDATA: join(home, 'localappdata'),
    TEMP: join(root, 'temp'),
    TMP: join(root, 'temp'),
    DOTRINO_HOME: join(home, '.dotrino'),
    DOTRINO_IDENTITY_SOCKET: '/nonexistent',
    npm_config_prefix: globalPrefix,
    npm_config_registry: registry,
    npm_config_cache: join(root, 'cache'),
    npm_config_userconfig: join(root, 'user-npmrc'),
    npm_config_globalconfig: join(root, 'global-npmrc'),
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false'
  }
  return { home, globalModules, env, bin: join(home, '.dotrino', 'bin'), own: join(home, '.dotrino') }
}

const quote = (s) => `'${s.replaceAll("'", "''")}'`
const INSTALLERS = [
  {
    file: 'install.sh',
    skip: WINDOWS && 'needs a POSIX system',
    // Por stdin, como `curl … | sh -s -- …`.
    command: (args) => ['sh', ['-s', '--', ...args], readFileSync(join(WEB, 'install.sh'))]
  },
  {
    file: 'install.ps1',
    skip: !WINDOWS && 'needs Windows',
    // `--no-path`: el PATH del usuario vive en el registro de Windows, no en la carpeta temporal.
    command: (args) => ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      `& ([scriptblock]::Create((Get-Content -Raw -Encoding UTF8 -LiteralPath ${quote(join(WEB, 'install.ps1'))}))) --no-path ${args.map(quote).join(' ')}`], '']
  }
]

/** @returns {Promise<{ code: number | null, said: string }>} */
function run ([command, args, input], env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd: env.HOME })
    let said = ''
    child.stdout.on('data', (d) => { said += d })
    child.stderr.on('data', (d) => { said += d })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, said }))
    child.stdin.on('error', () => {}) // el instalador puede terminar sin leerlo entero
    child.stdin.end(input)
  })
}

for (const { file, skip, command } of INSTALLERS) {
  for (const p of PACKAGES) {
    for (const path of ['from scratch', 'updating the global copy']) {
      test(`${file}, ${path}: ${p.title} (${p.name})`, { skip }, async () => {
        const m = machine()
        const updating = path !== 'from scratch'
        const old = join(m.globalModules, p.name)
        if (updating) {
          mkdirSync(old, { recursive: true })
          writeFileSync(join(old, 'package.json'), JSON.stringify({ name: p.name, version: '0.9.0' }))
        }
        const { code, said } = await run(command([p.name, 'hello', 'a']), m.env)

        // Fue por el camino que dice la prueba.
        assert.equal(/is already installed in/.test(said), updating, said)
        assert.equal(existsSync(m.own), !updating, said)
        assert.deepEqual(unknown, [])

        if (p.broken) {
          assert.equal(code, 1, said)
          assert.match(said, new RegExp(`installed, but the package\\.json of ${p.name} cannot be read back from `))
          assert.doesNotMatch(said, /declares no command|Installed:|\n {4}at /)
          assert.equal(existsSync(join(m.home, '.profile')), false) // no llegó al PATH
          return
        }
        assert.equal(code, 0, said)
        assert.doesNotMatch(said, /cannot be read back/)
        if (!updating) {
          const left = existsSync(m.bin) ? readdirSync(m.bin).filter((f) => !/\.(cmd|ps1)$/.test(f)) : []
          assert.deepEqual(left.sort(), [...p.commands].sort())
          assert.equal(/declares no command/.test(said), p.commands.length === 0, said)
        } else {
          assert.equal(JSON.parse(readFileSync(join(old, 'package.json'), 'utf8')).version, VERSION)
        }
        if (p.commands.length === 0) return assert.doesNotMatch(said, /ran /)
        const script = typeof p.bin === 'string' ? p.bin : p.bin[p.commands[0]]
        assert.ok(said.includes(`> ${p.commands[0]} hello a`) || said.includes(`→ ${p.commands[0]} hello a`), said)
        assert.ok(said.includes(`ran ${script} ["hello","a"]`), said)
      })
    }
  }
}

test('each installer reads the command names in one place', () => {
  const count = (file, re) => (readFileSync(join(WEB, file), 'utf8').match(re) ?? []).length
  assert.equal(count('install.sh', /typeof [\w.]*bin\b/g), 1)
  assert.equal(count('install.ps1', /bin -is \[string\]/g), 1)
})
