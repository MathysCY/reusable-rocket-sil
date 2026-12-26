# Conventions Mathématiques & Contrat SIL

## 1. Repères de Référence
- **Repère Inertiel Local Pad ($\mathcal{L}$, ENU)** :
  - Origine $(0, 0, 0)$ au centre du pas de tir (sol plan à $z = 0$).
  - $+X_{\mathcal{L}}$ : Est, $+Y_{\mathcal{L}}$ : Nord, $+Z_{\mathcal{L}}$ : Verticale ascendante (Haut / AGL).
  - Gravité : $\mathbf{g}_{\mathcal{L}} = [0, 0, -g(z)]^T$.
- **Repère Corps ($\mathcal{B}$)** :
  - Origine au centre de gravité instantané $\text{CG}(m)$.
  - $+Z_{\mathcal{B}}$ : Axe longitudinal de la tuyère vers la coiffe.
  - $+X_{\mathcal{B}}, +Y_{\mathcal{B}}$ : Axes radiaux (tangage / lacet).
  - Fusée verticale sur le pas de tir $\implies \mathbf{q}_{\mathcal{L}\mathcal{B}} = [1, 0, 0, 0]^T$ (identité).
- **Quaternions** : Convention Hamilton, scalaire en premier $\mathbf{q} = [q_w, q_x, q_y, q_z]^T$, transformant un vecteur du repère Corps vers le repère Local Pad : $\mathbf{v}_{\mathcal{L}} = \mathbf{R}(\mathbf{q}_{\mathcal{L}\mathcal{B}})\,\mathbf{v}_{\mathcal{B}}$.

## 2. Convention TVC (Cardan 2 axes)
- La tuyère est située en $\mathbf{r}_{\text{nozzle},\mathcal{B}} = [0, 0, -l_{\text{tvc}}(m)]^T$.
- Les angles de cardan $(\delta_y, \delta_z)$ orientent le vecteur de poussée $\mathbf{F}_{\text{TVC},\mathcal{B}}$ :
  $$\mathbf{F}_{\text{TVC},\mathcal{B}} = T \begin{bmatrix} \sin\delta_y \cos\delta_z \\ -\sin\delta_z \\ \cos\delta_y \cos\delta_z \end{bmatrix}$$
- Le couple résultant autour du CG est $\boldsymbol{\tau}_{\text{TVC},\mathcal{B}} = \mathbf{r}_{\text{nozzle},\mathcal{B}} \times \mathbf{F}_{\text{TVC},\mathcal{B}}$ :
  - $\tau_x = -l_{\text{tvc}} T \sin\delta_z$
  - $\tau_y = -l_{\text{tvc}} T \sin\delta_y \cos\delta_z$
  - $\tau_z = 0$ (le roulis est assuré exclusivement par le RCS gaz froid).

## 3. Règle d'Isolation SIL
- La cible CMake `rocket_fsw` ne dépend **que** de `rocket_icd`, `Eigen3` et `ecos`.
- Aucune fonction de `rocket_fsw` ne peut inclure d'en-tête de `rocket_plant` ni lire la vérité terrain.
- L'ordonnanceur SIL exécute `rocket_plant` à **400 Hz** ($\Delta t = 2{,}5\text{ ms}$) et `rocket_fsw` à **100 Hz** ($\Delta t = 10\text{ ms}$) avec un délai bus d'un tick sur les commandes.
