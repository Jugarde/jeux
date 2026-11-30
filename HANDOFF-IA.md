# Paul Ricard GT Experience — passation

La version active est `Paul-Ricard-Pro-Circuit-Corrige.html`, lancée par `index.html`. Lire `README.md` pour les commandes, l’architecture, les vérifications et les limites.

## Rework actuel

Le jeu dépend des fichiers locaux `styles/game.css`, `src/interface.js`, `src/race-logic.js`, de Three.js r128 et du GLTFLoader dans `vendor/three-r128/`, des deux GLB à la racine et de l’atlas de pins dans `assets/`. Ne pas distribuer uniquement le HTML. Les effets postprocess historiques dans vendor ne sont plus utilisés : le rendu direct conserve l’anticrénelage et une colorimétrie cohérente pour chaque qualité.

Le garage, les matériaux, le HUD, les dialogues et les commandes mobiles ont été refaits. La gestion du trafic et des collisions, les checkpoints de tours, les temps de course et les résultats ont été corrigés. La physique du joueur reste à 300 Hz ; les cinq adversaires tournent à 150 Hz pour réduire leur coût processeur. Les roues des deux modèles importés sont animées. Les géométries GLB partagées sont conservées lors des reconstructions ; les matériaux propres à chaque véhicule sont libérés.

Le rendu utilise `THREE.PCFShadowMap` au lieu du filtre PCF doux, très coûteux avec les modèles importés. La qualité équilibrée utilise une carte d’ombres de 512 px et un pixel ratio maximal de 1 ; la qualité haute utilise 1024 px et un pixel ratio maximal de 1,25. Sur le profil Chromium contrôlé en course (cinq IA), les images restent autour de 16,7 ms avec un 99e percentile de 17,7 ms.

## Contrôles effectués

- Sept tests unitaires : trafic, dépassement, freinage, checkpoints, invalidation, contacts et chronométrage.
- Parcours navigateur : garage, départ, conduite, pause/reprise, réglages, arrivée, classement et retour garage.
- Interfaces desktop 1440 × 900 et portrait 390 × 844 ; pas de débordement horizontal constaté.
- Simulation navigateur de neuf minutes : cinq IA terminent trois tours, aucune coordonnée non finie ni sortie d’asphalte dans ce scénario.
- Douze reconstructions de peinture : mémoire GPU stable dans le scénario contrôlé.
- Console sans erreur ni avertissement après le chargement final.

Les simulations instrumentées ne remplacent pas des courses jouées et des essais sur appareils réels. Conserver des marges de piste pour les IA ; leur vitesse en courbe et leur anticipation ont été réduites après observation de sorties de piste. La physique reste une simulation maison, et le projet ne constitue pas encore une production AA complète.

Les anciennes sources sont conservées dans `archive/legacy/`, notamment `pre-visual-rework.html`. `PROMPT-REWORK-CLAUDE.md` est un instantané historique antérieur au découpage CSS/JS.

Lancement : `python3 -m http.server 8000`, puis `http://localhost:8000/`.

## Mise à jour physique / rendu

Voir la section « Physique stabilisée et rendu adaptatif » du `README.md`. Points d'attention : le rapport de braquage 0,45 est dupliqué dans la physique (`P.steer * 0.45`) et dans la direction des IA (`/.45`) ; les deux doivent rester identiques. Les effets (`TireFX`, `SpeedFX`, `AdaptRes`) sont dans la section 10c du HTML. À tester sur machines réelles : fumée/traces, seuils de résolution dynamique, ressenti au clavier.


## Correctifs v2 — 19/11/2026

Le circuit actif reçoit des rubans de vibreurs rouges/blancs légèrement surélevés, avec géométrie fusionnée par côté. La texture existante des dégagements bleus/blancs est conservée. La boucle caméra réutilise désormais ses vecteurs temporaires et limite les recalculs de matrice de projection. Le gouverneur de résolution dynamique intervient plus tôt pour atténuer les baisses de cadence. Les paramètres de physique et les contrôles ne sont pas modifiés.


## Rework environnement complet — 19/11/2026

Le HTML actif inclut désormais un complexe de stands procédural sur la ligne droite, tour de contrôle, grande tribune à sièges instanciés, tribunes secondaires, clôtures de sécurité (poteaux et rails instanciés + segments de grillage), panneaux de circuit et de freinage, ainsi qu'une végétation plus dense. Les bâtiments utilisent des géométries simples et matériaux PBR, sans ressources externes supplémentaires. Les textures de végétation existantes restent chargées depuis `assets/mediterranean-pines.png`.

Le rendu reste un compromis procédural : pas de modèles officiels haute fidélité pour chaque bâtiment, spectateur animé ou paddock complet. À valider sur le ThinkPad en qualité élevée ; les 9 tests automatisés valident la logique/physique, pas les FPS GPU.
