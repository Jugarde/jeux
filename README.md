# Paul Ricard GT Experience

Prototype de course 3D en navigateur. Le fichier principal est `Paul-Ricard-Pro-Circuit-Corrige.html`. Les variantes historiques sont conservées dans `archive/legacy/`.

## Lancer le jeu

Le jeu utilise des scripts et des modèles locaux. Depuis ce dossier, démarre un serveur HTTP local :

```sh
python3 -m http.server 8000
```

Puis ouvre [http://localhost:8000/](http://localhost:8000/) dans un navigateur compatible WebGL. Le bouton d’import des modèles reste disponible si le chargement automatique des GLB échoue.

Three.js r128 et ses extensions sont livrés dans `vendor/three-r128/` avec leur licence MIT. Les deux modèles `.glb` sont chargés depuis le dossier du projet. Vérifie leurs droits et ceux des marques/circuit avant toute diffusion publique ou commerciale.

## Commandes

- `Z` ou `W` / flèche haut : accélérer ; `S` / flèche bas : freiner.
- `Q` / flèche gauche : braquer à gauche ; `D` / flèche droite : braquer à droite.
- `Échap` : pause/reprise ; `G` : garage ; `R` : replacer la voiture.
- `C` : changer de caméra ; `V` (maintenir) : regarder derrière ; `M` : boîte auto/manuelle ; `E`/`A` : monter/descendre un rapport en manuel.
- `T` : antipatinage ; `B` : ABS ; `X` : aide de direction ; `L` : trajectoire ; `N` : météo.
- `P` dans le garage : changer la peinture. Sur écran tactile, utilise les commandes affichées en course.

## Rework visuel et jouabilité

- Garage 3D, éclairage de studio, matériaux des voitures et décor méditerranéen revus.
- HUD épuré ; télémétrie détaillée activable dans les réglages.
- Réglages persistants de qualité, volume, trajectoire et aides ; interfaces adaptées aux petits écrans.
- Rendu allégé : ombres PCF nettes à 512 px en qualité équilibrée (1024 px en haute qualité) et résolution plafonnée pour limiter les à-coups GPU sur les écrans haute densité.
- IA avec anticipation du freinage, choix de voie, dépassement, distance de sécurité et gestion des contacts. Leur physique tourne à 150 Hz ; celle du joueur reste à 300 Hz pour alléger le processeur sans réduire la précision des commandes.
- Tours validés par checkpoints ordonnés ; sortie complète de piste ou repositionnement invalide le record.
- Chronométrage suspendu pendant les pauses ; classement et temps d’arrivée conservés.

## Organisation

- `styles/game.css` : présentation et adaptation des interfaces.
- `src/interface.js` : réglages, préférences et navigation des dialogues.
- `src/race-logic.js` : trafic, contacts, validation des tours et formatage des temps.
- `assets/mediterranean-pines.png` : atlas de végétation généré pour ce projet, chargé localement.
- `tests/race-logic.test.cjs` : tests unitaires, exécutables avec `node --test tests/race-logic.test.cjs`.

Le HTML doit être conservé avec ses scripts, styles, modèles et textures. Les sauvegardes antérieures sont dans `archive/legacy/`. L’ancien prompt Claude contient un instantané antérieur du code.

## Optimisations et détails de piste (mise à jour v2)

- Vibreurs rouges et blancs légèrement surélevés, construits en rubans continus avec peu d'appels de rendu ; les zones bleues et blanches de dégagement déjà présentes dans la texture sont conservées.
- Boucle caméra allégée : vecteurs temporaires réutilisés et matrice de projection recalculée uniquement lorsque le champ de vision change suffisamment.
- Adaptation de résolution plus réactive pour intervenir avant que les ralentissements deviennent trop visibles.
- Les commandes, la simulation physique, les voitures, les adversaires et le tracé du circuit restent inchangés.

## Vérifications et limites

Sept tests unitaires passent. Les parcours garage, départ, conduite, pause, réglages et résultats ont été contrôlés dans Chromium, ainsi que les interfaces en 1440 × 900 et 390 × 844. Une simulation de neuf minutes avec cinq adversaires a permis aux cinq IA de terminer trois tours sans sortie de piste dans ce scénario. Cela ne couvre pas toutes les interactions possibles avec un joueur.

Profil de rendu Chromium en course avec cinq IA : environ 60 images/s, médiane 16,7 ms, 95e/99e percentile 17,7 ms et aucune image au-dessus de 20 ms sur la fenêtre mesurée. Mesure ponctuelle sur une machine et un navigateur ; les résultats varient selon le GPU et la résolution.

Le jeu reste un prototype : dégâts, pénalités de course complètes et calibration physique contre des données réelles restent à développer. Les performances et commandes tactiles doivent encore être évaluées sur des téléphones réels. La référence dans `docs/design/garage-visual-reference.png` reste une intention artistique ; le garage actuel utilise les modèles 3D locaux dans un studio sombre.

## Physique stabilisée et rendu adaptatif (mise à jour)

- **Moins de glisse de l'arrière** : répartition de freinage plus vers l'avant, pneus arrière plus raides que l'avant, réserve d'adhérence latérale à l'arrière (cercle de frottement) pour l'ABS et l'antipatinage, frein moteur plus doux, et stabilisation de lacet de type ESC quand les aides sont actives (touche `X`). Le braquage est un peu plus direct (rapport 0,45 au lieu de 0,37, aussi utilisé par la direction des IA).
- **Résolution dynamique** (Réglages → Résolution dynamique) : si le PC descend sous environ 46 images/s, la netteté baisse par paliers (jusqu'à 0,5 de résolution) et remonte quand il y a de la marge. Si la baisse n'améliore rien (processeur limitant), elle est annulée et, en dernier recours, les ombres sont coupées. Au premier lancement, un moteur de rendu logiciel est détecté et passe en qualité « Fluidité ».
- **Sensation de vitesse** : fumée des pneus et traces de gomme (un appel de rendu chacun), vignette de vitesse, léger tremblement de caméra sur vibreurs et chocs.
- `tests/physics-stability.test.cjs` : essais de stabilité extraits directement du HTML (`node --test tests/*.test.cjs`).
- `Paul-Ricard-GT-Experience-M4-optimise.html` (variante autonome ancienne, avec Three.js via Internet et BMW M4 intégrée) a reçu uniquement le correctif de physique ; les effets et la résolution dynamique ne sont que dans `Paul-Ricard-Pro-Circuit-Corrige.html`.
- Non vérifié dans un navigateur : ces changements ont été validés par simulation Node et contrôle de syntaxe, pas par une partie jouée.


## Rework environnement circuit — 19/11/2026

- Complexe de stands le long de la ligne droite principale : garages, portes, façade vitrée, étage supérieur, auvent et tour de contrôle.
- Grande tribune principale à gradins avec sièges instanciés, toiture et tribunes secondaires.
- Clôtures de sécurité périphériques avec poteaux, lisses et maillage métallique, rendus en géométrie instanciée / segments pour limiter les appels de rendu.
- Panneaux de circuit, signalétique de freinage 150/100/50 m et panneaux au bord de piste.
- Végétation méditerranéenne renforcée dans les zones sûres, en plus des arbres et reliefs déjà présents.
- L'asphalte v3 conserve ses traces de gomme, ses joints discrets et son bump map. La physique, les commandes et les modèles de voitures ne sont pas modifiés par ce rework.

Les nouveaux bâtiments et panneaux sont des éléments procéduraux créés dans Three.js ; ils ne sont pas des scans photogrammétriques ni des modèles officiels du circuit. Les essais automatisés couvrent les règles de course et la stabilité physique, pas un benchmark graphique sur le ThinkPad.

## IA rapides et correction des barrières en virages serrés — 25/11/2026

- **Barrières et clôtures sans repli sur la piste** : ajout d'un profil de déport géométrique sans auto-intersection (`buildSafeOffsetProfile`) pour les glissières bleues, les clôtures grillagées, les bords de piste et les vibreurs dans les épingles et chicanes serrées (Chicane Nord, Épingle de l'École, Virage du Camp, Hôtel, Bendor), ainsi qu'un contrôle de dégagement sur les panneaux de piste et de freinage.
- **IA nettement plus rapides (~20 à 22 s gagnées au tour)** : suppression du plafond artificiel de virage à `0,76 g` et du bridage global `× 0,87`, exploitation à `92 %` de la trajectoire idéale tendue, profil de vitesse dédié par voiture/pilote intégrant l'appui aérodynamique et la limite de braquage haute vitesse, rétrogradages anticipés dans la plage de puissance, maintien des pleins gaz en ligne droite et dépassements plus fluides dans `src/race-logic.js`.
- **Intégration complète du modèle 3D BMW M4 Competition (`2021_bmw_m4_competition.glb`) avec roues redressées** : chargement local automatique (comme la Porsche 911 GT3 RS et la Nissan GT-R Nismo), redressement exact de la pose braquée de `20°` des deux ensembles de roues avant et du volant intérieur, extraction des 4 roues (rotation sans voile + braquage avant avec étriers fixes en rotation), prise en charge des 4 peintures BMW du garage (`Material_692`) et présence de la BMW M4 sur la grille IA.

## Circuit de Nevers Magny-Cours et nouveau Showroom 3D — 26/11/2026

- **Modélisation complète du Circuit de Nevers Magny-Cours (4,41 km · 17 virages)** : tracé fermé complet (Ligne droite des stands, Grande Courbe, Virage d'Estoril, Ligne droite du Golf, Épingle d'Adélaïde, Chicane du Nürburgring, Virage du 180°, Chicane d'Imola, Château d'Eau, Virage et Chicane du Lycée) avec texture dédiée (enrobé foncé, vibreurs rouge/blanc FIA, bandes d'herbe bourguignonne et bacs à graviers ratissés), glissières Armco métalliques sans auto-intersection, collines vertes du Morvan, stands et tribunes orientés automatiquement vers la piste, panneaux de freinage 150/100/50 m, zones DRS, Speed Trap, secteurs et records séparés par circuit et voiture.
- **Sélecteur de circuit dans le salon** : bascule instantanée entre **Magny-Cours** et **Paul Ricard** avec plan miniature coloré par secteur, caractéristiques du tracé et meilleur temps personnel, tout en recalculant la piste 3D, la trajectoire idéale (`RL`) et les profils de vitesse IA.
- **Showroom 3D / Salon nettement amélioré** :
  - Scène studio complète : plateau tournant métal brossé avec cerclage usiné et anneau LED rouge discret, ombre de contact AO sous la voiture, sol studio semi-réfléchissant, cyclorama courbe, colonnes lumineuses et 3 softboxes zénithales réfléchies sur la carrosserie (PMREM studio enrichi + éclairage 3 points Key/Fill/Rim et ombre haute précision dédiée au showroom).
  - Caméra rapprochée et fluide (`FOV 36°`, amortissement progressif), orbite horizontale **et** verticale à la souris/tactile, zoom molette, rotation automatique activable/désactivable (`ROTATION`) et 5 angles prédéfinis (`3/4 AVANT`, `3/4 ARRIÈRE`, `PROFIL`, `FACE`, `ROUES`).
  - Interface salon vitrée laissant la voiture totalement dégagée au centre : nom de la peinture sélectionnée affiché en direct, cartes véhicules affichant les 4 fiches techniques complètes + barres de performances (`PUISS.`, `TENUE`, `FREIN`) + badge motorisation/transmission.

## Accueil épuré avec bouton Garage, Phares nocturnes réalistes et Mode Pluie — 30/11/2026

- **Accueil épuré + Bouton `GARAGE` ouvrant le Showroom 3D dédié** : suppression de la rangée de voitures en bas de l'écran d'accueil, remplacée par un bouton **`GARAGE`** affichant la voiture active et ouvrant la vue **Showroom 3D** plein écran (défilement gauche/droite `‹`/`›` ou `◄`/`►`, onglets rapides, pastilles de peinture avec nom exact, 5 angles caméra, rotation 360°, fiche technique complète, bouton **`PHARES`** pour allumer les optiques dans le studio).
- **Phares et feux arrière réalistes en mode Nuit (et Pluie)** : système complet `attachRealisticCarLights` adapté aux coordonnées optiques de chaque voiture (Porsche 911 GT3 RS, Nissan GT-R Nismo, BMW M4 Competition) avec double projecteurs LED/Xénon longue portée + projecteur large de virage, cônes lumineux volumétriques doux (masqués en vue cockpit), nappe lumineuse asymétrique projetée sur l'asphalte, halos d'optiques, feux arrière et stop rouges avec reflet sur la piste, éclairage des stands/portique de départ et phares/feux stop sur les 5 adversaires IA.
- **Mode Pluie complet (`PLUIE`, touche `N` ou bouton météo)** : ciel d'orage animé et brume atmosphérique, piste mouillée brillante réfléchissant le ciel et les phares, pluie 3D dynamique (950 gouttes étirées en 1 seul appel de rendu `RainFX`), gerbes d'eau derrière les roues du joueur et des IA (`TireFX`), ambiance sonore de pluie filtrée, physique pluie réaliste (`P.wet`, ~18 % d'adhérence en moins, vibreurs plus glissants, refroidissement accru des pneus) avec adaptation automatique de la trajectoire de freinage 3D et des profils de vitesse IA.

## Rythme IA 1'39–1'41, tribunes ouvertes, sélecteur météo direct et peinture libre — 30/11/2026

- **IA calibrées sur le rythme joueur : `1'32` au Paul Ricard et `1'34` à Magny-Cours** : anticipation de courbure signée (`AI_LINE_GEOM.KS`), actionneurs de direction/pédales dédiés aux adversaires (`createDrivingSim(false)` sans toucher à la physique du joueur), exploitation pleine largeur de piste (`ASPHALT_HALF_WIDTH - 0,85 m`) et BoP GT3 dédiée par circuit et voiture (`1:31.8 – 1:32.2` sur Paul Ricard et `1:33.9 – 1:34.5` sur Magny-Cours en niveau Équilibrés, zéro sortie de piste).
- **Tribunes totalement ouvertes face à la piste** : suppression du mur plein qui obstruait l'avant de la grande tribune, mur coupe-vent conservé uniquement à l'arrière (`standDir * 17.5`), gradins en béton étagés sous les 9 rangées de sièges et recul de 3 m derrière le grillage de sécurité (`offset: 45`).
- **Bouton de choix direct de la météo** : menu déroulant **`MÉTÉO`** dans l'en-tête permettant de choisir directement en un clic **Soleil**, **Golden Hour**, **Nuit 24H** ou **Pluie** (également accessible dans le panneau **Réglages** en pleine session).
- **Personnalisation peinture sur toute la palette RGB** : ajout dans le Showroom 3D d'un sélecteur **`COULEUR LIBRE`** (`<input type="color">`) avec mise à jour temps réel 60 FPS sur la voiture 3D, choix de finition (**BRILLANT**, **MÉTAL**, **MAT**) et sauvegarde automatique par voiture.

## Système d'argent & Atelier d'améliorations sur 10 niveaux (v2) — 30/11/2026

- **Système économique & sauvegarde multi-couches persistante** : budget de départ de **15 000 €**, enregistrement automatique à chaque amélioration, gain de tour/course, changement de peinture et à la fermeture de l'onglet sur **3 couches simultanées** (`localStorage`, base locale `IndexedDB` `paul-ricard-gt-save-db` et secours `window.name`), avec indicateur horodaté en direct (`✓ Sauvegardé à HH:MM:SS`), bouton **`SAUVEGARDER`**, et **Export / Import de fichier `.json`** (`gt-experience-sauvegarde.json`) dans l'Atelier et dans les Réglages.
  - **Entraînement** : `+2 500 €` par tour propre validé (`+1 000 €` si hors limites) + `+5 000 €` de bonus en cas de nouveau record personnel.
  - **Course** : `+1 500 €` par tour propre (`+500 €` hors limites) + `+5 000 €` par nouveau record + prime de classement en fin de course (`18 000 €` pour la 1re place jusqu'à `3 500 €` pour la 6e), modulée selon la distance (`3 / 5 / 10` tours) et le niveau IA (*Découverte*, *Équilibrés*, *Experts*).
- **Atelier Performance dans le Garage / Showroom 3D** : amélioration indépendante de chaque voiture (Porsche 911 GT3 RS, Nissan GT-R Nismo, BMW M4 Competition) sur **10 niveaux** (`Niv. 0` origine → `Niv. 10` max) pour 3 organes avec effet réel dans la physique 4 roues et la trajectoire de freinage 3D :
  - **Moteur (10 niveaux)** : augmente la puissance (`+2,8 %` / niv., jusqu'à `+28 %`), la vitesse de pointe (`+1,4 %` / niv.) et le rupteur (`+30 tr/min` / niv.) avec allongement automatique du rapport de pont.
  - **Freins (10 niveaux)** : augmente la puissance de freinage, la réactivité pédale et l'adhérence longitudinale au freinage (`+2,6 %` / niv., jusqu'à `+26 %`) pour freiner plus tard en toute stabilité.
  - **Turbo (10 niveaux)** : ajoute un kit turbo progressif dès le niveau 1 sur la Porsche GT3 RS (avec son de dump-valve et affichage `BAR` en direct) ou augmente la suralimentation des GT-R / M4, tout en renforçant puissance (`+2,4 %` / niv.), vitesse max (`+1,1 %` / niv.) et couple à mi-régime.

## IA naturelles en ligne droite et courbes fluides (v2.1) — 01/12/2026

- **Vitesses en ligne droite réalistes (`topCap: 1.00`, `power: 1.08–1.10`)** : suppression du boost artificiel en ligne droite ; les IA atteignent désormais la même vitesse de pointe que les voitures de série (`~270–284 km/h` à Magny-Cours et `~232–243 km/h` au Paul Ricard) tout en conservant le rythme cible au tour (`~1'30` Magny-Cours / `~1'32` Paul Ricard, `0` sortie de piste).
- **Trajectoires rondes et fluides en virage (fin des virages carrés)** : lissage ample sur 60 passes de la trajectoire idéale (`RL.off`), double courbure (`KS` lissée sur fenêtre large `-6..6` pour un braquage progressif + `KP` précise `-2..2` pour les épingles), visée anticipée allongée (`9,2 → 26 m`), filtrage exponentiel du braquage (`ai.steerSmooth`), rampe de volant naturelle (`6,5 / 4,8`) et changements de voie progressifs en dépassement.

## Circuit du Mans (Bugatti), Voiture Fantôme, Vue Arrière, Aspiration, Pneus/Allègement & Couleurs Détaillées (v2.2) — 04/12/2026

- **3e Circuit : Le Mans — Circuit Bugatti (4,14 km · 11 virages)** : tracé fermé calqué sur le plan officiel du Circuit Bugatti (`4,145 km`, Courbe Dunlop, Chicane & **Passerelle Dunlop 3D** avec arche pneu géant, panneau jaune/bleu et éclairage LED 24H nocturne, La Chapelle, Le Musée, Garage Vert, Ligne droite & Chicane du Chemin aux Bœufs, 'S' du Garage Bleu, Chicane du Raccordement), texture dédiée avec **vibreurs bleu et jaune Le Mans**, herbe sarthoise, 3 onglets de sélection (`MAGNY-COURS | PAUL RICARD | LE MANS`), records séparés et IA calibrées (`1'30.3–1'30.8`, `0` sortie de piste, courbes fluides).
- **Gains par tour revus à la hausse (même avec limite de piste ou replacement `R`)** : **+8 000 €** par tour complété en Entraînement (+2 000 € bonus tour propre = 10 000 €) et **+6 500 €** par tour en Course (+1 500 € bonus tour propre = 8 000 €), **+10 000 €** sur nouveau record, et primes de classement de **28 000 €** (1er) à **6 500 €** (6e) modulées par la distance et la difficulté.
- **Voiture fantôme (Ghost Car) & Delta temps en direct** : en mode Entraînement, ton meilleur tour propre par circuit et par voiture est automatiquement enregistré (`localStorage` + `IndexedDB`), rejoué sous forme d'hologramme cyan translucide sur la piste et sur la mini-carte, accompagné d'un indicateur d'écart temps en direct (`FANTÔME −0.42 s` en vert / `+0.18 s` en rouge). Désactivable à tout moment dans les **Réglages**.
- **Touche pour regarder derrière (`V` maintenu)** : bascule instantanée vers une vue arrière dégagée dans les 4 caméras (Poursuite, Basse, Capot, Cockpit) avec badge HUD `◄ VUE ARRIÈRE [V]` et retour instantané au relâchement.
- **Aspiration (*Slipstream*) en Course** : rouler dans le sillage d'un adversaire IA au-dessus de 120 km/h réduit la traînée aérodynamique jusqu'à `-30 %` (+10 à +14 km/h en ligne droite) avec affichage du badge `ASPIRATION +XX%`.
- **2 nouveaux onglets d'Atelier Performance sur 10 niveaux** (soit **5 catégories × 10 niveaux = 50 niveaux / voiture · 150 au total**, sauvegardés dans le système multi-couches + `.json`) :
  - **Pneus (`tires`, 10 niveaux)** : augmente l'adhérence latérale et longitudinale en virage (`+1,8 %` grip & tenue par niveau) et réduit l'usure des gommes jusqu'à `−45 %`.
  - **Allègement (`chassis`, 10 niveaux)** : réduit la masse de `−18 kg` par niveau (jusqu'à `−180 kg` au niveau 10) avec gain mesurable en accélération, freinage et vivacité en courbe.
- **Personnalisation visuelle poussée (Jantes, Étriers & Rouge Porsche / Accents)** : dans le Showroom 3D, trois sélecteurs de couleur indépendants temps réel 60 FPS (**JANTES**, **ÉTRIERS**, **ROUGE PORSCHE** / **ROUGE NISMO** / **ACCENTS M**) + bouton **`↺ ORIGINE`** permettent de recolorer librement les jantes de la Porsche 911 GT3 RS (`Paint1Mtl`, avec suppression des maps PBR fixes pour un rendu métallique propre), les étriers des 3 voitures (y compris les étriers Brembo statiques `wheelRole === 'caliper'` isolés du châssis sur la Nissan GT-R Nismo) et tous les éléments rouges de la Porsche (`Secondary1Mtl`, `PatternColor1Mtl`, `Rollcage1/2Mtl`, `Springtop1Mtl`, `Grille60011Mtl`), tout en conservant les couleurs d'origine sur les voitures IA.

## Réalisme graphique haute fluidité 60 FPS — Étapes 1 & 2 (v3) — 10/12/2026

- **Sol, asphalte mat et vibreurs v2 conservés (zéro effet brillant/glissant)** : enrobé sombre mat, micro-relief d'asphalte (`asphaltBumpTex`), vibreurs propres et pelouse fine de la v2 restaurés à l'identique, avec chargement à la demande par circuit (`circuitTrackTexCache`) pour un démarrage 3× plus rapide.
- **Mode Golden Hour cinéma (`weatherMode === 1`)** : ciel crépusculaire 4 bandes (indigo zénithal → rose-magenta → orange-abricot → horizon or fondu orienté selon l'azimut du soleil), nuages ourlés d'or, soleil rasant (`[108, 22, 134]`) à ombres longues dorées, contraste chaud/froid (`sunLight` or + `hemiLight` crépuscule bleu-violet), reflets PMREM dorés sur les carrosseries, brume ambre et allumage doux des phares et lumières des stands/pylônes.
- **Ciel atmosphérique, reflets PMREM mis en cache (`racingEnvCache`) & ombres nettes** : ciel Rayleigh/Mie sécurisé WebGL1 sur les 4 météos, brouillard accordé à l'horizon, zone d'ombre recentrée autour de la voiture (`dShadow = 24`, 3,5× plus nette à coût GPU identique) et **ombre de contact (AO)** ultra-légère collée sous le joueur et les 5 IA.
- **Étape 2 — Décors emblématiques ultra-légers (< 20 draw calls en plus, 0 shader lourd, 0 PointLight)** :
  - **Éléments communs FIA** : glissières métalliques Armco ondulées, ligne/grille de départ damier FIA, enseigne officielle de toit + bandeau `BOX 01..12` sur les stands, bandeau illuminé sur le portique de départ, piles de pneus Tecpro aux gros freinages (`InstancedMesh`), 12 pylônes d'éclairage nocturne/Golden Hour (`InstancedMesh`) et 8 postes commissaires FIA (`InstancedMesh`).
  - **Paul Ricard (Le Castellet)** : Aérodrome du Castellet (tour de contrôle + hangar) au loin sur le Mistral, rangées de cyprès provençaux instanciés et crêtes calcaires Sainte-Baume.
  - **Magny-Cours (Nevers)** : ruban tricolore sur les stands, Tour Chrono lumineuse en ligne droite et pavillon panoramique à l'épingle d'Adélaïde.
  - **Le Mans (Circuit Bugatti)** : Tour de chronométrage 24H ACO, **Grande Roue du Mans** low-poly illuminée au Golden Hour et la nuit, pavillons blancs paddock ACO et Passerelle Dunlop 3D.
- **Optimisations de chargement et fluidité** : chargement à la demande des textures de piste (`circuitTrackTexCache`), arbres en cartes croisées éclairés par sommet (`MeshLambertMaterial`), mise en cache de la bump map d'asphalte et des panneaux `150/100/50 m`, et zéro allocation `Vector3` par image dans `animate()`.

## Multijoueur En Ligne (Salon & Code), Qualifications Tour Lancé, Championnat, Audio GT & Détails 3D (v3.1) — 10/12/2026

- **Mode Multijoueur En Ligne avec Salon Privé & Code (`src/multiplayer.js`)** : WebRTC Peer-to-Peer gratuit via PeerJS (directement compatible GitHub Pages, 2 à 6 pilotes), création de salon avec code court (`GTxxxx`) + lien d'invitation (`?room=GTxxxx`), chat de salon, choix hôte (circuit, météo, tours, format départ, fantômes ou contacts doux), **tour lancé de qualification synchronisé**, **vraie grille de départ décalée**, synchro P2P 20 Hz interpolée à 60 FPS avec modèles 3D GLB, étiquettes pseudo flottantes, aspiration entre amis, mini-carte live et podium final avec récompenses en €.
- **Qualifications (1 tour lancé) & Vraie Grille de Départ décalée (Solo, Championnat & En Ligne)** : départ ~380 m avant la ligne pour un vrai tour lancé à pleine vitesse ; **règle dédiée : les sorties de piste sont acceptées, mais le replacement de la voiture (`R`) pendant le tour chrono invalide la qualification** (départ en fond de grille). Mise en grille réelle P1..P6 sur les emplacements FIA peints en quinconce.
- **Mode Championnat (3 Manches)** : enchaîne Magny-Cours → Paul Ricard → Le Mans (Bugatti) avec barème FIA (`25 / 18 / 15 / 12 / 10 / 8 pts` + `+1 pt` Meilleur Tour), classement général intermédiaire et **Jackpot final jusqu'à `+60 000 €`**.
- **Ambiance & Détails 3D 60 FPS** :
  - **Public coloré instancié** dans la grande tribune et les tribunes secondaires (`InstancedMesh`).
  - **5 feux de départ 3D FIA** fonctionnels sur le portique (+ barre lumineuse HUD et bips audio) : allumage 1→5 puis extinction totale au `DÉPART !`.
  - **Disques de frein rougissants** au gros freinage, **retours de flamme d'échappement (*backfire*)** au changement de rapport / rétrogradage / lever de pied sur les 3 modèles GLB, et **étincelles (`SparkFX`)** sur les glissières Armco.
  - **Mode Photo en pause** (`📷 MODE PHOTO`) : masque le HUD pour orbiter à 360° et zoomer librement autour de ta voiture sur la piste (avec bouton météo à la volée).
- **Signatures sonores GT complètes** : moteur distinct pour la **Porsche 911 GT3 RS** (Flat-6 atmo hurleur), la **Nissan GT-R Nismo** (V6 biturbo grave + sifflement turbo & dump-valve) et la **BMW M4 Competition** (6-en-ligne rauque), plus crissement de pneus en glisse, roulement sourd sur les vibreurs et pops d'échappement.
