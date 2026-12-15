// npm run admin                      liste des joueurs
// npm run admin -- debloquer 3       autorise une nouvelle connexion, les votes sont gardés
// npm run admin -- supprimer 3       efface le joueur et tous les votes donnés ou reçus
import { ouvrirJeu } from './jeu.js';

const [action = 'liste', id] = process.argv.slice(2);
const jeu = ouvrirJeu(process.env.DB_PATH || 'data/jeu.db');

if (action === 'liste') {
  // Pas de moyenne ni de détail des votes ici : ils restent anonymes, même pour l'organisateur
  console.table(jeu.lister().map((e) => ({
    id: e.id, prenom: e.prenom, nom: e.nom,
    'votes donnés': e.donnes, 'votes reçus': e.recus,
    connexion: e.connexion_utilisee ? 'utilisée' : 'débloquée',
  })));
} else if ((action === 'debloquer' || action === 'supprimer') && /^\d+$/.test(id ?? '')) {
  console.log(jeu[action](Number(id)) ? `Joueur ${id} : ${action} OK` : `Aucun joueur avec l'id ${id}`);
} else {
  console.log('Usage : npm run admin -- [liste | debloquer <id> | supprimer <id>]');
}
jeu.fermer();
