import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ouvrirJeu } from '../jeu.js';
import { creerServeur } from '../server.js';

let efeEnPanne = false;

// Faux EFE : "token-eleve-7" est valide pour l'élève 7
const efe = createServer(async (req, res) => {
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
const app = creerServeur({ jeu, efeApi: await ecouter(efe) });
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
const connexion = (token) => appel('connexion', { token });
async function joueur(n) {
  const r = await connexion('token-eleve-' + n);
  assert.equal(r.statut, 200);
  return { cookie: r.setCookie.split(';')[0], id: r.data.moi.id };
}

test('token invalide refusé, et panne EFE distinguée', async () => {
  assert.equal((await connexion('token-bidon-xx')).statut, 401);
  assert.equal((await connexion('court')).statut, 400);
  efeEnPanne = true;
  assert.equal((await connexion('token-eleve-1')).statut, 502);
  efeEnPanne = false;
});

test('se reconnecter rouvre le même compte, sans doubler les votes', async () => {
  const cible = await joueur(2);
  const a = await joueur(1);
  await appel('voter', { cible: cible.id, valeur: 100 }, a.cookie);

  const [b, c] = await Promise.all([joueur(1), joueur('1-autre-token')]);
  assert.deepEqual([b.id, c.id], [a.id, a.id]);
  const { data } = await appel('voter', { cible: cible.id, valeur: 120 }, c.cookie);
  const vu = data.joueurs.find((x) => x.id === cible.id);
  assert.deepEqual([vu.votes, vu.monVote], [1, 120]);

  // Les anciennes sessions restent valables : on peut jouer sur plusieurs appareils
  assert.equal((await appel('etat', null, a.cookie)).data.moi.id, a.id);
});

test('se déconnecter ferme cette session, pas les autres', async () => {
  const [poste, portable] = [await joueur(4), await joueur(4)];
  const r = await appel('deconnexion', {}, poste.cookie);
  assert.equal(r.data.phase, 'connexion');
  assert.match(r.setCookie, /^gmiq_session=;.*Max-Age=0/);
  assert.equal((await appel('etat', null, poste.cookie)).data.phase, 'connexion');
  assert.equal((await appel('etat', null, portable.cookie)).data.phase, 'jeu');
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
  for (const valeur of [-1, 201, 100.5, '100', null]) {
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

test('questionnaire signé : les noms apparaissent après avoir répondu', async () => {
  const [a, b, c] = [await joueur(40), await joueur(41), await joueur(42)];
  const choisir = (qui, cible, question = 'ile') => appel('choisir', { question, cible }, qui.cookie);
  const ile = (r) => r.data.questions.find((q) => q.id === 'ile');

  await choisir(a, c.id);
  const avant = ile(await appel('etat', null, b.cookie));
  assert.deepEqual([avant.nombre, avant.monChoix, avant.reponses], [1, null, []]);

  const apres = ile(await choisir(b, a.id));
  assert.deepEqual(apres.reponses, [{ auteur: a.id, cible: c.id }, { auteur: b.id, cible: a.id }]);
  assert.equal(ile(await choisir(b, c.id)).nombre, 2); // changer remplace

  assert.equal((await choisir(a, a.id)).statut, 400);
  assert.equal((await choisir(a, 99999)).statut, 404);
  assert.equal((await choisir(a, b.id, 'inconnue')).statut, 400);

  jeu.supprimer(c.id);
  assert.equal(ile(await appel('etat', null, b.cookie)).nombre, 0);
});
