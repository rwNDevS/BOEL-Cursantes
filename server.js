// server.js
// Backend tipo "Mundial" para usuarios de Minecraft.
// Express + JSON como base de datos + carpeta /public para frontend.

const express = require("express");
const fs = require("fs");
const cors = require("cors");
const path = require("path");

const app = express();

app.use(cors());
app.use(express.json({ limit: "2mb" }));

const publicDir = path.join(__dirname, "public");
app.use(express.static(publicDir));

const PORT = process.env.PORT || 8040;

const dataDir = path.join(__dirname, "data");
const mundialFile = path.join(dataDir, "mundial.json");
const cuentasFile = path.join(dataDir, "cuentas.json");

const LETRAS_GRUPOS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const CUPOS_GRUPO_VALIDOS = [4, 5, 6];

const DEFAULT_MUNDIAL = {
  config: {
    nombre: "Mundial MC",
    puntosVictoria: 3,
    puntosEmpate: 1,
    puntosDerrota: 0,
    permitirEmpatesEnGrupos: true,
    permitirEmpatesEnEliminatorias: false,
    desempates: ["puntos", "diferencia", "golesFavor", "victorias", "username"]
  },
  cursantes: [],
  grupos: [],
  partidos: [],
  eliminatorias: {
    estado: "no_generada",
    rondaActualId: null,
    rondas: [],
    campeonId: null,
    generadaEn: null,
    finalizadaEn: null
  },
  meta: {
    creadoEn: new Date().toISOString(),
    actualizadoEn: new Date().toISOString()
  }
};

// =====================================================================
// RUTAS HTML
// =====================================================================

app.get("/", (req, res) => {
  const indexPath = path.join(publicDir, "index.html");

  if (!fs.existsSync(indexPath)) {
    return res.status(404).send("No se encontró public/index.html en el servidor.");
  }

  res.sendFile(indexPath);
});

app.get("/index.html", (req, res) => {
  const indexPath = path.join(publicDir, "index.html");

  if (!fs.existsSync(indexPath)) {
    return res.status(404).send("No se encontró public/index.html en el servidor.");
  }

  res.sendFile(indexPath);
});

app.get("/admin.html", (req, res) => {
  const adminPath = path.join(publicDir, "admin.html");

  if (!fs.existsSync(adminPath)) {
    return res.status(404).send("No se encontró public/admin.html en el servidor.");
  }

  res.sendFile(adminPath);
});

// =====================================================================
// HELPERS GENERALES
// =====================================================================

function asegurarDataDir() {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
}

function clonar(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function fechaActual() {
  return new Date().toISOString();
}

function crearId(prefix = "id") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function numeroEnteroSeguro(valor, fallback = 0) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n);
}

function tocarMeta(data) {
  if (!data.meta) data.meta = {};
  data.meta.actualizadoEn = fechaActual();
  return data;
}

function leerArchivoJSON(filePath, fallback) {
  asegurarDataDir();

  try {
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, JSON.stringify(fallback, null, 2), "utf8");
      return clonar(fallback);
    }

    const raw = fs.readFileSync(filePath, "utf8");

    if (!raw.trim()) {
      fs.writeFileSync(filePath, JSON.stringify(fallback, null, 2), "utf8");
      return clonar(fallback);
    }

    return JSON.parse(raw);
  } catch (err) {
    console.error(`Error leyendo ${filePath}:`, err);
    return clonar(fallback);
  }
}

function escribirArchivoJSON(filePath, data) {
  asegurarDataDir();

  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
    return true;
  } catch (err) {
    console.error(`Error escribiendo ${filePath}:`, err);
    return false;
  }
}

// =====================================================================
// CUENTAS / ADMIN
// =====================================================================

function normalizarCuenta(cuenta) {
  return {
    usuario: String(cuenta.usuario || "").trim(),
    contraseña: String(cuenta.contraseña || ""),
    rol: cuenta.rol || "usuario",
    banned: cuenta.banned || false,
    fotoPerfil: cuenta.fotoPerfil || null,
    descripcion: cuenta.descripcion || "",
    creadaEn: cuenta.creadaEn || fechaActual()
  };
}

function leerCuentasNormalizadas() {
  let cuentas = leerArchivoJSON(cuentasFile, []);
  let necesitaGuardar = false;

  cuentas = cuentas
    .filter(c => c && c.usuario)
    .map(c => {
      const normalizada = normalizarCuenta(c);
      if (JSON.stringify(c) !== JSON.stringify(normalizada)) necesitaGuardar = true;
      return normalizada;
    });

  if (cuentas.length === 0) {
    cuentas.push(normalizarCuenta({
      usuario: "root",
      contraseña: "cambiame123",
      rol: "admin"
    }));

    necesitaGuardar = true;
    console.warn("No existían cuentas. Se creó root / cambiame123 con rol admin.");
  }

  if (necesitaGuardar) escribirArchivoJSON(cuentasFile, cuentas);

  return cuentas;
}

function requireAdmin(req, res, next) {
  const usuario = req.headers["x-admin-usuario"] || req.body.adminUsuario;
  const contraseña = req.headers["x-admin-password"] || req.body.adminContraseña;

  if (!usuario || !contraseña) {
    return res.status(401).json({ error: "Se requieren credenciales de administrador." });
  }

  const cuentas = leerCuentasNormalizadas();
  const cuenta = cuentas.find(c => c.usuario === usuario && c.contraseña === contraseña);

  if (!cuenta) {
    return res.status(403).json({ error: "Credenciales de administrador inválidas." });
  }

  if (cuenta.banned) {
    return res.status(403).json({ error: "Tu cuenta está suspendida." });
  }

  if (cuenta.rol !== "admin") {
    return res.status(403).json({ error: "Se requiere rol de administrador." });
  }

  req.admin = cuenta;
  next();
}

// =====================================================================
// MINECRAFT / SKINS
// =====================================================================

function usernameMinecraftValido(username) {
  return /^[A-Za-z0-9_]{1,16}$/.test(username);
}

function formatearUUID(uuidSinGuiones) {
  if (!uuidSinGuiones || uuidSinGuiones.length !== 32) return uuidSinGuiones || null;

  return [
    uuidSinGuiones.slice(0, 8),
    uuidSinGuiones.slice(8, 12),
    uuidSinGuiones.slice(12, 16),
    uuidSinGuiones.slice(16, 20),
    uuidSinGuiones.slice(20)
  ].join("-");
}

function generarSkinHeadUrl(username, size = 160) {
  const nombre = encodeURIComponent(username || "Steve");
  const tamaño = Math.min(Math.max(parseInt(size) || 160, 32), 512);
  return `/api/skin-head/${nombre}?size=${tamaño}`;
}

async function obtenerDatosMinecraft(username) {
  const usernameLimpio = String(username || "").trim();

  if (!usernameMinecraftValido(usernameLimpio)) {
    return {
      minecraftEncontrado: false,
      username: usernameLimpio,
      uuid: null,
      skinHeadUrl: null,
      avatarFallback: "?"
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6000);

  try {
    const resp = await fetch(
      `https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(usernameLimpio)}`,
      { signal: controller.signal }
    );

    clearTimeout(timeoutId);

    if (resp.status === 200) {
      const data = await resp.json();
      const usernameReal = data.name || usernameLimpio;

      return {
        minecraftEncontrado: true,
        username: usernameReal,
        uuid: formatearUUID(data.id),
        skinHeadUrl: generarSkinHeadUrl(usernameReal, 160),
        avatarFallback: null
      };
    }

    if (resp.status === 404 || resp.status === 204) {
      return {
        minecraftEncontrado: false,
        username: usernameLimpio,
        uuid: null,
        skinHeadUrl: null,
        avatarFallback: "?"
      };
    }

    throw new Error(`Mojang API respondió con estado ${resp.status}`);
  } catch (err) {
    clearTimeout(timeoutId);
    console.warn(`No se pudo confirmar "${usernameLimpio}" contra Mojang: ${err.message}`);

    return {
      minecraftEncontrado: null,
      username: usernameLimpio,
      uuid: null,
      skinHeadUrl: null,
      avatarFallback: "?"
    };
  }
}

app.get("/api/skin-head/:username", (req, res) => {
  const { username } = req.params;
  const size = Math.min(Math.max(parseInt(req.query.size) || 160, 32), 512);

  if (!usernameMinecraftValido(username)) {
    return res.redirect(`https://mc-heads.net/avatar/Steve/${size}`);
  }

  res.redirect(`https://mc-heads.net/avatar/${encodeURIComponent(username)}/${size}`);
});

app.get("/api/minecraft/:username", async (req, res) => {
  const datos = await obtenerDatosMinecraft(req.params.username);
  res.json(datos);
});

// =====================================================================
// NORMALIZACIÓN
// =====================================================================

function normalizarConfig(config = {}) {
  return {
    ...DEFAULT_MUNDIAL.config,
    ...config,
    puntosVictoria: numeroEnteroSeguro(config.puntosVictoria, DEFAULT_MUNDIAL.config.puntosVictoria),
    puntosEmpate: numeroEnteroSeguro(config.puntosEmpate, DEFAULT_MUNDIAL.config.puntosEmpate),
    puntosDerrota: numeroEnteroSeguro(config.puntosDerrota, DEFAULT_MUNDIAL.config.puntosDerrota)
  };
}

function normalizarCursante(c = {}) {
  const username = String(c.username || "").trim();
  const minecraftEncontrado = c.minecraftEncontrado === undefined ? null : c.minecraftEncontrado;

  return {
    id: c.id || crearId("cur"),
    username,
    uuid: c.uuid || null,
    minecraftEncontrado,
    skinHeadUrl: minecraftEncontrado === true ? generarSkinHeadUrl(username, 160) : null,
    avatarFallback: minecraftEncontrado === true ? null : "?",
    grupoId: c.grupoId || null,
    notas: c.notas || "",
    seed: numeroEnteroSeguro(c.seed, 0),
    fechaRegistro: c.fechaRegistro || fechaActual(),
    actualizadoEn: c.actualizadoEn || fechaActual()
  };
}

function normalizarGrupo(g = {}, index = 0) {
  const cuposRaw = numeroEnteroSeguro(g.cupos, 4);
  const cupos = CUPOS_GRUPO_VALIDOS.includes(cuposRaw) ? cuposRaw : 4;
  const clasificados = numeroEnteroSeguro(g.clasificados, 2);

  return {
    id: g.id || crearId("grp"),
    nombre: g.nombre || `Grupo ${LETRAS_GRUPOS[index] || index + 1}`,
    cupos,
    clasificados: Math.max(0, Math.min(clasificados, cupos)),
    orden: numeroEnteroSeguro(g.orden, index + 1),
    descripcion: g.descripcion || "",
    creadoEn: g.creadoEn || fechaActual(),
    actualizadoEn: g.actualizadoEn || fechaActual()
  };
}

function normalizarPartido(p = {}) {
  return {
    id: p.id || crearId("mat"),
    fase: p.fase || "grupos",
    grupoId: p.grupoId || null,
    jornada: p.jornada || null,
    rondaId: p.rondaId || null,
    rondaNombre: p.rondaNombre || null,
    posicion: p.posicion || 0,
    localId: p.localId || null,
    visitanteId: p.visitanteId || null,
    golesLocal: p.golesLocal ?? null,
    golesVisitante: p.golesVisitante ?? null,
    penalesLocal: p.penalesLocal ?? null,
    penalesVisitante: p.penalesVisitante ?? null,
    ganadorId: p.ganadorId || null,
    estado: p.estado || "pendiente",
    fecha: p.fecha || null,
    notas: p.notas || "",
    creadoEn: p.creadoEn || fechaActual(),
    actualizadoEn: p.actualizadoEn || fechaActual()
  };
}

function normalizarEliminatorias(e = {}) {
  return {
    estado: e.estado || "no_generada",
    rondaActualId: e.rondaActualId || null,
    rondas: Array.isArray(e.rondas)
      ? e.rondas.map((r, i) => ({
          id: r.id || crearId("rnd"),
          numero: numeroEnteroSeguro(r.numero, i + 1),
          nombre: r.nombre || "Ronda",
          participantes: numeroEnteroSeguro(r.participantes, 0),
          matchIds: Array.isArray(r.matchIds) ? r.matchIds : [],
          completada: r.completada || false,
          creadaEn: r.creadaEn || fechaActual(),
          completadaEn: r.completadaEn || null
        }))
      : [],
    campeonId: e.campeonId || null,
    generadaEn: e.generadaEn || null,
    finalizadaEn: e.finalizadaEn || null
  };
}

function leerMundial() {
  const data = leerArchivoJSON(mundialFile, DEFAULT_MUNDIAL);

  const normalizado = {
    config: normalizarConfig(data.config),
    cursantes: Array.isArray(data.cursantes) ? data.cursantes.map(normalizarCursante) : [],
    grupos: Array.isArray(data.grupos) ? data.grupos.map(normalizarGrupo) : [],
    partidos: Array.isArray(data.partidos) ? data.partidos.map(normalizarPartido) : [],
    eliminatorias: normalizarEliminatorias(data.eliminatorias),
    meta: data.meta || clonar(DEFAULT_MUNDIAL.meta)
  };

  escribirArchivoJSON(mundialFile, normalizado);
  return normalizado;
}

function guardarMundial(data) {
  tocarMeta(data);
  return escribirArchivoJSON(mundialFile, data);
}

// =====================================================================
// HELPERS MUNDIAL
// =====================================================================

function getCursante(data, id) {
  return data.cursantes.find(c => c.id === id) || null;
}

function getGrupo(data, id) {
  return data.grupos.find(g => g.id === id) || null;
}

function mapCursantes(data) {
  return new Map(data.cursantes.map(c => [c.id, c]));
}

function contarCursantesEnGrupo(data, grupoId) {
  return data.cursantes.filter(c => c.grupoId === grupoId).length;
}

function ordenarGrupos(data) {
  data.grupos.sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre));
}

function validarGrupoConCupo(data, grupoId, ignorarCursanteId = null) {
  if (!grupoId) return { ok: true };

  const grupo = getGrupo(data, grupoId);
  if (!grupo) return { ok: false, status: 404, error: "Grupo no encontrado." };

  const cantidad = data.cursantes.filter(c => c.grupoId === grupoId && c.id !== ignorarCursanteId).length;

  if (cantidad >= grupo.cupos) {
    return {
      ok: false,
      status: 409,
      error: `El ${grupo.nombre} ya está lleno (${grupo.cupos}/${grupo.cupos}).`
    };
  }

  return { ok: true };
}

function limpiarReferenciasDeCursante(data, cursanteId) {
  data.partidos = data.partidos.filter(p => p.localId !== cursanteId && p.visitanteId !== cursanteId);

  data.partidos.forEach(p => {
    if (p.ganadorId === cursanteId) {
      p.ganadorId = null;
      if (p.fase === "eliminatorias") p.estado = "pendiente";
    }
  });

  if (data.eliminatorias.campeonId === cursanteId) {
    data.eliminatorias.campeonId = null;
    data.eliminatorias.estado = "generada";
    data.eliminatorias.finalizadaEn = null;
  }
}

// =====================================================================
// TABLAS
// =====================================================================

function crearFilaTabla(cursante) {
  return {
    cursanteId: cursante.id,
    username: cursante.username,
    uuid: cursante.uuid,
    minecraftEncontrado: cursante.minecraftEncontrado,
    skinHeadUrl: cursante.skinHeadUrl,
    avatarFallback: cursante.avatarFallback || "?",
    jugados: 0,
    victorias: 0,
    empates: 0,
    derrotas: 0,
    golesFavor: 0,
    golesContra: 0,
    diferencia: 0,
    puntos: 0,
    clasifica: false,
    posicion: null
  };
}

function calcularTablaGrupo(data, grupoId) {
  const grupo = getGrupo(data, grupoId);
  if (!grupo) return null;

  const miembros = data.cursantes.filter(c => c.grupoId === grupoId);
  const filas = new Map(miembros.map(c => [c.id, crearFilaTabla(c)]));

  const partidos = data.partidos.filter(
    p => p.fase === "grupos" && p.grupoId === grupoId && p.estado === "jugado"
  );

  partidos.forEach(p => {
    const local = filas.get(p.localId);
    const visitante = filas.get(p.visitanteId);

    if (!local || !visitante) return;

    const gl = Number(p.golesLocal);
    const gv = Number(p.golesVisitante);

    local.jugados += 1;
    visitante.jugados += 1;

    local.golesFavor += gl;
    local.golesContra += gv;

    visitante.golesFavor += gv;
    visitante.golesContra += gl;

    if (gl > gv) {
      local.victorias += 1;
      visitante.derrotas += 1;

      local.puntos += data.config.puntosVictoria;
      visitante.puntos += data.config.puntosDerrota;
    } else if (gl < gv) {
      visitante.victorias += 1;
      local.derrotas += 1;

      visitante.puntos += data.config.puntosVictoria;
      local.puntos += data.config.puntosDerrota;
    } else {
      local.empates += 1;
      visitante.empates += 1;

      local.puntos += data.config.puntosEmpate;
      visitante.puntos += data.config.puntosEmpate;
    }
  });

  const tabla = Array.from(filas.values()).map(f => ({
    ...f,
    diferencia: f.golesFavor - f.golesContra
  }));

  tabla.sort((a, b) => {
    return b.puntos - a.puntos ||
      b.diferencia - a.diferencia ||
      b.golesFavor - a.golesFavor ||
      b.victorias - a.victorias ||
      a.username.localeCompare(b.username);
  });

  tabla.forEach((fila, index) => {
    fila.posicion = index + 1;
    fila.clasifica = index < grupo.clasificados;
  });

  return {
    grupo,
    miembros,
    tabla,
    partidos: data.partidos
      .filter(p => p.fase === "grupos" && p.grupoId === grupoId)
      .sort((a, b) => (a.jornada || 0) - (b.jornada || 0) || a.creadoEn.localeCompare(b.creadoEn))
  };
}

function calcularTablas(data) {
  return data.grupos
    .slice()
    .sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre))
    .map(g => calcularTablaGrupo(data, g.id))
    .filter(Boolean);
}

function obtenerClasificados(data) {
  const clasificados = [];

  calcularTablas(data).forEach(resumen => {
    resumen.tabla
      .filter(f => f.clasifica)
      .forEach(f => {
        clasificados.push({
          ...f,
          grupoId: resumen.grupo.id,
          grupoNombre: resumen.grupo.nombre
        });
      });
  });

  return clasificados;
}

// =====================================================================
// PARTIDOS DE GRUPOS
// =====================================================================

function generarPartidosRoundRobin(miembrosIds, idaVuelta = false) {
  const ids = miembrosIds.slice();
  const partidos = [];

  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      partidos.push({ localId: ids[i], visitanteId: ids[j] });
      if (idaVuelta) partidos.push({ localId: ids[j], visitanteId: ids[i] });
    }
  }

  return partidos.map((p, index) => ({
    ...p,
    jornada: index + 1
  }));
}

function eliminarPartidosPendientesDeGrupo(data, grupoId) {
  data.partidos = data.partidos.filter(
    p => !(p.fase === "grupos" && p.grupoId === grupoId && p.estado !== "jugado")
  );
}

function grupoTienePartidosJugados(data, grupoId) {
  return data.partidos.some(
    p => p.fase === "grupos" && p.grupoId === grupoId && p.estado === "jugado"
  );
}

// =====================================================================
// ELIMINATORIAS
// =====================================================================

function siguientePotenciaDeDos(n) {
  if (n <= 1) return 1;
  return 2 ** Math.ceil(Math.log2(n));
}

function nombreRondaPorParticipantes(participantes) {
  const mapa = {
    2: "Final",
    4: "Semifinales",
    8: "Cuartos de final",
    16: "Octavos de final",
    32: "Dieciseisavos de final",
    64: "Treintaidosavos de final"
  };

  return mapa[participantes] || `Ronda de ${participantes}`;
}

function ordenarClasificadosParaBracket(clasificados) {
  return clasificados.slice().sort((a, b) => {
    return a.posicion - b.posicion ||
      b.puntos - a.puntos ||
      b.diferencia - a.diferencia ||
      b.golesFavor - a.golesFavor ||
      a.grupoNombre.localeCompare(b.grupoNombre) ||
      a.username.localeCompare(b.username);
  });
}

function crearRondaEliminatoria(data, participantesIds, numeroRonda) {
  const participantes = participantesIds.slice();
  const tamañoBracket = siguientePotenciaDeDos(participantes.length);

  while (participantes.length < tamañoBracket) participantes.push(null);

  const rondaId = crearId("rnd");
  const nombre = nombreRondaPorParticipantes(tamañoBracket);
  const matchIds = [];

  for (let i = 0; i < tamañoBracket / 2; i++) {
    const localId = participantes[i];
    const visitanteId = participantes[tamañoBracket - 1 - i];
    const matchId = crearId("elm");
    const ganadorBye = localId && !visitanteId ? localId : (!localId && visitanteId ? visitanteId : null);

    const partido = normalizarPartido({
      id: matchId,
      fase: "eliminatorias",
      rondaId,
      rondaNombre: nombre,
      posicion: i + 1,
      localId,
      visitanteId,
      estado: ganadorBye ? "bye" : "pendiente",
      ganadorId: ganadorBye,
      fecha: null
    });

    data.partidos.push(partido);
    matchIds.push(matchId);
  }

  const ronda = {
    id: rondaId,
    numero: numeroRonda,
    nombre,
    participantes: tamañoBracket,
    matchIds,
    completada: false,
    creadaEn: fechaActual(),
    completadaEn: null
  };

  data.eliminatorias.rondas.push(ronda);
  data.eliminatorias.rondaActualId = rondaId;
  data.eliminatorias.estado = "generada";

  return ronda;
}

function obtenerPartidosDeRonda(data, rondaId) {
  return data.partidos
    .filter(p => p.fase === "eliminatorias" && p.rondaId === rondaId)
    .sort((a, b) => a.posicion - b.posicion);
}

function rondaEstaCompleta(data, ronda) {
  const partidos = obtenerPartidosDeRonda(data, ronda.id);
  return partidos.length > 0 && partidos.every(p => (p.estado === "jugado" || p.estado === "bye") && p.ganadorId);
}

function calcularGanadorEliminatoria(partido) {
  const gl = Number(partido.golesLocal);
  const gv = Number(partido.golesVisitante);

  if (!Number.isFinite(gl) || !Number.isFinite(gv)) return null;

  if (gl > gv) return partido.localId;
  if (gv > gl) return partido.visitanteId;

  const pl = partido.penalesLocal;
  const pv = partido.penalesVisitante;

  if (pl !== null && pv !== null && Number.isFinite(Number(pl)) && Number.isFinite(Number(pv))) {
    if (Number(pl) > Number(pv)) return partido.localId;
    if (Number(pv) > Number(pl)) return partido.visitanteId;
  }

  return null;
}

function intentarAvanzarEliminatorias(data) {
  if (!data.eliminatorias || data.eliminatorias.estado === "no_generada") return;

  let seguir = true;

  while (seguir) {
    seguir = false;

    const rondaActual = data.eliminatorias.rondas.find(r => r.id === data.eliminatorias.rondaActualId);
    if (!rondaActual || rondaActual.completada) return;

    if (!rondaEstaCompleta(data, rondaActual)) return;

    const ganadores = obtenerPartidosDeRonda(data, rondaActual.id)
      .map(p => p.ganadorId)
      .filter(Boolean);

    rondaActual.completada = true;
    rondaActual.completadaEn = fechaActual();

    if (ganadores.length === 1) {
      data.eliminatorias.estado = "finalizada";
      data.eliminatorias.campeonId = ganadores[0];
      data.eliminatorias.rondaActualId = null;
      data.eliminatorias.finalizadaEn = fechaActual();
      return;
    }

    crearRondaEliminatoria(data, ganadores, rondaActual.numero + 1);
    seguir = true;
  }
}

function resetearEliminatorias(data) {
  data.partidos = data.partidos.filter(p => p.fase !== "eliminatorias");
  data.eliminatorias = clonar(DEFAULT_MUNDIAL.eliminatorias);
}

function resumenEliminatorias(data) {
  const cursantesMap = mapCursantes(data);

  return {
    ...data.eliminatorias,
    campeon: data.eliminatorias.campeonId ? cursantesMap.get(data.eliminatorias.campeonId) || null : null,
    rondas: data.eliminatorias.rondas.map(r => ({
      ...r,
      partidos: obtenerPartidosDeRonda(data, r.id).map(p => expandirPartido(p, cursantesMap))
    }))
  };
}

// =====================================================================
// RESPUESTAS EXPANDIDAS
// =====================================================================

function expandirPartido(partido, cursantesMap) {
  return {
    ...partido,
    local: partido.localId ? cursantesMap.get(partido.localId) || null : null,
    visitante: partido.visitanteId ? cursantesMap.get(partido.visitanteId) || null : null,
    ganador: partido.ganadorId ? cursantesMap.get(partido.ganadorId) || null : null
  };
}

function estadoPublico(data) {
  const cursantesMap = mapCursantes(data);

  return {
    config: data.config,
    cursantes: data.cursantes,
    grupos: data.grupos.map(g => ({
      ...g,
      cursantes: data.cursantes.filter(c => c.grupoId === g.id),
      cantidad: contarCursantesEnGrupo(data, g.id)
    })),
    tablas: calcularTablas(data).map(t => ({
      ...t,
      partidos: t.partidos.map(p => expandirPartido(p, cursantesMap))
    })),
    clasificados: obtenerClasificados(data),
    partidos: data.partidos.map(p => expandirPartido(p, cursantesMap)),
    eliminatorias: resumenEliminatorias(data),
    meta: data.meta
  };
}

// =====================================================================
// RUTAS PÚBLICAS
// =====================================================================

app.get("/api/config", (req, res) => {
  const data = leerMundial();
  res.json(data.config);
});

app.get("/api/mundial", (req, res) => {
  const data = leerMundial();
  res.json(estadoPublico(data));
});

app.get("/api/cursantes", (req, res) => {
  const data = leerMundial();
  res.json(data.cursantes);
});

app.get("/api/cursantes/:id", (req, res) => {
  const data = leerMundial();
  const cursante = getCursante(data, req.params.id);

  if (!cursante) return res.status(404).json({ error: "Cursante no encontrado." });

  res.json(cursante);
});

app.get("/api/grupos", (req, res) => {
  const data = leerMundial();
  const cursantesMap = mapCursantes(data);

  const grupos = data.grupos
    .slice()
    .sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre))
    .map(g => ({
      ...g,
      cursantes: data.cursantes.filter(c => c.grupoId === g.id),
      partidos: data.partidos
        .filter(p => p.fase === "grupos" && p.grupoId === g.id)
        .map(p => expandirPartido(p, cursantesMap)),
      tabla: calcularTablaGrupo(data, g.id)?.tabla || []
    }));

  res.json(grupos);
});

app.get("/api/grupos/:id/tabla", (req, res) => {
  const data = leerMundial();
  const tabla = calcularTablaGrupo(data, req.params.id);

  if (!tabla) return res.status(404).json({ error: "Grupo no encontrado." });

  res.json(tabla);
});

app.get("/api/partidos", (req, res) => {
  const data = leerMundial();
  const cursantesMap = mapCursantes(data);

  let partidos = data.partidos;

  if (req.query.fase) partidos = partidos.filter(p => p.fase === req.query.fase);
  if (req.query.grupoId) partidos = partidos.filter(p => p.grupoId === req.query.grupoId);
  if (req.query.estado) partidos = partidos.filter(p => p.estado === req.query.estado);

  res.json(partidos.map(p => expandirPartido(p, cursantesMap)));
});

app.get("/api/eliminatorias", (req, res) => {
  const data = leerMundial();
  res.json(resumenEliminatorias(data));
});

// =====================================================================
// ADMIN CONFIG
// =====================================================================

app.get("/api/admin/state", requireAdmin, (req, res) => {
  const data = leerMundial();
  res.json(estadoPublico(data));
});

app.patch("/api/admin/config", requireAdmin, (req, res) => {
  const data = leerMundial();

  const camposPermitidos = [
    "nombre",
    "puntosVictoria",
    "puntosEmpate",
    "puntosDerrota",
    "permitirEmpatesEnGrupos",
    "permitirEmpatesEnEliminatorias",
    "desempates"
  ];

  camposPermitidos.forEach(campo => {
    if (req.body[campo] !== undefined) data.config[campo] = req.body[campo];
  });

  data.config = normalizarConfig(data.config);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "No se pudo guardar la configuración." });
  }

  res.json({ success: true, config: data.config });
});

app.patch("/api/admin/config/puntos", requireAdmin, (req, res) => {
  const data = leerMundial();
  const { victoria, empate, derrota } = req.body;

  if (victoria !== undefined) data.config.puntosVictoria = numeroEnteroSeguro(victoria, data.config.puntosVictoria);
  if (empate !== undefined) data.config.puntosEmpate = numeroEnteroSeguro(empate, data.config.puntosEmpate);
  if (derrota !== undefined) data.config.puntosDerrota = numeroEnteroSeguro(derrota, data.config.puntosDerrota);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "No se pudo guardar el puntaje." });
  }

  res.json({
    success: true,
    puntos: {
      victoria: data.config.puntosVictoria,
      empate: data.config.puntosEmpate,
      derrota: data.config.puntosDerrota
    }
  });
});

// =====================================================================
// ADMIN CURSANTES
// =====================================================================

app.post("/api/admin/cursantes", requireAdmin, async (req, res) => {
  const data = leerMundial();
  const username = String(req.body.username || "").trim();
  const grupoId = req.body.grupoId || null;

  if (!username) return res.status(400).json({ error: "Se requiere username." });

  if (data.cursantes.some(c => c.username.toLowerCase() === username.toLowerCase())) {
    return res.status(409).json({ error: "Ese cursante ya está registrado." });
  }

  const validacionGrupo = validarGrupoConCupo(data, grupoId);
  if (!validacionGrupo.ok) {
    return res.status(validacionGrupo.status).json({ error: validacionGrupo.error });
  }

  const datosMc = await obtenerDatosMinecraft(username);

  const nuevo = normalizarCursante({
    id: crearId("cur"),
    username: datosMc.username || username,
    uuid: datosMc.uuid,
    minecraftEncontrado: datosMc.minecraftEncontrado,
    skinHeadUrl: datosMc.skinHeadUrl,
    avatarFallback: datosMc.avatarFallback,
    grupoId,
    notas: req.body.notas || "",
    seed: req.body.seed || 0,
    fechaRegistro: fechaActual(),
    actualizadoEn: fechaActual()
  });

  data.cursantes.push(nuevo);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error guardando cursante." });
  }

  res.status(201).json({ success: true, cursante: nuevo });
});

app.patch("/api/admin/cursantes/:id", requireAdmin, async (req, res) => {
  const data = leerMundial();
  const index = data.cursantes.findIndex(c => c.id === req.params.id);

  if (index === -1) return res.status(404).json({ error: "Cursante no encontrado." });

  const cursante = data.cursantes[index];

  if (req.body.grupoId !== undefined) {
    const grupoId = req.body.grupoId || null;
    const validacionGrupo = validarGrupoConCupo(data, grupoId, cursante.id);

    if (!validacionGrupo.ok) {
      return res.status(validacionGrupo.status).json({ error: validacionGrupo.error });
    }

    cursante.grupoId = grupoId;
  }

  if (req.body.username !== undefined) {
    const nuevoUsername = String(req.body.username || "").trim();

    if (!nuevoUsername) {
      return res.status(400).json({ error: "El username no puede estar vacío." });
    }

    const duplicado = data.cursantes.some(
      c => c.id !== cursante.id && c.username.toLowerCase() === nuevoUsername.toLowerCase()
    );

    if (duplicado) {
      return res.status(409).json({ error: "Ya existe otro cursante con ese username." });
    }

    const datosMc = await obtenerDatosMinecraft(nuevoUsername);

    cursante.username = datosMc.username || nuevoUsername;
    cursante.uuid = datosMc.uuid;
    cursante.minecraftEncontrado = datosMc.minecraftEncontrado;
    cursante.skinHeadUrl = datosMc.skinHeadUrl;
    cursante.avatarFallback = datosMc.avatarFallback;
  }

  if (req.body.refrescarSkin) {
    const datosMc = await obtenerDatosMinecraft(cursante.username);

    cursante.username = datosMc.username || cursante.username;
    cursante.uuid = datosMc.uuid;
    cursante.minecraftEncontrado = datosMc.minecraftEncontrado;
    cursante.skinHeadUrl = datosMc.skinHeadUrl;
    cursante.avatarFallback = datosMc.avatarFallback;
  }

  if (req.body.notas !== undefined) cursante.notas = String(req.body.notas || "");
  if (req.body.seed !== undefined) cursante.seed = numeroEnteroSeguro(req.body.seed, 0);

  cursante.actualizadoEn = fechaActual();
  data.cursantes[index] = normalizarCursante(cursante);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error actualizando cursante." });
  }

  res.json({ success: true, cursante: data.cursantes[index] });
});

app.delete("/api/admin/cursantes/:id", requireAdmin, (req, res) => {
  const data = leerMundial();
  const existe = data.cursantes.some(c => c.id === req.params.id);

  if (!existe) return res.status(404).json({ error: "Cursante no encontrado." });

  data.cursantes = data.cursantes.filter(c => c.id !== req.params.id);
  limpiarReferenciasDeCursante(data, req.params.id);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error eliminando cursante." });
  }

  res.json({ success: true });
});

// =====================================================================
// ADMIN GRUPOS
// =====================================================================

app.post("/api/admin/grupos", requireAdmin, (req, res) => {
  const data = leerMundial();
  const cupos = numeroEnteroSeguro(req.body.cupos, 4);

  if (!CUPOS_GRUPO_VALIDOS.includes(cupos)) {
    return res.status(400).json({ error: "Los grupos solo pueden ser de 4, 5 o 6 miembros." });
  }

  const orden = req.body.orden !== undefined
    ? numeroEnteroSeguro(req.body.orden, data.grupos.length + 1)
    : data.grupos.length + 1;

  const nombre = String(
    req.body.nombre || `Grupo ${LETRAS_GRUPOS[data.grupos.length] || data.grupos.length + 1}`
  ).trim();

  if (data.grupos.some(g => g.nombre.toLowerCase() === nombre.toLowerCase())) {
    return res.status(409).json({ error: "Ya existe un grupo con ese nombre." });
  }

  const grupo = normalizarGrupo({
    id: crearId("grp"),
    nombre,
    cupos,
    clasificados: req.body.clasificados !== undefined ? req.body.clasificados : 2,
    orden,
    descripcion: req.body.descripcion || "",
    creadoEn: fechaActual(),
    actualizadoEn: fechaActual()
  }, data.grupos.length);

  data.grupos.push(grupo);
  ordenarGrupos(data);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error guardando grupo." });
  }

  res.status(201).json({ success: true, grupo });
});

app.post("/api/admin/grupos/bulk", requireAdmin, (req, res) => {
  const data = leerMundial();
  const grupos = Array.isArray(req.body.grupos) ? req.body.grupos : [];

  if (grupos.length === 0) {
    return res.status(400).json({ error: "Debes enviar grupos: [{ nombre, cupos, clasificados }]." });
  }

  const creados = [];

  for (let i = 0; i < grupos.length; i++) {
    const g = grupos[i];
    const cupos = numeroEnteroSeguro(g.cupos, 4);

    if (!CUPOS_GRUPO_VALIDOS.includes(cupos)) {
      return res.status(400).json({ error: `Grupo ${i + 1}: cupos debe ser 4, 5 o 6.` });
    }

    const nombre = String(
      g.nombre || `Grupo ${LETRAS_GRUPOS[data.grupos.length + i] || data.grupos.length + i + 1}`
    ).trim();

    const duplicado =
      data.grupos.some(gr => gr.nombre.toLowerCase() === nombre.toLowerCase()) ||
      creados.some(gr => gr.nombre.toLowerCase() === nombre.toLowerCase());

    if (duplicado) {
      return res.status(409).json({ error: `Ya existe un grupo llamado ${nombre}.` });
    }

    creados.push(normalizarGrupo({
      id: crearId("grp"),
      nombre,
      cupos,
      clasificados: g.clasificados !== undefined ? g.clasificados : 2,
      orden: g.orden !== undefined ? g.orden : data.grupos.length + i + 1,
      descripcion: g.descripcion || "",
      creadoEn: fechaActual(),
      actualizadoEn: fechaActual()
    }, data.grupos.length + i));
  }

  data.grupos.push(...creados);
  ordenarGrupos(data);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error guardando grupos." });
  }

  res.status(201).json({ success: true, grupos: creados });
});

app.patch("/api/admin/grupos/:id", requireAdmin, (req, res) => {
  const data = leerMundial();
  const index = data.grupos.findIndex(g => g.id === req.params.id);

  if (index === -1) return res.status(404).json({ error: "Grupo no encontrado." });

  const grupo = data.grupos[index];

  if (req.body.nombre !== undefined) {
    const nombre = String(req.body.nombre || "").trim();

    if (!nombre) {
      return res.status(400).json({ error: "El nombre no puede estar vacío." });
    }

    const duplicado = data.grupos.some(
      g => g.id !== grupo.id && g.nombre.toLowerCase() === nombre.toLowerCase()
    );

    if (duplicado) {
      return res.status(409).json({ error: "Ya existe otro grupo con ese nombre." });
    }

    grupo.nombre = nombre;
  }

  if (req.body.cupos !== undefined) {
    const cupos = numeroEnteroSeguro(req.body.cupos, grupo.cupos);

    if (!CUPOS_GRUPO_VALIDOS.includes(cupos)) {
      return res.status(400).json({ error: "Los cupos solo pueden ser 4, 5 o 6." });
    }

    const cantidadActual = contarCursantesEnGrupo(data, grupo.id);

    if (cantidadActual > cupos) {
      return res.status(409).json({
        error: `No puedes bajar a ${cupos}; el grupo ya tiene ${cantidadActual} cursantes.`
      });
    }

    grupo.cupos = cupos;
  }

  if (req.body.clasificados !== undefined) {
    const clasificados = numeroEnteroSeguro(req.body.clasificados, grupo.clasificados);

    if (clasificados < 0 || clasificados > grupo.cupos) {
      return res.status(400).json({ error: `Clasificados debe estar entre 0 y ${grupo.cupos}.` });
    }

    grupo.clasificados = clasificados;
  }

  if (req.body.orden !== undefined) grupo.orden = numeroEnteroSeguro(req.body.orden, grupo.orden);
  if (req.body.descripcion !== undefined) grupo.descripcion = String(req.body.descripcion || "");

  grupo.actualizadoEn = fechaActual();
  data.grupos[index] = normalizarGrupo(grupo, index);
  ordenarGrupos(data);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error actualizando grupo." });
  }

  res.json({ success: true, grupo: data.grupos.find(g => g.id === req.params.id) });
});

app.delete("/api/admin/grupos/:id", requireAdmin, (req, res) => {
  const data = leerMundial();
  const grupo = getGrupo(data, req.params.id);

  if (!grupo) return res.status(404).json({ error: "Grupo no encontrado." });

  data.cursantes.forEach(c => {
    if (c.grupoId === grupo.id) c.grupoId = null;
  });

  data.partidos = data.partidos.filter(p => p.grupoId !== grupo.id);
  data.grupos = data.grupos.filter(g => g.id !== grupo.id);
  ordenarGrupos(data);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error eliminando grupo." });
  }

  res.json({ success: true });
});

// =====================================================================
// ADMIN SORTEAR / RANDOMIZAR GRUPOS
// =====================================================================

function revolverLista(lista) {
  const copia = lista.slice();

  for (let i = copia.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copia[i], copia[j]] = [copia[j], copia[i]];
  }

  return copia;
}

function sortearGrupos(data, opciones = {}) {
  const soloSinGrupo = opciones.soloSinGrupo === true;
  const reiniciarPartidos = opciones.reiniciarPartidos !== false;

  const grupos = data.grupos
    .slice()
    .sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre));

  if (grupos.length === 0) {
    return { ok: false, status: 400, error: "Primero crea grupos." };
  }

  let cursantes = soloSinGrupo
    ? data.cursantes.filter(c => !c.grupoId)
    : data.cursantes.slice();

  if (cursantes.length === 0) {
    return {
      ok: false,
      status: 400,
      error: soloSinGrupo ? "No hay cursantes sin grupo para sortear." : "No hay cursantes registrados."
    };
  }

  const capacidadTotal = grupos.reduce((total, grupo) => total + grupo.cupos, 0);
  const ocupadosFueraDelSorteo = soloSinGrupo
    ? data.cursantes.filter(c => c.grupoId).length
    : 0;

  if (cursantes.length + ocupadosFueraDelSorteo > capacidadTotal) {
    return {
      ok: false,
      status: 409,
      error: `No hay cupo suficiente. Capacidad total: ${capacidadTotal}, cursantes: ${cursantes.length + ocupadosFueraDelSorteo}.`
    };
  }

  if (!soloSinGrupo) {
    data.cursantes.forEach(c => {
      c.grupoId = null;
      c.actualizadoEn = fechaActual();
    });
  }

  cursantes = revolverLista(cursantes);

  const conteoPorGrupo = new Map(grupos.map(g => [
    g.id,
    data.cursantes.filter(c => c.grupoId === g.id).length
  ]));

  const asignados = [];

  cursantes.forEach(cursanteSorteado => {
    const gruposDisponibles = grupos.filter(grupo => {
      return (conteoPorGrupo.get(grupo.id) || 0) < grupo.cupos;
    });

    if (gruposDisponibles.length === 0) return;

    gruposDisponibles.sort((a, b) => {
      const ca = conteoPorGrupo.get(a.id) || 0;
      const cb = conteoPorGrupo.get(b.id) || 0;

      return ca - cb || a.orden - b.orden || a.nombre.localeCompare(b.nombre);
    });

    const grupoElegido = gruposDisponibles[0];
    const cursanteReal = data.cursantes.find(c => c.id === cursanteSorteado.id);

    if (!cursanteReal) return;

    cursanteReal.grupoId = grupoElegido.id;
    cursanteReal.actualizadoEn = fechaActual();

    conteoPorGrupo.set(grupoElegido.id, (conteoPorGrupo.get(grupoElegido.id) || 0) + 1);

    asignados.push({
      cursanteId: cursanteReal.id,
      username: cursanteReal.username,
      grupoId: grupoElegido.id,
      grupoNombre: grupoElegido.nombre
    });
  });

  if (reiniciarPartidos) {
    data.partidos = [];
    resetearEliminatorias(data);
  }

  return { ok: true, asignados };
}

function responderSorteoGrupos(req, res, opcionesPorDefecto = {}) {
  const data = leerMundial();

  const resultado = sortearGrupos(data, {
    soloSinGrupo: req.body.soloSinGrupo ?? opcionesPorDefecto.soloSinGrupo ?? false,
    reiniciarPartidos: req.body.reiniciarPartidos ?? opcionesPorDefecto.reiniciarPartidos ?? true
  });

  if (!resultado.ok) {
    return res.status(resultado.status).json({ error: resultado.error });
  }

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error sorteando grupos." });
  }

  res.json({
    success: true,
    asignados: resultado.asignados,
    mundial: estadoPublico(data)
  });
}

app.post("/api/admin/sortear-grupos", requireAdmin, (req, res) => {
  responderSorteoGrupos(req, res, { soloSinGrupo: false, reiniciarPartidos: true });
});

app.post("/api/admin/grupos/randomizar", requireAdmin, (req, res) => {
  responderSorteoGrupos(req, res, { soloSinGrupo: false, reiniciarPartidos: true });
});

app.post("/api/admin/grupos/sortear", requireAdmin, (req, res) => {
  responderSorteoGrupos(req, res, { soloSinGrupo: false, reiniciarPartidos: true });
});

app.post("/api/admin/randomizar-grupos", requireAdmin, (req, res) => {
  responderSorteoGrupos(req, res, { soloSinGrupo: false, reiniciarPartidos: true });
});

// =====================================================================
// ADMIN PARTIDOS
// =====================================================================

app.post("/api/admin/grupos/:id/generar-partidos", requireAdmin, (req, res) => {
  const data = leerMundial();
  const grupo = getGrupo(data, req.params.id);

  if (!grupo) return res.status(404).json({ error: "Grupo no encontrado." });

  if (grupoTienePartidosJugados(data, grupo.id) && !req.body.forzar) {
    return res.status(409).json({
      error: "Este grupo ya tiene partidos jugados. Usa forzar: true si quieres borrar los pendientes y conservar los jugados."
    });
  }

  const miembros = data.cursantes.filter(c => c.grupoId === grupo.id);

  if (miembros.length < 2) {
    return res.status(400).json({ error: "Se necesitan al menos 2 cursantes en el grupo para generar partidos." });
  }

  eliminarPartidosPendientesDeGrupo(data, grupo.id);

  const nuevos = generarPartidosRoundRobin(miembros.map(c => c.id), req.body.idaVuelta === true)
    .map(p => normalizarPartido({
      id: crearId("grp_mat"),
      fase: "grupos",
      grupoId: grupo.id,
      jornada: p.jornada,
      localId: p.localId,
      visitanteId: p.visitanteId,
      estado: "pendiente"
    }));

  data.partidos.push(...nuevos);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error generando partidos." });
  }

  res.status(201).json({ success: true, grupo, partidos: nuevos });
});

app.post("/api/admin/grupos/generar-partidos", requireAdmin, (req, res) => {
  const data = leerMundial();
  const generados = [];

  for (const grupo of data.grupos) {
    if (grupoTienePartidosJugados(data, grupo.id) && !req.body.forzar) continue;

    const miembros = data.cursantes.filter(c => c.grupoId === grupo.id);
    if (miembros.length < 2) continue;

    eliminarPartidosPendientesDeGrupo(data, grupo.id);

    const nuevos = generarPartidosRoundRobin(miembros.map(c => c.id), req.body.idaVuelta === true)
      .map(p => normalizarPartido({
        id: crearId("grp_mat"),
        fase: "grupos",
        grupoId: grupo.id,
        jornada: p.jornada,
        localId: p.localId,
        visitanteId: p.visitanteId,
        estado: "pendiente"
      }));

    data.partidos.push(...nuevos);
    generados.push({ grupoId: grupo.id, cantidad: nuevos.length });
  }

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error generando partidos." });
  }

  res.status(201).json({ success: true, generados });
});

app.patch("/api/admin/partidos/:id/resultado", requireAdmin, (req, res) => {
  const data = leerMundial();
  const index = data.partidos.findIndex(p => p.id === req.params.id);

  if (index === -1) return res.status(404).json({ error: "Partido no encontrado." });

  const partido = data.partidos[index];

  if (partido.estado === "bye") {
    return res.status(409).json({ error: "Este partido es BYE y ya está resuelto automáticamente." });
  }

  if (!partido.localId || !partido.visitanteId) {
    return res.status(400).json({ error: "El partido no tiene ambos participantes." });
  }

  const gl = numeroEnteroSeguro(req.body.golesLocal, null);
  const gv = numeroEnteroSeguro(req.body.golesVisitante, null);

  if (gl === null || gv === null || gl < 0 || gv < 0) {
    return res.status(400).json({
      error: "Debes enviar golesLocal y golesVisitante como enteros mayores o iguales a 0."
    });
  }

  partido.golesLocal = gl;
  partido.golesVisitante = gv;
  partido.penalesLocal = req.body.penalesLocal !== undefined && req.body.penalesLocal !== null
    ? numeroEnteroSeguro(req.body.penalesLocal, null)
    : null;
  partido.penalesVisitante = req.body.penalesVisitante !== undefined && req.body.penalesVisitante !== null
    ? numeroEnteroSeguro(req.body.penalesVisitante, null)
    : null;
  partido.fecha = req.body.fecha || fechaActual();
  partido.notas = req.body.notas !== undefined ? String(req.body.notas || "") : partido.notas;
  partido.estado = "jugado";
  partido.actualizadoEn = fechaActual();

  if (partido.fase === "grupos") {
    partido.ganadorId = gl > gv ? partido.localId : (gv > gl ? partido.visitanteId : null);
  }

  if (partido.fase === "eliminatorias") {
    const ganadorId = calcularGanadorEliminatoria(partido);

    if (!ganadorId) {
      partido.estado = "pendiente";
      partido.ganadorId = null;

      return res.status(400).json({
        error: "En eliminatorias no puede quedar empate. Envia penalesLocal y penalesVisitante si empataron."
      });
    }

    partido.ganadorId = ganadorId;
    intentarAvanzarEliminatorias(data);
  }

  data.partidos[index] = normalizarPartido(partido);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error guardando resultado." });
  }

  res.json({
    success: true,
    partido: expandirPartido(data.partidos[index], mapCursantes(data)),
    mundial: estadoPublico(data)
  });
});

app.patch("/api/admin/partidos/:id/reset", requireAdmin, (req, res) => {
  const data = leerMundial();
  const index = data.partidos.findIndex(p => p.id === req.params.id);

  if (index === -1) return res.status(404).json({ error: "Partido no encontrado." });

  const partido = data.partidos[index];

  if (partido.fase === "eliminatorias") {
    return res.status(409).json({
      error: "Para cambiar eliminatorias ya avanzadas, usa reiniciar eliminatorias y vuelve a generarlas."
    });
  }

  data.partidos[index] = normalizarPartido({
    ...partido,
    golesLocal: null,
    golesVisitante: null,
    penalesLocal: null,
    penalesVisitante: null,
    ganadorId: null,
    estado: "pendiente",
    fecha: null,
    actualizadoEn: fechaActual()
  });

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error reiniciando partido." });
  }

  res.json({ success: true, partido: data.partidos[index] });
});

app.delete("/api/admin/partidos/:id", requireAdmin, (req, res) => {
  const data = leerMundial();
  const partido = data.partidos.find(p => p.id === req.params.id);

  if (!partido) return res.status(404).json({ error: "Partido no encontrado." });

  if (partido.fase === "eliminatorias") {
    return res.status(409).json({
      error: "No borres partidos de eliminatoria individualmente. Reinicia eliminatorias."
    });
  }

  data.partidos = data.partidos.filter(p => p.id !== req.params.id);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error eliminando partido." });
  }

  res.json({ success: true });
});

// =====================================================================
// ADMIN ELIMINATORIAS
// =====================================================================

app.post("/api/admin/eliminatorias/generar", requireAdmin, (req, res) => {
  const data = leerMundial();

  if (data.eliminatorias.estado !== "no_generada" && !req.body.forzar) {
    return res.status(409).json({ error: "Las eliminatorias ya existen. Usa forzar: true para regenerarlas." });
  }

  if (req.body.forzar) resetearEliminatorias(data);

  const pendientesPorGrupo = data.grupos
    .map(g => ({
      grupoId: g.id,
      grupoNombre: g.nombre,
      pendientes: data.partidos.filter(
        p => p.fase === "grupos" && p.grupoId === g.id && p.estado !== "jugado"
      ).length
    }))
    .filter(g => g.pendientes > 0);

  if (pendientesPorGrupo.length > 0 && !req.body.permitirPendientes) {
    return res.status(409).json({
      error: "Aún hay partidos de grupos pendientes. Envia permitirPendientes: true si quieres generar eliminatorias de todos modos.",
      pendientesPorGrupo
    });
  }

  const clasificados = ordenarClasificadosParaBracket(obtenerClasificados(data));

  if (clasificados.length < 2) {
    return res.status(400).json({ error: "Se necesitan al menos 2 clasificados para generar eliminatorias." });
  }

  resetearEliminatorias(data);

  const participantesIds = clasificados.map(c => c.cursanteId);
  const ronda = crearRondaEliminatoria(data, participantesIds, 1);

  data.eliminatorias.generadaEn = fechaActual();

  intentarAvanzarEliminatorias(data);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error generando eliminatorias." });
  }

  res.status(201).json({
    success: true,
    clasificados,
    primeraRonda: ronda,
    eliminatorias: resumenEliminatorias(data)
  });
});

app.delete("/api/admin/eliminatorias/reset", requireAdmin, (req, res) => {
  const data = leerMundial();

  resetearEliminatorias(data);

  if (!guardarMundial(data)) {
    return res.status(500).json({ error: "Error reiniciando eliminatorias." });
  }

  res.json({ success: true, eliminatorias: data.eliminatorias });
});

// =====================================================================
// ADMIN BORRAR TODO
// =====================================================================

function reiniciarMundialCompleto(req, res) {
  const confirmacion = req.body?.confirmar || req.query?.confirmar || null;
  const confirmacionesValidas = ["RESET_MUNDIAL", "BORRAR TODO", "BORRAR_TODO"];

  if (confirmacion !== null && !confirmacionesValidas.includes(confirmacion)) {
    return res.status(400).json({
      error: 'Confirmación inválida. Usa confirmar: "RESET_MUNDIAL" o "BORRAR TODO".'
    });
  }

  const nuevo = clonar(DEFAULT_MUNDIAL);

  nuevo.meta.creadoEn = fechaActual();
  nuevo.meta.actualizadoEn = fechaActual();

  if (!guardarMundial(nuevo)) {
    return res.status(500).json({ error: "Error reiniciando mundial." });
  }

  res.json({ success: true, mundial: estadoPublico(nuevo) });
}

app.delete("/api/admin/mundial/reset", requireAdmin, reiniciarMundialCompleto);
app.delete("/api/admin/mundial/borrar-todo", requireAdmin, reiniciarMundialCompleto);
app.delete("/api/admin/reset", requireAdmin, reiniciarMundialCompleto);
app.delete("/api/admin/borrar-todo", requireAdmin, reiniciarMundialCompleto);

// =====================================================================
// CUENTAS
// =====================================================================

app.post("/api/login", (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: "Datos incompletos de cuenta." });
  }

  const cuentas = leerCuentasNormalizadas();
  const cuenta = cuentas.find(c => c.usuario === username && c.contraseña === password);

  if (!cuenta) return res.status(403).json({ error: "Usuario o contraseña incorrectos." });
  if (cuenta.banned) return res.status(403).json({ error: "Tu cuenta ha sido suspendida." });

  res.json({
    usuario: cuenta.usuario,
    rol: cuenta.rol,
    fotoPerfil: cuenta.fotoPerfil,
    descripcion: cuenta.descripcion
  });
});

app.post("/api/cuentas", (req, res) => {
  const usuario = String(req.body.usuario || "").trim();
  const contraseña = String(req.body.contraseña || "");

  if (!usuario || !contraseña) {
    return res.status(400).json({ error: "Datos incompletos de cuenta." });
  }

  const cuentas = leerCuentasNormalizadas();

  if (cuentas.some(c => c.usuario === usuario)) {
    return res.status(409).json({ error: "Usuario ya existe." });
  }

  cuentas.push(normalizarCuenta({ usuario, contraseña, rol: "usuario" }));

  if (!escribirArchivoJSON(cuentasFile, cuentas)) {
    return res.status(500).json({ error: "Error guardando cuenta." });
  }

  res.status(201).json({ success: true });
});

app.get("/api/cuentas", requireAdmin, (req, res) => {
  const cuentas = leerCuentasNormalizadas().map(c => ({
    usuario: c.usuario,
    rol: c.rol,
    banned: c.banned,
    creadaEn: c.creadaEn
  }));

  res.json(cuentas);
});

app.patch("/api/cuentas/:usuario/ban", requireAdmin, (req, res) => {
  if (typeof req.body.banned !== "boolean") {
    return res.status(400).json({ error: "banned debe ser true o false." });
  }

  const cuentas = leerCuentasNormalizadas();
  const index = cuentas.findIndex(c => c.usuario === req.params.usuario);

  if (index === -1) return res.status(404).json({ error: "Usuario no encontrado." });

  if (cuentas[index].usuario === "root" && req.body.banned === true) {
    return res.status(403).json({ error: "No puedes banear root." });
  }

  cuentas[index].banned = req.body.banned;

  if (!escribirArchivoJSON(cuentasFile, cuentas)) {
    return res.status(500).json({ error: "Error actualizando cuenta." });
  }

  res.json({
    success: true,
    cuenta: {
      usuario: cuentas[index].usuario,
      rol: cuentas[index].rol,
      banned: cuentas[index].banned
    }
  });
});

app.post("/api/cuentas/:usuario/grant-admin", (req, res) => {
  const { rootPassword } = req.body;

  if (!rootPassword) {
    return res.status(400).json({ error: "La contraseña de root es requerida." });
  }

  const cuentas = leerCuentasNormalizadas();
  const root = cuentas.find(c => c.usuario === "root");

  if (!root) return res.status(500).json({ error: "La cuenta root no existe." });
  if (root.contraseña !== rootPassword) return res.status(403).json({ error: "Contraseña de root incorrecta." });

  const index = cuentas.findIndex(c => c.usuario === req.params.usuario);

  if (index === -1) return res.status(404).json({ error: "Usuario no encontrado." });

  cuentas[index].rol = "admin";

  if (!escribirArchivoJSON(cuentasFile, cuentas)) {
    return res.status(500).json({ error: "Error otorgando admin." });
  }

  res.json({ success: true });
});

app.post("/api/cuentas/:usuario/revoke-admin", (req, res) => {
  const { rootPassword } = req.body;

  if (!rootPassword) {
    return res.status(400).json({ error: "La contraseña de root es requerida." });
  }

  const cuentas = leerCuentasNormalizadas();
  const root = cuentas.find(c => c.usuario === "root");

  if (!root) return res.status(500).json({ error: "La cuenta root no existe." });
  if (root.contraseña !== rootPassword) return res.status(403).json({ error: "Contraseña de root incorrecta." });
  if (req.params.usuario === "root") return res.status(403).json({ error: "No puedes quitar admin a root." });

  const index = cuentas.findIndex(c => c.usuario === req.params.usuario);

  if (index === -1) return res.status(404).json({ error: "Usuario no encontrado." });

  cuentas[index].rol = "usuario";

  if (!escribirArchivoJSON(cuentasFile, cuentas)) {
    return res.status(500).json({ error: "Error revocando admin." });
  }

  res.json({ success: true });
});

// =====================================================================
// ERRORES E INICIO
// =====================================================================

app.use((req, res) => {
  res.status(404).json({ error: "Ruta no encontrada." });
});

app.use((err, req, res, next) => {
  console.error("Error no controlado:", err);
  res.status(500).json({ error: "Error interno del servidor." });
});

leerMundial();
leerCuentasNormalizadas();

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor del Mundial MC activo en puerto ${PORT}`);
});
