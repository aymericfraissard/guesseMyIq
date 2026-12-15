import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ouvrirJeu } from '../jeu.js';
import { creerServeur } from '../server.js';

let appelsEfe = 0;
let efeEnPanne = false;

// Faux EFE : "token-eleve-7" est valide pour l'élève 7
const efe = createServer(async (req, res) => {
  appelsEfe++;
  let corps = '';
  for await (const m of req) corps += m;
  const { token } = JSON.parse(corps);
  const id = /^token-eleve-(\d+)/.exec(token)?.[1];
  const ok = id && req.url === '/auth/verify-token'
    && req.headers.authorization === 'Bearer ' + token && req.headers['x-user-type'] === 'student';
  res.statusCode = efeEnPanne ? 503 : 200;
  res.end(JSON.stringify(ok
    ? { valid: true, eleve: { id: Number(id), prenom: 'P' + id, nom: 'N' + id, photo: 'javascript:alert(1)' } }
    : { valid: false }));
});
const ecouter = (s) => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${s.address().port}`)));

const jeu = ouvrirJeu(':memory:');
const app = creerServeur({ jeu, efeApi: await ecouter(efe), codeClasse: 'SIO2' });
const url = await ecouter(app);
after(() => {
  for (const s of [app, efe]) { s.close(); s.closeAllConnections(); }
  jeu.fermer();
});

async function appel(chemin, corps, cookie = '') {
  const r = await fetch(url + '/api/' + chemin, {
    method: corps ? 'POST' : 'GET',
    headers: { cookie, ...(corps && { 'Content-Type': 'application/json' }) },
    body: corps ? JSON.stringify(corps) : undefined,
  });
  return { statut: r.status, data: await r.json(), setCookie: r.headers.get('set-cookie') };
}
const connexion = (token, code = 'sio2') => appel('connexion', { token, code });
async function joueur(n) {
  const r = await connexion('token-eleve-' + n);
  assert.equal(r.statut, 200);
  return { cookie: r.setCookie.split(';')[0], id: r.data.moi.id };
}

test('mauvais code : refusé sans envoyer le token à EFE', async () => {
  const avant = appelsEfe;
  assert.equal((await connexion('token-eleve-1', 'faux')).statut, 403);
  assert.equal(appelsEfe, avant);
});

test('token invalide refusé, et panne EFE distinguée', async () => {
  assert.equal((await connexion('token-bidon-xx')).statut, 401);
  assert.equal((await connexion('court')).statut, 400);
  efeEnPanne = true;
  assert.equal((await connexion('token-eleve-1')).statut, 502);
  efeEnPanne = false;
});

test('une seule connexion par élève, même avec un nouveau token ou en simultané', async () => {
  const reponses = await Promise.all([
    connexion('token-eleve-1'), connexion('token-eleve-1'), connexion('token-eleve-1-autre'),
  ]);
  assert.deepEqual(reponses.map((r) => r.statut).sort(), [200, 409, 409]);
});

test("débloquer autorise une seule connexion de plus et coupe l'ancienne session", async () => {
  const j = await joueur(2);
  assert.ok(jeu.debloquer(j.id));
  assert.equal((await appel('etat', null, j.cookie)).data.phase, 'connexion');
  const retour = await joueur(2);
  assert.equal(retour.id, j.id);
  assert.equal((await connexion('token-eleve-2')).statut, 409);
});

test('la photo non https est ignorée et les routes exigent une session', async () => {
  const j = await joueur(3);
  assert.equal((await appel('etat', null, j.cookie)).data.moi.photo, null);
  assert.equal((await appel('voter', { cible: 1, valeur: 100 })).statut, 401);
});

test('tout le monde vote sur tout le monde, sans test préalable', async () => {
  const [a, b, c, d] = [await joueur(10), await joueur(11), await joueur(12), await joueur(13)];
  const voter = (qui, cible, valeur) => appel('voter', { cible: cible.id, valeur }, qui.cookie);
  const vu = (r, cible) => r.data.joueurs.find((x) => x.id === cible.id);

  assert.equal(vu(await voter(a, d, 100), d).moyenne, null); // 1 vote : moyenne cachée
  await voter(b, d, 110);
  assert.equal((await appel('etat', null, d.cookie)).data.moi.moyenne, null);
  assert.equal(vu(await voter(c, d, 120), d).moyenne, 110); // 3 votes : moyenne visible
  assert.equal((await appel('etat', null, d.cookie)).data.moi.moyenne, 110);

  // Modifier remplace, sans ajouter de vote
  const modifie = vu(await voter(c, d, 150), d);
  assert.deepEqual([modifie.votes, modifie.moyenne, modifie.monVote], [3, 120, 150]);

  // Celui qui n'a pas voté ne reçoit pas la moyenne
  const e = await joueur(14);
  const avant = vu(await appel('etat', null, e.cookie), d);
  assert.deepEqual([avant.monVote, avant.moyenne], [null, null]);
});

test('votes invalides refusés', async () => {
  const [a, b] = [await joueur(20), await joueur(21)];
  for (const valeur of [59, 161, 100.5, '100', null]) {
    assert.equal((await appel('voter', { cible: b.id, valeur }, a.cookie)).statut, 400);
  }
  assert.equal((await appel('voter', { cible: a.id, valeur: 100 }, a.cookie)).statut, 400);
  assert.equal((await appel('voter', { cible: 99999, valeur: 100 }, a.cookie)).statut, 404);
});

test('supprimer un joueur efface ses votes', async () => {
  const [a, b] = [await joueur(30), await joueur(31)];
  await appel('voter', { cible: b.id, valeur: 100 }, a.cookie);
  assert.ok(jeu.supprimer(a.id));
  assert.equal((await appel('etat', null, b.cookie)).data.moi.votes, 0);
});
