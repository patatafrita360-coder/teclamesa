import { getKeyDef, normalizeToBaseKeys } from '../core/keyboardLayout';
import type { LayoutId } from '../core/keyboardLayout';
import type { TapEvent } from '../core/tapDetector';
import type { UsageStats } from '../core/textFormatting';

export interface DecodeResult {
  word: string;
  alternatives: string[];
  confidence: number;
  engine: 'gemini' | 'local';
  latencyMs: number;
  warning?: string;
  usage?: UsageStats;
}

/**
 * Curated high-frequency Spanish lexicon (ordered loosely by frequency so earlier
 * entries receive a gentle tie-breaking prior). Includes diacritics and ñ.
 */
const SPANISH_WORDS: string[] = [
  // Greetings, conversation & high-frequency connectors
  'de', 'la', 'que', 'qué', 'el', 'en', 'y', 'a', 'los', 'del', 'se', 'las', 'por', 'un', 'una',
  'para', 'con', 'no', 'su', 'al', 'lo', 'como', 'cómo', 'más', 'pero', 'sus', 'le', 'ya', 'o',
  'este', 'esta', 'sí', 'si', 'porque', 'sobre', 'entre', 'cuando', 'cuándo', 'todo', 'toda',
  'todos', 'todas', 'también', 'tan', 'hasta', 'hay', 'donde', 'dónde', 'quien', 'quién', 'desde',
  'nos', 'ni', 'durante', 'uno', 'unos', 'unas', 'ese', 'esa', 'eso', 'esos', 'esas', 'estos',
  'estas', 'esto', 'mi', 'mis', 'tu', 'tus', 'te', 'ti', 'me', 'mí', 'os', 'le', 'les', 'yo',
  'tú', 'él', 'ella', 'ellos', 'ellas', 'nosotros', 'nosotras', 'vosotros', 'usted', 'ustedes',
  'sin', 'muy', 'solo', 'sólo', 'bajo', 'algo', 'alguien', 'nada', 'nadie', 'mucho', 'mucha',
  'muchos', 'muchas', 'poco', 'poca', 'pocos', 'pocas', 'otro', 'otra', 'otros', 'otras', 'mismo',
  'misma', 'mismos', 'mismas', 'antes', 'después', 'luego', 'ahora', 'hoy', 'ayer', 'mañana',
  'siempre', 'nunca', 'jamás', 'aquí', 'ahí', 'allí', 'allá', 'acá', 'cerca', 'lejos', 'bien',
  'mal', 'así', 'además', 'aunque', 'mientras', 'según', 'contra', 'hacia', 'tras', 'mediante',
  'hola', 'adiós', 'gracias', 'porfa', 'vale', 'claro', 'bueno', 'buena', 'buenos', 'buenas',
  'genial', 'perfecto', 'perfecta', 'exacto', 'seguro', 'segura', 'quizá', 'quizás', 'tal',
  'vez', 'vez', 'veces', 'menos', 'casi', 'aún', 'aun', 'todavía', 'apenas', 'pronto', 'tarde',
  'temprano', 'mejor', 'peor', 'mayor', 'menor', 'igual', 'distinto', 'nuevo', 'nueva', 'nuevos',
  'nuevas', 'viejo', 'vieja', 'grande', 'pequeño', 'pequeña', 'largo', 'larga', 'corto', 'corta',
  'alto', 'alta', 'fácil', 'difícil', 'rápido', 'rápida', 'lento', 'lenta', 'libre', 'real',
  'cierto', 'cierta', 'verdad', 'mentira', 'increíble', 'bonito', 'bonita', 'feo', 'fea', 'raro',
  'rara', 'normal', 'simple', 'doble', 'total', 'final', 'primer', 'primero', 'primera', 'segundo',
  'segunda', 'tercer', 'tercero', 'último', 'última', 'único', 'única', 'propio', 'propia',
  'cada', 'tanto', 'tanta', 'ambos', 'ambas', 'ninguno', 'ninguna', 'ningún', 'alguno', 'alguna',
  'algún', 'cual', 'cuál', 'cuales', 'cuanto', 'cuánto', 'quiere', 'quiero', 'quería', 'queremos',

  // Common verbs & conjugations
  'es', 'son', 'fue', 'era', 'soy', 'eres', 'somos', 'ser', 'sido', 'sea', 'estar', 'está',
  'estás', 'estoy', 'están', 'estamos', 'estaba', 'estuvo', 'esté', 'hacer', 'hago', 'haces',
  'hace', 'hacemos', 'hacen', 'hecho', 'hice', 'hizo', 'haré', 'tener', 'tengo', 'tienes', 'tiene',
  'tenemos', 'tienen', 'tenía', 'tuve', 'tuvo', 'tenido', 'poder', 'puedo', 'puedes', 'puede',
  'podemos', 'pueden', 'podía', 'pude', 'pudo', 'podría', 'ir', 'voy', 'vas', 'va', 'vamos', 'van',
  'iba', 'fui', 'ido', 'decir', 'digo', 'dices', 'dice', 'decimos', 'dicen', 'dije', 'dijo', 'dicho',
  'ver', 'veo', 'ves', 've', 'vemos', 'ven', 'visto', 'vi', 'vio', 'dar', 'doy', 'das', 'da',
  'damos', 'dan', 'di', 'dio', 'dado', 'saber', 'sé', 'sabes', 'sabe', 'sabemos', 'saben', 'sabía',
  'venir', 'vengo', 'vienes', 'viene', 'venimos', 'vienen', 'poner', 'pongo', 'pones', 'pone',
  'puesto', 'parecer', 'parece', 'creer', 'creo', 'crees', 'cree', 'creemos', 'pensar', 'pienso',
  'piensas', 'piensa', 'pensamos', 'sentir', 'siento', 'siente', 'salir', 'salgo', 'sale', 'volver',
  'vuelvo', 'vuelve', 'llevar', 'llevo', 'lleva', 'dejar', 'dejo', 'deja', 'seguir', 'sigo', 'sigue',
  'encontrar', 'encuentro', 'encuentra', 'llamar', 'llamo', 'llamas', 'llama', 'llegar', 'llego',
  'llega', 'pasar', 'paso', 'pasa', 'pasando', 'quedar', 'quedo', 'queda', 'hablar', 'hablo',
  'hablas', 'habla', 'hablamos', 'trabajar', 'trabajo', 'trabaja', 'vivir', 'vivo', 'vive',
  'tomar', 'tomo', 'toma', 'tratar', 'trata', 'mirar', 'miro', 'mira', 'contar', 'cuento', 'cuenta',
  'empezar', 'empiezo', 'empieza', 'empezando', 'esperar', 'espero', 'espera', 'buscar', 'busco',
  'busca', 'existir', 'existe', 'entrar', 'entro', 'entra', 'usar', 'uso', 'usa', 'usando',
  'escribir', 'escribo', 'escribes', 'escribe', 'escribimos', 'escriben', 'escribiendo', 'escrito',
  'leer', 'leo', 'lees', 'lee', 'leyendo', 'leído', 'probar', 'pruebo', 'prueba', 'probando',
  'probado', 'funcionar', 'funciona', 'funcionando', 'funcionó', 'aprender', 'aprendo', 'aprende',
  'entender', 'entiendo', 'entiendes', 'entiende', 'recordar', 'recuerdo', 'recuerda', 'ayudar',
  'ayudo', 'ayuda', 'abrir', 'abro', 'abre', 'cerrar', 'cierro', 'cierra', 'cambiar', 'cambio',
  'cambia', 'necesitar', 'necesito', 'necesita', 'gustar', 'gusta', 'gustan', 'gustaría', 'amar',
  'amo', 'comer', 'como', 'come', 'beber', 'bebo', 'bebe', 'dormir', 'duermo', 'duerme', 'jugar',
  'juego', 'juega', 'correr', 'corro', 'corre', 'caminar', 'camino', 'camina', 'enviar', 'envío',
  'envía', 'mandar', 'mando', 'manda', 'recibir', 'recibo', 'recibe', 'guardar', 'guardo', 'guarda',
  'borrar', 'borro', 'borra', 'copiar', 'copio', 'copia', 'pegar', 'pego', 'pega', 'pulsar',
  'pulso', 'pulsa', 'pulsando', 'tocar', 'toco', 'toca', 'tocando', 'mover', 'muevo', 'mueve',
  'subir', 'subo', 'sube', 'bajar', 'bajo', 'baja', 'calibrar', 'calibro', 'calibra', 'detectar',
  'detecta', 'grabar', 'grabo', 'graba', 'escuchar', 'escucho', 'escucha', 'mostrar', 'muestro',
  'muestra', 'crear', 'creo', 'crea', 'empieza', 'terminar', 'termino', 'termina', 'acabar',
  'acabo', 'acaba', 'pagar', 'pago', 'paga', 'comprar', 'compro', 'compra', 'ganar', 'gano', 'gana',
  'perder', 'pierdo', 'pierde', 'pedir', 'pido', 'pide', 'oír', 'oigo', 'oye', 'caer', 'caigo',
  'cae', 'saludar', 'saludo', 'desear', 'deseo', 'lograr', 'logro', 'logra', 'aceptar', 'acepta',
  'conocer', 'conozco', 'conoce', 'saber', 'supe', 'haber', 'he', 'has', 'ha', 'hemos', 'han',
  'había', 'hubo', 'haya', 'tengo', 'debe', 'debo', 'debes', 'debemos', 'deben', 'suelo', 'suele',
  'decidir', 'decido', 'decide', 'explicar', 'explico', 'explica', 'preguntar', 'pregunto',
  'pregunta', 'responder', 'respondo', 'responde', 'estudiar', 'estudio', 'estudia', 'intentar',
  'intento', 'intenta', 'evitar', 'evita', 'sacar', 'saco', 'saca', 'traer', 'traigo', 'trae',
  'sentar', 'siéntate', 'levantar', 'dormir', 'salir', 'aparecer', 'aparece', 'comprobar',
  'comprueba', 'ajustar', 'ajusta', 'conectar', 'conecta', 'desconectar', 'activar', 'activa',
  'desactivar', 'iniciar', 'inicia', 'detener', 'detiene', 'empecemos', 'hagamos', 'podamos',

  // TeclaMesa, tech, desk, hands & everyday nouns
  'mesa', 'tecla', 'teclas', 'teclado', 'teclas', 'dedo', 'dedos', 'mano', 'manos', 'palma',
  'pulgar', 'índice', 'corazón', 'anular', 'meñique', 'golpe', 'golpes', 'toque', 'toques',
  'sonido', 'audio', 'micro', 'micrófono', 'ruido', 'voz', 'labios', 'boca', 'cara', 'ojos',
  'cámara', 'webcam', 'vídeo', 'video', 'foto', 'imagen', 'luz', 'sombra', 'ángulo', 'vista',
  'pantalla', 'ventana', 'página', 'web', 'app', 'enlace', 'archivo', 'carpeta', 'código',
  'modelo', 'datos', 'texto', 'frase', 'frases', 'palabra', 'palabras', 'letra', 'letras',
  'número', 'números', 'espacio', 'línea', 'punto', 'coma', 'clave', 'llave', 'cuenta', 'perfil',
  'sistema', 'equipo', 'ordenador', 'portátil', 'móvil', 'teléfono', 'ratón', 'cable', 'mesa',
  'silla', 'escritorio', 'cuarto', 'casa', 'oficina', 'clase', 'escuela', 'país', 'ciudad',
  'calle', 'plaza', 'parque', 'playa', 'campo', 'mundo', 'lugar', 'sitio', 'lado', 'fondo',
  'frente', 'parte', 'centro', 'borde', 'esquina', 'esquinas', 'arriba', 'abajo', 'izquierda',
  'derecha', 'dentro', 'fuera', 'encima', 'debajo', 'detrás', 'delante', 'medio', 'mitad',
  'tiempo', 'hora', 'horas', 'minuto', 'minutos', 'segundo', 'segundos', 'día', 'días', 'noche',
  'noches', 'tarde', 'semana', 'mes', 'meses', 'año', 'años', 'momento', 'rato', 'vida', 'vez',
  'persona', 'personas', 'gente', 'amigo', 'amiga', 'amigos', 'amigas', 'familia', 'padre',
  'madre', 'hermano', 'hermana', 'hijo', 'hija', 'niño', 'niña', 'chico', 'chica', 'hombre',
  'mujer', 'señor', 'señora', 'jefe', 'profe', 'cliente', 'usuario', 'español', 'española',
  'inglés', 'idioma', 'lengua', 'historia', 'libro', 'papel', 'boli', 'bolígrafo', 'lápiz',
  'hoja', 'nota', 'notas', 'lista', 'correo', 'mensaje', 'mensajes', 'chat', 'prueba', 'pruebas',
  'error', 'errores', 'fallo', 'fallos', 'cambio', 'cambios', 'opción', 'opciones', 'ajuste',
  'ajustes', 'modo', 'nivel', 'calidad', 'velocidad', 'precisión', 'latencia', 'deriva', 'umbral',
  'valor', 'resultado', 'resultados', 'ejemplo', 'ejemplos', 'forma', 'manera', 'tipo', 'clase',
  'caso', 'casos', 'problema', 'problemas', 'solución', 'idea', 'ideas', 'plan', 'proyecto',
  'paso', 'pasos', 'meta', 'turno', 'curso', 'juego', 'música', 'canción', 'película', 'serie',
  'agua', 'café', 'té', 'leche', 'pan', 'comida', 'cena', 'almuerzo', 'mesa', 'plato', 'vaso',
  'taza', 'cocina', 'baño', 'puerta', 'pared', 'techo', 'suelo', 'cama', 'coche', 'tren', 'bus',
  'calor', 'frío', 'sol', 'lluvia', 'viento', 'cielo', 'mar', 'tierra', 'fuego', 'aire', 'color',
  'blanco', 'negro', 'rojo', 'azul', 'verde', 'gris', 'amarillo', 'naranja', 'dinero', 'precio',
  'trabajo', 'sueldo', 'salud', 'cuerpo', 'cabeza', 'brazo', 'pierna', 'pie', 'pies', 'corazón',
  'mente', 'sueño', 'ganas', 'suerte', 'miedo', 'duda', 'dudas', 'paz', 'amor', 'gusto', 'razón',
  'derecho', 'orden', 'grupo', 'equipo', 'red', 'mapa', 'ruta', 'guía', 'truco', 'magia', 'gemini',
  'google', 'chatgpt', 'astra', 'mediapipe', 'teclamesa', 'navegador', 'chrome', 'firefox', 'edge',
  'cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez',
  'cien', 'mil', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo',
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre',
  'octubre', 'noviembre', 'diciembre', 'españa', 'madrid', 'barcelona', 'valencia', 'sevilla',
  'feliz', 'triste', 'cansado', 'cansada', 'listo', 'lista', 'lleno', 'llena', 'vacío', 'vacía',
  'claro', 'oscura', 'oscuro', 'peque', 'súper', 'mega', 'totalmente', 'realmente', 'solamente',
  'bastante', 'demasiado', 'despacio', 'enseguida', 'entonces', 'mientras', 'tampoco', 'ojalá',
  'perdón', 'disculpa', 'gracias', 'felicidades', 'enhorabuena', 'saludos', 'abrazos', 'besos',
  'siendo', 'teniendo', 'haciendo', 'diciendo', 'viendo', 'dando', 'sabiendo', 'viniendo',
  'pensando', 'hablando', 'trabajando', 'mirando', 'buscando', 'esperando', 'usando', 'creando',
  'probando', 'calibrando', 'escribiendo', 'leyendo', 'pulsando', 'tocando', 'moviendo',
  'funcione', 'quieras', 'puedas', 'pueda', 'tengas', 'tenga', 'sepas', 'sepa', 'hagas', 'haga',
  'vayas', 'vaya', 'digas', 'diga', 'veas', 'vea', 'demos', 'vamos', 'estemos', 'estés', 'están',
  'empezamos', 'probamos', 'hacemos', 'vamos', 'sabes', 'quieres', 'puedes', 'necesitas', 'tienes',
  'parece', 'sirve', 'vale', 'sale', 'entra', 'sube', 'baja', 'queda', 'llega', 'lleva', 'pasa',
  'gustó', 'encanta', 'encantado', 'genial', 'brutal', 'guay', 'chulo', 'chula', 'fuerte', 'suave',
  'rico', 'rica', 'dulce', 'salado', 'caliente', 'fría', 'seco', 'seca', 'limpio', 'limpia',
  'sucio', 'sucia', 'grande', 'chico', 'alto', 'bajo', 'joven', 'vieja', 'calma', 'prisa',
  'forma', 'nivel', 'grado', 'rango', 'zona', 'área', 'plano', 'tabla', 'gráfica', 'barra',
  'botón', 'panel', 'menú', 'cajón', 'marco', 'borde', 'punto', 'marca', 'icono', 'título',
  'subtítulo', 'cuerpo', 'pie', 'inicio', 'fin', 'salir', 'entrar', 'volver', 'seguir', 'parar',
  'pausa', 'seguir', 'reiniciar', 'reset', 'limpiar', 'copiar', 'guardar', 'cargar', 'subir',
  'bajar', 'buscar', 'filtrar', 'ordenar', 'editar', 'añadir', 'quitar', 'crear', 'enviar',
  'probar', 'medir', 'contar', 'sumar', 'restar', 'dividir', 'juntar', 'separar', 'unir',
  'abrir', 'cerrar', 'encender', 'apagar', 'prender', 'apretar', 'soltar', 'coger', 'dejar',
  'mirar', 'observar', 'notar', 'fijar', 'sentir', 'sonar', 'vibrar', 'brillar', 'marcar',
  'llenar', 'vaciar', 'pintar', 'dibujar', 'cortar', 'romper', 'arreglar', 'mejorar', 'empeorar',
  'sube', 'cae', 'gira', 'salta', 'vuela', 'nada', 'anda', 'corre', 'camina', 'para', 'sigue',
  'otra', 'otra', 'demás', 'igual', 'similar', 'parecido', 'parecida', 'diferente', 'posible',
  'imposible', 'viable', 'factible', 'útil', 'inútil', 'clave', 'exacta', 'preciso', 'precisa',
  'directo', 'directa', 'local', 'remoto', 'real', 'virtual', 'físico', 'física', 'digital',
  'visual', 'sonoro', 'sonora', 'híbrido', 'híbrida', 'visible', 'sutil', 'invisible', 'espejo',
  'sensor', 'sensores', 'algoritmo', 'matriz', 'vector', 'curva', 'pulso', 'pico', 'picos',
  'cola', 'búfer', 'lista', 'turno', 'ciclo', 'marco', 'cuadro', 'fotograma', 'tasa', 'señal',
  'captura', 'calibración', 'corrección', 'sugerencia', 'alternativa', 'confianza', 'acierto',
  'fallo', 'preciso', 'probarlo', 'hacerlo', 'verlo', 'decirlo', 'saberlo', 'tenerlo', 'usarlo',
  'dame', 'dime', 'hazme', 'ponte', 'mira', 'oye', 'ven', 'ten', 'sal', 'ves', 'van',
];

interface LexiconEntry {
  word: string;
  base: string;
  priorLog: number;
}

const LEXICON: LexiconEntry[] = (() => {
  const seen = new Set<string>();
  const entries: LexiconEntry[] = [];
  for (let i = 0; i < SPANISH_WORDS.length; i++) {
    const word = SPANISH_WORDS[i];
    if (seen.has(word)) continue;
    seen.add(word);
    // Gentle Zipf-like prior favoring higher-frequency words near the top of the list.
    const priorLog = -0.0007 * i;
    entries.push({
      word,
      base: normalizeToBaseKeys(word),
      priorLog,
    });
  }
  return entries;
})();

const LEXICON_BY_LEN = new Map<number, LexiconEntry[]>();
for (const entry of LEXICON) {
  const len = entry.base.length;
  let bucket = LEXICON_BY_LEN.get(len);
  if (!bucket) {
    bucket = [];
    LEXICON_BY_LEN.set(len, bucket);
  }
  bucket.push(entry);
}

function charLogProbForTap(tap: TapEvent, ch: string, layoutId: LayoutId): number {
  for (const cand of tap.candidates) {
    if (cand.type === 'char' && cand.key.toLowerCase() === ch) {
      return Math.log(Math.max(0.015, cand.prob));
    }
  }

  // Spatial Gaussian fallback for keys outside the top-N candidates list.
  const keyDef = getKeyDef(layoutId, ch);
  if (!keyDef || keyDef.type !== 'char') {
    return -5.5;
  }

  const dx = (tap.kx - keyDef.cx) / (keyDef.w * 0.72);
  const dy = (tap.ky - keyDef.cy) / (keyDef.h * 0.72);
  const distSq = dx * dx + dy * dy;
  return Math.max(-6.5, -0.5 * distSq - 1.15);
}

/**
 * Decodes a sequence of noisy desk taps locally using the Spanish lexicon and
 * tap-level key probabilities. Works fully offline with zero latency.
 */
export function decodeWordLocally(taps: TapEvent[], layoutId: LayoutId): DecodeResult {
  const start = performance.now();
  const charTaps = taps.filter((t) => t.topKey.type === 'char' || t.candidates.some((c) => c.type === 'char'));

  const rawTop = charTaps
    .map((t) => {
      const ch = t.candidates.find((c) => c.type === 'char');
      return ch ? ch.key : '';
    })
    .join('');

  if (charTaps.length === 0) {
    return {
      word: '',
      alternatives: [],
      confidence: 0,
      engine: 'local',
      latencyMs: Math.round(performance.now() - start),
    };
  }

  const n = charTaps.length;
  const scored: Array<{ word: string; score: number }> = [];

  // Exact length match is scored directly.
  const exactBucket = LEXICON_BY_LEN.get(n) ?? [];
  for (const entry of exactBucket) {
    let score = entry.priorLog;
    for (let i = 0; i < n; i++) {
      score += charLogProbForTap(charTaps[i], entry.base[i], layoutId);
    }
    scored.push({ word: entry.word, score });
  }

  // Also consider ±1 length candidates lightly when word length >= 4 (handles missed/double tap).
  if (n >= 4) {
    const shortBucket = LEXICON_BY_LEN.get(n - 1) ?? [];
    for (const entry of shortBucket) {
      let bestDropScore = -Infinity;
      for (let dropIdx = 0; dropIdx < n; dropIdx++) {
        let s = entry.priorLog - 2.35;
        let ti = 0;
        for (let ei = 0; ei < entry.base.length; ei++) {
          if (ti === dropIdx) ti++;
          s += charLogProbForTap(charTaps[ti], entry.base[ei], layoutId);
          ti++;
        }
        if (s > bestDropScore) bestDropScore = s;
      }
      scored.push({ word: entry.word, score: bestDropScore });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  // Deduplicate keeping best score for each word.
  const unique: Array<{ word: string; score: number }> = [];
  const seen = new Set<string>();
  for (const item of scored) {
    if (seen.has(item.word)) continue;
    seen.add(item.word);
    unique.push(item);
    if (unique.length >= 6) break;
  }

  // Score the raw top sequence as a fallback option.
  let rawScore = -0.9;
  for (let i = 0; i < n; i++) {
    rawScore += charLogProbForTap(charTaps[i], rawTop[i] ?? '', layoutId);
  }

  const best = unique[0];
  const avgPerChar = best ? best.score / n : -4;
  const useRaw = !best || (best.score < rawScore - 0.6 && avgPerChar < -2.35);

  const chosen = useRaw ? rawTop : best.word;
  const confidence = useRaw
    ? Math.max(0.18, Math.min(0.65, Math.exp(rawScore / n)))
    : Math.max(0.25, Math.min(0.97, Math.exp(avgPerChar * 0.52)));

  const alternatives: string[] = [];
  for (const item of unique) {
    if (item.word !== chosen && !alternatives.includes(item.word)) {
      alternatives.push(item.word);
    }
    if (alternatives.length >= 3) break;
  }
  if (!useRaw && rawTop && rawTop !== chosen && alternatives.length < 3) {
    alternatives.push(rawTop);
  }

  return {
    word: chosen,
    alternatives: alternatives.slice(0, 3),
    confidence,
    engine: 'local',
    latencyMs: Math.round(performance.now() - start),
  };
}
