# Gestion scolaire (Node.js + SQLite)
Prérequis : Node.js 22.13 ou plus. Aucune dépendance à installer (SQLite intégré à Node).

    node server.js            # première fois : affiche le mot de passe administrateur généré
    DEMO=1 node server.js     # idem avec des données de démonstration (base vide uniquement)

Variables : PORT (3000), DATA_DIR (./data), ADMIN_USER / ADMIN_PASSWORD (utilisés seulement à la création du premier compte), DEMO.
Base : `data/ecole.db` (à sauvegarder régulièrement ; copier le fichier serveur arrêté). Mettre l'application derrière HTTPS en production
(et ajouter `Secure` au cookie `sid` dans server.js).

## Rôles
- **admin** : tout (années, classes, matières, élèves, notes, clôture, utilisateurs).
- **enseignant** : consultation, saisie des notes de l'année active.

## API REST (JSON, cookie de session `sid`)
POST /api/login · POST /api/logout · GET /api/bootstrap · PUT /api/settings
/api/years (POST, POST :id/close) · /api/classes (POST, PATCH/DELETE :id, POST :id/copy-subjects)
/api/subjects (POST, PATCH/DELETE :id) · /api/enrollments (POST, PATCH :id) · /api/students (PATCH :id)
PUT /api/notes · /api/users (GET, POST, PATCH/DELETE :id)
Le serveur refuse toute modification d'une année archivée, une note > barème et les rôles non autorisés.
