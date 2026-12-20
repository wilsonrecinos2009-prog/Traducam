# TraducCam — Traductor Visual en Tiempo Real

Aplicación web progresiva (PWA) instalable en Android que utiliza la cámara del dispositivo para detectar texto automáticamente, reconocer su idioma original y superponer la traducción al español directamente sobre la imagen en tiempo real.

## Arquitectura modular

- `src/modules/CameraManager.tsx` — Gestiona permisos de cámara, cámara trasera por defecto (`environment`), cambio a frontal (`user`), verificación HTTPS, geometría exacta `object-cover` / `object-contain` y captura periódica no bloqueante.
- `src/modules/TextRecognition.ts` — Captura fotogramas en un canvas reutilizable de bajo consumo, calcula firmas de luminancia para omitir escenas estáticas y envía solicitudes abortables al backend (`/api/translate-frame`).
- `src/modules/LanguageDetection.ts` — Normaliza códigos ISO 639-1, provee nombres en español, detección rápida por alfabeto Unicode y omisión de texto que ya está en español.
- `src/modules/TranslationEngine.ts` — Orquesta análisis, deduplicación espacial, caché persistente LRU en `localStorage`, estabilización temporal por IoU y lectura en voz (`speechSynthesis`).
- `src/modules/TranslationOverlay.tsx` — Proyecta las traducciones alineadas sobre el video o foto con compensación de recorte y espejo, contraste mínimo WCAG AA y ajuste dinámico de tamaño de fuente.
- `src/modules/Settings.tsx` — Panel deslizable con perfiles de rendimiento para Android de gama baja/media/alta, apariencia de recuadros, voz, estadísticas/limpieza de caché e instalación PWA.
- `src/modules/PWAConfiguration.tsx` — Registro del Service Worker, detección de conexión, aviso sin conexión y botón nativo de instalación (`beforeinstallprompt` + guía para iOS).
- `server.ts` — Servidor Express que procesa el reconocimiento OCR, detección de idioma y traducción al español mediante Gemini (`gemini-helium`).

## Requisitos y notas importantes

- **Conexión a Internet**: El reconocimiento OCR y la traducción en tiempo real requieren conexión a Internet. La caché local reutiliza frases ya traducidas cuando no cambian o si se pierde la señal momentáneamente.
- **HTTPS obligatorio**: Para acceder a la cámara en teléfonos Android (fuera de `localhost`), la aplicación debe publicarse bajo **HTTPS**.

## Ejecutar en local

1. Instala las dependencias:
   ```bash
   npm install
   ```
2. Configura la variable `GEMINI_API_KEY` en tu entorno (`.env`). Consulta `.env.example`.
3. Inicia el servidor de desarrollo:
   ```bash
   npm run dev
   ```
4. Abre `http://localhost:3000`.

## Compilar y publicar

```bash
npm run build
NODE_ENV=production npm start
```

Despliega el servicio en cualquier plataforma Node.js con soporte HTTPS (por ejemplo, Cloud Run, Render o Fly.io) configurando la variable de entorno `GEMINI_API_KEY`.

## Publicar en GitHub Pages

Este repositorio incluye el flujo automático `.github/workflows/deploy.yml` para compilar la aplicación React/Vite y evitar la pantalla en blanco que ocurre al publicar `index.html` sin compilar:

1. En GitHub, abre **Settings → Pages**.
2. En **Build and deployment → Source**, selecciona **GitHub Actions**.
3. Al hacer push a `main`, se compilará `dist/` con rutas relativas y se publicará automáticamente.

**Importante:** GitHub Pages solo aloja archivos estáticos (no ejecuta `server.ts`). Para que el reconocimiento OCR y la traducción en vivo (`/api/translate-frame`) funcionen desde GitHub Pages, despliega también el backend Node.js en un servicio HTTPS (Cloud Run, Render, Railway, etc.) y configura la variable `VITE_API_BASE_URL` en **Settings → Secrets and variables → Actions → Variables** con la URL pública de ese servidor.

## Instalación en Android

1. Abre la URL HTTPS publicada en **Google Chrome** en Android.
2. Pulsa **Instalar app** dentro de la interfaz o en el menú **⋮ → Instalar aplicación**.
3. Concede permiso de cámara al abrir TraducCam por primera vez. A partir de ahí solo tienes que enfocar cualquier texto.
