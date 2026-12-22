# TeclaMesa

**Ábrela en vivo (sin instalar nada):** [https://patatafrita360-coder.github.io/teclamesa/](https://patatafrita360-coder.github.io/teclamesa/)

Convierte cualquier mesa despejada en un teclado **QWERTY español (con `Ñ`)** en tiempo real directamente desde el navegador. Combina seguimiento local de ambas manos (**MediaPipe HandLandmarker**), detección acústica del golpecito en la mesa (**Web Audio API**), homografía proyectiva 2D y decodificación contextual con **Gemini**.

El vídeo de tu cámara y el audio del micrófono **se procesan 100 % en local** en el modo principal; a la API de Gemini únicamente se envían las probabilidades de las teclas pulsadas (unos pocos bytes por palabra). Además incluye un **modo experimental de clip de vídeo a 16 FPS** para comparar directamente la comprensión nativa de vídeo+audio de Gemini.

## Arranque rápido (2 pasos)

Necesitas **Node.js 20+** y un navegador moderno (Chrome, Edge o Firefox).

```bash
git clone https://github.com/patatafrita360-coder/teclamesa.git
cd teclamesa
./start.sh
```

En **Windows**, simplemente haz doble clic en `start.bat` (instala dependencias automáticamente la primera vez y abre TeclaMesa en `http://localhost:5173`).

> **Nota:** los navegadores solo permiten acceso a cámara y micrófono en `localhost` o `https://`.

## Conectar Gemini y aprovechar tus \$10/mes de Google AI Pro

1. Si tienes **Google AI Pro**, puedes reclamar tu crédito mensual de **\$10/mes** directamente dentro de Google AI Studio en [aistudio.google.com/billing](https://aistudio.google.com/billing) (requiere activar facturación/prepago mínimo de \$5 una vez para pasar al Nivel 1 con límites más altos y sin usar tus datos para entrenamiento).
2. Genera tu API key en [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
3. En TeclaMesa, pégala directamente en la barra superior **«Pega tu API key…»** y pulsa **Conectar** (se valida en directo y se guarda únicamente en el `localStorage` de tu navegador).

### ¿Se nota mejora usando tus \$10/mes frente al Free Tier?
- **Calidad de decodificación:** es el mismo modelo (`gemini-3.5-flash-lite` o `gemini-helium`), así que la precisión por palabra es idéntica.
- **Ventajas reales de Paid Tier (Tier 1) con tus \$10/mes:**
  1. **Sin topes ajustados de peticiones por minuto/día** al escribir frases largas de seguido.
  2. **Privacidad:** en Paid Tier tus prompts no se usan para mejorar los modelos de Google.
  3. **Presupuesto de sobra:** con `gemini-3.5-flash-lite`, \$10/mes cubre decenas de miles de palabras decodificadas (en el pie del panel de texto verás el consumo estimado de tu sesión en vivo).

## Configurar tu webcam externa

TeclaMesa detecta automáticamente si tienes una webcam USB externa conectada (priorizándola frente a la integrada del portátil) y muestra un **selector rápido de cámara** cuando hay 2 o más dispositivos.

1. Pulsa **Iniciar cámara**.
2. Pulsa **Calibrar** y elige uno de los 3 preajustes según dónde hayas colocado la webcam:
   - **Monitor:** encima de la pantalla mirando hacia ti (`Espejo` activado).
   - **Cenital atrás:** en un brazo/trípode desde arriba-atrás en tu mismo sentido de vista.
   - **Frente 180°:** en un trípode frente a ti mirando boca abajo.
3. Arrastra las 4 esquinas (`SI`, `SD`, `ID`, `II`) sobre el rectángulo donde apoyas las manos, o pulsa **Tocar 4 esquinas** para fijarlas manteniendo el índice quieto ~0,7 s en cada una.
4. Usa una inclinación de **45°–90°** y buena luz frontal para que unos dedos no tapen a otros.
5. Pulsa **Calibrar ruido** en silencio durante 1 segundo para ajustar el umbral del golpe en mesa.

## Dos modos para probar

- **Tiempo real (recomendado):** MediaPipe + micrófono + cola optimista no bloqueante. Cada palabra se inserta al instante con el decodificador local (0 ms) y Gemini la refina en segundo plano sin frenar tu escritura.
- **Grabar clip (16 FPS, experimental):** graba hasta 12 segundos del lienzo + audio del micrófono y los envía a Gemini en modo `STATIC` a 16 FPS con `MEDIA_RESOLUTION_HIGH` para evaluar la decodificación directa por vídeo+audio.

## Otros extras incluidos

- **Probar sin cámara:** simulador interactivo en el que haces clic sobre el teclado proyectado (con opción de simular imprecisión).
- **Frase de prueba:** muestra frases naturales en español con contador de palabras acertadas en vivo.
- **Guía configurable:** `Visible`, `Sutil` (contornos + marcas en `F` y `J`) o `Invisible`.
- **Auto-mayúsculas, puntuación y supresión de doble espacio.**

## Comandos disponibles

```bash
npm run dev        # Servidor de desarrollo
npm start          # Servidor de desarrollo abriendo el navegador
npm run typecheck  # Comprobación estricta de TypeScript
npm test           # Pruebas unitarias (Vitest)
npm run build      # Compilación de producción
```

## Estructura del proyecto

- `src/core/homography.ts` — Cálculo e inversión de homografía proyectiva 3×3.
- `src/core/keyboardLayout.ts` — Distribuciones QWERTY `es` (`Ñ`) y `us`, probabilidades gaussianas y deriva EMA.
- `src/core/tapDetector.ts` — Fusión cinemática de dedos y transitorios acústicos.
- `src/core/textFormatting.ts` — Auto-mayúsculas en español, puntuación, supresión de doble espacio y estimador de coste.
- `src/core/textPatch.ts` — Parcheo de spans para cola optimista y evaluación de frases de prueba.
- `src/ai/localDecoder.ts` — Decodificador español offline basado en léxico y proximidad espacial.
- `src/ai/geminiDecoder.ts` — Cliente `@google/genai` (decodificación por palabra, refinado de texto y análisis de clip a 16 FPS).
- `src/sensors/handTracker.ts` — Wrapper de MediaPipe `HandLandmarker` optimizado para webcams externas.
- `src/sensors/audioTapSensor.ts` — Detector de transitorios paso-alto (sin supresión de ruido).
- `src/sensors/clipRecorder.ts` — Grabador `MediaRecorder` de lienzo + audio (máx. 12 s).
- `src/ui/deskRenderer.ts` — Renderizado DPR en `<canvas>` con HUD en vivo, esqueleto de mano y teclado proyectado.
- `src/ui/settingsStore.ts` — Persistencia en `localStorage` (`teclamesa:v1`) y preajustes de cámara.
