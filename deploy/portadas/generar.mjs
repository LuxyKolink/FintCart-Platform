#!/usr/bin/env node
// ---------------------------------------------------------------------------
//  deploy/portadas/generar.mjs — portadas de los cinco artículos de muestra.
//
//  POR QUÉ EXISTE
//  `dev/seed` y `deploy/vps/seed-contenido` siembran cinco artículos publicados, pero
//  ninguno traía portada. `articles.cover_image_id` es anulable y el catálogo sabe
//  dibujar el hueco, así que no fallaba nada: simplemente la rejilla del catálogo y la
//  ficha del artículo nacían con un rectángulo gris donde debería haber una imagen, y
//  quien abría la plataforma por primera vez veía un producto a medio hacer.
//
//  Las portadas son DIBUJOS, no fotos: cinco gráficos abstractos, uno por categoría, con
//  la paleta del sistema de diseño (`frontend/src/styles/tokens/colors.css`). Un acento
//  —coral— y dos apoyos —arena y ámbar—, como el resto de la interfaz. Se generan por
//  código para que sean reproducibles: el mismo comando produce los mismos bytes, y por
//  tanto el mismo SHA-256, que es el identificador que exige `article_images`.
//
//  POR QUÉ PNG A MANO Y NO UNA LIBRERÍA
//  Son formas planas sobre fondo plano: `zlib` viene con Node y un PNG sin compresión de
//  filtros son cuatro trozos. Añadir ImageMagick o `sharp` al repositorio para dibujar
//  cinco rectángulos sería una dependencia más que instalar en cada máquina y en CI.
//
//  USO
//    node deploy/portadas/generar.mjs          regenera los PNG y el SQL
//    node deploy/portadas/generar.mjs --check  no escribe: comprueba que lo versionado
//                                              sigue coincidiendo con lo generado
//
//  El SQL resultante (`deploy/portadas-demo.sql`) es el que leen los dos sembradores. Se
//  versiona porque el despliegue no tiene Node; se regenera con este guion.
// ---------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, '..', '..');
const SQL_SALIDA = join(RAIZ, 'deploy', 'portadas-demo.sql');

// --- Paleta (frontend/src/styles/tokens/colors.css) ------------------------
const PAPEL = [0xf5, 0xef, 0xe3]; // warm-100
const ARENA = [0xc3, 0xb4, 0x9a]; // warm-400
const HUECO = [0xdd, 0xd1, 0xbc]; // warm-300
const CORAL = [0xde, 0x4d, 0x2b]; // coral-400
const AMBAR = [0xf2, 0xbb, 0x2e]; // gold-300

const ANCHO = 1024;
const ALTO = 512;
const SS = 2; // supermuestreo: se dibuja al doble y se reduce, para bordes suaves

// --- Lienzo ----------------------------------------------------------------
class Lienzo {
  // `ancho` y `alto` son las medidas de SALIDA; el búfer se dibuja `escala` veces más
  // grande y se reduce al final. Así los dibujos se escriben en píxeles reales.
  constructor(ancho, alto, escala) {
    this.escala = escala;
    this.w = ancho * escala;
    this.h = alto * escala;
    this.px = new Uint8Array(this.w * this.h * 3);
    this.rellenar(PAPEL);
  }

  rellenar([r, g, b]) {
    for (let i = 0; i < this.px.length; i += 3) {
      this.px[i] = r;
      this.px[i + 1] = g;
      this.px[i + 2] = b;
    }
  }

  // Mezcla un color con cobertura `a` (0..1) en el píxel `i`.
  _mezclar(i, color, a) {
    if (a <= 0) return;
    const alfa = a > 1 ? 1 : a;
    for (let k = 0; k < 3; k += 1) {
      this.px[i + k] = Math.round(this.px[i + k] * (1 - alfa) + color[k] * alfa);
    }
  }

  // Pinta los píxeles de un rectángulo envolvente evaluando `cobertura(x, y)`.
  _pintarCaja(x0, y0, x1, y1, color, cobertura) {
    const ix0 = Math.max(0, Math.floor(x0));
    const iy0 = Math.max(0, Math.floor(y0));
    const ix1 = Math.min(this.w - 1, Math.ceil(x1));
    const iy1 = Math.min(this.h - 1, Math.ceil(y1));
    for (let y = iy0; y <= iy1; y += 1) {
      const centroY = y + 0.5;
      for (let x = ix0; x <= ix1; x += 1) {
        const a = cobertura(x + 0.5, centroY);
        if (a > 0) this._mezclar((y * this.w + x) * 3, color, a);
      }
    }
  }

  rect(x0, y0, x1, y1, color) {
    const s = this.escala;
    const [a, b, c, d] = [x0 * s, y0 * s, x1 * s, y1 * s];
    this._pintarCaja(a, b, c, d, color, (x, y) =>
      x >= a && x <= c && y >= b && y <= d ? 1 : 0,
    );
  }

  // Rectángulo redondeado: distancia con signo a la caja encogida por el radio.
  rectRedondeado(x0, y0, x1, y1, radio, color) {
    const s = this.escala;
    [x0, y0, x1, y1, radio] = [x0 * s, y0 * s, x1 * s, y1 * s, radio * s];
    const r = Math.min(radio, (x1 - x0) / 2, (y1 - y0) / 2);
    const cx0 = x0 + r;
    const cx1 = x1 - r;
    const cy0 = y0 + r;
    const cy1 = y1 - r;
    this._pintarCaja(x0, y0, x1, y1, color, (x, y) => {
      const qx = Math.max(cx0 - x, 0, x - cx1);
      const qy = Math.max(cy0 - y, 0, y - cy1);
      const d = Math.hypot(qx, qy) - r;
      return Math.min(1, Math.max(0, 0.5 - d));
    });
  }

  disco(cx, cy, radio, color) {
    const s = this.escala;
    [cx, cy, radio] = [cx * s, cy * s, radio * s];
    this._pintarCaja(cx - radio - 1, cy - radio - 1, cx + radio + 1, cy + radio + 1, color, (x, y) => {
      const d = Math.hypot(x - cx, y - cy) - radio;
      return Math.min(1, Math.max(0, 0.5 - d));
    });
  }

  // Segmento con extremos redondos: distancia al segmento menos medio grosor.
  capsula(ax, ay, bx, by, grosor, color) {
    const s = this.escala;
    [ax, ay, bx, by, grosor] = [ax * s, ay * s, bx * s, by * s, grosor * s];
    const r = grosor / 2;
    const dx = bx - ax;
    const dy = by - ay;
    const largo2 = dx * dx + dy * dy || 1;
    const x0 = Math.min(ax, bx) - r - 1;
    const x1 = Math.max(ax, bx) + r + 1;
    const y0 = Math.min(ay, by) - r - 1;
    const y1 = Math.max(ay, by) + r + 1;
    this._pintarCaja(x0, y0, x1, y1, color, (x, y) => {
      let t = ((x - ax) * dx + (y - ay) * dy) / largo2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy)) - r;
      return Math.min(1, Math.max(0, 0.5 - d));
    });
  }

  polilinea(puntos, grosor, color) {
    for (let i = 1; i < puntos.length; i += 1) {
      const [ax, ay] = puntos[i - 1];
      const [bx, by] = puntos[i];
      this.capsula(ax, ay, bx, by, grosor, color);
    }
  }

  // Arco de corona circular, de `a0` a `a1` radianes (0 = derecha, sentido horario).
  arco(cx, cy, radio, grosor, a0, a1, color) {
    const s = this.escala;
    [cx, cy, radio, grosor] = [cx * s, cy * s, radio * s, grosor * s];
    const r = grosor / 2;
    const ext = radio + r + 1;
    this._pintarCaja(cx - ext, cy - ext, cx + ext, cy + ext, color, (x, y) => {
      const d = Math.hypot(x - cx, y - cy);
      let ang = Math.atan2(y - cy, x - cx);
      while (ang < a0) ang += Math.PI * 2;
      if (ang > a1) return 0;
      return Math.min(1, Math.max(0, 0.5 - (Math.abs(d - radio) - r)));
    });
  }

  // Área bajo `f(t) -> y` entre `x0` y `x1`, hasta la línea `yBase`. El borde superior
  // sale suave porque la cobertura depende de la distancia vertical a la curva.
  areaBajoCurva(x0, x1, yBase, f, color) {
    const s = this.escala;
    [x0, x1, yBase] = [x0 * s, x1 * s, yBase * s];
    const ancho = x1 - x0;
    const arriba = Math.min(yBase, f(0) * s, f(1) * s);
    this._pintarCaja(x0, arriba, x1, yBase, color, (x, y) => {
      if (x < x0 || x > x1) return 0;
      const t = (x - x0) / ancho;
      const d = y - f(t) * s; // positivo dentro del área
      return Math.min(1, Math.max(0, d + 0.5));
    });
  }

  // Corona con extremos redondos: un arco recto se ve sin terminar al lado de las
  // cápsulas del resto del juego.
  arcoRedondeado(cx, cy, radio, grosor, a0, a1, color) {
    this.arco(cx, cy, radio, grosor, a0, a1, color);
    const r = grosor / 2;
    for (const a of [a0, a1]) {
      this.disco(cx + radio * Math.cos(a), cy + radio * Math.sin(a), r, color);
    }
  }

  // Reduce por promedio de bloques `SS`×`SS`.
  reducir() {
    const w = this.w / this.escala;
    const h = this.h / this.escala;
    const salida = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        for (let k = 0; k < 3; k += 1) {
          let suma = 0;
          for (let sy = 0; sy < this.escala; sy += 1) {
            for (let sx = 0; sx < this.escala; sx += 1) {
              suma += this.px[((y * this.escala + sy) * this.w + (x * this.escala + sx)) * 3 + k];
            }
          }
          salida[(y * w + x) * 3 + k] = Math.round(suma / (this.escala * this.escala));
        }
      }
    }
    return { w, h, datos: salida };
  }
}

// --- Codificador PNG -------------------------------------------------------
const TABLA_CRC = (() => {
  const tabla = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabla[n] = c;
  }
  return tabla;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = TABLA_CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function trozo(tipo, datos) {
  const largo = Buffer.alloc(4);
  largo.writeUInt32BE(datos.length, 0);
  const cuerpo = Buffer.concat([Buffer.from(tipo, 'latin1'), datos]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(cuerpo), 0);
  return Buffer.concat([largo, cuerpo, crc]);
}

function aPng({ w, h, datos }) {
  const cabecera = Buffer.alloc(13);
  cabecera.writeUInt32BE(w, 0);
  cabecera.writeUInt32BE(h, 4);
  cabecera[8] = 8; // 8 bits por canal
  cabecera[9] = 2; // color: RGB (sin alfa; el fondo es opaco)
  cabecera[10] = 0; // compresión deflate
  cabecera[11] = 0; // filtro adaptativo
  cabecera[12] = 0; // sin entrelazado

  const filas = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const destino = y * (w * 3 + 1);
    filas[destino] = 0; // filtro «None»: son formas planas, no compensa más
    Buffer.from(datos.buffer, datos.byteOffset + y * w * 3, w * 3).copy(filas, destino + 1);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    trozo('IHDR', cabecera),
    trozo('IDAT', deflateSync(filas, { level: 9 })),
    trozo('IEND', Buffer.alloc(0)),
  ]);
}

// --- Los cinco dibujos -----------------------------------------------------
// Todos comparten fondo, margen y grosor de trazo: el juego se lee como un juego.
const MARGEN = 96;
const AN = ANCHO - MARGEN; // 928
const AL = ALTO - 128; // 384
const ARRIBA = 64;

const DIBUJOS = {
  // Presupuesto: el ingreso repartido en cuatro sobres. Es un presupuesto, no un adorno.
  presupuesto(l) {
    const partes = [
      [0.42, CORAL],
      [0.33, ARENA],
      [0.25, AMBAR],
    ];
    const alto = 96;
    const y0 = (ALTO - alto) / 2;
    const hueco = 16;
    let x = MARGEN;
    partes.forEach(([fraccion, color]) => {
      const ancho = fraccion * (AN - MARGEN - hueco * (partes.length - 1));
      l.rectRedondeado(x, y0, x + ancho, y0 + alto, 24, color);
      x += ancho + hueco;
    });
  },

  // Ahorro: lo acumulado. Un área que crece, no una fila de barras —cinco barras
  // horizontales se leían como un menú, no como un ahorro—.
  ahorro(l) {
    const alto = AL - ARRIBA;
    const curva = (t) => AL - Math.pow(t, 1.7) * alto * 0.86;
    l.areaBajoCurva(MARGEN, AN, AL, curva, ARENA);
    const puntos = [];
    for (let i = 0; i <= 160; i += 1) puntos.push([MARGEN + (i / 160) * (AN - MARGEN), curva(i / 160)]);
    l.polilinea(puntos, 16, CORAL);
    l.disco(puntos.at(-1)[0], puntos.at(-1)[1], 26, AMBAR);
  },

  // Crédito: el saldo que baja. Curva de amortización, con sus tres hitos.
  credito(l) {
    const puntos = [];
    for (let i = 0; i <= 160; i += 1) {
      const t = i / 160;
      puntos.push([MARGEN + t * (AN - MARGEN), ARRIBA + 40 + (1 - Math.pow(1 - t, 2.2)) * (AL - ARRIBA - 40)]);
    }
    l.polilinea(puntos, 20, CORAL);
    l.disco(puntos.at(-1)[0], puntos.at(-1)[1], 24, AMBAR);
  },

  // Inversión: el mismo tiempo, al revés. Curva exponencial.
  inversion(l) {
    const puntos = [];
    for (let i = 0; i <= 160; i += 1) {
      const t = i / 160;
      puntos.push([MARGEN + t * (AN - MARGEN), AL - Math.pow(t, 2.4) * (AL - ARRIBA)]);
    }
    l.polilinea(puntos, 20, CORAL);
    l.disco(puntos.at(-1)[0], puntos.at(-1)[1], 24, AMBAR);
  },

  // Seguridad financiera: un indicador de cobertura, tres cuartos llenos.
  seguridad(l) {
    const cx = ANCHO / 2;
    const cy = ALTO / 2 + 34; // el hueco de abajo pesa: sin esto el aro se ve alto
    const radio = 150;
    // Hueco abajo, centrado: el arco empieza y acaba a la misma altura, que es lo que
    // hace que se lea como un indicador y no como una letra.
    const inicio = Math.PI * 0.65;
    const fin = Math.PI * 2.35;
    l.arcoRedondeado(cx, cy, radio, 26, inicio, fin, HUECO);
    l.arcoRedondeado(cx, cy, radio, 26, inicio, inicio + (fin - inicio) * 0.68, CORAL);
    l.disco(cx, cy, 30, AMBAR);
  },
};

// --- Artículos sembrados (deploy/contenido-demo.sql) -----------------------
const PORTADAS = [
  ['00000000-0000-4000-8000-000000000a01', 'presupuesto', 'presupuesto'],
  ['00000000-0000-4000-8000-000000000a02', 'ahorro', 'ahorro'],
  ['00000000-0000-4000-8000-000000000a03', 'credito', 'credito'],
  ['00000000-0000-4000-8000-000000000a04', 'inversion', 'inversion'],
  ['00000000-0000-4000-8000-000000000a05', 'seguridad-financiera', 'seguridad'],
];

// Quien firma la subida es el editor de la siembra, el mismo que firma los artículos en
// `deploy/contenido-demo.sql`. No existe en Usuarios y no hace falta (Principio III).
const EDITOR = '00000000-0000-4000-8000-0000000ed170';

function generar() {
  const resultados = [];
  for (const [articulo, archivo, dibujo] of PORTADAS) {
    const lienzo = new Lienzo(ANCHO, ALTO, SS);
    DIBUJOS[dibujo](lienzo);

    const png = aPng(lienzo.reducir());
    const sha = createHash('sha256').update(png).digest('hex');
    resultados.push({ articulo, archivo, sha, bytes: png.length, png });
  }
  return resultados;
}

const resultados = generar();

// --- SQL ------------------------------------------------------------------
function sqlDe(resultados) {
  const lineas = [];
  lineas.push('-- ---------------------------------------------------------------------------');
  lineas.push('--  portadas-demo.sql — portada de los cinco artículos de muestra.');
  lineas.push('--');
  lineas.push('--  GENERADO. NO EDITAR A MANO: lo escribe `node deploy/portadas/generar.mjs`, que');
  lineas.push('--  dibuja las imágenes, calcula su SHA-256 (que es el identificador que exige');
  lineas.push('--  `article_images`) y las inserta con `decode(..., \'hex\')`.');
  lineas.push('--');
  lineas.push('--  Lo leen los dos sembradores, después de `contenido-demo.sql`:');
  lineas.push('--    · dev/seed                    (desarrollo)');
  lineas.push('--    · deploy/vps/seed-contenido   (despliegue)');
  lineas.push('--');
  lineas.push('--  Es idempotente: la imagen entra por clave primaria y la portada solo se asigna');
  lineas.push('--  si el artículo no tiene una todavía — si alguien subió la suya desde el editor,');
  lineas.push('--  se respeta.');
  lineas.push('-- ---------------------------------------------------------------------------');
  lineas.push('');
  lineas.push('BEGIN;');
  for (const r of resultados) {
    lineas.push('');
    lineas.push(`-- ${r.archivo}: ${(r.bytes / 1024).toFixed(1)} KB, ${ANCHO}×${ALTO}, sha256 ${r.sha}`);
    lineas.push('INSERT INTO article_images');
    lineas.push('  (id, article_id, mime_type, byte_size, width, height, bytes, uploaded_by)');
    lineas.push('SELECT');
    lineas.push(`  '${r.sha}', a.id, 'image/png', ${r.bytes}, ${ANCHO}, ${ALTO},`);
    lineas.push(`  decode('${r.png.toString('hex')}', 'hex'),`);
    lineas.push(`  '${EDITOR}'`);
    lineas.push('FROM articles a');
    lineas.push(`WHERE a.id = '${r.articulo}'`);
    lineas.push('ON CONFLICT (id) DO NOTHING;');
    lineas.push('');
    lineas.push('UPDATE articles');
    lineas.push(`   SET cover_image_id = '${r.sha}'`);
    lineas.push(` WHERE id = '${r.articulo}'`);
    lineas.push('   AND cover_image_id IS NULL;');
  }
  lineas.push('');
  lineas.push('COMMIT;');
  lineas.push('');
  return lineas.join('\n');
}

const sql = sqlDe(resultados);
const check = process.argv.includes('--check');

if (check) {
  let fallos = 0;
  for (const r of resultados) {
    const ruta = join(AQUI, `${r.archivo}.png`);
    let actual;
    try {
      actual = readFileSync(ruta);
    } catch {
      process.stdout.write(`FALTA    ${ruta}\n`);
      fallos += 1;
      continue;
    }
    const iguales = actual.equals(r.png);
    process.stdout.write(`${iguales ? 'ok      ' : 'DISTINTO'} ${r.archivo}.png\n`);
    if (!iguales) fallos += 1;
  }
  const sqlActual = readFileSync(SQL_SALIDA, 'utf8');
  const sqlIgual = sqlActual === sql;
  process.stdout.write(`${sqlIgual ? 'ok      ' : 'DISTINTO'} portadas-demo.sql\n`);
  if (!sqlIgual) fallos += 1;
  process.exit(fallos === 0 ? 0 : 1);
}

mkdirSync(AQUI, { recursive: true });
for (const r of resultados) {
  writeFileSync(join(AQUI, `${r.archivo}.png`), r.png);
  process.stdout.write(`${r.archivo}.png  ${(r.bytes / 1024).toFixed(1)} KB  ${r.sha.slice(0, 12)}…\n`);
}
writeFileSync(SQL_SALIDA, sql);
process.stdout.write(`portadas-demo.sql  ${(sql.length / 1024).toFixed(1)} KB\n`);
