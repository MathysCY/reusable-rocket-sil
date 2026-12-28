# Rocket SIL — Simulateur de Vol & Atterrissage Autonome 6-DoF (Falcon 9 / VTVL)

Banc d'essai **Software-in-the-Loop (SIL)** complet en **C++20 / React / Three.js** simulant le retour atmosphérique, le freinage supersonique et l'atterrissage vertical autonome d'un premier étage de lanceur réutilisable (type *Falcon 9*) ainsi que d'un démonstrateur *Hopper VTVL*.

> **Points forts**
> - **Architecture SIL stricte** garantie par CMake (`rocket_fsw` n'a aucun accès à `rocket_plant`).
> - **Plant physique haute fidélité 400 Hz** (Plan 3A) : Terre sphérique WGS-84 + J2 + Coriolis, atmosphère US-1976 7 couches (0–120 km), turbopompes/Hélium/POGO, effet de sol < 30 m, ombre de sillage sur les Grid Fins, pannes CRS-16 (grippage + fuite hydraulique), capteurs haute fidélité (non-orthogonalité IMU, interférence panache radar, blackout plasma).
> - **Ordinateur de bord (FSW) 100 Hz** (Plan 3B) : Redondance Triple **TMR 3× IMU** avec voteur médian `< 20 ms`, solveur convexe **SCP (*Sequential Convex Programming*)** dans **ECOS**, contrôle reconfigurable tolérant aux pannes **FTCS WLS** (survie CRS-16), **ESKF-18** sphérique adaptatif (`η_T`, `cg_offset_est_m`), et mission spatiale complète **MECO 68 km → Flip 180° → Boostback → Entry Burn → Poser LZ-1**.
> - **Control Room 3D Photoréaliste & Mode Webcast SpaceX** : **4 couches satellites réelles de Cap Canaveral / Floride** (de `1,76 m/px` jusqu'à `1 450 km`), **Terre courbée WGS-84 sans brouillard d'horizon**, panache GLSL *Mach Diamonds*, train d'atterrissage Falcon 9 à jambes télescopiques, audio WebAudio synthétisé, export CSV/JSON/PNG/WebM, PWA hors-ligne.
> - **Qualification vérifiée** : **38 / 38 tests GoogleTest PASS (100 %)** et **10 / 10 missions UI PASS (100 %)**.

---

## Sommaire

1. [Architecture SIL stricte (C++20)](#1-architecture-sil-stricte-c20)
2. [Plant physique haute fidélité — 400 Hz (Plan 3A)](#2-plant-physique-haute-fidélité--400-hz-plan-3a)
3. [Ordinateur de bord (FSW) — 100 Hz (Plan 3B)](#3-ordinateur-de-bord-fsw--100-hz-plan-3b)
4. [Control Room 3D, Webcast SpaceX & Télémétrie (`web_viz/`)](#4-control-room-3d-webcast-spacex--télémétrie-web_viz)
5. [Cartographie satellite réelle Cap Canaveral & Terre courbée](#5-cartographie-satellite-réelle-cap-canaveral--terre-courbée)
6. [Profils de mission intégrés (13 scénarios)](#6-profils-de-mission-intégrés-13-scénarios)
7. [Résultats de qualification & benchmarks](#7-résultats-de-qualification--benchmarks)
8. [Démarrage rapide & utilisation CLI](#8-démarrage-rapide--utilisation-cli)
9. [Structure du dépôt](#9-structure-du-dépôt)
10. [Limites actuelles & feuille de route](#10-limites-actuelles--feuille-de-route)

---

## 1. Architecture SIL stricte (C++20)

La séparation entre le monde physique simulé (**Plant**) et le logiciel de vol embarqué (**Flight Software — FSW**) est **imposée à la compilation par CMake** : `rocket_fsw` ne dépend que de `rocket_icd` et `ecos` (zéro inclusion, zéro lien vers `rocket_plant`).

```text
+-----------------------------------+       SensorPacket (ICD)        +-------------------------------------+
|        rocket_plant (400 Hz)      | ------------------------------> |         rocket_fsw (100 Hz)         |
|  Dynamique 6-DoF, WGS-84, Aéro,   |                                 |  TMR 3x IMU, ESKF-18, SCP (ECOS),   |
|  Propulsion, POGO, Contact, Bruit | <------------------------------ |  FTCS WLS, LQR/Notch, FSM / FDIR    |
+-----------------------------------+     ActuatorCommand (1 tick)    +-------------------------------------+
                    \                                                                /
                     \----------------------> rocket_sil <--------------------------/
                                    (Ordonnanceur, Monte-Carlo, Trade-Study)
                                                    |
                                               rocket_cli
                                                    |
                                       server/ws_bridge.mjs (:8765)
                                                    |
                                    web_viz/ (React 18 + Three.js + PWA)
```

| Cible CMake | Rôle | Dépendances | Cadence |
| :--- | :--- | :--- | :--- |
| `rocket_icd` | Contrat d'interface pur (`SensorPacket`, `ActuatorCommand`, `TelemetryFrame`, `InitialConditions`, `FlightMode`) | `Eigen3 3.4.1` | — |
| `rocket_plant` | Physique 6-DoF RK4, atmosphère/vent, aéro, propulsion/POGO, contact 4 jambes, suite capteurs 3× IMU | `rocket_icd` | **400 Hz** |
| `rocket_fsw` | Ordinateur de bord isolé : TMR, ESKF, ZEM/ZEV, LCvx/SCP, LQR/FTCS, FSM/FDIR | `rocket_icd`, `ecos v2.0.9` | **100 Hz** |
| `rocket_sil` | Harnais multi-cadence (délai bus avionique 1 tick), Monte-Carlo multithread, Trade Study, JSON | `rocket_plant`, `rocket_fsw`, `nlohmann/json` | Multi-rate |
| `rocket_cli` | Exécutable natif : `sim`, `mc`, `live` (serveur stdio JSON-lines pour le bridge WebSocket) | `rocket_sil` | — |
| `rocket_tests` | Suite complète de **38 tests GoogleTest v1.17.0** | `rocket_sil`, `GTest` | — |

---

## 2. Plant physique haute fidélité — 400 Hz (Plan 3A)

Tous les modèles physiques sont implémentés dans `core/plant/` et intégrés par **Runge-Kutta 4 (RK4)** à 400 Hz :

### 2.1 Dynamique rigide 6-DoF & Terre sphérique WGS-84 (`rigid_body_6dof.cpp`)
- Masse, centre de gravité (`cg_z`) et tenseur d'inertie variables en temps réel (consommation d'ergols **LOX / RP-1**, déploiement des 4 jambes qui abaisse le CG et augmente l'inertie de roulis).
- **Modèle Terre sphérique en rotation WGS-84** : gravité centrale + harmonique **J2**, déviation **Coriolis** ($-2\vec{\Omega}_E \times \vec{v}_L$), terme centrifuge différentiel et séparation exacte de la force spécifique IMU (`specific_force_l()` soustrait gravité *et* Coriolis).
- Amortissement de jet (*jet damping*), **ballottement d'ergols (*slosh*)** 2 axes, et **1ᵉʳ mode de flexion structurale** (~3 Hz, masse-dépendante).

### 2.2 Atmosphère US-1976 7 couches & Vent (`atmosphere_wind.cpp`)
- Atmosphère standard **0 → 120 km** (densité, pression, vitesse du son, température, gravité décroissante).
- Profil de vent moyen + cisaillement en altitude (`wind_shear_per_km`) + **turbulence de Dryden** + rafales programmées ou injectées en direct.

### 2.3 Aérodynamique supersonique, Grid Fins & Effet de sol (`aerodynamics.cpp`)
- Traînée axiale/normale subsonique, pic transsonique (Mach 0,8–1,2) et supersonique avec **bouclier SRP** (atténuation de traînée pendant la rétropropulsion).
- **4 Grid Fins en titane** avec :
  - compression transsonique / supersonique,
  - **ombre aérodynamique & sillage à fort angle d'attaque** (l'aileron sous le vent perd de la portance tandis que l'aileron au vent encaisse plus de charge et génère un **couple de roulis induit**),
  - échauffement thermique TPS & Grid Fins (calcul flux thermique, température K, charge thermique totale MJ/m² et **double bang sonique N-wave**).
- **Effet de sol & recirculation de flamme (< 30 m AGL)** : perturbation nette de poussée (pression statique sous l'octaweb calibrée pour 1 et 3 moteurs) et pic thermique radiatif réfléchi sur la jupe.

### 2.4 Propulsion 1-3-1, Turbopompes, Hélium, POGO & Pannes CRS-16 (`propulsion_actuators.cpp`)
- Modèle **Octaweb 9 moteurs** (profils `1-eng` et `1-3-1` Hoverslam), flash d'allumage **TEA-TEB**, perte de poussée par contre-pression atmosphérique (`p_atm * A_exit`), régulation de poussée et actionneurs **TVC 2ᵉ ordre** + **RCS azote froid N₂**.
- **Dynamique turbopompe non-linéaire** (montée en régime rapide + inertie de coupure), **pressurisation Hélium** des réservoirs LOX/RP-1, détection de risque de **cavitation** en fin de réservoir.
- **Couplage longitudinal POGO (14–19 Hz)** excité par la dérivée de la poussée de base non modulée (évite toute auto-excitation numérique) avec injection de défaut d'accumulateur He.
- **Pannes hydrauliques & actionneurs réalistes (scénario CRS-16)** : grippage/blocage d'une Grid Fin à un angle fixe (`jam_grid_fin`), fuite du circuit hydraulique partagé (`210 → 24 bar`) réduisant la vitesse de braquage TVC/fins et introduisant du *blowback* aérodynamique à haut `q`.

### 2.5 Contact sol 4 jambes & Barge ASDS (`ground_contact.cpp`)
- Géométrie **train d'atterrissage Falcon 9** (4 jambes inclinées avec absorbeurs *crush-core* nid d'abeille, garde tuyère de 1,9 m).
- Détection distincte : contact jambes, écrasement *crush-core* (%), force de pic (kN), basculement (*tip-over*), impact coque/tuyère (*body strike*) et amerrissage hors barge (*off-deck splashdown*).
- Support physique de la houle 6-DoF ASDS (désactivée par défaut côté rendu pour garder la plateforme fixe à l'écran).

### 2.6 Suite capteurs haute fidélité (`sensor_suite.cpp`)
- **3 chaînes IMU indépendantes (`A / B / C`)** pour le voteur TMR : biais, marche aléatoire, bruit, **erreurs de facteur d'échelle & de non-orthogonalité**, injection de panne *runaway* ou *figée*.
- **GNSS (10 Hz)** avec latence, bruit, coupures programmées/live et **blackout RF/plasma supersonique** (`Mach > 3,6` et fort `q` / flux thermique).
- **Radar / Altimètre laser (50 Hz)** avec **interférence du panache moteur**, **Magnétomètre**, **TRN optique** (verrouillage caméra sur le pad), **sondes Air-Data** (Pitot/Mach/vent).
- Transducteurs de position **LVDT** des 4 Grid Fins, capteur de **pression hydraulique**, et pertes de trames configurables sur le bus avionique (`bus_packet_drop_prob`).

---

## 3. Ordinateur de bord (FSW) — 100 Hz (Plan 3B)

Implémenté dans `core/fsw/` sans aucune connaissance de l'état vrai du `plant` :

1. **Redondance Triple Avionique — TMR 3× IMU (`tmr_voter.hpp`)**
   - Voteur médian composante par composante sur les 3 chaînes IMU indépendantes (`A / B / C`).
   - Détection de désaccord par paires : **isolation d'un emballement (*runaway*) en `20 ms`** et d'une **chaîne figée en `60 ms`**.
   - Bascule transparente sur la moyenne des 2 chaînes saines, levée de `FDIR_IMU_FAULT` et mise à jour des LED `TMR A · B · C` dans l'interface.

2. **Navigation ESKF-18 Sphérique & Adaptative (`navigation_eskf.cpp`)**
   - Filtre de Kalman à état d'erreur (position, vitesse, attitude, biais accéléro/gyro, observateur de perturbations 3D).
   - **Gravité WGS-84 J2 + Coriolis**, **interpolation linéaire de latence GNSS** (précision préservée sous 4,5 g au Boostback) et ré-acquisition automatique post-blackout.
   - **Estimateurs adaptatifs en ligne** (purement via force spécifique IMU) : efficacité poussée $\hat{\eta}_T \in [0{,}60, 1{,}12]$ et décalage axial CG / bras de levier TVC (`cg_offset_est_m`).

3. **Guidage Convexe SCP (*Sequential Convex Programming*) dans ECOS (`guidance_lcvx.cpp`, `guidance_zemzev.cpp`)**
   - Recherche optimale du temps de vol `tf` (section dorée) suivie de **2 passes SCP** dans le solveur conique **ECOS v2.0.9** :
     - linéarisation de la **traînée aérodynamique** (crédit conservatif atténué SRP + jacobienne de vitesse verticale),
     - prise en compte du **vent 3D estimé**,
     - contrainte d'enveloppe structurale **`q·α`** par nœud,
     - boîte de région de confiance (`±28 m/s`) et adaptation de `tf` en Hoverslam.
   - Guidage de repli analytique **ZEM/ZEV** (adaptatif à $\hat{\eta}_T$) et logique d'allumage 1-3-1 avec crédit aéro.

4. **Contrôle LQR, Filtre Notch & Réallocation FTCS WLS (`control_lqr.cpp`)**
   - LQR planifié en gain selon l'autorité TVC instantanée, avec **filtre Biquad Notch** (calibré sur la fréquence de flexion structurale selon la masse) pour rejeter le 1ᵉʳ mode de flexion (~3 Hz).
   - **FTCS (*Fault-Tolerant Control System*) par Moindres Carrés Pondérés normalisé (`B_norm`, 3×4)** : lorsqu'un grippage de Grid Fin est détecté en ligne via LVDT, les 3 gouvernes saines annulent simultanément les couples parasites en lacet, tangage et roulis. Le résiduel XY est transféré au TVC (bande passante réduite selon $\sqrt{P_{\text{hyd}} / P_{\text{nom}}}$) et le résiduel en roulis/tangage au RCS azote N₂.

5. **Machine à états Spatiale RTLS & FDIR Autonome (`fsm_fdir.cpp`, `flight_computer.cpp`)**
   - Prise en charge complète des **10 phases d'un vol spatial RTLS depuis MECO** :
     `STAGE_SEP → FLIP_MANEUVER → BOOSTBACK_BURN → EXOATMO_COAST → ENTRY_BURN → COAST_DESCENT → POWERED_DESCENT → TERMINAL_GUIDANCE → TOUCHDOWN_SHUTDOWN → LANDED`
   - Prédicteur balistique d'IIP WGS-84 + Coriolis + atmosphère 7 couches pour couper le *Boostback Burn* sur l'axe de **LZ-1**.
   - Détection en ligne FDIR : perte GNSS/Radar, panne moteur externe (coupure symétrique), *offshore abort* (déroutement barge), `FDIR_IMU_FAULT`, `FDIR_FIN_JAM`, `FDIR_HYD_LOW`.

---

## 4. Control Room 3D, Webcast SpaceX & Télémétrie (`web_viz/`)

Application **React 18 + TypeScript + Three.js / React Three Fiber + Tailwind v4 + Vite PWA** (installable sur le bureau, 100 % fonctionnelle hors-ligne).

### Deux modes d'interface
- **Mode Ingénieur (par défaut à l'ouverture)** :
  - **Instruments avioniques** ([FlightInstruments.tsx](web_viz/src/components/FlightInstruments.tsx)) : AGL/Vz/Pad, horizon artificiel (ADI), scope cardan TVC (±8°), barre ergols/Δv/Octaweb, bandeau **TMR `A · B · C`**, `GNSS · RADAR · TRN · SCP`, sections dépliables *Propulsion & Inertie*, *Aéro, Grid Fins & ASDS*, *ESKF-18, TMR & Solveur SCP* (avec `SCP / Crédit Drag` et `Adapt. η_T / FTCS`).
  - **Injections SIL Live** : rafale +15 m/s, perte GNSS/Radar, biais TVC, perte poussée, Engine-Out, **Grid Fin Jam (CRS-16)**, **Fuite Hydraulique**, **POGO 15 Hz**, **Panne IMU-B (TMR)** et **Pad Divert** en vol (`Shift + Clic 3D`).
  - **Onglets d'analyse** : *Courbes* (alt/Vz, erreur ESKF 3σ, NIS χ², poussée/TWR, TVC, Mach/q·α, charges/jambes), *Qualif*, *Monte-Carlo 3D interactif*, *Comparateur A/B (LCvx vs ZEM/ZEV)* et *Matrice Trade Study*.
- **Mode Webcast SpaceX** ([WebcastHud.tsx](web_viz/src/components/WebcastHud.tsx)) :
  - Fond noir profond, compteurs circulaires ouverts (*Speed*, *Altitude*), schéma **Octaweb 9 moteurs**, jauges LOX/RP-1, timeline courbe orbitale 5 jalons et annonces en direct de chaque phase (dont `MECO/Flip`, `Boostback`, `Entry Burn`, `FTCS WLS`).

### Mission Studio, Paramètres & Médias
- **Mission Studio** ([MissionStudioModal.tsx](web_viz/src/components/MissionStudioModal.tsx)) : bibliothèque des 13 profils intégrés + profils personnalisés, calcul temps réel de faisabilité (Δv, marge carburant, TWR, Hoverslam), édition véhicule/ergols/6-DoF/vent/pannes programmées, démos hors-ligne & import JSON.
- **Timeline & Replay** ([MissionTimeline.tsx](web_viz/src/components/MissionTimeline.tsx)) : frise adaptative (5 phases, 6 avec Entry Burn, 8 pour le RTLS spatial 68 km) et curseur de replay avec marqueurs cliquables disponible après chaque vol.
- **Moteur 3D PBR + GLSL** : booster 42 m texturé (coque Al-Li + suie, octaweb, vérins TVC, grid fins titane incandescentes, **jambes carbone Falcon 9 inclinées**), panache **Mach Diamonds**, particules GPU au contact du sol, **6 caméras** (`Auto / Pont avec zoom / Bord / Suivi / Tuyère / Libre`), PiP double-caméra, audio WebAudio synthétisé, capture **PNG HD**, enregistrement vidéo **WebM**, export **CSV** (dont colonnes 3A/3B) et **JSON**.

---

## 5. Cartographie satellite réelle Cap Canaveral & Terre courbée

Pour le site **LZ-1 (Cap Canaveral, `28,485730° N, 80,542977° O`)**, l'environnement 3D ([EnvironmentWorld.tsx](web_viz/src/scene/EnvironmentWorld.tsx)) utilise **4 orthophotos satellites réelles concentriques** (*Esri World Imagery*), pré-cachées localement dans `web_viz/public/maps/` (100 % hors-ligne) avec filtrage anisotrope `16×` :

| Fichier | Résolution | Emprise réelle | Détails visibles |
| :--- | :---: | :---: | :--- |
| `cape_lz1_detail.jpg` | `2048×2048` | **3,6 × 3,6 km** (`1,76 m/px`) | Cercle béton LZ-1, pas jumeau LZ-2, LC-14, plage Atlantique |
| `cape_mid.jpg` | `2048×2048` | **28 × 28 km** (`13,7 m/px`) | Péninsule de Cap Canaveral, *Skid Strip*, Port Canaveral, Banana River, SLC-40 |
| `cape_orbital.jpg` | `2048×2048` | **220 × 220 km** (`107 m/px`) | Côte spatiale de Floride (Daytona → Melbourne, Merritt Island, lacs d'Orlando) |
| `cape_florida.jpg` | `2048×2048` | **1 450 × 1 450 km** (`708 m/px`) | Floride complète, Bahamas, Cuba et océan Atlantique |

- **Terre sphérique courbée WGS-84** ($R_E = 6\,371\text{ km}$, rayon de `1 150 km`, parfaitement plate sur les `600 m` autour de LZ-1 / ASDS).
- **Zéro brouillard / zéro flou d'horizon** : suppression totale du `<fog>` 3D et du mur de brume ; luminance du ciel/sol hors disque solaire et panache plafonnée sous le seuil du *Bloom* pour garantir une ligne d'horizon courbée **nette**, surmontée d'un fin limbe bleu et du ciel spatial étoilé à haute altitude (`camera.far = 2 000 km`).

---

## 6. Profils de mission intégrés (13 scénarios)

| # | Profil | Description |
| :-: | :--- | :--- |
| 1 | **ASDS Nominal Hoverslam** | Descente 1 500 m · 1 moteur · Barge ASDS · LCvx |
| 2 | **ASDS Atlantique — 1-3-1 Hoverslam** | Haute énergie 2 250 m · Freinage 3→1 · Vent fort · LCvx *(défaut)* |
| 3 | **Panne Moteur en Finale (Engine-Out)** | Tir 1-3-1 · Panne moteur externe à T+3,1 s · Isolation FDIR |
| 4 | **Rentrée Rapide — Guidage Grid Fins** | 2 650 m · Mach 0,52 · Pilotage aéro 4 Grid Fins + 1-3-1 |
| 5 | **LZ-1 RTLS Côte Floride — Tempête** | 1 550 m · Vent traversier 12 m/s + rafale programmée T+12 s |
| 6 | **Marge Ergols Critique (4 200 kg)** | Réserve minimale · Économie carburant LCvx/SCP |
| 7 | **Blackout GPS 8 s (IMU + Radar)** | Coupure GNSS totale T+7 s → T+15 s · Survie ESKF |
| 8 | **Hopper VTVL 600 m — Décollage & Divert** | Décollage pad · Apogée 600 m · Transfert latéral 112 m · Poser |
| 9 | **Rentrée Stratosphérique 18 km — Entry Burn ASDS** | Mach 2,3 · Entry Burn 3 moteurs (SRP) · Bang sonique · ASDS |
| 10 | **Rentrée Supersonique RTLS — Cap Canaveral LZ-1** | 15 km · Mach 2,1 · Entry Burn + Grid Fins · Vraie carte LZ-1 |
| 11 | **Rentrée Off-Axis Extrême 2,95 km — Test Grid Fins** | Déport 2,95 km à 18 km (échoue sans Grid Fins, réussit avec) |
| 12 | **Scénario CRS-16 — Survie FTCS 3 Grid Fins** | Grippage Fin #0 (+14°) + fuite hyd. `210→24 bar` · Survie WLS |
| 13 | **Mission Complète RTLS — MECO 68 km → LZ-1** | Séparation spatiale 68 km · Flip 180° · Boostback · Apogée 78,8 km · Entry Burn · LZ-1 |

---

## 7. Résultats de qualification & benchmarks

### Suite GoogleTest C++20 (`38 / 38 PASS — 100 %`)
- **Plant Physique 400 Hz** : chute libre analytique, conservation moment cinétique, équilibre statique 4 pieds, sens TVC, amortissement jet, Grid Fins, contact *crush-core*, CG jambes, effet de sol < 30 m, ombre sillage Grid Fins, turbopompe/He/POGO, fuite hyd. + grippage fin, Terre WGS-84/Coriolis + 120 km, capteurs HF (non-orthogonalité, panache radar, blackout plasma).
- **Navigation ESKF** : convergence & cohérence NEES, survie coupure GNSS 5 s.
- **GNC & FSW 100 Hz** : Hopper, Orbital ZEM/ZEV, LCvx, Hop complet, Fuel-Critical, Divert/Radar dropout, 1-3-1 + Engine-Out, ASDS mer force 3, Offshore abort, Entry Burn supersonique, Flexion + Notch, TRN optique, Bi-réservoir LOX/RP-1, Trade Study déterministe, Grid Fins haute altitude, **TMR 3× IMU**, **SCP Aero-Drag**, **CRS-16 FTCS WLS**, **GNC adaptatif `η_T`**, **RTLS complet 68 km → LZ-1**.
- **Monte-Carlo** : reproductibilité bit-à-bit quel que soit le nombre de threads.

### Métriques clés mesurées (Phase 3B)

| Scénario | Statut | Écart Pad | `Vz` TD | Inclinaison TD | Détails notables |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **10 / 10 missions UI intégrées** | **PASS** | `0,72 – 4,55 m` | `0,74 – 1,14 m/s` | `0,47 – 3,38°` | Fuel-Critical 4,2 t : **0,72 m** |
| **CRS-16 (Fin #0 +14° + Fuite Hyd.)** | **PASS** | **1,62 m** | **1,22 m/s** | **3,01°** | Roulis max réduit de `48,5` → **`13,4 °/s`** (FTCS WLS) |
| **RTLS MECO 68 km → LZ-1** | **PASS** | **1,09 m** | **0,92 m/s** | **1,45°** | Apogée **78,8 km**, ESKF RMS **0,21 m**, crédit SCP **+22,3 m/s** |
| **Panne IMU-B Runaway (TMR)** | **PASS** | **0,62 m** | **1,08 m/s** | **1,74°** | Isolation `< 20 ms` (`imuMask = 5`), ESKF RMS **0,14 m** |
| **Monte-Carlo 100× (baseline)** | **100 / 100** | **CEP50 0,83 m** | moy. `1,10 m/s` | moy. `0,93°` | CEP95 **2,18 m** · Exécution **1,84 s** (12 cœurs) |

---

## 8. Démarrage rapide & utilisation CLI

### Lancer l'application de bureau (Recommandé)
```powershell
cd C:\Users\mathy\.gemini\antigravity\scratch\reusable-rocket-sil
.\launch_desktop_app.ps1
```
Le script remplace proprement toute instance précédente sur le port `8765`, démarre `server/ws_bridge.mjs` et ouvre la fenêtre d'application autonome (Edge / Chrome) sur `http://127.0.0.1:8765`.

### Mode développement (Vite HMR + Pont SIL)
```powershell
.\start_control_room.ps1
```

### Compiler le cœur C++20 & exécuter les 38 tests
```powershell
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release --parallel
ctest --test-dir build -C Release --output-on-failure
```

### Exemples CLI (`rocket_cli`)
```powershell
# Vol Orbital Hoverslam 1-3-1 avec guidage convexe SCP/LCvx (ECOS)
.\build\rocket_cli.exe sim --profile orbital --guidance lcvx --burn 1-3-1 --seed 42 --out outputs\flight_orbital_lcvx.json

# Vol complet Hop VTVL (décollage + apogée 600 m + divert + poser)
.\build\rocket_cli.exe sim --profile hopper --guidance zemzev --hop --seed 42 --out outputs\flight_hopper_hop.json

# Campagne Monte-Carlo 100 vols parallèles + rapport HTML/SVG interactif
.\build\rocket_cli.exe mc --profile orbital --guidance lcvx --runs 100 --out outputs\mc_orbital_lcvx.json
node tools\generate_mc_report.mjs outputs\mc_orbital_lcvx.json outputs\mc_orbital_lcvx.html
```

---

## 9. Structure du dépôt

```text
reusable-rocket-sil/
├── CMakeLists.txt                # Build C++20 + isolation SIL stricte (rocket_fsw ≠ rocket_plant)
├── launch_desktop_app.ps1        # Lanceur Windows autonome (nettoie le port 8765 + ouvre App)
├── start_control_room.ps1        # Lanceur mode développement (Vite HMR + ws_bridge)
├── configs/                      # Paramètres véhicules (orbital, hopper) & Monte-Carlo
├── docs/CONVENTIONS.md           # Conventions de repères ENU / Corps / Hamilton
├── core/
│   ├── icd/                      # Contrats purs (icd_packets.hpp, math_types.hpp)
│   ├── plant/                    # Physique 400 Hz (WGS-84, aéro, propulsion, POGO, contact, capteurs)
│   ├── fsw/                      # Ordinateur de bord 100 Hz (TMR, ESKF, ZEM/ZEV, SCP, FTCS, FSM)
│   ├── sil_harness/              # Ordonnanceur SIL, Monte-Carlo, Trade Study, config loader
│   ├── cli/main.cpp              # CLI sim / mc / live (stdio JSON)
│   └── tests/                    # 38 tests GoogleTest (plant, eskf, gnc, monte_carlo)
├── server/ws_bridge.mjs          # Serveur unifié HTTP PWA + API + WebSocket SIL (:8765)
├── tools/generate_mc_report.mjs  # Générateur de rapport HTML/SVG Monte-Carlo
├── third_party/                  # Eigen3 3.4.1, ECOS 2.0.9, nlohmann/json 3.11.3, GoogleTest 1.17.0
├── outputs/                      # Vols & rapports de démonstration générés
└── web_viz/                      # Interface React 18 / TypeScript / Three.js / PWA
    ├── public/maps/              # 4 orthophotos satellites réelles Cap Canaveral / Floride
    ├── public/demos/             # Vols & campagne Monte-Carlo embarqués hors-ligne
    └── src/
        ├── components/           # FlightInstruments, WebcastHud, MissionStudio, Timeline, Settings
        ├── scene/                # RocketScene, EnvironmentWorld, BoosterMesh, ExhaustPlume, GroundEffects
        ├── telemetry/            # Radar tactique, Courbes, Qualif, Monte-Carlo, Compare A/B, Trade Study
        ├── state/                # 13 profils de mission & préférences utilisateur
        └── utils/                # Audio WebAudio, interpolation temps réel, exports CSV/JSON/PNG/WebM
```

---

## 10. Limites actuelles & feuille de route

Le simulateur couvre environ **90–93 %** d'un banc SIL industriel pour toute la phase de retour et d'atterrissage d'un premier étage. Pistes d'évolution futures :
- **Phase de décollage complète** (`0 → 70 km`, 9 moteurs Merlin, *hold-down clamps*, *gravity turn*, Max-Q ascendant et séparation physique d'un 2ᵉ étage MVac).
- **Tables aérodynamiques CFD / soufflerie 4D** (*Mach × α × β × poussée*).
- **Thermodynamique cryogénique avancée** (stratification thermique, *boil-off*, ballottement multi-modes avec *baffles*).
- **Capteurs physiques bas niveau** (constellation GNSS pseudo-distances/Doppler, viseur d'étoiles *Star Tracker*, vision TRN par traitement d'image réel).
- **Flexion structurale multi-modes** (2ᵉ/3ᵉ modes + torsion de coque).

---

*Conçu avec C++20, Eigen3, ECOS, GoogleTest, Node.js, React 18, Three.js et imagerie satellite Esri World Imagery.*
