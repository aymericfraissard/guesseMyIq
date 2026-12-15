import { createServer } from 'node:http';
import { createServer as createServerHttps } from 'node:https';
import { readFileSync } from 'node:fs';
import { ouvrirJeu, ErreurJeu } from './jeu.js';

// Pas « gmiq » : les navigateurs passés par l'ancienne version HTTPS ont gardé un cookie Secure
// de ce nom, et refusent qu'une page HTTP le remplace.
const COOKIE = 'gmiq_session';
const MAX_CONNEXIONS_PAR_MINUTE = 60; // pour tout le serveur : la classe partage souvent la même IP

const FICHIERS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};

const ENTETES = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

// Même appel que dans allred, mais fait par le serveur : si le navigateur vérifiait lui-même
// le token, n'importe qui pourrait prétendre être un autre élève.
// Le token n'est ni stocké ni loggé : il disparaît à la fin de cette fonction.
async function verifierTokenEfe(api, token) {
  let reponse;
  let data;
  try {
    reponse = await fetch(api + '/auth/verify-token', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'x-user-type': 'student',
      },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(10_000),
    });
    if (reponse.status < 500) data = await reponse.json().catch(() => null);
  } catch {
    throw new ErreurJeu(502, 'EFE ne répond pas, réessaie dans un moment.');
  }
  if (reponse.status >= 500 || reponse.status === 429) {
    throw new ErreurJeu(502, 'EFE ne répond pas, réessaie dans un moment.');
  }
  const eleve = data?.eleve;
  if (!reponse.ok || data?.valid !== true || eleve?.id === undefined || eleve.id === null) {
    throw new ErreurJeu(401, 'Token invalide ou expiré. Reconnecte-toi sur EFE et recopie-le.');
  }
  const photo = String(eleve.photo ?? '');
  return {
    efeId: String(eleve.id),
    prenom: String(eleve.prenom ?? '').slice(0, 60) || 'Élève',
    nom: String(eleve.nom ?? '').slice(0, 60),
    photo: photo.startsWith('https://') && photo.length < 2000 ? photo : null,
  };
}

async function lireCorps(req) {
  // Exiger du JSON empêche aussi un autre site de poster un formulaire à la place du joueur
  if (!req.headers['content-type']?.startsWith('application/json')) throw new ErreurJeu(415, 'JSON attendu.');
  let texte = '';
  for await (const morceau of req) {
    texte += morceau;
    if (texte.length > 10_000) throw new ErreurJeu(413, 'Requête trop grosse.');
  }
  let corps;
  try { corps = JSON.parse(texte); } catch { /* traité juste en dessous */ }
  if (!corps || typeof corps !== 'object') throw new ErreurJeu(400, 'JSON invalide.');
  return corps;
}

function lireCookie(req) {
  const trouve = (req.headers.cookie ?? '').split('; ').find((c) => c.startsWith(COOKIE + '='));
  return trouve?.slice(COOKIE.length + 1);
}

// tls = { cert, key } pour servir directement en HTTPS, sans proxy devant
export function creerServeur({ jeu, efeApi = 'https://efe.tspro.fr', tls = null }) {
  let fenetre = { debut: 0, nombre: 0 };

  function limiterConnexions() {
    if (Date.now() - fenetre.debut > 60_000) fenetre = { debut: Date.now(), nombre: 0 };
    if (++fenetre.nombre > MAX_CONNEXIONS_PAR_MINUTE) throw new ErreurJeu(429, 'Trop de connexions, réessaie dans une minute.');
  }

  async function connexion(req, res) {
    const { token } = await lireCorps(req);
    limiterConnexions();
    if (typeof token !== 'string' || !/^[\x21-\x7e]{10,4096}$/.test(token)) {
      throw new ErreurJeu(400, 'Ce token est incomplet ou mal copié.');
    }
    const { cookie, dureeSecondes } = jeu.connecter(await verifierTokenEfe(efeApi, token));
    const https = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', `${COOKIE}=${cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${dureeSecondes}${https ? '; Secure' : ''}`);
    return jeu.etat(jeu.eleveDeSession(cookie));
  }

  async function routerApi(req, res, route) {
    if (route === 'POST /api/connexion') return connexion(req, res);
    if (route === 'POST /api/deconnexion') {
      await lireCorps(req);
      jeu.deconnecter(lireCookie(req));
      res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      return { phase: 'connexion' };
    }

    const eleve = jeu.eleveDeSession(lireCookie(req));
    if (route === 'GET /api/etat') {
      return eleve ? jeu.etat(eleve) : { phase: 'connexion' };
    }
    if (!eleve) throw new ErreurJeu(401, 'Tu dois te connecter.');

    if (route === 'POST /api/voter') {
      const { cible, valeur } = await lireCorps(req);
      jeu.voter(eleve.id, cible, valeur);
      return jeu.etat(eleve);
    }
    if (route === 'POST /api/choisir') {
      const { question, cible } = await lireCorps(req);
      jeu.choisir(eleve.id, question, cible);
      return jeu.etat(eleve);
    }
    throw new ErreurJeu(404, 'Route inconnue.');
  }

  async function traiter(req, res) {
    for (const [nom, valeur] of Object.entries(ENTETES)) res.setHeader(nom, valeur);
    const chemin = req.url.split('?')[0];

    if (req.method === 'GET' && Object.hasOwn(FICHIERS, chemin)) {
      const [fichier, type] = FICHIERS[chemin];
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      return res.end(readFileSync(new URL('./public/' + fichier, import.meta.url)));
    }

    let statut = 200;
    let corps;
    try {
      corps = await routerApi(req, res, `${req.method} ${chemin}`);
    } catch (err) {
      if (!(err instanceof ErreurJeu)) console.error(chemin, err);
      statut = err instanceof ErreurJeu ? err.statut : 500;
      corps = { erreur: err instanceof ErreurJeu ? err.message : 'Erreur du serveur.' };
    }
    res.writeHead(statut, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(corps));
  }

  return tls ? createServerHttps(tls, traiter) : createServer(traiter);
}

if (import.meta.main) {
  const { PORT = '3000', HOST = '127.0.0.1', DB_PATH = 'data/jeu.db', TLS_CERT, TLS_KEY } = process.env;
  const tls = TLS_CERT && TLS_KEY ? { cert: readFileSync(TLS_CERT), key: readFileSync(TLS_KEY) } : null;
  creerServeur({ jeu: ouvrirJeu(DB_PATH), tls }).listen(Number(PORT), HOST, () => {
    console.log(`Guess my IQ : ${tls ? 'https' : 'http'}://${HOST}:${PORT}`);
    if (!tls && HOST !== '127.0.0.1') console.warn('Pas de TLS : sans proxy HTTPS devant, les tokens EFE circulent en clair.');
  });
}
