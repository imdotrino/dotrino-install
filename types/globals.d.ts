// Lo que el navegador expone y TypeScript no trae en lib.dom (no es estándar, o todavía no).

/** Chromium: el prompt de instalar una PWA, diferido. */
interface BeforeInstallPromptEvent extends Event {
  prompt (): Promise<void>
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed', platform?: string }>
}

interface Navigator {
  /** iOS Safari: true cuando la página corre añadida a la pantalla de inicio. */
  standalone?: boolean
  /** Chrome Android: las apps nativas de `related_applications` que están instaladas. */
  getInstalledRelatedApps?: () => Promise<{ id?: string, url?: string, platform?: string }[]>
}

interface Window {
  /** La app nativa de Dotrino (iOS o Android) se anuncia así dentro de su WebView. */
  DotrinoNative?: unknown
  /** IE11 en Windows Phone se hacía pasar por iPhone; lo delata esto. */
  MSStream?: unknown
}
