// Base de données + règles du jeu. Aucune notion de HTTP ici.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { QUESTIONS } from './questions.js';

export const QI_MIN = 0;
export const QI_MAX = 200;
const DUREE_SESSION = 180 * 24 * 3600 * 1000;
const MIN_VOTES = 3; // en dessous, la moyenne trahirait qui a voté quoi

// Erreur "normale" à montrer au joueur, avec son code HTTP
export class ErreurJeu extends Error {
  constructor(statut, message) {
    super(message);
    this.statut = statut;
  }
}

const hacher = (valeur) => createHash('sha256').update(valeur).digest('hex');

export function ouvrirJeu(chemin, maintenant = Date.now) {
  if (chemin !== ':memory:') mkdirSync(dirname(chemin), { recursive: true });
  const db = new DatabaseSync(chemin);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;

    CREATE TABLE IF NOT EXISTS eleves (
      id INTEGER PRIMARY KEY,
      efe_id TEXT NOT NULL UNIQUE,           -- l'id renvoyé par EFE : 1 élève = 1 ligne
      prenom TEXT NOT NULL,
      nom TEXT NOT NULL,
      photo TEXT,
      cree_le INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY,                 -- hash du cookie, jamais le cookie lui-même
      eleve_id INTEGER NOT NULL REFERENCES eleves(id) ON DELETE CASCADE,
      expire_le INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS votes (
      auteur_id INTEGER NOT NULL REFERENCES eleves(id) ON DELETE CASCADE,
      cible_id INTEGER NOT NULL REFERENCES eleves(id) ON DELETE CASCADE,
      valeur INTEGER NOT NULL,
      PRIMARY KEY (auteur_id, cible_id),     -- un seul vote par personne et par cible
      CHECK (auteur_id <> cible_id)
    );
    CREATE TABLE IF NOT EXISTS choix (       -- questionnaire signé
      auteur_id INTEGER NOT NULL REFERENCES eleves(id) ON DELETE CASCADE,
      question_id TEXT NOT NULL,
      cible_id INTEGER NOT NULL REFERENCES eleves(id) ON DELETE CASCADE,
      PRIMARY KEY (auteur_id, question_id),
      CHECK (auteur_id <> cible_id)
    );
  `);

  // CONNEXION ====================

  // Se reconnecter rouvre le même compte (efe_id unique) : les votes sont gardés,
  // et personne ne peut voter deux fois.
  function connecter({ efeId, prenom, nom, photo }) {
    const ligne = db.prepare(`
      INSERT INTO eleves (efe_id, prenom, nom, photo, cree_le) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (efe_id) DO UPDATE SET prenom = excluded.prenom, nom = excluded.nom, photo = excluded.photo
      RETURNING id
    `).get(efeId, prenom, nom, photo, maintenant());
    db.prepare('DELETE FROM sessions WHERE expire_le <= ?').run(maintenant());
    const cookie = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (hash, eleve_id, expire_le) VALUES (?, ?, ?)')
      .run(hacher(cookie), ligne.id, maintenant() + DUREE_SESSION);
    return { cookie, dureeSecondes: DUREE_SESSION / 1000 };
  }

  function eleveDeSession(cookie) {
    if (!cookie) return undefined;
    return db.prepare(`
      SELECT e.id, e.prenom, e.nom, e.photo FROM sessions s JOIN eleves e ON e.id = s.eleve_id
      WHERE s.hash = ? AND s.expire_le > ?
    `).get(hacher(cookie), maintenant());
  }

  // Ferme seulement cette session : les autres appareils de l'élève restent connectés
  function deconnecter(cookie) {
    if (cookie) db.prepare('DELETE FROM sessions WHERE hash = ?').run(hacher(cookie));
  }

  // VOTES ====================

  function verifierCible(auteurId, cibleId) {
    if (!Number.isInteger(cibleId)) throw new ErreurJeu(400, 'Joueur invalide.');
    if (cibleId === auteurId) throw new ErreurJeu(400, 'Tu ne peux pas te choisir toi-même.');
    if (!db.prepare('SELECT 1 FROM eleves WHERE id = ?').get(cibleId)) {
      throw new ErreurJeu(404, "Cette personne n'est plus dans le jeu.");
    }
  }

  // Revoter sur la même personne remplace le vote précédent
  function voter(auteurId, cibleId, valeur) {
    if (!Number.isInteger(valeur) || valeur < QI_MIN || valeur > QI_MAX) {
      throw new ErreurJeu(400, `Le vote doit être entre ${QI_MIN} et ${QI_MAX}.`);
    }
    verifierCible(auteurId, cibleId);
    db.prepare(`
      INSERT INTO votes (auteur_id, cible_id, valeur) VALUES (?, ?, ?)
      ON CONFLICT (auteur_id, cible_id) DO UPDATE SET valeur = excluded.valeur
    `).run(auteurId, cibleId, valeur);
  }

  // QUESTIONNAIRE SIGNE ====================

  // Répondre à nouveau à la même question remplace le choix précédent
  function choisir(auteurId, questionId, cibleId) {
    if (!QUESTIONS.some((q) => q.id === questionId)) throw new ErreurJeu(400, 'Question inconnue.');
    verifierCible(auteurId, cibleId);
    db.prepare(`
      INSERT INTO choix (auteur_id, question_id, cible_id) VALUES (?, ?, ?)
      ON CONFLICT (auteur_id, question_id) DO UPDATE SET cible_id = excluded.cible_id
    `).run(auteurId, questionId, cibleId);
  }

  // Les réponses des autres arrivent après la sienne, pour que chacun réponde sans copier
  function questionnaire(eleveId) {
    const choix = db.prepare(`
      SELECT c.question_id, c.auteur_id AS auteur, c.cible_id AS cible
      FROM choix c JOIN eleves e ON e.id = c.auteur_id ORDER BY e.prenom, e.nom
    `).all();
    return QUESTIONS.map(({ id, texte }) => {
      const reponses = choix.filter((c) => c.question_id === id);
      const monChoix = reponses.find((c) => c.auteur === eleveId)?.cible ?? null;
      return {
        id, texte, monChoix, nombre: reponses.length,
        reponses: monChoix === null ? [] : reponses.map(({ auteur, cible }) => ({ auteur, cible })),
      };
    });
  }

  // ETAT ====================

  // Tout ce que le navigateur a le droit de savoir. La moyenne d'une personne n'est envoyée
  // qu'après avoir voté pour elle, pour ne pas influencer le vote.
  function etat(eleve) {
    const joueurs = db.prepare(`
      SELECT e.id, e.prenom, e.nom, e.photo, moi.valeur AS monVote, COUNT(v.valeur) AS votes,
             CASE WHEN moi.valeur IS NOT NULL AND COUNT(v.valeur) >= ? THEN ROUND(AVG(v.valeur)) END AS moyenne
      FROM eleves e
      LEFT JOIN votes v ON v.cible_id = e.id
      LEFT JOIN votes moi ON moi.cible_id = e.id AND moi.auteur_id = ?
      WHERE e.id <> ? GROUP BY e.id ORDER BY e.prenom, e.nom
    `).all(MIN_VOTES, eleve.id, eleve.id);
    const recus = db.prepare('SELECT COUNT(*) AS votes, ROUND(AVG(valeur)) AS moyenne FROM votes WHERE cible_id = ?').get(eleve.id);
    return {
      phase: 'jeu',
      moi: { ...eleve, votes: recus.votes, moyenne: recus.votes >= MIN_VOTES ? recus.moyenne : null },
      joueurs,
      minVotes: MIN_VOTES,
      questions: questionnaire(eleve.id),
    };
  }

  // ADMIN ====================

  const lister = () => db.prepare(`
    SELECT e.id, e.prenom, e.nom,
           (SELECT COUNT(*) FROM votes WHERE auteur_id = e.id) AS donnes,
           (SELECT COUNT(*) FROM votes WHERE cible_id = e.id) AS recus
    FROM eleves e ORDER BY e.id
  `).all();

  // Efface l'élève, et tous les votes et choix donnés ou reçus
  const supprimer = (id) => db.prepare('DELETE FROM eleves WHERE id = ?').run(id).changes > 0;

  return { connecter, deconnecter, eleveDeSession, voter, choisir, etat, lister, supprimer, fermer: () => db.close() };
}
