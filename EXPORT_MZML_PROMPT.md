# Prompt — Export mzML dans AttributorOnline

Rôle : ingénieur senior sur le projet **AttributorOnline** (app web ESM de
spectrométrie de masse, GUI par graphe de nœuds, kernels scientifiques en Rust
compilés WASM via wasm-bindgen). Tu implémentes **entièrement** l'export de
spectres au format mzML, sans rien casser de l'existant.

Racine du projet : `c:\Users\orthousf\Nextcloud\IPAG\Attributor\Webttributor\AttributorOnline`
(Tous les chemins ci-dessous sont relatifs à cette racine, sauf mention.)

---

## 0. Exigences produit (non négociables)

1. **AUCUN** bouton ni élément d'UI ajouté sur les nœuds producteurs de
   spectres. Tu ne touches PAS aux constructeurs de : `ThermoRawNode`,
   `BrukerBafNode`, `DataCollectionImportNode`, `DelimitedTextNode`,
   `TrimmerNode`, `PeakPickingNode`, `FKMDNode`, `CalibrationNode`,
   `MassCalculatorNode`, `SimpleXYPlotNode`, ni à aucun autre nœud, pour y
   ajouter une fonctionnalité d'export. C'est une décision produit explicite.
2. **Deux surfaces d'export, les deux obligatoires :**
   - **(a) Un nœud `MZMLExportNode`** : un sink (aucune sortie) sur lequel
     l'utilisateur **branche** les sorties spectrales à exporter (entrée
     unique multiplexée, acceptant plusieurs câbles qui finissent sur elle).
     Collecte via `wavesFromInput(this.inputs[0])`.
   - **(b) Une fenêtre globale "Export mzML"** (Dialog du menu principal) qui
     fait l'**inventaire** de toutes les sorties spectrales du graphe, affiche
     chaque flux avec ses métadonnées et le **tracking d'ontologies PSI-MS**
     (accessions des cvParams), permet de cocher plusieurs flux et d'exporter
     **un seul** fichier mzML multi-spectres.
3. **Tracking d'ontologies** : chaque flux exporté doit emporter dans le XML
   des `cvParam` PSI-MS exacts (accession + name) : type de tableau (m/z,
   intensité), précision, compression, ms level, scan time, title, software
   producteur, format de fichier source (si connu), étapes de data
   processing (si le nœud producteur est identifiable et mappé).
4. **L'encodage mzML se fait dans un kernel Rust WASM** appelé via
   `computePool.run(...)`. Pas de lib XML JS, pas de dépendance npm : le repo
   n'a que `ws` en dépendance backend et le front est en ES modules vanilla
   (d3 est vendored pour les plots). XML + espacement + base64 = Rust.
5. **Lisibilité UI** : le client a explicitement rejeté les textes minuscules
   (8–9 px). Règles : pas de texte SVG < 11px, pas de CSS < 0.85em, thème
   sombre existant (`#0b0e14` fond, palette du projet), lignes/clés lisible.

---

## 1. Contexte technique — contrats exacts (à re-vérifier sur la source avant écriture)

### Architecture
- `index.html` charge `./scripts/main.js` (`<script type="module">`).
- Tout le front est ESM. Modules : `scripts/`, nœuds dans `scripts/nodes/`,
  classes de base dans `scripts/core/`, util DOM dans `scripts/util.js`
  (`CE`, `stylize`), helpers dans `scripts/utils/`, flux dans
  `scripts/flow/`, app dans `scripts/app/`.

### Wave (`scripts/formats.js`)
- `class Wave` : champs `dims` (ex. `[n,2]` pour un XY ; `dims[0]` = nb de
  points), `core` (Float64Array **plat, non entrelacé** `[x0..xN, y0..yN]`),
  `metadata` (objet libre), `labels`.
- Constructeurs statiques : `Wave.fromCoordinates(x,y,metadata={},labels=["x","y"])`,
  `Wave.fromPairs(pairs,metadata,labels)`, `Wave.toPairs()`.
- Métadonnées typiques posées par l'import (nœuds `ThermoRawNode`,
  `BrukerBafNode`, `DataCollectionImportNode`) : `title`, `sourceName`,
  `sourceWave`, `sourceWaveId`, `scanNumber`, `rt`, `msLevel`. Les nœuds de
  transformation (`TrimmerNode`, `PeakPickingNode`, `FKMDNode`,
  `CalibrationNode`) publient des waves **dérivées** ; leur `metadata`
  conserve partiellement `title`/`sourceName`/`sourceWaveId`. L'inventaire
  doit donc reconstituer la chaîne d'ascendance via `sourceWaveId` →
  `sourceName` → node.title.

### Collecte multiplexée (`scripts/utils/index.js`)
- `export function wavesFromInput(input)` : promène le dernier étage de
  synapse `Map<parent, Array<Array<Wave>>>` et renvoie `{waves, skipped}`.
  C'est le seul endroit qui lit cette forme de profondeur 3. Utilise-le, ne
  réinvente pas la marche.

### Sockets (`scripts/socketTypes.js`)
- `export const SOCKET = {...}` avec des entrées `.WAVE`, `.FORMULA_COLLECTION`,
  etc. Vérifie le nom exact de la clé pour un spectre (`.WAVE` attendu).

### Classe de base Node (`scripts/core/index.js`)
- `Node` : constructeur `(title, inputs, outputs, origin, destinationFlow,
  position)`. `inputs`/`outputs` = tableaux (un slot = une sous-liste de
  sockets). DOM nœud = `this.DOMelt` ; les ancres d'entrée sont
  `.input.anchor` ; état persisté = `this.parameters` ; graph = `this.origin`
  ; `this.setStatus(status)` ; `this.title`.
- Contrat d'état : `serializeState()` → objet JSON-able ;
  `restoreState(state)`. Un nœud sans état propre hérite (le test
  `nodeState` marche sur la chaîne d'héritage).
- Sorties publiées via `this.outputs[i] = [...]` puis `this.resolveChildren()`.

### Menu / configuration
- `resources/config.js` : contient la config des menus ; un item de menu
  produit `dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title,
  type}}}))` (ex. `'Stoichiometric Analysis'` → type `stoichiometricAnalysis`).
- `scripts/nodes/index.js` : exports des classes de nœuds.
- `scripts/app/registerNodeTypes.js` : `NODE_CONSTRUCTORS` (Map type → classe)
  et enregistrement dans le graphe.
- `scripts/flow/MainFlowMenu.js` : construit les menus de création de nœuds
  depuis la config.
- `scripts/flow/MainMenu.js` + `scripts/app/App.js` : menu principal haut ;
  l'App écoute des `CustomEvent` nommés (pattern existant : `about()`,
  `notice()`) et ouvre des `Dialog` (`scripts/ui/Dialog.js`). C'est le patron
  à copier pour la fenêtre globale.

### Kernel Rust / WASM (`XOP/rust-extension/`)
- Crate wasm-bindgen (`Cargo.toml` ; `wasm-bindgen = 0.2.129`). Modules
  actuels : `lib.rs` (enregistrement des `#[wasm_bindgen]` fns), `thermo.rs`,
  `bruker.rs`, `trim.rs`, `fkmd.rs`. Pattern : lire des tableaux JS via
  `js_sys::Reflect`, allouer les sorties, renvoyer des objets JS simples ou
  des `Vec<u8>`/`Float64Array`.
- `scripts/kernelWorker.js` : dispatch par nom de kernel → fonction wasm
  (pattern voyant `"trimHistogram"`, `"trim"`, `"fkmd"`, `"addScalar"`,
  `"emCluster"`). Lis-le pour ajouter un kernel `mzmlEncode` sur le même chemin.
- `scripts/workerPool.js` : `computePool.run(kernelName, payload)` → Promise.
  Chaque worker charge le module wasm (le `pkg` précompilé existe dans
  `XOP/pkg` ; vérifie le path d'import dans kernelWorker). Les résultats
  traversent `postMessage` (cloneable ; pas besoin de `transferables`).
- Build : `wasm-pack build --release --target web` dans `XOP/rust-extension`
  → recompile `XOP/pkg`. Toolchain dispo : cargo, rustc, wasm32-unknown-unknown,
  wasm-pack. **Commettre le pkg recompilé** (l'app charge le pkg).

### Harness de tests (à respecter, scripts Node ESM sans runner)
- Les tests sont des fichiers `.mjs` lancés par `node`
  ex. `node scripts/matchingRules.test.mjs` ; ils impriment
  `N passed, M failed` et posent `process.exitCode = 1` en cas d'échec. Pas de
  framework ; TVP à la main (`ok()`, `test()`).
- `scripts/nodeSource.mjs` : liste explicite `NODE_SOURCE_FILES` de TOUS les
  fichiers contenant des classes de nœuds ; un fichier de classe de nœuds NON
  listé est invisible des tests d'état. Si tu crées
  `scripts/nodes/MZMLExportNode.js`, **ajoute-le à cette liste**.
- `scripts/nodeState.test.mjs` : vérifie que chaque classe de nœud a
  `serializeState`/`restoreState` (hérité accepté).
- `scripts/nodeWiring.test.mjs` : vérifie le câblage sockets d'un nœud
  (forme `inputs: [[...]], outputs: [[...]]` cohérente avec le constructeur).
- `scripts/sessionStore.test.mjs` : round-trip complet d'un nœud.
- Lance TOUJOURS ces tests avant de rendre : aucun nouveau test ne doit casser
  un existant. Ajoute des tests pour le module pur d'ontologie/inventaire
  (même style `.mjs`).
- Note : les fichiers du repo mêlent français (commentaires explicatifs) et
  anglais ; identifiants de code en anglais. CRLF dans certains fichiers.

---

## 2. Architecture retenue (validée)

```
┌─ producteur de spectres (ex. ThermoRaw → Trimmer) ─┐
│   node.outputs[0] = [Wave, Wave, ...]                │
└──────────────────────┬─────────────────────────────┘
                       │ (câbles ← branchés par l'utilisateur)
                       ▼
        ┌──────────────────────────────┐
        │   MZMLExportNode (sink)      │  ← surface (a)
        │   inputs: [SOCKET.WAVE]      │
        │   outputs: []                │
        │   collecte: wavesFromInput   │
        └──────┬───────────────────────┘
               │ "Exporter" → computePool.run("mzmlEncode", {...})
               ▼
        Blob UTF-8 → download (URL.createObjectURL)

        ┌──────────────────────────────┐
        │ Fenêtre globale "Export mzML"│  ← surface (b)
        │  inventaire via flow.nodeSet │
        │  tick + ontologies           │
        └──────┬───────────────────────┘
               │ même kernel, flux multiples
```

Composants à produire :
1. `XOP/rust-extension/src/mzml.rs` + enregistrement dans `lib.rs` +
   dispatch `mzmlEncode` dans `scripts/kernelWorker.js` (et `workerPool` si
   besoin). Export = **fichier mzML complet** (header + run + spectra), renvoyé
   en `Uint8Array` (base64 fait côté Rust pour les binaryDataArray).
2. `scripts/mzml/ontology.js` (ou `scripts/mzmlOntology.js`) : module PUR,
   sans DOM — tables de mapping (type de nœud / métadonnées → cvParams), et
   fonctions `spectraInventory(nodes)` / `streamsFromNode(node)` (pures,
   testables).
3. `scripts/nodes/MZMLExportNode.js` : le sink. UI accordéon : liste des waves
   branchées (titre, provenance, nb de points, scan/rt/msLevel), cases à
   cocher (activer/désactiver chaque flux), bouton **Exporter .mzML**, statut.
4. Fenêtre globale : méthode sur `App` (ex. `showMzmlExportDialog()`), branche
   depuis le menu principal via un `CustomEvent` ; `Dialog` listant
   l'inventaire des flux du graphe avec ontologies + multi-sélection + bouton
   d'export.


---

## 3. Kernel Rust `mzml` — spécification

### 3.1 Signature
```rust
#[wasm_bindgen]
pub fn mzml_encode(input: JsValue) -> Result<js_sys::Uint8Array, JsValue>
```
`input` (production JS) :
```js
{
  software: {name:"AttributorOnline", version:"…"},          // charge/authorship
  spectra: [
    {
      id:         "scan=123",          // nativeID mzML
      title:      "…",                 // libre, sinon généré
      msLevel:    1,                   // int
      scanTime:   {unit:"minute", value:1.23},    // OU absent ; minute = cv unit UO:0000031
      polarity:   "+"|"-"|null,        // cvParam MS:1000130/129 si connu
      count:      N,                   // nb de points (dims[0])
      x: Float64Array, y: Float64Array, // pas d'objets Wave dans le payload
      compression: "none"|"zlib",      // défaut "none"
      precision:  64,                  // défaut 64 (f64)
      centroid:   true,                // cvParam MS:1000127 vs MS:1000128
      source:     "Thermo"|"Bruker"|"Delimited"|null,  // → cvParam format source si connu
      process:    ["trimmer","peakPicking", ...] | null // → dataProcessing cvParams si mappé
    }, …
  ]
}
```

### 3.2 Sortie
Fichier **mzML 1.1.0** UTF-8 complet, retourné en `Uint8Array` (le worker le
clone, JS le remet en `Blob(["…"], {type:"application/x-mzml"})`, download via
`URL.createObjectURL` + `<a download>` fictif, libération de l'objet URL).

Structure XML minimale **valide** (schéma XSD mzML 1.1.0) :
```
<mzML xmlns="http://psi.hupo.org/ms/mzml" version="1.1.0" ...>
  <cvList count="2">
    <cv id="MS" fullName="Proteomics Standards Initiative Mass Spectrometry Ontology"
        version="4.1.…" URI="https://raw.githubusercontent.com/HUPO-PSI/psi-ms-CV/master/psi-ms.obo"/>
    <cv id="UO" fullName="Unit Ontology" URI="…/uo.obo"/>   <!-- si scan time unité -->
  </cvList>
  <fileDescription>
    <fileContent><cvParam cvRef="MS" accession="MS:1000580" name="mzML format"/></fileContent>
    <sourceFileList count="1">
      <sourceFile id="SF0" name="…" location="…">
        <!-- si source connue : MS:1000560 (source file type) + ex. MS:1000614 (Thermo RAW) -->
      </sourceFile>
    </sourceFileList>
  </fileDescription>
  <sampleList count="1"><sample id="sample1"><cvParam … name="sample name" si dispo/></sample></sampleList>
  <softwareList count="1">
    <software id="attributor" version="…"/>   <!-- name/cvParams : vérifier ce que le schéma exige -->
  </softwareList>
  <instrumentConfigurationList count="1">

### 3.3 Règles impératives (kernel)
- **base64 à la main** (aucune dépendance) sur les octets **little-endian**
  IEEE754 des tableaux (f64 par défaut). `encodedLength` = taille de la chaîne
  base64.
- **XML escaping** systématique dans Rust : `& < > " '` (pas de dépendance XML).
- Compression : `none` par défaut ; laisser un point d'extension `zlib` net
  (ne PAS ajouter de dépendance sans accord — `flate2` exigerait réseau au
  build ; livre `none` en défaut qui passe sans aucune nouvelle dépendance).
- **Ne pas écrire de données invalides** : si un spectre a un x non
  strictement croissant (ou un tableau vide), l'écarter et le signaler dans
  `diagnostics` (nom du flux), plutôt que produire un XML invalide.
- Les `Float64Array` du payload doivent devenir des `Vec<f64>` dans ton
  dispatch worker (regarde comment `trim.rs`/`fkmd.rs` lisent les tableaux JS
  avec `js_sys::Reflect` / `Float64Array::from`).
- Renvoyer `js_sys::Uint8Array::from(&bytes[..])` pour le fichier complet.

### 3.4 Dispatch / worker
- Ajoute un cas `"mzmlEncode"` dans le dispatch de `scripts/kernelWorker.js` :
  extrait `payload.spectra` (ne transfère que `{…, count, x, y}` utiles, pas
  les objets Wave entiers), appelle le wasm, renvoie `{bytes, diagnostics}`.
- Vérifie dans `scripts/workerPool.js` qu'aucune whitelist de kernels ne doit
  être étendue (si c'est le cas, ajoute `mzmlEncode`).
- Re-bind le pkg : `wasm-pack build --release --target web` puis vérifie que
  le path d'import actuel (ex. `../XOP/pkg/…`) charge bien la nouvelle fn.

---

## 4. Nœud `MZMLExportNode` (surface a)

### 4.1 Classe
```
scripts/nodes/MZMLExportNode.js
```
- `static menuTitle = "mzML Export"`
- `static socketTypes = { inputs: [SOCKET.WAVE], outputs: [] }`  ← sink
- Constructeur : `super(title, [[...]], [], origin, destinationFlow, position)`
  (regarde `TrimmerNode` (entrée wave) et `StoichiometricAnalysisNode` (sink,
  `super(title, [[],[]],[],…)`) pour la forme exacte).
- `this.parameters` : `{enabled:true, compression:"none", precision:64,
  fileName:""}` (persisté).
- `startResolve()` : `const {waves, skipped}=wavesFromInput(this.inputs[0])`
  ; stocke `this.inputWaves` ; `setStatus(waves.length?"resolved":"floating")`
  ; rend l'accordéon ; (optionnel) résout les enfants — il n'y en a pas (sink).
- `serializeState()/restoreState()` : parameters + onglets ouverts ; vérifie la
  chaîne héritée si tout est déjà dans `this.parameters`.
- Enregistrements (OBLIGATOIRES, 4 endroits) :
  1. `scripts/nodes/index.js` : `export {MZMLExportNode} from "./MZMLExportNode.js"`
  2. `scripts/app/registerNodeTypes.js` : entrée `"mzmlExport"` → classe dans
     `NODE_CONSTRUCTORS`
  3. `resources/config.js` : menu (groupe « Export » ou « File ») :
     `{'mzML Export':()=>dispatchEvent(new CustomEvent('createNode',
     {detail:{msg:{title:'mzML Export',type:'mzmlExport'}}}))}`
  4. `scripts/nodeSource.mjs` : ajouter `"nodes/MZMLExportNode.js"` à
     `NODE_SOURCE_FILES`.

### 4.2 UI (accordéon)
- Titre de l'input : « Wave outputs to export (multiplexed) ».
- Liste : chaque wave branchée → ligne avec :
  - case à cocher (activée par défaut),
  - `wave.metadata.title ?? wave.metadata.sourceName ?? wave.metadata.sourceWaveId ?? "wave n"`,
  - provenance : chaîne `sourceName → (node.title)` si reconstructible,
  - `dims[0]` (ou `toPairs().length`) points,
  - `scanNumber` / `rt` / `msLevel` si présents (joints par ` · `),
  - ligne grisée si case décrochée.
- Compteur : `N wave(s) · M sélectionnée(s)` et `skipped` (valeurs non-Wave
  branchées) signalées en diagnostic.
- Sélecteurs : compression (`none`), précision (`64`), champ `fileName`
  (défaut proposé `attributor.mzML`).
- Bouton **Exporter .mzML** : construit le payload, `computePool.run`,
  désactive le bouton + « Encodage… » pendant, puis Blob + download du fichier ;
  joue les `diagnostics` (badges, messages).
- Status pendant le run : `pending` puis `resolved`.

### 4.3 Extraction du payload
- Fonction pure (testable) : `buildMzmlRequest({software, waves, options})` →
  `{spectra:[…]}` qui ne garde de chaque wave que :
  `{id, title, msLevel, scanTime (depuis metadata.rt), polarity:null,
  count, x, y (Float64Array extraits du core), compression, precision,
  centroid:true, source: guessSource(metadata), process: null}`.
- `guessSource(metadata)` : règles simples (présence de `sourceName`, noms
  connus) → `"Thermo"|"Bruker"|"Delimited"|null`. Reste simple et documenté :
  la complétude ontologique vient du module d'ontologie (§6).

    <instrumentConfiguration id="IC0">…</instrumentConfiguration>
  </instrumentConfigurationList>
  <dataProcessingList count="1">
    <dataProcessing id="dp1">
      <processingMethod order="0" softwareRef="attributor">
        <!-- un cvParam par étape connue : mapping → voir §6. A minima MS:1000544? vérifie. -->
      </processingMethod>
    </dataProcessing>
  </dataProcessingList>
  <run id="run1" defaultInstrumentConfigurationRef="IC0">
    <spectrumList count="K">
      <spectrum index="i" id="spectrum=i" defaultArrayLength="N">
        <cvParam cvRef="MS" accession="MS:1000511" name="ms level" value="1"/>
        <cvParam cvRef="MS" accession="MS:1000127" name="centroid spectrum"/>   <!-- selon flux -->
        <cvParam cvRef="MS" accession="MS:1000796" name="spectrum title" value="…"/> <!-- vérifier -->
        <!-- scan time si dispo :
        <scanList count="1"><scan>
          <cvParam cvRef="MS" accession="MS:1000016" name="scan time" unitCvRef="UO"
                  unitAccession="UO:0000031" unitName="minute" value="…"/>
        </scan></scanList> -->
        <binaryDataArrayList count="2">
          <binaryDataArray encodedLength="…">
            <cvParam cvRef="MS" accession="MS:1000514" name="m/z array"/>
            <cvParam cvRef="MS" accession="MS:1000523" name="64-bit float"/>
            <cvParam cvRef="MS" accession="MS:1000576" name="no compression"/>
            <binary>base64(little-endian f64 …)</binary>
          </binaryDataArray>
          <binaryDataArray encodedLength="…">
            <cvParam cvRef="MS" accession="MS:1000515" name="intensity array"/>…
          </binaryDataArray>
        </binaryDataArrayList>
      </spectrum>
    </spectrumList>
  </run>
</mzML>
```


---

## 5. Fenêtre globale « Export mzML » (surface b)

### 5.1 Ouverture
- Item de menu principal (pattern `about`) : config/menu haut → `CustomEvent`
  (ex. `openExportMzmlDialog`) → méthode `App.showMzmlExportDialog()` qui ouvre
  un `Dialog` (`scripts/ui/Dialog.js`, lire son constructeur).
- La fenêtre n'appartient à aucun nœud : c'est un inventaire du graphe.

### 5.2 Inventaire
- `flow = attributor.channel.get("mainFlow")` ; itère `flow.nodeSet`.
- Pour chaque nœud, consomme raisonnablement les sorties publiées :
  - `node.outputs[i]` (peut être `[]`, `Array<Wave>`, ou un tableau mixte) —
    regarde les conventions de chaque type de nœud pour ne signaler que ce qui
    est effectivement des Waves,
  - pour chaque `Wave` : champs d'affichage + métadonnées + **ascendance**
    (`sourceWaveId` → retrouve le nœud qui l'a posée via un tableau interné).
- Ligne sélectionnable (checkbox) : `[source] node.title · wave.title ·
  N pts · MS{level} · t={rt}`.
- Colonne **Ontologies** : chips de cvParams recommandés (accession + name),
  dérivés du module d'ontologie ; catégories affichées : type de tableau,
  précision, compression, ms level, spectre, scan, traitement, format source.
- Règles produit :
  - plusieurs flux cochés → un seul mzML multi-spectres ;
  - un flux invalide (x non croissant, vide, 1D, non m/z) est affiché en
    warning et non sélectionnable, avec la raison ;
  - regroupement visuel par nœud producteur (folders pliables, style
    « re-inspection » du Matching Center).
- Boutons : **Tout sélectionner / Rien**, **Exporter .mzML** ; regroupe les
  flux par `runId`/source → un fichier par source ou un unique fichier (choisis
  la solution la plus simple et documente-la).

---

## 6. Tracking d'ontologies — module pur `scripts/mzmlOntology.js`

### 6.1 Contrat
- `export` de constantes CV (mapping nom → accession), ex. `MZML:"MS:1000580"`,
  `MZ_ARRAY:"MS:1000514"`, `INTENSITY_ARRAY:"MS:1000515"`, `FLOAT32:"MS:1000521"`,
  `FLOAT64:"MS:1000523"`, `NO_COMPRESSION:"MS:1000576"`, `ZLIB:"MS:1000574"`,
  `MS_LEVEL:"MS:1000511"`, `CENTROID:"MS:1000127"`, `PROFILE:"MS:1000128"`,
  `SCAN_TIME:"MS:1000016"`, `SPECTRUM_TITLE:"MS:1000796"`, … — **chaque
  accession doit être validée contre le fichier officiel** :
  `https://raw.githubusercontent.com/HUPO-PSI/psi-ms-CV/master/psi-ms.obo`
  (télécharge-le et parse les blocs `[Term]`, id + name). La table suivante
  liste les accessions ATTENDUES avec statut « à vérifier » quand douteux :

| Usage | Accession attendue | name attendu | Statut |
|---|---|---|---|
| format de fichier | MS:1000580 | mzML format | fiable |
| format mzML (cvList) | MS:1000584 | mzML | fiable |
| m/z array | MS:1000514 | m/z array | fiable |
| intensity array | MS:1000515 | intensity array | fiable |
| 32-bit float | MS:1000521 | 32-bit float | fiable |
| 64-bit float | MS:1000523 | 64-bit float | fiable |
| no compression | MS:1000576 | no compression | fiable |
| zlib compression | MS:1000574 | zlib compression | fiable |
| ms level | MS:1000511 | ms level | fiable |
| scan time | MS:1000016 | scan time | fiable |
| centroid spectrum | MS:1000127 | centroid spectrum | fiable |
| profile spectrum | MS:1000128 | profile spectrum | fiable |
| spectrum title | MS:1000796 | spectrum title | à vérifier |
| scan polarity + | MS:1000130 | positive scan | à vérifier |
| scan polarity − | MS:1000129 | negative scan | à vérifier |
| Thermo RAW format | MS:1000614 | Thermo RAW format | à vérifier |
| Bruker FID format | MS:1001286 | Bruker FID format | à vérifier |
| text file format | MS:1000566 | text file format | à vérifier |
| source file type | MS:1000560 | source file type | à vérifier |
| native spectrum id fmt | MS:1000767 | native spectrum identifier format | à vérifier |
| spectrum data processing | MS:1000544 | spectrum data processing | à vérifier |
| noise filtering | MS:1001486 | ... | à vérifier |
| intensity normalization | MS:1001487 | ... | à vérifier |
| peak picking | MS:1000035 | peak picking | vérifier name |
| unit UO minute | UO:0000031 | minute | fiable |
| software name | MS:1001456 | ... | à vérifier (autrement software sans cv) |

### 6.2 Mapping par nœud (règles simples, extensibles)
- `sourceFragment(nodeType, metadata)` : si l'ascendance a contacté un
  `ThermoRawNode` → `MS:1000614` ; `BrukerBafNode` → `MS:1001286` ;
  `DelimitedTextNode` → `MS:1000566`.
- `processParams(nodeTypesInChain)` : séquence d'étapes pour le
  `dataProcessing` — mappe AVANT d'écrire :
  `TrimmerNode → MS:1001486` (bruit) ou plus juste, `PeakPickingNode →
  MS:1000035` (peak picking), `FKMDNode → MS:1001511? (vérifier)`,
  `CalibrationNode → MS:1001880? (calibration — vérifier la bonne accession)`,
  Attribution/Stoichiometry NE SONT PAS des étapes de GÉNÉRATION de spectres :
  si la sortie provient de l'un d'eux, signale l'étrange et ne pose qu'un
  cvParam générique.
- Le module expose :
  - `cvParamsFor(chip)` → `[{cvRef,accession,name,value?,unit*}]`
  - `spectraInventory(nodes, interned)` → liste pure `{node, wave, meta,
    valid, reason, params[]}`
  - `classifyWave(wave)` → `"xy"|"1d"|"invalid"` + raison (x non croissant…)
  - `guessSource(wave.metadata)` (partagée avec le nœud).
- **Ne pas inventer d'accession** : toute valeur douteuse → vérifier dans le
  OBO, sinon `null` au lieu d'un faux cvParam.
---

## 7. Nœud / fenêtre — points de tests du projet à satisfaire

1. `node scripts/` → TOUS les `*.test.mjs` existants passent (aucune
   régression). En particulier :
   - `scripts/nodeState.test.mjs` (serialize/restore présent),
   - `scripts/nodeWiring.test.mjs` (forme sockets),
   - `scripts/sessionStore.test.mjs` (round-trip session avec un
     MZMLExportNode si il rentre dans le flux de test).
2. Nouveaux tests à ajouter (style `ok()`/`test()` du repo) :
   - `scripts/mzmlOntology.test.mjs` : mapping nœud→cvParams, classification
     des waves, inventaire, `guessSource`.
   - `scripts/mzmlExportRust.test.mjs` (optionnel, cité si tu écris un test
     Node qui compile en Rust ? non — c'est un test du JS : pendant dev tu
     vérifies le wasm à la main en servant le site).
3. **Validation du fichier produit** :
   - ouvre le `.mzML` dans un validateur : `xmllint --noout --schema
     mzml_1_1_0.xsd` (schéma : https://psidev.info/mzml_1_1_0.xsd), ou Python
     `pymzml`/`pyteomics` si dispo — au minimum XML bien formé + valeurs de
     spectre identiques au plot d'origine.
   - un spectre `x`/`y` doit se re-lire bit-à-bit (mêmes valeurs à 1e-9 près).
4. `node --check` sur chaque fichier JS modifié/créé.

---

## 8. Pitfalls et conventions (lus dans le code, à respecter)

- **Ne rien casser du contrat `nodeWiring`/`nodeState`** : chaque classe de
  nœud doit avoir son `serializeState`/`restoreState` (même hérité) et des
  sockets cohérents entre la déclaration statique et le constructeur.
- **Lisibilité** : le client a déjà rejeté des tailles 8–9 px dans un autre
  panneau. UI = pas de texte < 0.85em en CSS, pas de `<text>` SVG < 11px ;
  vérifier à zoom 100 %.
- **Respecter le thème sombre** (fond `#0b0e14`, accent cyan/ambre du projet,
  gris `#495162`). Ne pas blinder l'UI de couleurs ; chips discrets.
- **ESM strict** : imports avec extensions `.js`, `export ...`. `node --check`
  sur chaque fichier JS.
- **Windows / PowerShell** : chemins entre quotes simples ; un `&` en début de
  commande = invocation ; les tests qui « se terminent avec un code 1 » dans un
  terminal PowerShell ex. de package ne sont pas forcément des échecs — regarder
  le compte de sortie réel (`N passed, 0 failed`).
- **Commentaires** : le repo documente abondamment (français pour la
  justification, anglais pour les identifiants). Si tu écris, documente au
  même niveau — le code non commenté est un point de review.
- **Pas de boutons sur les nœuds producteurs** (rappel exigence #1). Le nœud
  mzML est le SEUL point d'export « par lien », la fenêtre le seul « par
  inventaire ».
- **Performances** : les tableaux peuvent être grands (10k+ points, plusieurs
  spectres) ; ne clone le `core` complet qu'à l'export, pas pour l'affichage ;
  afficher `dims[0]` sans recopier.
- **Erreurs kernel** : ramener `error`/`diagnostics` et les afficher (badge
  rouge), ne pas planter le graphe.
- **Session** : le nœud doit survivre au save/load (tests sessionStore) ;
  `fileName`, `compression`, `precision` et l'état « ouvert/fermé » de
  l'accordéon sont persistés ; la fenêtre globale, elle, est éphémère (dialog),
  mais son inventaire doit rester re-calculable à chaque ouverture (jamais de
  cache cassé après un resolve).

---

## 9. Checklist livrable

- [ ] `XOP/rust-extension/src/mzml.rs` : encodeur complet (escape XML, base64
      little-endian f64, structure mzML 1.1.0 valide, `none` compression en
      défaut) + enregistrement dans `lib.rs`.
- [ ] `scripts/kernelWorker.js` : dispatch `mzmlEncode` (+ éventuel
      `workerPool`) ; `wasm-pack build --release --target web` ; pkg committé.
- [ ] `scripts/mzmlOntology.js` : CV vérifiées + mapping + inventaire +
      `guessSource` + `classifyWave` ; tests `mzmlOntology.test.mjs`.
- [ ] `scripts/nodes/MZMLExportNode.js` + enregistrement (index/register/
      config/nodeSource).
- [ ] Fenêtre globale via `App.showMzmlExportDialog()` + `CustomEvent` menu.
- [ ] Tests existants : `node scripts/matchingRules.test.mjs`,
      `node scripts/binaryTests.test.mjs`, `node scripts/nodeState.test.mjs`,
      `node scripts/nodeWiring.test.mjs`, `node scripts/sessionStore.test.mjs`
      → 0 échec. Nouveaux tests écrits et verts.
- [ ] Validation manuelle d'un fichier généré (XML bien formé + schema mzML
      1.1.0 + valeurs identiques au plot).

FIN.