#!/usr/bin/env node
// ---------------------------------------------------------------------------
//  check-translation.mjs — compara un capítulo en inglés con su traducción.
//
//  No juzga el significado: comprueba lo que una traducción puede romper en
//  silencio — comandos, entornos, claves de \cite/\ref/\label, matemáticas,
//  rutas y números — y lo que una traducción debe respetar por contrato: la
//  terminología de `05-glosario-es.md`.
//
//    node docs/informe/scripts/check-translation.mjs <en.tex> <es.tex>
//    node docs/informe/scripts/check-translation.mjs --all
//    node docs/informe/scripts/check-translation.mjs --selftest
//
//  Salida: una línea por hallazgo, con prefijo ERROR o WARN. Código 1 si hay
//  algún ERROR o WARN; 0 si el par está limpio. `--all` no falla por capítulos
//  sin traducir: los cuenta y los nombra.
// ---------------------------------------------------------------------------

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EN_DIR = join(ROOT, 'chapters');
const ES_DIR = join(ROOT, 'chapters-es');
const GLOSARIO = join(ROOT, '05-glosario-es.md');

// ── utilidades de extracción ──────────────────────────────────────────────
const stripComments = (t) =>
  t
    .split('\n')
    .map((l) => l.replace(/(?<!\\)%.*$/, ''))
    .join('\n');

const multiset = (items) => {
  const m = new Map();
  for (const i of items) m.set(i, (m.get(i) ?? 0) + 1);
  return m;
};

const equalMultiset = (a, b) => {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
};

const diffMultiset = (a, b) => {
  const out = [];
  for (const [k, v] of a) {
    const w = b.get(k) ?? 0;
    if (v !== w) out.push(`${k} (EN ${v}×, ES ${w}×)`);
  }
  for (const [k, v] of b) if (!a.has(k)) out.push(`${k} (EN 0×, ES ${v}×)`);
  return out;
};

const all = (text, re) => [...text.matchAll(re)].map((m) => m[0]);

const MATH_RE =
  /\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\\begin\{(equation|align|gather|multline|eqnarray)\*?\}[\s\S]*?\\end\{\2\*?\}/g;

const mathSegments = (text) =>
  all(stripComments(text), MATH_RE).map((s) => s.replace(/\s+/g, ''));

const withoutMath = (text) => stripComments(text).replace(MATH_RE, ' ');

const NUM_RE = /\d+(?:[.,]\d+)*/g;

// Los separadores se ignoran a propósito: en español `3,5` y en inglés `3.5`
// son el mismo número, y el cero de `0,00~\%` también. Un número que falta es
// un error; una coma que cambia de sitio, no.
const numbers = (text) =>
  new Set(all(withoutMath(text), NUM_RE).map((n) => n.replace(/[.,]/g, '')));

const braceBalance = (text) => {
  const t = stripComments(text);
  const open = all(t, /(?<!\\)\{/g).length;
  const close = all(t, /(?<!\\)\}/g).length;
  return open - close;
};

const CODE_MACROS = [
  [/\\fcpath\{((?:[^{}]|\{[^{}]*\})*)\}/g, 'fcpath'],
  [/\\code\{((?:[^{}]|\{[^{}]*\})*)\}/g, 'code'],
];

const codePayloads = (text) => {
  const t = stripComments(text);
  const out = [];
  for (const [re, name] of CODE_MACROS) {
    for (const m of t.matchAll(re)) out.push(`${name}{${m[1].trim()}}`);
  }
  // \verb|...| y variantes: el delimitador es el carácter que sigue a \verb.
  for (const m of t.matchAll(/\\verb\*?([^a-zA-Z\s])([\s\S]*?)\1/g)) out.push(`verb{${m[2]}}`);
  return multiset(out);
};

// ── residuo en inglés ─────────────────────────────────────────────────────
const EN_STOPWORDS = new Set(
  `the of and to in is that for with as on by this which from at be are was were an it its or not
   than then these those such a but into that's we you they their there here what when where how
   does do did can could should would has have had been being`
    .split(/\s+/)
    .filter(Boolean),
);

const englishResidue = (text) => {
  const plain = withoutMath(text)
    .replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?/g, ' ')
    .replace(/[{}[\]~&]/g, ' ');
  const sentences = plain.split(/(?<=[.!?])\s+/);
  const hits = [];
  for (const s of sentences) {
    const words = s.toLowerCase().match(/[a-záéíóúñü']+/g) ?? [];
    const score = words.filter((w) => EN_STOPWORDS.has(w)).length;
    // Tres palabras funcionales inglesas y una de cada cuatro: una frase
    // traducida no las tiene, y una frase sin traducir sí.
    if (score >= 3 && score / Math.max(words.length, 1) >= 0.25) {
      hits.push(s.trim().replace(/\s+/g, ' ').slice(0, 90));
    }
  }
  return hits;
};

// ── glosario bilingüe ─────────────────────────────────────────────────────
// Formato esperado en 05-glosario-es.md:  | English | Spanish | ...
const loadGlossary = () => {
  if (!existsSync(GLOSARIO)) return [];
  const pairs = [];
  for (const line of readFileSync(GLOSARIO, 'utf8').split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 4) continue;
    const [en, es] = [cells[1], cells[2]];
    if (!en || !es || /^-+$/.test(en) || /^Term/.test(en) || en === es) continue;
    if (en.startsWith('`')) continue; // comandos y nombres propios: no se traducen
    pairs.push({ en, es });
  }
  return pairs;
};

const deaccent = (s) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// El plural español no es una «s» final: `migración` → `migraciones`, y en una
// frase nominal el plural puede caer en la primera palabra (`definición semilla`
// → `definiciones semilla`). Sin esto, una traducción correcta se reporta como
// término ausente y el verificador acusa a quien tradujo bien.
const pluralTail = (lang) => (lang === 'es' ? '(?:e?s)?' : 's?');

const containsTerm = (text, term, lang = 'en') => {
  const base = term.replace(/[*_`]/g, '').split(/[/(]/)[0].trim();
  const words = base.split(/\s+/).map((w) => escapeRe(w));
  const tail = pluralTail(lang);
  const re = new RegExp(
    `(?<![a-záéíóúñ])${words.join(`${tail}[\\s-]+`)}${tail}(?![a-záéíóúñ])`,
    'i',
  );
  return re.test(text);
};

// Un nombre de fichero no es un uso del concepto: `design-debt.mjs` dentro de
// \fcpath no pide «deuda de diseño» en la traducción.
const stripCode = (t) =>
  t
    .replace(/\\(?:fcpath|code)\{((?:[^{}]|\{[^{}]*\})*)\}/g, ' ')
    .replace(/\\verb\*?([^a-zA-Z\s])([\s\S]*?)\1/g, ' ');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const glossaryViolations = (enText, esText, pairs = loadGlossary()) => {
  const out = [];
  const plainEn = stripCode(withoutMath(enText)).replace(/\\[a-zA-Z]+\*?/g, ' ');
  const plainEs = deaccent(stripCode(withoutMath(esText)).replace(/\\[a-zA-Z]+\*?/g, ' '));
  for (const { en, es } of pairs) {
    if (!containsTerm(plainEn, en, 'en')) continue;
    const alternatives = es.split(/[;/]/).map((s) => s.trim()).filter(Boolean);
    if (!alternatives.some((alt) => containsTerm(plainEs, deaccent(alt), 'es'))) {
      out.push(`${en} → se esperaba «${es}»`);
    }
  }
  return out;
};

// ── comparación ───────────────────────────────────────────────────────────
export function compare(enText, esText, { glossary = true } = {}) {
  const findings = [];
  const error = (msg) => findings.push(`ERROR ${msg}`);
  const warn = (msg) => findings.push(`WARN  ${msg}`);

  const enC = stripComments(enText);
  const esC = stripComments(esText);

  const envRe = /\\(?:begin|end)\{([^}]*)\}/g;
  if (!equalMultiset(multiset(all(enC, envRe)), multiset(all(esC, envRe)))) {
    error(`entornos distintos: ${diffMultiset(multiset(all(enC, envRe)), multiset(all(esC, envRe))).join('; ')}`);
  }

  const secRe = /\\(sub)*section\*?\{/g;
  const enSec = all(enC, secRe);
  const esSec = all(esC, secRe);
  if (enSec.length !== esSec.length) error(`secciones: EN ${enSec.length}, ES ${esSec.length}`);
  else if (enSec.join('|') !== esSec.join('|')) error('secciones: el anidamiento cambió de orden');

  const keyRe = /\\(?:[a-zA-Z]*[cC]ite[a-zA-Z]*|ref|eqref|autoref|cref|Cref|pageref|label)\*?(?:\[[^\]]*\])*\{([^}]*)\}/g;
  const keys = (t) => multiset(all(t, keyRe).flatMap((m) => {
    const inside = m.match(/\{([^}]*)\}$/);
    return inside ? inside[1].split(',').map((k) => k.trim()) : [];
  }));
  if (!equalMultiset(keys(enC), keys(esC))) {
    error(`claves \\cite/\\ref/\\label distintas: ${diffMultiset(keys(enC), keys(esC)).join('; ')}`);
  }

  if (!equalMultiset(codePayloads(enC), codePayloads(esC))) {
    error(`código distinto en \\fcpath/\\code/\\verb: ${diffMultiset(codePayloads(enC), codePayloads(esC)).join('; ')}`);
  }

  const enMath = multiset(mathSegments(enText));
  const esMath = multiset(mathSegments(esText));
  if (!equalMultiset(enMath, esMath)) {
    error(`matemáticas distintas: ${diffMultiset(enMath, esMath).join('; ') || 'recuento distinto'}`);
  }

  const urlRe = /https?:\/\/[^\s}\]]+/g;
  const enUrls = new Set(all(enC, urlRe));
  const esUrls = new Set(all(esC, urlRe));
  const missingUrls = [...enUrls].filter((u) => !esUrls.has(u));
  if (missingUrls.length) error(`URLs ausentes: ${missingUrls.join(', ')}`);

  const balance = braceBalance(esText);
  if (balance !== 0) error(`llaves desequilibradas en ES (abre − cierra = ${balance})`);

  const missingNumbers = [...numbers(enText)].filter((n) => !numbers(esText).has(n));
  if (missingNumbers.length) error(`números ausentes en ES: ${missingNumbers.join(', ')}`);

  const words = (t) => (withoutMath(t).replace(/\\[a-zA-Z]+\*?|[{}\[\]]/g, ' ').match(/\S+/g) ?? []).length;
  const ratio = words(esText) / Math.max(words(enText), 1);
  if (ratio < 1.0 || ratio > 1.45) warn(`proporción de palabras ES/EN = ${ratio.toFixed(2)} (se espera 1,05–1,35)`);

  const residue = englishResidue(esText);
  if (residue.length) {
    warn(`frases que siguen en inglés: ${residue.length}`);
    for (const r of residue.slice(0, 5)) warn(`  «${r}…»`);
  }

  if (glossary) {
    for (const v of glossaryViolations(enText, esText)) error(`glosario: ${v}`);
  }

  return findings;
}

// ── CLI ───────────────────────────────────────────────────────────────────
const SELFTEST_EN = String.raw`\section{Diseño}
We measured $x^2$ in Figure~\ref{fig:a} \cite{smith2020} and ran \fcpath{frontend/src}.

The quiz scores 65.01 \% over 1,472 attempts, see \code{design-debt.mjs}.
`;
const SELFTEST_ES_OK = String.raw`\section{Diseño}
Medimos $x^2$ en la figura~\ref{fig:a} \cite{smith2020} y ejecutamos \fcpath{frontend/src}.

El cuestionario puntúa 65,01 \% sobre 1.472 intentos, véase \code{design-debt.mjs}.
`;
const SELFTEST_ES_BAD = String.raw`\section{Diseño}
We measured $x^3$ in Figure~\ref{fig:b} and ran frontend/src.

El cuestionario puntúa 65,01 \% sobre 1.472 intentos, véase \code{design-debt.mjs}.
`;

// El glosario se prueba con su propia lista, no con la real: así el selftest no se
// rompe cuando alguien añade una fila. Los dos casos que aquí se fijan son los que
// el primer capítulo tradujo encontró en el verificador, no en el texto.
const GLOSARIO_PRUEBA = [
  { en: 'migration', es: 'migración' },
  { en: 'design debt', es: 'deuda de diseño' },
  { en: 'seed definition', es: 'definición semilla' },
  { en: 'student', es: 'estudiante' },
];
const SELFTEST_GL_EN = String.raw`Two migrations, ten seed definitions, a student and \code{design-debt.mjs}.
`;
// Pasa: el plural español (`migraciones`) y el fichero dentro de \code, que no es
// un uso del concepto.
const SELFTEST_GL_ES_OK = String.raw`Dos migraciones, diez definiciones semilla, un estudiante y \code{design-debt.mjs}.
`;
// Falla por dos: `definiciones base` pierde el término y `usuario` no es `estudiante`.
// El singular `migración` no falla, que es la tolerancia que acaba de añadirse.
const SELFTEST_GL_ES_BAD = String.raw`Dos migración, diez definiciones base, un usuario y \code{design-debt.mjs}.
`;

const selftest = () => {
  const ok = compare(SELFTEST_EN, SELFTEST_ES_OK, { glossary: false });
  const bad = compare(SELFTEST_EN, SELFTEST_ES_BAD, { glossary: false });
  const fails = [];
  if (ok.length !== 0) fails.push(`el par correcto dio ${ok.length} hallazgo(s): ${ok.join(' | ')}`);
  for (const needle of ['claves \\cite/\\ref/\\label', 'matemáticas distintas', 'fcpath', 'números ausentes', 'frases que siguen en inglés']) {
    if (!bad.some((b) => b.includes(needle))) fails.push(`el par roto no detectó «${needle}»`);
  }
  const glOk = glossaryViolations(SELFTEST_GL_EN, SELFTEST_GL_ES_OK, GLOSARIO_PRUEBA);
  if (glOk.length) fails.push(`el glosario rechazó un plural y un fichero: ${glOk.join(' | ')}`);
  const glBad = glossaryViolations(SELFTEST_GL_EN, SELFTEST_GL_ES_BAD, GLOSARIO_PRUEBA);
  if (glBad.length !== 2) fails.push(`el glosario no señaló los dos singulares: ${glBad.join(' | ') || 'ninguno'}`);
  if (fails.length) {
    for (const f of fails) console.log(`SELFTEST FALLA ${f}`);
    return 1;
  }
  console.log(
    'SELFTEST OK — el par correcto pasa, el roto falla por las cinco razones previstas, y el\n' +
      'glosario acepta el plural y el nombre de fichero sin aceptar el término perdido',
  );
  return 0;
};

const main = (argv) => {
  if (argv.includes('--selftest')) return selftest();

  if (argv.includes('--all')) {
    if (!existsSync(EN_DIR)) {
      console.log(`No existe ${EN_DIR}`);
      return 1;
    }
    const chapters = readdirSync(EN_DIR).filter((f) => f.endsWith('.tex')).sort();
    let untranslated = 0;
    let failed = 0;
    for (const name of chapters) {
      const es = join(ES_DIR, name);
      if (!existsSync(es)) {
        console.log(`— ${name}: sin traducir`);
        untranslated += 1;
        continue;
      }
      const findings = compare(readFileSync(join(EN_DIR, name), 'utf8'), readFileSync(es, 'utf8'));
      const errors = findings.filter((f) => f.startsWith('ERROR')).length;
      const warns = findings.length - errors;
      console.log(`${errors ? '✗' : '✓'} ${name}: ${errors} ERROR, ${warns} WARN`);
      for (const f of findings) console.log(`    ${f}`);
      if (findings.length) failed += 1;
    }
    console.log(`\n${chapters.length - untranslated} de ${chapters.length} traducidos · ${failed} con hallazgos`);
    return failed ? 1 : 0;
  }

  const args = argv.filter((a) => !a.startsWith('--'));
  if (args.length !== 2) {
    console.log('uso: check-translation.mjs <en.tex> <es.tex> | --all | --selftest');
    return 2;
  }
  const findings = compare(readFileSync(args[0], 'utf8'), readFileSync(args[1], 'utf8'));
  if (!findings.length) {
    console.log(`OK ${basename(args[0])} ↔ ${basename(args[1])}`);
    return 0;
  }
  for (const f of findings) console.log(f);
  return 1;
};

process.exit(main(process.argv.slice(2)));
