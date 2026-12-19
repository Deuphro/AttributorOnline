/* -------------------------------------------------------------------------
   demoData.mjs — CONTENT FOR THE INTERACTIVE GUIDED WALKTHROUGH.

   This module is the single source of truth for the demo pages: chapters,
   step explanations, annotations and the capture file names. It contains
   NO logic and NO Puppeteer — the actual screenshots (screenshots/*.png)
   are taken by hand in the running application and this text is authored
   to match exactly what each capture shows.

   Updating the text → run:  node FRONTPAGE/demo/generate.mjs
   ------------------------------------------------------------------------- */

export const hero={
    title:"Attributor Online — guided demo",
    intro:"A step-by-step tour of a typical session: pick a dataset (Delimited Text), detect its peaks, visualise the "+
        "spectrum, derive the F-KMD mass-defect view, then branch into formula Attribution — "+
        "with annotations that explain what is happening under the hood.",
    badges:[
        "Dataset: processed_07105a.txt",
        "15,073 m/z → intensity pairs",
        "6 nodes · 6 links",
        "Manual captures 1600 × 1000"
    ]
}

export const chapters=[
    {num:"I",title:"Explore the raw spectrum",sub:"Select a dataset · detect peaks · visualise"},
    {num:"II",title:"Derive the Kendrick mass scale",sub:"F-KMD mass-defect derivation"},
    {num:"III",title:"Attribute formulas to peaks",sub:"Branch the peak list · plan · attribute"},
    {num:"IV",title:"Wrap-up",sub:"The complete session pipeline"}
]

export const steps=[

    /* ==================================================================== */
    /* CHAPTER I — EXPLORE THE RAW SPECTRUM                                 */
    /* ==================================================================== */
    {
        id:"01",chapter:1,
        title:"Application home",
        file:"screenshots/01-home.png",
        text:`Attributor Online loads with the graph canvas in the middle and the side panels around it. This is where
            every session starts: the steps below add one node after another and wire them on this canvas, the way a
            real user would build a pipeline by hand.`,
        note:"Manual capture from the running application",
        callouts:[
            {x:36,y:3,dir:"S",text:"The node menus: Data · Operation · Display · Interfaces"},
            {x:2,y:26,dir:"E",text:"No node selected yet — this panel stays empty"},
            {x:57,y:52,dir:"N",text:"The flow canvas — every node of the session is built here"},
            {x:98,y:22,dir:"W",text:"Inspector — traces and readouts"}
        ],
        annotations:[
            "Nothing to load or configure before starting: the canvas, the node menus (Data / Operation / Display / Interfaces) and the side panels are all you need.",
            "The session object you see is empty on purpose — the demo builds the whole pipeline live, the same way a user would."
        ]
    },
    {
        id:"02",chapter:1,
        title:"Select the dataset — Delimited Text",
        file:"screenshots/02-delimited-text.png",
        text:`A « Delimited Text » node (Data menu) reads a two-column file: m/z and intensity, separated by a tab. The
            file <code>processed_07105a.txt</code> (15,073 lines in the 50 — 300 m/z window) is loaded from the project's
            test data folder. The node resolves and publishes the raw <em>XY wave</em> that the rest of the session works on.`,
        note:"processed_07105a.txt · 15,073 m/z → intensity pairs · 50–300 m/z window",
        callouts:[
            {x:48,y:38,dir:"E",text:"Delimited Text node — selected and resolved (green)"},
            {x:10,y:52,dir:"E",text:"Source panel: processed_07105a.txt — 15,073 lines, tab-separated"},
            {x:58,y:40,dir:"W",text:"Output anchor — the raw XY wave any node can consume"}
        ],
        annotations:[
            "The reader only accepts a strict two-column shape: the first column is the mass axis, the second the intensity. Anything else is reported as an import error instead of being guessed.",
            "A <em>Delimited Text</em> import is the lightest way to start a session — no calibration or translation step is needed before peak picking."
        ]
    },
    {
        id:"03",chapter:1,
        title:"Peak Picking — detect the peaks",
        file:"screenshots/03-peak-picking.png",
        text:`A « Peak Picking » node (Operation menu) receives the source wave and computes the persistence
            (birth/death) of every component of the staircase. The left panel diagram shows these birth/death pairs,
            and the classification frontier draws the threshold.`,
        note:"8,377 peaks retained over 15,073 pairs · default settings",
        callouts:[
            {x:62,y:28,dir:"N",text:"Peak Picking — walks the staircase and keeps the components that survive"},
            {x:9,y:30,dir:"E",text:"Persistence diagram: birth/death of each component"},
            {x:52,y:62,dir:"S",text:"8,377 peaks retained · the rest is baseline / noise"},
            {x:72,y:46,dir:"W",text:"Output — a clean XY wave, the exact peak list used in Chapter 3"}
        ],
        annotations:[
            "Peaks are not chosen by a fixed intensity cut: the persistence diagram keeps the components that survive long enough, which is robust to baseline and noise.",
            "The output is a new stripped-down <em>XY wave</em> — exactly the peak list that the Attribution node will work on in Chapter 3."
        ]
    },
    {
        id:"04",chapter:1,
        title:"Visualise — XY Plot of the spectrum",
        file:"screenshots/04-xy-plot.png",
        text:`The central window of the « XY plot » node (Display menu) shows the full spectrum (blue trace) with the
            peaks retained by Peak Picking on top (red trace). The right inspector lists the traces, their colour and
            their display options (WebGL for dense point clouds, SVG for interactive traces).`,
        note:"Traces: processed_07105a (15,073 pts) · retained peaks (8,377 pts)",
        callouts:[
            {x:28,y:40,dir:"N",text:"Full spectrum — 15,073 points (blue)"},
            {x:58,y:62,dir:"W",text:"Retained peaks overlaid on top (red, 8,377 points)"},
            {x:90,y:22,dir:"W",text:"Trace inspector — colour, point count, renderer (WebGL / SVG)"}
        ],
        annotations:[
            "Chapter 1 is complete: data selected, peaks detected, spectrum visualised. The session now starts a second branch with a Kendrick mass-defect derivation."
        ]
    },

    /* ==================================================================== */
    /* CHAPTER II — DERIVE THE KENDRICK MASS SCALE                          */
    /* ==================================================================== */
    {
        id:"05",chapter:2,
        title:"Derive — F-KMD (Kendrick mass defect)",
        file:"screenshots/05-fkmd.png",
        text:`An « FKMD » node (Operation menu) rescales the spectrum around a reference m/z obtained from the typed
            formula. Here the reference is CH2 (typing triggers live parsing; the kernel is fed on resolve). The
            output is the Kendrick transform of the input wave — wired here to a dedicated « F-KMD plot » so the
            result is immediately visible.`,
        note:"Reference CH2 · m/z 14.01565006446 · 15,073 points → F-KMD plot",
        callouts:[
            {x:50,y:28,dir:"N",text:"FKMD node — rescales the spectrum around the reference m/z"},
            {x:9,y:35,dir:"E",text:"Reference typed in chemistry notation: CH2 → m/z 14.01565006446"},
            {x:76,y:40,dir:"W",text:"The output is wired to its own XY plot so the transform stays visible"}
        ],
        annotations:[
            "The transform divides each m/z by the reference then multiplies by its rounded value: X′ = X·round(m<sub>ref</sub>)/m<sub>ref</sub>, and the <em>defect</em> Y′ = X′ − round(X′). Homologous series (Δ CH2 = 14.01565) line up on the same defect.",
            "The formula is typed in <em>chemistry notation</em> (e.g. CH2 or C6H12O6 [H+]) — the same grammar the whole application shares, so the node and the kernel never disagree on what a formula is."
        ]
    },
    {
        id:"05b",chapter:2,
        title:"F-KMD dialogue — the mass-defect view",
        file:"screenshots/05-fkmd-dialog.png",
        text:`The « F-KMD plot » dialog shows what the derivation changed. The axis of the Kendrick mass scale is now
            the reference CH2 (nominal 14.01565), and the <em>defect</em> Δ = X′ − round(X′) is plotted vertically —
            homologous series collapse onto the same horizontal level.`,
        note:"15,073 transformed points · trace « F-KMD plot »",
        callouts:[
            {x:20,y:44,dir:"E",text:"Y-axis — the mass defect: Δ = X′ − round(X′)"},
            {x:54,y:92,dir:"N",text:"X-axis — Kendrick mass scale (reference CH2)"},
            {x:66,y:28,dir:"W",text:"Homologous series share the same defect — they line up"}
        ],
        annotations:[
            "The Y axis is not the intensity: it is the mass defect of the Kendrick-scaled m/z. A homologous series (CH2 steps, 14.01565) shares the same defect, which is exactly what F-KMD makes visible.",
            "Nothing is recomputed for display: the dialog simply opens the product wave the FKMD node already published — the same XY wave any downstream node would receive."
        ]
    },

    /* ==================================================================== */
    /* CHAPTER III — ATTRIBUTE FORMULAS TO PEAKS                            */
    /* ==================================================================== */
    {
        id:"06",chapter:3,
        title:"Branch — Attribution of the peak list",
        file:"screenshots/06-attribution.png",
        text:`An « Attribution » node (Operation menu) is wired to the picked peaks. Its two inputs accept XY waves
            and formula collections (patterns). Left empty here, the pattern input lets the node propose its own
            formula plan — the default combining groups CH2/NH/O/C with [H+] ionisation — and attributes each peak
            inside the tolerance.`,
        note:"536 formula(s) covering 536 peaks · 10 ppm window · groups: CH2, NH, O, C",
        callouts:[
            {x:68,y:50,dir:"N",text:"Attribution — proposes its own plan when no pattern is fed in"},
            {x:44,y:55,dir:"W",text:"Cable from Peak Picking — the peak list is the only input it needs"},
            {x:6,y:38,dir:"E",text:"Readout — 536 formulas · 8,377 peaks walked · 10 ppm"}
        ],
        annotations:[
            "Multi-branch flows are the norm: Chapter 2 kept an F-KMD branch while the peak list branches into the Attribution node — nothing is duplicated, each node publishes its own products.",
            "The result is a <em>FormulaCollection</em> on the output anchors: one carries the attributed formulas, the other a forest view for homologous series."
        ]
    },
    {
        id:"06b",chapter:3,
        title:"The attribution readout, close-up",
        file:"screenshots/06-attribution-accordion.png",
        text:`Selecting the node reveals its accordion in the side panel: the plan (groups, ionisation, charge), the
            tolerance window, and the readout of the last resolve — how many peaks were matched inside the 10 ppm
            window and how many formulas were kept per peak.`,
        note:"readout: 536 formula(s), 536/8,377 peaks covered",
        callouts:[
            {x:30,y:22,dir:"W",text:"Combining bricks: CH2 · NH · O · C"},
            {x:46,y:50,dir:"W",text:"Tolerance 10 ppm · matches per peak 3"},
            {x:44,y:86,dir:"N",text:"Readout — 536 formulas kept · in-window coverage"}
        ],
        annotations:[
            "The Attribution node does not consume the spectrum, only the <em>peak list</em>: 8,377 retained peaks in, formulas out. The raw 15,073-point intensity trace would only slow the sieve down.",
            "Every number in this panel is a <em>reading</em> of the resolved state — nothing is stored twice, so the panel can never disagree with the published FormulaCollection."
        ]
    },
    {
        id:"06c",chapter:3,
        title:"The attribution forest dialog",
        file:"screenshots/06-attribution-forest.png",
        text:`The Attribution node also exposes a <em>forest</em>: the peak list is walked with the forest's brick set
            (default CH2) and every pair of peaks whose mass gap matches a brick is joined — homologous series show
            up as linked chains in the network shown in the central dialog.`,
        note:"peak-vertices strung into homologous chains by the CH2 brick (Δ = 14.01565)",
        callouts:[
            {x:52,y:40,dir:"N",text:"Each dot is a detected peak (a vertex)"},
            {x:30,y:64,dir:"W",text:"Edges join peaks whose mass gap matches a brick — CH2, Δ = 14.01565"},
            {x:70,y:18,dir:"W",text:"Series roots are highlighted — homologs hang below"}
        ],
        annotations:[
            "Each vertex is a detected peak; each edge is a mass gap matching a brick (default CH2 = 14.01565). The network is the shortcut between \"a list of formulas\" and \"see the series that the chemistry is made of\".",
            "Both results coexist: the FormulaCollection on the outputs feeds downstream nodes, while this dialog is a pure <em>reading</em> — nothing is recomputed for display."
        ]
    },

    /* ==================================================================== */
    /* CHAPTER IV — WRAP-UP                                                 */
    /* ==================================================================== */
    {
        id:"07",chapter:4,
        title:"The full session pipeline",
        file:"screenshots/07-full-pipeline.png",
        text:`The session is complete: the Delimited Text source feeds the Peak Picking node and the F-KMD derivation;
            the first XY plot shows spectrum + peaks, the second XY plot shows the Kendrick mass defect; and the
            Attribution node consumes the peak list. Everything is wired on the same canvas, every accordion follows
            the selected node.`,
        note:"6 cable(s) laid · 6 nodes on the canvas",
        callouts:[
            {x:9,y:24,dir:"E",text:"Delimited Text — the dataset (the source)"},
            {x:34,y:18,dir:"S",text:"Peak picking → first XY plot + Attribution"},
            {x:30,y:82,dir:"N",text:"FKMD → its own F-KMD XY plot"},
            {x:82,y:45,dir:"W",text:"Attribution — consumes the peak list, not the spectrum"}
        ],
        annotations:[
            "Every window is folded back to its title bar so the whole flow fits in one view — this is what the saved session looks like.",
            "Nothing here was hand-arranged in a saved file: each node keeps its own parameters, and the cables are the only thing that ties the pipeline together."
        ]
    }
]
