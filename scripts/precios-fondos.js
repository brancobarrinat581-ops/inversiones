#!/usr/bin/env node
// precios-fondos.js — trae el valor de cuotaparte de los FCI y actualiza
// precios-manuales.json, para que los fondos dejen de cargarse a mano.
//
// Por que existe: PRMCAPB e IOLDOLD estuvieron 61 dias con el precio del 30/10.
// Son el 14,9% de la cartera, asi que el valor total de la app venia con ese
// error arrastrado. El archivo decia "fondos sin cotizacion publica": es falso.
// Las gerentes le informan el valor de cuotaparte a CAFCI todos los dias habiles
// y la API de ArgentinaDatos lo republica, gratis y sin credenciales.
//
// Uso:
//   node scripts/precios-fondos.js             actualiza precios-manuales.json
//   node scripts/precios-fondos.js --seco        hace todo pero no escribe nada,
//                                                para ver que haria
//   node scripts/precios-fondos.js --buscar iol  lista los fondos que contienen
//                                                "iol" en el nombre, con su vcp,
//                                                para descubrir como se llama uno
//
// Como se configura un fondo, en precios-manuales.json:
//   "PRMCAPB": { "ars": 193.561707, "fondo": "Premier Capital - Clase B", "factor": 0.001 }
//   "IOLDOLD": { "ars": 1926, "fondo": "IOL Dolar Ahorro Plus - Clase C",
//                "factor": 0.001, "moneda": "usd" }
// El campo "fondo" es el nombre que trae la API. Puede ser parcial: alcanza con
// que las palabras esten todas en el nombre y que la busqueda de un solo
// resultado. Un fondo sin "fondo" se sigue cargando a mano, igual que antes.
//
// "factor": la API publica el valor por MIL cuotapartes, asi que casi siempre va
// 0.001. Se vio comparando: Premier Capital Clase B daba 193561.707 contra los
// 189.785248 del archivo, exactamente 1019,9 veces mas.
//
// "moneda": "usd" para un fondo en dolares. El archivo guarda todo en pesos y el
// resto de la app deriva el dolar al CCL, asi que un fondo en dolares se
// convierte aca al mismo CCL. Si no, la cartera mezcla dos tipos de cambio: a
// IOLDOLD ya le paso, con ars 1685,28 y usd 1,09 cargados a mano, que implicaban
// un dolar de 1546 mientras el resto se valuaba a 1610.
//
// Si el nombre no aparece, o aparece mas de una vez, o el salto de precio es
// mayor al que explican los dias transcurridos, el script NO toca el archivo y
// avisa. Preferir un precio viejo y sabido a uno nuevo y equivocado: un fondo
// mal matcheado pasa desapercibido y mueve el total de toda la cartera.
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const ARCHIVO = path.join(ROOT, "precios-manuales.json");
const API = "https://api.argentinadatos.com/v1/finanzas/fci";
// La API parte los fondos por tipo y no hay un endpoint con todos juntos.
const CATEGORIAS = ["mercadoDinero", "rentaFija", "rentaVariable", "rentaMixta", "otros"];

// Sin acentos, sin dobles espacios y en minuscula: "IOL Dólar Ahorro Plus" y
// "iol dolar  ahorro plus" tienen que matchear igual.
const norm = (s) =>
  String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

async function get(url, timeout = 20000) {
  const c = new AbortController();
  const id = setTimeout(() => c.abort(), timeout);
  try {
    const r = await fetch(url, { signal: c.signal, headers: { Accept: "application/json" } });
    clearTimeout(id);
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } catch (e) {
    clearTimeout(id);
    throw e;
  }
}

// Junta las categorias en una sola lista. Si alguna falla se sigue con las otras:
// que no haya respondido "rentaMixta" no es razon para no actualizar un money market.
async function traerFondos() {
  const todos = [];
  const fallaron = [];
  for (const cat of CATEGORIAS) {
    try {
      const d = await get(`${API}/${cat}/ultimo`);
      if (Array.isArray(d)) d.forEach((f) => todos.push(Object.assign({ _cat: cat }, f)));
    } catch (e) {
      fallaron.push(`${cat} (${e.message})`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { todos, fallaron };
}

// Una palabra corta se exige como palabra entera, no como pedazo: buscar "clase b"
// con includes() matchearia "Balanz Clase A", porque la b de Balanz cuenta. Las
// palabras largas si van por pedazo, para que "dolar" matchee "dolares".
function buscar(todos, texto) {
  // El nombre completo gana sobre los parciales. Sin esto, "Premier Capital -
  // Clase B" matcheaba tambien "Premier Capital RP D.596 - Clase B", un fondo
  // discontinuado con datos de 2020, porque tiene todas esas palabras adentro.
  const exacto = todos.filter((f) => norm(f.fondo) === norm(texto));
  if (exacto.length) return exacto;

  const palabras = norm(texto)
    .split(/[\s\-–—]+/)
    .filter(Boolean);
  return todos.filter((f) => {
    const n = norm(f.fondo);
    const sueltas = n.split(/[\s\-–—/().]+/).filter(Boolean);
    return palabras.every((p) => (p.length <= 2 ? sueltas.includes(p) : n.includes(p)));
  });
}

// Cuanto puede haberse movido un fondo en pesos en N dias sin que sea sospechoso.
// Con inflacion y tasas, dos meses dan saltos grandes de verdad, asi que el margen
// crece con los dias en vez de ser un numero fijo que haria fallar la primera carga.
const saltoTolerado = (dias) => Math.max(25, 1.5 * Math.max(0, dias));

function diasEntre(a, b) {
  const d1 = new Date(String(a).slice(0, 10) + "T00:00:00Z").getTime();
  const d2 = new Date(String(b).slice(0, 10) + "T00:00:00Z").getTime();
  if (isNaN(d1) || isNaN(d2)) return 0;
  return Math.round(Math.abs(d2 - d1) / 86400000);
}

(async () => {
  const args = process.argv.slice(2);
  const iBuscar = args.indexOf("--buscar");
  const seco = args.includes("--seco");

  const { todos, fallaron } = await traerFondos();
  if (fallaron.length) console.log("Categorias que no respondieron: " + fallaron.join(", "));
  if (!todos.length) {
    console.log("La API no devolvio ningun fondo. No toco el archivo.");
    process.exit(0);
  }
  console.log(`${todos.length} clases de fondos traidas de la API.\n`);

  // Modo diagnostico: sirve para encontrar como se llama un fondo antes de
  // configurarlo. No escribe nada.
  if (iBuscar !== -1) {
    const texto = args.slice(iBuscar + 1).join(" ");
    if (!texto) {
      console.log("Uso: node scripts/precios-fondos.js --buscar <texto>");
      process.exit(1);
    }
    const r = buscar(todos, texto);
    console.log(`${r.length} fondo(s) con "${texto}" en el nombre:\n`);
    r.slice(0, 60).forEach((f) =>
      console.log(`  vcp ${String(f.vcp).padStart(16)}   ${f.fecha}   [${f._cat}]  ${f.fondo}`)
    );
    if (r.length > 60) console.log(`  ... y ${r.length - 60} mas`);
    process.exit(0);
  }

  // El CCL con el que la app valua todo. Solo hace falta para los fondos en
  // dolares; si no esta, esos no se tocan y los demas se actualizan igual.
  let ccl = 0;
  try {
    ccl = Number(JSON.parse(fs.readFileSync(path.join(ROOT, "prices.json"), "utf8")).ccl) || 0;
  } catch (e) {}

  const man = JSON.parse(fs.readFileSync(ARCHIVO, "utf8"));
  const tickers = Object.keys(man).filter((k) => !k.startsWith("_") && k !== "fecha");
  let cambios = 0;
  const problemas = [];
  let fechaMasNueva = man.fecha;

  tickers.forEach((tk) => {
    const cfg = man[tk] || {};
    if (!cfg.fondo) {
      console.log(`  ${tk.padEnd(9)} sin 'fondo' configurado: se sigue cargando a mano`);
      return;
    }

    const r = buscar(todos, cfg.fondo);
    if (r.length === 0) {
      problemas.push(`${tk}: no encontre ningun fondo que se llame "${cfg.fondo}"`);
      return;
    }
    if (r.length > 1) {
      problemas.push(
        `${tk}: "${cfg.fondo}" matchea ${r.length} fondos (${r.slice(0, 3).map((x) => x.fondo).join(" / ")}...). ` +
          `Precisa mas el nombre en precios-manuales.json`
      );
      return;
    }

    const f = r[0];
    let nuevo = Number(f.vcp) * (cfg.factor != null ? Number(cfg.factor) : 1);
    if (!isFinite(nuevo) || nuevo <= 0) {
      problemas.push(`${tk}: la API trajo un vcp invalido (${f.vcp})`);
      return;
    }

    // Fondo en dolares: el archivo lleva pesos, asi que se pasa al mismo CCL que
    // usa el resto de la app. Redondeo a 2 decimales porque es un precio en pesos.
    if (String(cfg.moneda || "").toLowerCase() === "usd") {
      if (!ccl) {
        problemas.push(`${tk}: es un fondo en dolares y no pude leer el CCL de prices.json`);
        return;
      }
      nuevo = Math.round(nuevo * ccl * 100) / 100;
    }

    const viejo = Number(cfg.ars);
    if (isFinite(viejo) && viejo > 0) {
      const dias = diasEntre(man.fecha, f.fecha);
      const salto = Math.abs(nuevo - viejo) / viejo * 100;
      const tope = saltoTolerado(dias);
      if (salto > tope) {
        problemas.push(
          `${tk}: "${f.fondo}" da ${nuevo}, contra ${viejo} guardado. Es ${salto.toFixed(0)}% en ${dias} dias ` +
            `y el tope es ${tope.toFixed(0)}%. Puede ser el fondo equivocado o un factor de 1000. No lo toco.`
        );
        return;
      }
    }

    if (nuevo === viejo) {
      console.log(`  ${tk.padEnd(9)} sin cambios (${nuevo})`);
    } else {
      console.log(`  ${tk.padEnd(9)} ${viejo} -> ${nuevo}   [${f.fecha}]  ${f.fondo}`);
      man[tk] = Object.assign({}, cfg, { ars: nuevo });
      cambios++;
    }
    if (!fechaMasNueva || String(f.fecha) > String(fechaMasNueva)) fechaMasNueva = String(f.fecha).slice(0, 10);
  });

  if (problemas.length) {
    console.log("\n⚠️  Sin actualizar:");
    problemas.forEach((p) => console.log("   - " + p));
  }

  if (cambios) {
    man.fecha = fechaMasNueva;
    man._fuente = "API ArgentinaDatos (datos CAFCI/CNV) via scripts/precios-fondos.js";
    if (seco) {
      console.log(`\n🔍 Modo seco: escribiria ${cambios} fondo(s) y la fecha ${man.fecha}. No toco nada.`);
    } else {
      fs.writeFileSync(ARCHIVO, JSON.stringify(man, null, 2) + "\n");
      console.log(`\n✅ ${cambios} fondo(s) actualizado(s). Fecha del archivo: ${man.fecha}`);
    }
  } else {
    console.log("\nNada que escribir.");
  }
})();
