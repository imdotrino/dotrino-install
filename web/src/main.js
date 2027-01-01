// El orden importa: style.css usa y pisa lo del tema.
import '@dotrino/theme/theme.css'
import './style.css'
import '@dotrino/topbar' // trae <dotrino-support>
// El idioma y el comando por sistema van en index.html, en un script normal: así se ven desde el
// primer momento, sin esperar a este módulo.
