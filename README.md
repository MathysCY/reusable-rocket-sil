# Fusée Réutilisable 6-DoF — Simulateur de Vol & Atterrissage Autonome (GNC + SIL)

Banc d'essai **Software-in-the-Loop (SIL)** 6 degrés de liberté pour la descente propulsée et l'atterrissage vertical autonome (VTVL) d'un premier étage de lanceur réutilisable (type *Falcon 9 / Themis*) et d'un démonstrateur *Hopper*.

---

## Architecture SIL Stricte

La séparation entre le monde physique simulé (**Plant**) et l'ordinateur de bord (**Flight Software — FSW**) est **garantie à la compilation par CMake** :

| Cible CMake | Rôle | Dépendances | Cadence |
| :--- | :--- | :--- | :--- |
| `rocket_icd` | Contrat d'interface pur (`SensorPacket`, `ActuatorCommand`, `TelemetryFrame`) | `Eigen3` | — |
| `rocket_plant` | Dynamique rigide 6-DoF RK4 à masse/inertie variables, ISA, vent Dryden/rafales, aéro supercritique, TVC 2ᵉ ordre, RCS 3 axes, contact sol 4 pieds, suite capteurs bruitée/latente | `rocket_icd` | **400 Hz** |
| `rocket_fsw` | **Isolé** : ESKF 15 états (mécanisation IMU + bras de levier + GNSS latent + Radar + Mag), FSM/FDIR, Guidage **ZEM/ZEV + Butterworth** & **Optimisation Convexe LCvx (SOCP ECOS)**, Contrôleur LQR adapté à l'autorité physique | `rocket_icd`, `ecos` *(zéro lien vers `plant`)* | **100 Hz** |
| `rocket_sil` | Ordonnanceur multi-cadence (délai bus 1 tick), moteur Monte-Carlo parallèle multithread, sérialisation JSON | `rocket_plant`, `rocket_fsw` | Multi-rate |
| `rocket_cli` | Exécutable natif : vols simples (`sim`), campagnes Monte-Carlo (`mc`), moteur SIL temps réel (`live`) | `rocket_sil` | — |

---

## Résultats de Qualification Vérifiés

### Suite de Tests GoogleTest (`11 / 11 PASS`)
* **Physique 6-DoF (`PlantPhysics`)** : chute libre analytique dans le vide, conservation du moment cinétique et de l'énergie rotationnelle, équilibre statique sur 4 pieds et signe exact de la force spécifique IMU (`[0, 0, +g0]`), sens de couple TVC.
* **Navigation (`EskfNavigation`)** : précision RMS `~0,18–0,22 m` en position, `~0,12 m/s` en vitesse, `~0,4°` en attitude, NEES moyen `~2,1–2,7` (théorique 3,0), et **survie + atterrissage nominal après coupure totale GNSS de 5 s**.
* **GNC & Atterrissage (`GncLanding`)** :
  * *Hopper VTVL* (capteurs idéaux) : atterrissage précis `< 1 m`.
  * *Orbital Booster Hoverslam* ($T_{\min} > m_{\text{land}} g$, stationnaire impossible) — **ZEM/ZEV** et **LCvx Convexe SOCP (ECOS)** : précision `0,8–1,2 m`, `Vz ~ 0,85–1,1 m/s`, inclinaison `< 1°`, économie de ~130 kg d'ergols avec LCvx.
  * *Vol complet « Hop »* (décollage pad → apogée 500 m → bascule balistique RCS → déport 90 m → atterrissage) : **`0,66 m`**, `Vxy = 0,03 m/s`, `Tilt = 0,13°`.
* **Monte-Carlo (`MonteCarlo`)** : reproductibilité **bit-à-bit** quel que soit le nombre de threads.

### Campagne Monte-Carlo 100 Vols Parallèles (*Orbital Hoverslam*)
* **Temps d'exécution (12 cœurs C++20 `-O3`)** : **1,84 s** pour 100 vols 6-DoF complets
* **Taux de succès** : **100 / 100 (100,0 %)**
* **Dispersion cible** : **CEP50 = 0,83 m** · **CEP95 = 2,18 m** · **Max = 2,77 m** (ellipse $1\sigma$ : $0{,}87 \times 0{,}78\text{ m}$)
* **Toucher** : $V_z$ moyen **1,10 m/s** (P95 : 1,42 m/s) · Inclinaison moyenne **0,93°** (P95 : 2,27°) · ESKF Pos RMS moyen **0,22 m**
* **Analyse Spearman** : vent sol ($\rho = +0{,}84$) > masse sèche ($\rho = +0{,}23$) > biais TVC ($\rho = -0{,}20$).

---

## Démarrage Rapide

### 1. Compiler le cœur C++20 & lancer les 11 tests
```powershell
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build -j 12
.\build\rocket_tests.exe
```

### 2. Lancer un vol SIL ou une campagne Monte-Carlo 100× + Rapport HTML
```powershell
# Vol Orbital Hoverslam avec guidage convexe LCvx (ECOS)
.\build\rocket_cli.exe sim --profile orbital --guidance lcvx --out outputs\flight_orbital_lcvx.json

# Vol complet Hop (décollage + apogée + déport + atterrissage)
.\build\rocket_cli.exe sim --profile hopper --guidance zemzev --hop --out outputs\flight_hopper_hop.json

# Campagne Monte-Carlo 100 vols parallèles + rapport HTML/SVG interactif
.\build\rocket_cli.exe mc --profile orbital --guidance zemzev --runs 100 --out outputs\mc_orbital_zemzev.json
node tools\generate_mc_report.mjs outputs\mc_orbital_zemzev.json outputs\mc_orbital_zemzev.html
```

### 3. Lancer la Control Room 3D Pro (Web App Téléchargeable PWA + SIL Live)

**Mode Bureau Production (Recommandé — Serveur unifié + Fenêtre App PWA sur `http://127.0.0.1:8765`) :**
```powershell
.\launch_desktop_app.ps1
```
Vous pouvez également cliquer sur **Installer** dans la barre supérieure (Chrome / Edge) pour installer **Rocket SIL Control Room** comme application autonome sur votre bureau Windows — fonctionnelle **en SIL Live** (couplée au C++20) comme **hors-ligne** (vols de démo embarqués, import JSON par glisser-déposer, export CSV/JSON/PNG/WebM).

**Mode Développement (Vite HMR + Pont SIL) :**
```powershell
.\start_control_room.ps1
```

#### Fonctionnalités v2 du Control Room & Moteur 3D Photoréaliste
* **Interface Pro-Tool Dark-First (`/frontend-craft`)** : surfaces charbon stratifiées (`#090A0C` → `#171A20`), bordures `1px`, accent unique Bleu Télémétrie (`#3B82F6`), `JetBrains Mono` (`tabular-nums`), Command Palette (`Ctrl+K`), mode Cinéma plein écran (`F`) et responsive desktop/tablette/mobile.
* **Visualisateur 3D PBR + GLSL Temps Réel** : textures PBR 2K procédurales (coque Al-Li + suie de rentrée, pont acier ASDS vieilli, béton LZ-1), booster articulé (octaweb 9 moteurs, vérins hydrauliques TVC animés, grid fins titane ajourées, jambes A-frame télescopiques), shader GLSL panache **Mach Diamonds**, particules GPU d'impingement sol advectées par le vent, océan GLSL animé avec reflets dynamiques du panache, ciel Rayleigh/Mie + IBL et post-processing HDR Selective Bloom + ACES Filmic.
* **6 Caméras (`1–6`) & Outils GNC** : Horizon artificiel vectoriel (ADI), frise phases mission avec marqueurs cliquables, comparateur A/B **LCvx vs ZEM/ZEV** en 3D, tableau Monte-Carlo 100× triable/filtrable, constructeur de scénario/perturbations, synthèse audio moteur WebAudio (`M`), capture HD PNG et enregistrement vidéo WebM.
