// Bot de WhatsApp (API de Meta) + carta web de Pollos y Brasas. Sin dependencias.
// Los tokens van en Render > Environment, nunca en este archivo.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const E = process.env;
const PUB = path.join(__dirname, 'public');
const menu = JSON.parse(fs.readFileSync(path.join(PUB, 'menu.json'), 'utf8'));
menu.whatsapp = (E.WHATSAPP_NUMERO || menu.whatsapp || '').replace(/\D/g, '');
const platos = new Map(menu.secciones.flatMap(s => s.platos).map(p => [p.id, p]));
const COCINA = (E.COCINA_NUMERO || '').replace(/\D/g, '');
const CARTA = E.CARTA_URL || E.RENDER_EXTERNAL_URL || '';
const soles = n => 'S/ ' + n.toFixed(2);

const pedidos = new Map();  // número de pedido -> pedido
const abiertos = new Map(); // teléfono -> número de pedido por confirmar
const vistos = new Set();   // Meta puede repetir avisos
const nuevoId = () => { let n; do n = String(crypto.randomInt(1000, 10000)); while (pedidos.has(n)); return n; };

// Los precios salen siempre de menu.json, nunca del texto del cliente.
function leerPedido(t) {
  if (!/^PEDIDO WEB/i.test(t.trim())) return null;
  const lista = [];
  for (const m of t.matchAll(/^(\d{1,2}) x \[(\w+)\][^(\n]*(?:\(([^)\n]{1,160})\))?/gm)) {
    const p = platos.get(m[2]), q = Math.min(30, +m[1]);
    if (p && q && lista.length < 80) lista.push({ ...p, q, nota: m[3] || '' });
  }
  const campo = k => (t.match(new RegExp('^' + k + ': *(.+)$', 'm')) || [])[1]?.trim() || '';
  return { lista, nombre: campo('Nombre'), direccion: campo('Dirección'), referencia: campo('Referencia'),
    total: lista.reduce((a, p) => a + p.precio * p.q, 0) + menu.envio };
}
const resumen = p => p.lista.map(i => `${i.q} x ${i.sello ? i.sello + ' ' : ''}${i.nombre}: ${soles(i.precio * i.q)}${i.nota ? `\n   (${i.nota})` : ''}`).join('\n') +
  `\nEnvío: ${soles(menu.envio)}\n*Total: ${soles(p.total)}*`;
const PAGO = 'Pagas *al recibir* tu pedido, en efectivo o Yape. No te pediremos ningún pago por adelantado.';

// Pago solo contra entrega: el bot nunca pide dinero ni capturas.
// Devuelve la lista de mensajes por enviar: { a, texto }
function responder(de, msg) {
  const t = msg.type === 'text' ? msg.text.body : '';
  if (COCINA && de === COCINA) {
    const m = t.trim().match(/^(OK|NO)\s+(\d{4})$/i);
    if (!m) return [{ a: de, texto: 'Para aceptar un pedido escribe OK y su número, por ejemplo: OK 1234. Si no puedes atenderlo: NO 1234.' }];
    const p = pedidos.get(m[2]);
    if (!p) return [{ a: de, texto: `No encuentro el pedido ${m[2]}.` }];
    if (p.estado !== 'por confirmar') return [{ a: de, texto: `El pedido ${p.id} ya está ${p.estado}.` }];
    const si = m[1].toUpperCase() === 'OK';
    p.estado = si ? 'aceptado' : 'rechazado';
    if (abiertos.get(p.de) === p.id) abiertos.delete(p.de);
    return [{ a: p.de, texto: si
      ? `¡Pedido ${p.id} confirmado! Ya está en preparación. Al recibirlo pagas *${soles(p.total)}*.`
      : `Lo sentimos, no podemos atender tu pedido ${p.id} en este momento. No tienes que pagar nada.` },
    { a: de, texto: `Pedido ${p.id} ${p.estado}. Ya le avisé al cliente.` }];
  }

  const nuevo = leerPedido(t);
  if (nuevo) {
    if (!nuevo.lista.length) return [{ a: de, texto: `No pude leer los platos. Haz tu pedido otra vez desde la carta: ${CARTA}` }];
    if (!nuevo.direccion) return [{ a: de, texto: `Falta tu dirección. Complétala en la carta y envía el pedido de nuevo: ${CARTA}` }];
    if (!COCINA) return [{ a: de, texto: 'Todavía no estamos recibiendo pedidos por aquí. Disculpa la molestia.' }];
    const previo = pedidos.get(abiertos.get(de));
    if (previo) return [{ a: de, texto: `Ya tienes el pedido ${previo.id} por confirmar. Para cambiarlo, escribe *cancelar* y envía el nuevo.` }];
    const id = nuevoId();
    pedidos.set(id, { ...nuevo, id, de, estado: 'por confirmar' });
    abiertos.set(de, id);
    return [
      { a: de, texto: `¡Gracias${nuevo.nombre ? ', ' + nuevo.nombre : ''}! Recibí tu pedido *${id}*:\n\n${resumen(nuevo)}\n\nEntrega: ${nuevo.direccion}\n\n${PAGO}\n\nTe aviso cuando cocina lo confirme. Para anularlo escribe *cancelar*.` },
      { a: COCINA, texto: `Pedido nuevo ${id}\n${resumen(nuevo)}\n\n${nuevo.nombre}, +${de}\n${nuevo.direccion}${nuevo.referencia ? '\nRef.: ' + nuevo.referencia : ''}\n\nCobrar al entregar: ${soles(nuevo.total)}\nResponde OK ${id} o NO ${id}.` }];
  }

  const p = pedidos.get(abiertos.get(de));
  if (p && /^\s*cancelar\s*$/i.test(t)) {
    p.estado = 'anulado'; abiertos.delete(de);
    return [{ a: de, texto: `Listo, anulé el pedido ${p.id}.` }, { a: COCINA, texto: `El cliente anuló el pedido ${p.id}. No lo preparen.` }];
  }
  if (msg.type === 'image' || /pag[oaué]|yape|plin|efectivo|tarjeta/i.test(t)) return [{ a: de, texto: PAGO }];
  if (p) return [{ a: de, texto: `Tu pedido ${p.id} está esperando la confirmación de cocina. Te aviso por aquí.` }];
  if (/horario|hora|abre|abiert|atiend/i.test(t)) return [{ a: de, texto: `Nuestro horario: ${menu.horario}` }];
  if (/env[ií]o|delivery|reparto/i.test(t)) return [{ a: de, texto: `El envío cuesta ${soles(menu.envio)}. Haz tu pedido aquí: ${CARTA}` }];
  return [{ a: de, texto: `¡Hola! Soy el asistente virtual de *${menu.nombre}*.\n\nMira la carta y arma tu pedido aquí:\n${CARTA}\n\nHorario: ${menu.horario}` }];
}

async function enviar(o) {
  const cuerpo = { type: 'text', text: { body: o.texto } };
  const r = await fetch(`https://graph.facebook.com/${E.GRAPH_VERSION || 'v23.0'}/${E.PHONE_NUMBER_ID}/messages`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + E.WHATSAPP_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: o.a, ...cuerpo }) });
  // Solo datos técnicos: el registro no guarda texto ni teléfonos.
  if (!r.ok) console.error('Error al enviar', r.status, (await r.json().catch(() => ({}))).error?.code);
}

function firmaValida(raw, firma) {
  if (!E.APP_SECRET || !firma) return false;
  const a = Buffer.from('sha256=' + crypto.createHmac('sha256', E.APP_SECRET).update(raw).digest('hex')), b = Buffer.from(firma);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const fin = (c, b = '', t = 'text/plain; charset=utf-8') => { res.writeHead(c, { 'Content-Type': t }); res.end(b); };
  if (u.pathname === '/webhook' && req.method === 'GET') {
    const ok = E.VERIFY_TOKEN && u.searchParams.get('hub.verify_token') === E.VERIFY_TOKEN;
    return ok ? fin(200, u.searchParams.get('hub.challenge') || '') : fin(403);
  }
  if (u.pathname === '/webhook' && req.method === 'POST') {
    const partes = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > 1e6) req.destroy(); else partes.push(c); });
    req.on('end', async () => {
      const raw = Buffer.concat(partes);
      if (!firmaValida(raw, req.headers['x-hub-signature-256'])) return fin(401);
      fin(200);
      try {
        for (const e of JSON.parse(raw).entry || []) for (const c of e.changes || []) for (const m of c.value?.messages || []) {
          if (vistos.has(m.id)) continue;
          vistos.add(m.id); if (vistos.size > 5000) vistos.delete(vistos.values().next().value);
          for (const o of responder(m.from, m)) await enviar(o);
        }
      } catch (err) { console.error('Error en webhook', err.name); }
    });
    return;
  }
  if (req.method !== 'GET') return fin(405);
  if (u.pathname === '/') return fin(200, fs.readFileSync(path.join(PUB, 'index.html')), 'text/html; charset=utf-8');
  if (u.pathname === '/menu.json') return fin(200, JSON.stringify(menu), 'application/json; charset=utf-8');
  const foto = u.pathname.match(/^\/img\/([a-z]+)\.webp$/);
  if (foto) return fs.readFile(path.join(PUB, 'img', foto[1] + '.webp'), (err, f) => err ? fin(404) : fin(200, f, 'image/webp'));
  if (u.pathname === '/salud') return fin(200, 'ok');
  fin(404);
});

if (require.main === module) {
  const faltan = ['WHATSAPP_TOKEN', 'PHONE_NUMBER_ID', 'APP_SECRET', 'VERIFY_TOKEN', 'WHATSAPP_NUMERO', 'COCINA_NUMERO'].filter(k => !E[k]);
  if (faltan.length) console.warn('Faltan en Environment:', faltan.join(', '));
  server.listen(E.PORT || 3000, () => console.log('Bot y carta en marcha'));
}
module.exports = { responder, leerPedido, server };
