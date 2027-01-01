/**
 * La página install.dotrino.com en un navegador: es/en, a 360 px y en escritorio.
 *
 * Chromium propio de Playwright, sin ventana. No sale nada a la red: el sitio se construye en una
 * carpeta temporal, y id.dotrino.com y store.dotrino.com se sirven desde node_modules.
 * `node test/web-page.mjs <carpeta>` guarda ahí las capturas.
 */
import { chromium } from 'playwright'
import { build } from 'vite'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILTIN_SOURCES, installCommand } from '@dotrino/update/sources'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SHOTS = process.argv[2]
const SITE = 'https://install.dotrino.com/'
const COMMAND = installCommand('@dotrino/vaultd', { sources: BUILTIN_SOURCES })
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2'
}

let failed = 0
function check (name, ok, detail) {
  if (!ok) failed++
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ' — ' + JSON.stringify(detail)}`)
}

const out = mkdtempSync(path.join(tmpdir(), 'dotrino-install-page-'))
const FOLDERS = {
  'install.dotrino.com': out,
  'id.dotrino.com': path.join(ROOT, 'node_modules/@dotrino/identity/vault'),
  'store.dotrino.com': path.join(ROOT, 'node_modules/@dotrino/store/store')
}

const SIZES = { mobile: { width: 360, height: 740 }, desktop: { width: 1280, height: 800 } }
const TEXTS = {
  es: { h1: 'Una herramienta de Dotrino, con un comando', alt: 'Sin esto también se puede' },
  en: { h1: 'A Dotrino tool, with one command', alt: 'You can do without this' }
}
let browser
try {
  await build({ root: path.join(ROOT, 'web'), logLevel: 'error', build: { outDir: out, emptyOutDir: true } })
  // Ningún nombre resuelve: lo que no se sirve aquí, falla.
  browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND'] })
  for (const [size, viewport] of Object.entries(SIZES)) {
    for (const lang of ['es', 'en']) {
      const label = `${size} ${lang}`
      const ctx = await browser.newContext({ locale: lang === 'en' ? 'en-US' : 'es-EC', viewport, colorScheme: 'light' })
      await ctx.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.copied = t } } })
      })
      const hosts = new Set()
      const errors = []
      await ctx.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        hosts.add(url.hostname)
        const folder = FOLDERS[url.hostname]
        const file = folder && path.join(folder, url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname)
        if (!file || !existsSync(file)) return route.abort()
        await route.fulfill({
          body: readFileSync(file),
          contentType: TYPES[path.extname(file)] || 'application/octet-stream',
          headers: { 'access-control-allow-origin': '*' }
        })
      })
      const page = await ctx.newPage()
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(SITE)
      const ready = await page.waitForFunction(() => document.querySelector('dotrino-topbar')?.shadowRoot?.querySelector('dotrino-support')?.shadowRoot, null, { timeout: 5000 }).then(() => true, () => false)
      check(`${label}: the bar and the coin are there`, ready)
      await page.evaluate(async () => { await document.fonts.ready })

      const text = (l) => page.evaluate(() => document.body.innerText).then((t) => t.includes(TEXTS[l].h1) && t.includes(TEXTS[l].alt))
      check(`${label}: the page is in its language`, await text(lang) && await page.evaluate(() => document.documentElement.lang) === lang)
      check(`${label}: it shows the npm command of @dotrino/update`, await page.locator('[data-i18n="altb"] code').first().textContent() === COMMAND)
      check(`${label}: the page font is the one of the theme`, await page.evaluate(() => getComputedStyle(document.body).fontFamily.includes('Quicksand') && document.fonts.check('16px Quicksand')))
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      check(`${label}: no sideways scroll`, wide <= 0, wide)
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${size}-${lang}.png`), fullPage: true })

      await page.locator('[data-os="windows"]').click()
      const windows = await page.locator('#cmd').textContent()
      await page.locator('[data-os="linux"]').click()
      const linux = await page.locator('#cmd').textContent()
      check(`${label}: the tabs change the command`, windows.includes('/install.ps1') && linux === 'curl -fsSL https://install.dotrino.com/install.sh | sh -s -- @dotrino/vaultd', { windows, linux })
      await page.locator('[data-copy]').click()
      check(`${label}: the button copies the command`, await page.evaluate(() => window.copied) === linux)

      const other = lang === 'es' ? 'en' : 'es'
      await page.locator(`dotrino-topbar [data-lang="${other}"]`).click()
      check(`${label}: the bar switches the language`, await text(other))
      await page.reload()
      check(`${label}: the language is remembered`, await text(other))
      const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
      const light = await background()
      await page.getByTestId('theme-toggle').click()
      check(`${label}: the sun/moon changes the theme`, await background() !== light, light)
      await page.locator('dotrino-topbar button.profile').click()
      check(`${label}: the profile menu opens`, await page.getByTestId('profile-menu').isVisible())
      await page.keyboard.press('Escape')
      await page.locator('dotrino-support button.trigger').click()
      check(`${label}: the coin opens the support window`, await page.locator('dotrino-support dialog').isVisible())
      for (let i = 0; i < 50 && !hosts.has('store.dotrino.com'); i++) await page.waitForTimeout(100)
      check(`${label}: the visit reaches the store`, hosts.has('store.dotrino.com'), [...hosts])
      check(`${label}: nothing from outside Dotrino`, [...hosts].every((h) => h.endsWith('.dotrino.com')), [...hosts])
      check(`${label}: no page errors`, !errors.length, errors)
      await ctx.close()
    }
  }
} finally {
  await browser?.close()
  rmSync(out, { recursive: true, force: true })
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exitCode = failed ? 1 : 0
