# Rocket SIL — Simulateur 6-DoF de Vol & Atterrissage Autonome (Falcon 9 / VTVL)

[![Linux CI](https://github.com/MathysCY/reusable-rocket-sil/actions/workflows/ci.yml/badge.svg)](https://github.com/MathysCY/reusable-rocket-sil/actions/workflows/ci.yml)
![C++20](https://img.shields.io/badge/C%2B%2B-20-00599C?logo=cplusplus&logoColor=white)
![React + Three.js](https://img.shields.io/badge/3D%20Control%20Room-React%20%2B%20Three.js-3B82F6)
![Tests](https://img.shields.io/badge/GoogleTest-38%2F38%20PASS-10B981)
![Platforms](https://img.shields.io/badge/Platform-Linux%20%7C%20Docker%20%7C%20Windows-475569)

**Rocket SIL** est un banc d’essai **Software-in-the-Loop (SIL)** complet, écrit en **C++20** avec une salle de contrôle 3D temps réel (**React / TypeScript / Three.js**).  
Il simule le retour spatial, la rentrée atmosphérique supersonique et l’atterrissage vertical autonome (**VTVL**) d’un premier étage de lanceur réutilisable (type *Falcon 9* : 42 m, 9 moteurs, 4 *Grid Fins* en titane, 4 jambes en carbone) ainsi que d’un démonstrateur *Hopper*.

> **En 30 secondes — Ce qui distingue ce projet**
> - **Séparation stricte Plant / Ordinateur de bord (SIL)** : la physique (`400 Hz`) et le logiciel de vol (`100 Hz`) sont isolés en deux bibliothèques CMake distinctes. Le logiciel de vol ne lit jamais l’état vrai de la fusée : il pilote uniquement à partir de capteurs bruités, latents et susceptibles de tomber en panne.
> - **Algorithmes GNC de niveau industriel** : voteur médian triple redondance **3× IMU (TMR)**, filtre de Kalman à état d’erreur **ESKF-18** sur Terre sphérique WGS-84, guidage par **optimisation convexe séquentielle (SCP / LCvx dans ECOS)**, contrôleur **LQR + filtre Notch anti-flexion**, et **réallocation tolérante aux pannes (FTCS WLS)** capable de survivre à un blocage d’aileron + fuite hydraulique (scénario *CRS-16*).
> - **Vol spatial complet & rendu réaliste** : de la séparation d’étage à **68 km** (*Flip 180° → Boostback → Apogée 78 km → Entry Burn → Grid Fins → Hoverslam 1-3-1*) jusqu’au poser au mètre près sur la **vraie carte satellite de Cap Canaveral (SpaceX LZ-1)** et sur une **Terre courbée WGS-84**.
> - **Prêt à exécuter sur Linux, Docker et Windows** : toutes les dépendances C++ (*Eigen3, ECOS, nlohmann/json, GoogleTest*) sont embarquées et testées en continu sur Ubuntu Linux (**38/38 tests unitaires et d’intégration**).

<p align="center">
  <img src="docs/screenshots/rtls_space_flip.png" alt="Manoeuvre de retournement spatiale 180° à 69,6 km au-dessus de la Floride" width="49%" />
  <img src="docs/screenshots/cape_canaveral_reentry.png" alt="Rentrée supersonique à 12,7 km au-dessus de la péninsule réelle de Cap Canaveral" width="49%" />
</p>
<p align="center">
  <em>À gauche : retournement exoatmosphérique à 69,6 km au-dessus de la Floride (Terre courbée WGS-84, propulseurs azote N₂). À droite : caméra embarquée à 12,7 km lors de l’Entry Burn au-dessus de Cap Canaveral et du pas SpaceX LZ-1.</em>
</p>

---

## Démarrage rapide (Linux / Docker / Windows)

### Option 1 — Linux (Ubuntu / Debian / Fedora / Arch) — *Recommandé*

**Prérequis :** compilateur C++20 (`g++` ou `clang++`), `cmake`, `ninja` (optionnel), `node` ≥ 20 et `npm`.

```bash
# 1. Installer les outils système (exemple Ubuntu / Debian)
sudo apt update && sudo apt install -y build-essential cmake ninja-build nodejs npm

# 2. Cloner le dépôt
git clone https://github.com/MathysCY/reusable-rocket-sil.git
cd reusable-rocket-sil

# 3. Compiler et lancer automatiquement la salle de contrôle sur http://127.0.0.1:8765
chmod +x launch_desktop_app.sh start_control_room.sh
./launch_desktop_app.sh
```

Le script `launch_desktop_app.sh` compile automatiquement le cœur C++20 (si besoin), construit l’interface web, démarre le serveur SIL local et ouvre la salle de contrôle 3D dans le navigateur.  
*(Sur un serveur Linux sans interface graphique, utilisez `NO_BROWSER=1 ./launch_desktop_app.sh` puis ouvrez `http://127.0.0.1:8765`.)*

### Option 2 — Docker (zéro installation locale, tous systèmes)

```bash
git clone https://github.com/MathysCY/reusable-rocket-sil.git
cd reusable-rocket-sil
docker build -t rocket-sil .
docker run --rm -p 8765:8765 rocket-sil
```

Ouvrez ensuite **http://127.0.0.1:8765** dans votre navigateur.

### Option 3 — Windows (PowerShell)

```powershell
git clone https://github.com/MathysCY/reusable-rocket-sil.git
cd reusable-rocket-sil

# Compiler le cœur C++20 (MinGW/GCC ou MSVC + CMake + Ninja)
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel

# Installer & compiler l'interface 3D (une seule fois)
cd web_viz && npm ci && npm run build && cd ..

# Lancer la salle de contrôle (fenêtre bureau dédiée sur http://127.0.0.1:8765)
.\launch_desktop_app.ps1
```

---

## Architecture logicielle (SIL strict)

Dans l’industrie spatiale, un banc **Software-in-the-Loop (SIL)** garantit que le logiciel de vol est testé exactement comme sur la vraie fusée, sans jamais « tricher » en lisant les variables internes du simulateur physique. Ici, cette frontière est **vérifiée à la compilation par CMake** : `rocket_fsw` ne peut inclure aucun fichier de `rocket_plant`.

```text
┌─────────────────────────────────────┐    SensorPacket (ICD)     ┌───────────────────────────────────────┐
│        rocket_plant (400 Hz)        │ ────────────────────────► │          rocket_fsw (100 Hz)          │
│  Dynamique 6-DoF RK4, Terre WGS-84, │                           │  Voteur TMR 3× IMU, ESKF-18, SCP/LCvx │
│  Aéro, Propulsion, POGO, Capteurs   │ ◄──────────────────────── │  (ECOS), LQR/Notch, FTCS WLS, FSM     │
└─────────────────────────────────────┘  ActuatorCommand (1 tick) └───────────────────────────────────────┘
                   │                                                                  │
                   └────────────────────────►  rocket_sil  ◄──────────────────────────┘
                                   (Ordonnanceur, Monte-Carlo, Trade Study)
                                                    │
                                               rocket_cli
                                                    │  (stdio JSON temps réel)
                                       server/ws_bridge.mjs (:8765)
                                                    │  (WebSocket + HTTP PWA)
                                     web_viz/ (React + Three.js 3D)
```

| Cible CMake | Rôle | Dépendances | Cadence |
| :--- | :--- | :--- | :---: |
| `rocket_icd` | Contrats de données purs (`SensorPacket`, `ActuatorCommand`, `TelemetryFrame`) | `Eigen3 3.4.1` | — |
| `rocket_plant` | Monde physique 6-DoF et modèles de capteurs bruités/défaillants | `rocket_icd` | **400 Hz** |
| `rocket_fsw` | Ordinateur de bord autonome *(strictement isolé de `rocket_plant`)* | `rocket_icd`, `ECOS 2.0.9` | **100 Hz** |
| `rocket_sil` | Harnais multi-cadence (latence bus 1 tick), moteur Monte-Carlo multithread & Trade Study | `rocket_plant`, `rocket_fsw`, `nlohmann/json`, `Threads` | Multi-rate |
| `rocket_cli` | Binaire natif : simulations unitaires (`sim`), campagnes Monte-Carlo (`mc`), pont temps réel (`live`) | `rocket_sil` | — |
| `rocket_tests` | Suite complète de **38 tests unitaires et d’intégration** | `rocket_sil`, `GoogleTest 1.17.0` | — |

---

## Ce que simule le logiciel

### 1. Moteur physique haute fidélité (`core/plant/`, 400 Hz)
- **Dynamique rigide 6-DoF RK4** : masse, centre de gravité et inertie variables en continu (consommation LOX/RP-1 + déploiement des 4 jambes), amortissement de jet (*jet damping*), ballottement d’ergols (*slosh* 2 axes) et 1ᵉʳ mode de flexion structurale (~3 Hz).
- **Terre sphérique en rotation (WGS-84) & haute atmosphère** : gravité centrale + harmonique **J2**, force de **Coriolis** ($-2\vec{\Omega}_E \times \vec{v}$), atmosphère US-1976 7 couches de **0 à 120 km**, cisaillement de vent, turbulence de Dryden et rafales.
- **Aérodynamique supersonique & Grid Fins** : traînée subsonique/transsonique/supersonique avec bouclier de rétropropulsion (SRP), 4 *Grid Fins* en titane avec **ombre aérodynamique à fort angle d’attaque** (perte de portance sous le vent et couple de roulis induit), échauffement thermique, double bang sonique N-wave, et **effet de sol + recirculation thermique** sous 30 m d’altitude.
- **Propulsion multi-moteurs & pannes réalistes** : cluster Octaweb (1 moteur ou freinage **1-3-1**), flash d’allumage **TEA-TEB**, pertes par contre-pression atmosphérique, montée en régime non-linéaire des turbopompes, pressurisation Hélium, cavitation, couplage longitudinal **POGO (14–19 Hz)**, cardan TVC 2ᵉ ordre, RCS azote froid N₂, **grippage de Grid Fin** et **fuite hydraulique** (`210 → 24 bar`).
- **Contact sol 4 jambes** : train d’atterrissage type Falcon 9 à absorbeurs *crush-core* nid d’abeille, détection distincte du contact jambes, du basculement, de l’impact tuyère et de l’amerrissage hors barge ASDS.
- **Capteurs réalistes** : **3 chaînes IMU indépendantes (A/B/C)** avec biais, dérive, facteurs d’échelle et non-orthogonalité ; GNSS 10 Hz avec latence et **blackout RF/plasma supersonique** ; radar altimètre 50 Hz avec **interférence du panache moteur** ; magnétomètre ; caméra optique TRN ; sondes Air-Data ; capteurs LVDT des Grid Fins et pertes de trames bus.

### 2. Ordinateur de bord autonome GNC (`core/fsw/`, 100 Hz)
- **Redondance triple avionique (TMR 3× IMU)** : voteur médian en temps réel qui isole une chaîne IMU en emballement en **`< 20 ms`** (ou figée en `60 ms`) sans dégrader la précision d’atterrissage.
- **Navigation ESKF-18 sphérique & adaptative** : fusionne IMU, GNSS (avec interpolation linéaire de latence sous 4,5 g), radar, magnétomètre, TRN et Air-Data, intègre la gravité WGS-84 + Coriolis, et estime en ligne le vent 3D, l’**efficacité réelle de poussée $\hat{\eta}_T$** ainsi que le décalage axial du centre de gravité.
- **Guidage convexe séquentiel (SCP / LCvx dans ECOS)** : calcule en temps réel (2 Hz) une trajectoire optimale à carburant minimal en intégrant la traînée aérodynamique linéarisée, le vent 3D estimé, une contrainte structurale `q·α`, une région de confiance et un repli analytique **ZEM/ZEV**.
- **Contrôle LQR, filtre Notch & tolérance aux pannes (FTCS WLS)** :
  - Filtre **Biquad Notch** auto-calibré sur la masse pour rejeter la flexion structurale.
  - En cas de grippage d’une Grid Fin détecté par les capteurs LVDT (*scénario CRS-16*), un **réallocateur par Moindres Carrés Pondérés normalisé** recalcule instantanément les commandes des 3 gouvernes saines pour annuler les couples parasites (lacet/tangage/roulis), transfère le résiduel au TVC (bande passante adaptée à la pression hydraulique) et stabilise le roulis au RCS N₂.
- **Automate de vol spatial RTLS & FDIR** : gère l’ensemble des 10 phases depuis MECO (`STAGE_SEP → FLIP_MANEUVER → BOOSTBACK_BURN → EXOATMO_COAST → ENTRY_BURN → COAST_DESCENT → POWERED_DESCENT → TERMINAL_GUIDANCE → TOUCHDOWN_SHUTDOWN → LANDED`) avec prédicteur balistique WGS-84, coupure symétrique sur panne moteur externe et déroutement offshore de sauvegarde de la barge.

### 3. Salle de contrôle 3D, Webcast & Cap Canaveral réel (`web_viz/`)
- **Deux modes d’affichage** :
  - **Mode Ingénieur (par défaut)** : instruments avioniques complets (horizon artificiel ADI, scope cardan TVC, bandeau LED **TMR A·B·C**, jauges ergols/Δv, télémétrie ESKF/ECOS/SCP/FTCS), courbes temps réel, radar tactique XY, **injections de pannes en direct** (rafale, panne moteur, blackout GNSS/Radar, biais TVC, perte poussée, grippage Grid Fin, fuite hydraulique, POGO, panne IMU-B, déport de cible au clic 3D), **Monte-Carlo 3D interactif**, comparateur **A/B (LCvx vs ZEM/ZEV)** et **matrice Trade Study**.
  - **Mode Webcast SpaceX** : interface épurée sur fond noir avec compteurs circulaires, graphique Octaweb 9 moteurs, jauges LOX/RP-1, frise courbe orbitale et annonces de mission en direct.
- **Vraie carte satellite de Cap Canaveral & Terre courbée sans flou** :
  - **4 couches orthophotos réelles concentriques** (*Esri World Imagery*) centrées au mètre près sur le véritable pas **SpaceX LZ-1 (`28,485730° N, 80,542977° O`)** et embarquées hors-ligne : `3,6 km` (`1,76 m/px`), `28 km` (`13,7 m/px`), `220 km` (`107 m/px`) et `1 450 km` (toute la Floride et les Bahamas).
  - Géométrie terrestre sphérique courbée WGS-84 ($R = 6\,371\text{ km}$, rayon `1 150 km`) sans mur de brouillard artificiel, avec portée caméra de `2 000 km`, panache GLSL *Mach Diamonds*, train Falcon 9 articulé, 6 caméras + PiP, audio WebAudio synthétisé et exports **CSV / JSON / PNG HD / vidéo WebM**.

---

## Scénarios prêts à tester (Mission Studio)

Ouvrez **Mission Studio** dans la salle de contrôle pour choisir l’un des **13 scénarios intégrés** (ou créer vos propres profils) :

| Profil | Site | Points clés à observer |
| :--- | :---: | :--- |
| **Mission Complète RTLS — MECO 68 km → LZ-1** | LZ-1 | Vol spatial complet : séparation 68 km, flip 180° N₂, Boostback 3 Merlin, apogée 78,8 km, Entry Burn, poser LZ-1 |
| **Scénario CRS-16 — Survie FTCS 3 Grid Fins** | ASDS | Grippage Grid Fin #0 (+14°) + fuite hydraulique à T+4,5 s → détection LVDT & survie par reconfiguration WLS |
| **Rentrée Supersonique RTLS — Cap Canaveral LZ-1** | LZ-1 | Descente Mach 2,1 depuis 15 km au-dessus de la vraie péninsule satellite de Cap Canaveral |
| **Rentrée Stratosphérique 18 km — Entry Burn ASDS** | ASDS | Rétropropulsion supersonique 3 moteurs (SRP), échauffement Grid Fins et double bang sonique |
| **Rentrée Off-Axis Extrême 2,95 km — Test Grid Fins** | LZ-1 | Démontre le gain du guidage aéro haute altitude (réussit avec Grid Fins, échoue sans) |
| **ASDS Atlantique — 1-3-1 Hoverslam** *(défaut)* | ASDS | Approche haute énergie 2 250 m, freinage brutal 3→1 moteurs, guidage convexe SCP |
| **Panne Moteur en Finale (Engine-Out)** | ASDS | Extinction d’un moteur externe en vol, coupure symétrique FDIR et replanification |
| **Marge Ergols Critique (4 200 kg)** | ASDS | Démontre l’économie de carburant du solveur convexe ECOS en Hoverslam |
| **Blackout GPS 8 s (IMU + Radar)** | ASDS | Coupure GNSS totale de 8 s compensée par l’ESKF et l’altimètre radar |
| **LZ-1 RTLS Côte Floride — Tempête** | LZ-1 | Vent traversier 12 m/s + rafale programmée à T+12 s |
| **Rentrée Rapide — Guidage Grid Fins** | ASDS | Descente 2 650 m à Mach 0,52 avec pilotage actif des 4 Grid Fins |
| **ASDS Nominal Hoverslam** | ASDS | Descente nominale 1 500 m sur 1 moteur |
| **Hopper VTVL 600 m — Décollage & Divert** | LZ-1 | Décollage vertical depuis le sol, apogée 600 m, translation latérale 112 m et poser |

---

## Validation & performances mesurées

### Tests automatisés (`ctest --test-dir build --output-on-failure`)
- **38 / 38 tests GoogleTest PASS (100 %)** couvrant la physique 6-DoF, la navigation ESKF, tous les modes GNC (Hopper, Hoverslam, Engine-Out, Entry Burn, TRN, Flexion/Notch, TMR 3× IMU, SCP Aero-Drag, CRS-16 FTCS, GNC adaptatif, RTLS 68 km) et la reproductibilité bit-à-bit du moteur Monte-Carlo.
- **10 / 10 missions UI de référence PASS** dans le benchmark automatisé.

### Exemples de performances mesurées

| Scénario | Statut | Écart au pad | Vitesse verticale (`Vz`) | Inclinaison au toucher | Indicateurs clés |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **RTLS MECO 68 km → LZ-1** | **PASS** | **1,09 m** | **0,92 m/s** | **1,45°** | Apogée **78,8 km**, ESKF RMS **0,21 m**, crédit drag SCP **+22,3 m/s** |
| **CRS-16 (Fin #0 +14° + Fuite Hyd.)** | **PASS** | **1,62 m** | **1,22 m/s** | **3,01°** | Roulis max ramené de `48,5 °/s` à **`13,4 °/s`** grâce au FTCS WLS |
| **Panne IMU-B en vol (TMR)** | **PASS** | **0,62 m** | **1,08 m/s** | **1,74°** | Isolation `< 20 ms`, ESKF RMS **0,14 m** |
| **Marge Ergols Critique (4 200 kg)** | **PASS** | **0,72 m** | **0,91 m/s** | **1,58°** | `2 956 kg` consommés (`1,24 t` de marge préservée) |
| **Monte-Carlo 100 vols parallèles** | **100 / 100** | **CEP50 0,83 m** | moy. `1,10 m/s` | moy. `0,93°` | CEP95 **2,18 m** · Exécution **1,84 s** sur 12 cœurs (`-O3`) |

---

## Mode CLI, tests & développement

### Compiler et lancer les 38 tests (Linux / macOS / Windows)
```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel
ctest --test-dir build --output-on-failure
```

### Exécuter des vols ou une campagne Monte-Carlo en ligne de commande
```bash
# Vol Orbital Hoverslam 1-3-1 avec solveur convexe SCP/LCvx
./build/rocket_cli sim --profile orbital --guidance lcvx --burn 1-3-1 --seed 42 --out outputs/flight_orbital_lcvx.json

# Vol complet Hop VTVL (décollage + apogée + déport + poser)
./build/rocket_cli sim --profile hopper --guidance zemzev --hop --seed 42 --out outputs/flight_hopper_hop.json

# Campagne Monte-Carlo 100 vols parallèles + rapport HTML/SVG interactif
./build/rocket_cli mc --profile orbital --guidance lcvx --runs 100 --out outputs/mc_orbital_lcvx.json
node tools/generate_mc_report.mjs outputs/mc_orbital_lcvx.json outputs/mc_orbital_lcvx.html
```

### Mode développement frontend (Vite HMR + Pont SIL)
- **Linux / macOS :** `./start_control_room.sh`
- **Windows :** `.\start_control_room.ps1`

---

## Structure du projet

```text
reusable-rocket-sil/
├── .github/workflows/ci.yml      # CI Ubuntu Linux (Build C++20, 38 GoogleTests, CLI smoke test, Vite build)
├── CMakeLists.txt                # Build C++20 + isolation stricte rocket_fsw / rocket_plant
├── Dockerfile                    # Conteneur Linux multi-étapes clé en main (port 8765)
├── launch_desktop_app.sh / .ps1  # Lanceurs autonomes Linux/macOS & Windows
├── start_control_room.sh / .ps1  # Lanceurs mode développement (Vite HMR + pont SIL)
├── configs/                      # Configurations véhicules (orbital, hopper) & Monte-Carlo
├── docs/                         # Conventions de repères (CONVENTIONS.md) & captures d'écran
├── core/
│   ├── icd/                      # Contrats de données purs (icd_packets.hpp, math_types.hpp)
│   ├── plant/                    # Simulateur physique 400 Hz (6-DoF, WGS-84, aéro, propulsion, capteurs)
│   ├── fsw/                      # Ordinateur de bord 100 Hz isolé (TMR, ESKF, SCP, LQR/FTCS, FSM)
│   ├── sil_harness/              # Ordonnanceur multi-cadence, Monte-Carlo, Trade Study
│   ├── cli/main.cpp              # Exécutable CLI (sim / mc / live)
│   └── tests/                    # 38 tests unitaires & d'intégration GoogleTest
├── server/ws_bridge.mjs          # Serveur unifié HTTP PWA + API + WebSocket SIL
├── tools/generate_mc_report.mjs  # Générateur de rapport HTML/SVG Monte-Carlo
├── third_party/                  # Dépendances C++ embarquées (Eigen3, ECOS, nlohmann/json, GoogleTest)
└── web_viz/                      # Salle de contrôle 3D React 18 / TypeScript / Three.js / PWA
    ├── public/maps/              # 4 orthophotos satellites réelles Cap Canaveral / Floride
    ├── public/demos/             # Vols & campagne Monte-Carlo embarqués hors-ligne
    └── src/                      # Scène 3D, shaders GLSL, instruments, télémétrie, Webcast, Mission Studio
```

---

## Pistes d’évolution

- **Phase ascendante complète (`0 → 70 km`)** : allumage 9 moteurs au sol, *gravity turn*, Max-Q ascendant et séparation physique d’un 2ᵉ étage.
- **Tables aérodynamiques CFD / soufflerie 4D** (*Mach × α × β × poussée SRP*).
- **Thermodynamique cryogénique avancée** : stratification, *boil-off* et ballottement multi-modes avec cloisons (*baffles*).
- **Capteurs bas niveau** : pseudo-distances GNSS sur constellation simulée, viseur d’étoiles (*Star Tracker*) et détection visuelle TRN par traitement d’image.
