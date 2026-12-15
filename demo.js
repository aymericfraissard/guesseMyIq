// Démo sans vrai token : faux serveur EFE + base en mémoire, remise à zéro à chaque lancement.
import { createServer } from 'node:http';
import { ouvrirJeu } from './jeu.js';
import { creerServeur } from './server.js';
import { QUESTIONS } from './questions.js';

const ELEVES = [['Camille', 'Roux'], ['Noa', 'Petit'], ['Inès', 'Garcia'], ['Sacha', 'Morel'], ['Lou', 'Bernard'], ['Malik', 'Diallo']];
const PORT = Number(process.env.PORT || 3001);

const fauxEfe = createServer(async (req, res) => {
  let corps = '';
  for await (const morceau of req) corps += morceau;
  const numero = /^demo-token-(\d)$/.exec(JSON.parse(corps).token)?.[1];
  const eleve = numero && { id: 900 + Number(numero), prenom: 'Testeur', nom: numero, photo: null };
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(eleve ? { valid: true, eleve } : { valid: false }));
});

const jeu = ouvrirJeu(':memory:');
const ids = ELEVES.map(([prenom, nom], i) => {
  const { cookie } = jeu.connecter({ efeId: String(i), prenom, nom, photo: null });
  return jeu.eleveDeSession(cookie).id;
});
for (const a of ids) for (const b of ids) if (a !== b) jeu.voter(a, b, 85 + Math.floor(Math.random() * 50));
for (const a of ids) for (const q of QUESTIONS) {
  const autres = ids.filter((b) => b !== a);
  jeu.choisir(a, q.id, autres[Math.floor(Math.random() * autres.length)]);
}

fauxEfe.listen(0, '127.0.0.1', () => {
  const efeApi = `http://127.0.0.1:${fauxEfe.address().port}`;
  creerServeur({ jeu, efeApi }).listen(PORT, '127.0.0.1', () => {
    console.log(`Démo : http://localhost:${PORT}  (tokens : demo-token-1 à demo-token-9)`);
  });
});
