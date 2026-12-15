const QI_MIN = 0;
const QI_MAX = 200;

const ecran = document.getElementById('ecran');
let etat = null;
let cibleId = null; // personne affichée dans le panneau de vote
let onglet = 'qi'; // 'qi' ou 'questions'
const brouillons = new Map(); // question -> personne sélectionnée mais pas encore validée

// OUTILS ====================

// Crée un élément. Les textes passent toujours par des noeuds texte :
// un nom d'élève ne peut donc pas injecter de HTML.
function h(balise, props = {}, ...enfants) {
  const el = Object.assign(document.createElement(balise), props);
  el.append(...enfants.flat().filter((e) => e !== null && e !== undefined && e !== false));
  return el;
}

let cacherErreur;
function montrerErreur(message) {
  const zone = document.getElementById('erreur');
  zone.textContent = message;
  zone.hidden = false;
  clearTimeout(cacherErreur);
  cacherErreur = setTimeout(() => { zone.hidden = true; }, 7000);
}

async function api(chemin, corps) {
  let reponse;
  let data;
  try {
    reponse = await fetch('/api/' + chemin, corps && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corps),
    });
    data = await reponse.json();
  } catch {
    throw new Error('Le serveur du jeu ne répond pas. Vérifie ta connexion.');
  }
  if (!reponse.ok) throw new Error(data.erreur);
  return data;
}

// Lance une action en bloquant les boutons, pour éviter les doubles clics
async function agir(action) {
  const boutons = [...ecran.querySelectorAll('button:not(:disabled)')];
  boutons.forEach((b) => { b.disabled = true; });
  try {
    await action();
  } catch (err) {
    montrerErreur(err.message);
  } finally {
    boutons.forEach((b) => { b.disabled = false; });
  }
}

const nomComplet = (p) => `${p.prenom} ${p.nom}`.trim();
const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;

function avatar(p, classe = '') {
  const initiales = ((p.prenom[0] ?? '') + (p.nom[0] ?? '')).toUpperCase();
  const rond = h('span', { className: 'avatar ' + classe, ariaHidden: 'true' }, initiales);
  if (p.photo) {
    // Les initiales restent affichées si EFE refuse de servir la photo ici
    const img = h('img', { alt: '' });
    img.addEventListener('load', () => rond.replaceChildren(img));
    img.src = p.photo;
  }
  return rond;
}

function afficher(nouvelEtat) {
  etat = nouvelEtat;
  document.getElementById('erreur').hidden = true;
  document.getElementById('moi').replaceChildren(
    ...(etat.moi ? [h('span', { className: 'nom-moi' }, nomComplet(etat.moi)), avatar(etat.moi),
      h('button', { className: 'secondaire petit', onclick: () => agir(deconnecter) }, 'Déconnexion')] : []));
  ecran.replaceChildren(ECRANS[etat.phase]());
  ecran.focus({ preventScroll: true });
}

async function recharger() {
  afficher(await api('etat'));
}

// CONNEXION ====================

async function deconnecter() {
  const suite = await api('deconnexion', {});
  cibleId = null;
  onglet = 'qi';
  brouillons.clear();
  afficher(suite);
}

const connexionEnClair = location.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(location.hostname);

function ecranConnexion() {
  const token = h('input', { type: 'password', id: 'token', autocomplete: 'off', required: true });
  const formulaire = h('form', { className: 'feuille' },
    h('label', { htmlFor: 'token' }, 'Token EFE'), token,
    h('button', { className: 'principal' }, 'Entrer dans le jeu'),
    h('p', { className: 'doux apres' },
      'Ton token donne accès à ton compte EFE. Le serveur du jeu le reçoit, demande à EFE qui tu es, puis l’oublie : il n’est pas enregistré.'),
    connexionEnClair && h('p', { className: 'doux' },
      h('strong', {}, 'La connexion à ce jeu n’est pas chiffrée (HTTP). '),
      'Quelqu’un sur le même réseau pourrait intercepter ton token pendant l’envoi.'));
  formulaire.addEventListener('submit', (e) => {
    e.preventDefault();
    agir(async () => {
      const suite = await api('connexion', { token: token.value.trim() });
      token.value = '';
      afficher(suite);
    });
  });

  return h('div', { className: 'deux' },
    h('section', {},
      h('h1', {}, 'Quel QI tu donnes à ', h('mark', {}, 'ta classe'), ' ?'),
      h('p', {}, 'Donne un QI à chaque personne, puis découvre la moyenne des votes de la classe. Ces votes sont anonymes pour les autres joueurs.'),
      h('p', {}, 'En entrant, tu participes aussi : les autres verront ton nom et ta photo, et voteront sur ton QI. C’est pour rire, ça ne mesure rien.'),
      h('p', {}, 'Il y a aussi un questionnaire ', h('strong', {}, 'non anonyme'), ' : on pourra te choisir, et toute la classe voit qui a choisi qui.'),
      h('h2', {}, 'Où trouver mon token ?'),
      h('ol', { className: 'aide' },
        h('li', {}, 'Sur un ordinateur, connecte-toi sur ', h('code', {}, 'efe.tspro.fr'), '.'),
        h('li', {}, 'Appuie sur F12, puis ouvre l’onglet Application.'),
        h('li', {}, 'À gauche : Local storage, puis ', h('code', {}, 'https://efe.tspro.fr'), '.'),
        h('li', {}, 'Copie la valeur de la ligne ', h('code', {}, 'student_token'), '.'))),
    formulaire);
}

// JEU ====================

const position = (qi) => `${((qi - QI_MIN) / (QI_MAX - QI_MIN)) * 100}%`;

function repere(qi, classe = '') {
  const trait = h('div', { className: 'repere ' + classe });
  trait.style.left = position(qi);
  return trait;
}

function courbe(...reperes) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  let d = 'M0 100';
  for (let x = 0; x <= 100; x += 1) {
    const qi = QI_MIN + (x / 100) * (QI_MAX - QI_MIN);
    d += ` L${x} ${(100 - 92 * Math.exp(-((qi - 100) ** 2) / 1250)).toFixed(2)}`;
  }
  const chemin = document.createElementNS(ns, 'path');
  chemin.setAttribute('d', d + ' L100 100');
  svg.append(chemin);
  return h('div', { className: 'courbe' }, svg, reperes);
}

function graduations() {
  return h('div', { className: 'graduations', ariaHidden: 'true' }, [0, 50, 100, 150, 200].map((n) => {
    const marque = h('span', {}, n);
    marque.style.left = position(n);
    return marque;
  }));
}

function messageMoyenne(p) {
  if (p.votes === 0) return 'Aucun vote pour l’instant.';
  if (p.moyenne === null) return `${pluriel(p.votes, 'vote')}. La moyenne s’affiche à partir de ${etat.minVotes}.`;
  return `Moyenne de ${pluriel(p.votes, 'vote')}.`;
}

function panneauVote(cible, suivant) {
  const dejaVote = cible.monVote !== null;
  const depart = cible.monVote ?? 100;
  const valeur = h('div', { className: 'valeur chiffre', ariaHidden: 'true' }, depart);
  const trait = repere(depart);
  const curseur = h('input', { type: 'range', min: QI_MIN, max: QI_MAX, value: depart, ariaLabel: `Le QI que tu donnes à ${nomComplet(cible)}` });
  const voter = h('button', {
    className: dejaVote ? 'secondaire' : 'principal',
    disabled: dejaVote,
    onclick: () => agir(async () => afficher(await api('voter', { cible: cible.id, valeur: Number(curseur.value) }))),
  }, dejaVote ? 'Modifier mon vote' : 'Voter');
  curseur.addEventListener('input', () => {
    valeur.textContent = curseur.value;
    trait.style.left = position(Number(curseur.value));
    voter.disabled = dejaVote && Number(curseur.value) === depart;
  });

  return h('section', { className: 'feuille' },
    h('div', { className: 'cible' }, avatar(cible, 'grand'), h('h2', {}, nomComplet(cible))),
    valeur,
    courbe(trait, ...(cible.moyenne !== null ? [repere(cible.moyenne, 'vrai')] : [])),
    curseur, graduations(),
    dejaVote && h('dl', { className: 'resultat' },
      h('div', {}, h('dt', {}, 'Ton vote'), h('dd', { className: 'chiffre' }, depart)),
      cible.moyenne !== null && h('div', {}, h('dt', {}, 'La classe'), h('dd', { className: 'chiffre vrai' }, cible.moyenne))),
    dejaVote && h('p', { className: 'doux' }, messageMoyenne(cible)),
    h('div', { className: 'actions' },
      dejaVote && suivant && h('button', { className: 'principal', onclick: () => choisir(suivant.id) }, 'Personne suivante'),
      voter),
    !dejaVote && h('p', { className: 'doux apres' }, 'La moyenne de la classe apparaît après ton vote.'));
}

function choisir(id) {
  cibleId = id;
  afficher(etat);
  ecran.scrollIntoView({ block: 'start' });
}

function ecranQi() {
  const aVoter = etat.joueurs.filter((j) => j.monVote === null);
  const cible = etat.joueurs.find((j) => j.id === cibleId) ?? aVoter[0] ?? etat.joueurs[0];
  cibleId = cible?.id ?? null;
  const suivant = aVoter.find((j) => j.id !== cibleId);
  const faits = etat.joueurs.length - aVoter.length;
  const actualiser = () => h('button', { className: 'secondaire', onclick: () => agir(recharger) }, 'Actualiser');

  return h('div', { className: 'jeu' },
    h('div', { className: 'pile' },
      cible ? panneauVote(cible, suivant) : h('section', { className: 'feuille' },
        h('h2', {}, 'Tu es la première personne connectée'),
        h('p', {}, 'Les autres apparaîtront ici dès qu’ils seront entrés.'),
        actualiser()),
      cible && h('section', { className: 'feuille' },
        h('div', { className: 'titre-liste' }, h('h2', {}, `La classe : ${pluriel(faits, 'vote')} sur ${etat.joueurs.length}`), actualiser()),
        h('ul', { className: 'liste' }, etat.joueurs.map((j) => h('li', {},
          h('button', { className: 'rangee' + (j.id === cibleId ? ' actif' : ''), onclick: () => choisir(j.id) },
            avatar(j),
            h('span', { className: 'nom' }, nomComplet(j)),
            h('span', { className: 'droite' }, j.monVote === null ? 'À voter' : j.moyenne === null ? 'Voté' : `QI ${j.moyenne}`))))))),
    h('aside', { className: 'pile' },
      h('section', { className: 'feuille' },
        h('h2', {}, 'Ton QI selon la classe'),
        h('div', { className: 'mon-qi chiffre' }, etat.moi.moyenne ?? '?'),
        h('p', { className: 'doux' }, messageMoyenne(etat.moi)))));
}

// QUESTIONNAIRE SIGNE ====================

function carteQuestion(q) {
  const personnes = new Map([etat.moi, ...etat.joueurs].map((p) => [p.id, p]));
  const depart = brouillons.get(q.id) ?? q.monChoix ?? '';
  const liste = h('select', { id: 'q-' + q.id },
    h('option', { value: '', disabled: true }, 'Choisis quelqu’un'),
    etat.joueurs.map((j) => h('option', { value: j.id }, nomComplet(j))));
  liste.value = depart;
  const pareil = () => liste.value === '' || Number(liste.value) === q.monChoix;
  const valider = h('button', {
    className: q.monChoix === null ? 'principal' : 'secondaire',
    disabled: pareil(),
    onclick: () => agir(async () => {
      const suite = await api('choisir', { question: q.id, cible: Number(liste.value) });
      brouillons.delete(q.id);
      afficher(suite);
    }),
  }, q.monChoix === null ? 'Répondre' : 'Changer');
  liste.addEventListener('change', () => {
    brouillons.set(q.id, Number(liste.value));
    valider.disabled = pareil();
  });

  return h('section', { className: 'feuille' },
    h('label', { className: 'titre-question', htmlFor: 'q-' + q.id }, q.texte),
    h('div', { className: 'actions' }, liste, valider),
    q.monChoix === null
      ? h('p', { className: 'doux apres' }, `${pluriel(q.nombre, 'réponse')}. Réponds pour voir qui a choisi qui.`)
      : h('ul', { className: 'liste apres' }, q.reponses.map((r) => h('li', { className: 'reponse' },
        h('strong', {}, r.auteur === etat.moi.id ? 'Tu' : nomComplet(personnes.get(r.auteur))),
        r.auteur === etat.moi.id ? ' as choisi ' : ' a choisi ',
        h('strong', {}, r.cible === etat.moi.id ? 'toi' : nomComplet(personnes.get(r.cible)))))));
}

function ecranQuestions() {
  return h('div', { className: 'pile' },
    h('div', { className: 'titre-liste' },
      h('p', { className: 'annonce' }, h('mark', {}, 'Rien n’est anonyme ici.'), ' Toute la classe voit ton nom et la personne que tu choisis.'),
      h('button', { className: 'secondaire', onclick: () => agir(recharger) }, 'Actualiser')),
    etat.joueurs.length === 0
      ? h('section', { className: 'feuille' }, h('p', {}, 'Tu es la première personne connectée. Reviens quand il y aura quelqu’un à choisir.'))
      : h('div', { className: 'questions' }, etat.questions.map(carteQuestion)));
}

function ecranJeu() {
  const bouton = (nom, texte) => h('button', {
    className: 'onglet', ariaPressed: String(onglet === nom),
    onclick: () => { onglet = nom; afficher(etat); },
  }, texte);
  return h('div', {},
    h('nav', { className: 'onglets', ariaLabel: 'Jeux' }, bouton('qi', 'QI de la classe'), bouton('questions', 'Qui choisis-tu ?')),
    onglet === 'qi' ? ecranQi() : ecranQuestions());
}

const ECRANS = { connexion: ecranConnexion, jeu: ecranJeu };

recharger().catch((err) => {
  ecran.replaceChildren(
    h('p', {}, err.message),
    h('button', { className: 'principal', onclick: () => location.reload() }, 'Réessayer'));
});
