// La página install.dotrino.com → web/dist. El paquete @dotrino/install (../src) no pasa por aquí.
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import { BUILTIN_SOURCES, installCommand } from '@dotrino/update/sources'

// Se publican en la raíz del sitio con su nombre, tal cual. install.sh e install.ps1 son lo que baja
// el comando que la gente ya tiene copiado: su dirección no cambia.
const STATIC_FILES = [
  'install.sh', 'install.ps1', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
  'og.jpg', 'robots.txt', 'sitemap.xml'
]

/** @returns {import('vite').Plugin} */
function copyStaticFiles () {
  return {
    name: 'copy-static-files',
    apply: 'build',
    generateBundle () {
      for (const fileName of STATIC_FILES) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(new URL(fileName, import.meta.url)) })
      }
    }
  }
}

const CDN_FALLBACK = /try \{ return await import\('@dotrino\/store'\) \}\s*catch \{ return await import\(\/\* @vite-ignore \*\/ _STORE_CDN\) \}/
const CDN_URL = /const _STORE_CDN = '[^']*'\n/

/**
 * @dotrino/support 0.10.2 pide el almacén a jsDelivr si la página no lo trae. Aquí va empaquetado,
 * así que ese camino se quita. Si support cambia ese trozo, el build se para: entonces se revisa, o
 * se borra este plugin.
 * @returns {import('vite').Plugin}
 */
function dropStoreCdn () {
  return {
    name: 'drop-store-cdn',
    apply: 'build',
    transform (code, id) {
      if (!/\/@dotrino\/support\/src\/index\.js$/.test(id.split('?')[0])) return
      if (!CDN_FALLBACK.test(code) || !CDN_URL.test(code)) this.error('the CDN fallback of @dotrino/support is not where it was')
      return { code: code.replace(CDN_URL, '').replace(CDN_FALLBACK, "return await import('@dotrino/store')"), map: null }
    }
  }
}

// La forja pone <meta name="commit"> (CONVENCIONES §3).
export default defineConfig({
  base: './',
  // El comando sin instalador, para index.html. Con el directorio de fuentes que trae el paquete y
  // no con el de esta máquina: el build da lo mismo en todas partes.
  define: {
    'import.meta.env.VITE_INSTALL_COMMAND': JSON.stringify(installCommand('@dotrino/vaultd', { sources: BUILTIN_SOURCES }))
  },
  // El topbar pide otra versión del tema: sale una sola copia, la del package.json.
  resolve: { dedupe: ['@dotrino/identity', '@dotrino/store', '@dotrino/theme'] },
  plugins: [copyStaticFiles(), dropStoreCdn()]
})
