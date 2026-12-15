# Guess my IQ

Chaque élève se connecte avec son token EFE, puis vote sur le QI des autres. Le « QI » affiché
est la moyenne des votes de la classe. Un deuxième onglet pose des questions du type « Avec qui tu
partirais sur une île déserte ? », avec des réponses visibles par tous.

Il faut Node.js 24 ou plus. Aucune dépendance à installer : la base est le SQLite intégré à Node.

## Essayer

```powershell
npm run demo
```

Ouvre `http://localhost:3001` et entre avec `demo-token-1` (jusqu'à `demo-token-9`). La démo utilise
un faux serveur EFE et une base en mémoire : ton vrai token n'est pas consommé.

## Lancer pour de vrai

`npm start`, puis ouvrir `http://localhost:3000`. Les réglages facultatifs sont dans `.env.example`.

EFE confirme seulement que quelqu'un est élève, pas sa classe : toute personne qui a un token EFE valide
et qui peut joindre le serveur peut entrer. `supprimer` (voir Administration) retire un intrus, mais il
peut revenir.

Par défaut, le serveur n'est accessible que depuis ce PC.

## Installer sur la VM (Debian / Ubuntu, réseau local)

Copier le dossier sur la VM, puis lancer dedans :

```bash
sudo bash deploy/installer.sh [IP_DE_LA_VM]
```

Le script installe un service systemd qui redémarre tout seul et affiche l'adresse à donner à la
classe (`http://IP:3443`). Le relancer met le code à jour en gardant la base.
Si Node 24 manque, il est téléchargé depuis nodejs.org dans `/opt/guess-my-iq-node`, sans toucher au
Node du système.

La VM doit pouvoir joindre `https://efe.tspro.fr`.

Le jeu est servi en **HTTP** : entre le poste d'un élève et la VM, son token EFE circule en clair et peut
être intercepté sur le réseau. La page de connexion prévient les joueurs. Pour passer en HTTPS sans
avertissement du navigateur, il faut un nom de domaine et un certificat reconnu ; le serveur l'accepte
avec les variables `TLS_CERT` et `TLS_KEY`.

Sur la VM, l'administration passe par `sudo guess-my-iq-admin` (mêmes options que ci-dessous).
Les logs : `journalctl -u guess-my-iq`.

## Connexion

- Le navigateur envoie le token au serveur, qui appelle `POST https://efe.tspro.fr/auth/verify-token`
  (même requête que [allred](https://github.com/aurelienamat/allred)). Faire la vérification dans le
  navigateur permettrait de se faire passer pour un autre élève.
- Le token n'est ni enregistré ni écrit dans les logs. Il donne accès au compte EFE de la personne :
  ne pas ajouter de log des requêtes `/api/connexion`.
- On peut se reconnecter autant de fois qu'on veut, sur plusieurs appareils. L'`id` EFE est unique dans la
  base : on retrouve toujours le même compte et les mêmes votes. Un cookie garde le joueur connecté
  180 jours : sur un poste partagé, utiliser le bouton Déconnexion avant de laisser la place.

## Administration

```powershell
npm run admin
npm run admin -- supprimer 3
```

La première commande liste les joueurs avec leur numéro. `supprimer` efface le joueur et tous les votes
donnés ou reçus ; il peut ensuite se reconnecter et repartir de zéro.

## Règles

- Une personne apparaît dans la liste dès qu'elle s'est connectée.
- Un vote par personne, de 0 à 200, modifiable. On ne vote pas pour soi-même.
- La moyenne d'une personne s'affiche après avoir voté pour elle, pour ne pas influencer le vote.
- Il faut au moins 3 votes pour afficher une moyenne : avec moins, on devinerait qui a voté quoi.
- Les votes de QI sont anonymes pour les joueurs. Ils sont dans la base, donc lisibles par qui y a accès.
- Le questionnaire est signé : après avoir répondu à une question, on voit qui a choisi qui. Un choix
  par question, modifiable. Les questions se changent dans `questions.js`.

## Fichiers

- `server.js` : routes HTTP et vérification du token
- `jeu.js` : base de données et règles
- `questions.js` : questions du questionnaire signé
- `public/` : interface
- `deploy/installer.sh` : installation sur la VM
- `demo.js`, `admin.js`, `test/` : démo, administration, tests (`npm test`)
