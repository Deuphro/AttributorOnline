const defaultMenu={
    mainMenu:{
        File:{
            "New session":(e)=>{dispatchEvent(new CustomEvent('newSession',{detail:{msg:""}}))},
              "Save (local)":(e)=>{dispatchEvent(new CustomEvent('saveLocalSession',{detail:{msg:""}}))},
              "Open local copy":(e)=>{dispatchEvent(new CustomEvent('openLocalSession',{detail:{msg:""}}))},
              hr:{},
              //these two were labelled "flow" and always were about the whole
              //session: the graph, its settings, the loaded data, the panel
              //layout. The label was the only thing out of date.
              "Import session":(e)=>{dispatchEvent(new CustomEvent('importSession',{detail:{msg:{format:"json",source:"file"}}}))},
              "Export session":(e)=>{dispatchEvent(new CustomEvent('exportSession',{detail:{msg:{format:"json",target:"file"}}}))},
        },
        Edit:{
            Undo:(e)=>{dispatchEvent(new CustomEvent('undo',{detail:{msg:""}}))},
            Redo:(e)=>{dispatchEvent(new CustomEvent('redo',{detail:{msg:""}}))}
        },
        Data:{
            Load:{
                //JSON:(e)=>{},
                "Delimited Text":(e)=>{dispatchEvent(new CustomEvent('importDelimitedText',{detail:{msg:""}}))},
                "Thermo .raw":(e)=>{dispatchEvent(new CustomEvent('importThermoRaw',{detail:{msg:""}}))},
                "Bruker .d (BAF)":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Bruker .d (BAF)',type:'brukerBaf'}}}))},
                "Data collection import":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Data collection import',type:'dataCollectionImport'}}}))},
            },
            hr:{},
            //Le sous-menu d'export: la fenêtre globale inventorie toutes les
            //sorties spectrales et écrit UN mzML multi-spectres. L'export par
            //lien vit sur le nœud « mzML export node » du menu du graphe, jamais
            //sur un nœud producteur.
            "Export":{
                "Export mzML (all streams)...":(e)=>{dispatchEvent(new CustomEvent('openMzmlExport',{detail:{msg:""}}))}
            },
            hr:{},
            'Use msConvert':(e)=>{dispatchEvent(new CustomEvent('msConvert',{detail:{msg:""}}))}
        },
        View:{
            Reset:{},
            Expose:{}
        },
        About:(e)=>{dispatchEvent(new CustomEvent('about',{detail:{msg:""}}))}
    },
    mainFlowMenu:{
        "Data":{
            "Delimited text":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Delimited text',type:'delimitedText'}}}))},
            "Thermo .raw file":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Thermo .raw file',type:'thermoRaw'}}}))},
            "Bruker .d (BAF)":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Bruker .d (BAF)',type:'brukerBaf'}}}))},
            "mzML file":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'mzML file',type:'mzmlImport'}}}))},
            "Data collection import":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Data collection import',type:'dataCollectionImport'}}}))},
            hr:{},
            //Le nœud SINK: on branche des sorties spectrales dessus pour les exporter.
            "mzML export node":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'mzML Export',type:'mzmlExport'}}}))},
        },
        "Operation":{
            "Trimmer":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Trimmer',type:'trimmer'}}}))},
            //One entry for the two stages: the persistence classifier and the
            //anti-radio width filter answer ONE question - which points are
            //peaks - and asking for it took three cables when they were separate
            //nodes. The kernels stay in their own files; only the node merged.
            "Peak picking":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Peak picking',type:'peakPicking'}}}))},
            //Calibration: fits error surface from FormulaCollection errorPpm (m/z × intensity)
            //Applies correction to XY spectra. Uses pre-computed errors from AttributionNode.
            "Calibration":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Calibration',type:'calibration'}}}))},
            //Hough Transform: accumulates every pair of peaks into a
            //(slope, intercept) surface. Multiplexed input, one grid output.
            "Hough Transform":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Hough Transform',type:'houghTransform'}}}))},
            //Chromatography: multiplex scans -> [m/z × axis] ion map + Hoshen–Kopelman islands
            //(one peak spectrum per island, ready for Attribution). The presenter draws the
            //annotated chromatogram from those peaks and the Attribution collections.
            "Chromatogram":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Chromatogram',type:'chromato'}}}))},
            "Chromatogram presenter":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Chromatogram presenter',type:'chromatoPresenter'}}}))},
        },
        "Display":{
            "Simple XY plot":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Simple XY plot',type:'simpleXYPlot'}}}))},
            //Agnostic comparison: multiplexed XY waves, common X range and
            //rebin grid, normalised profiles, barycentric projection, PCA and
            //ACH / EM-GMM clustering.
            "Agnostic comparison":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Agnostic comparison',type:'agnosticComparison'}}}))},
            "F-KMD":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'F-KMD',type:'fkmd'}}}))},
            //Sankey: masses of a formula collection flowing into the
            //groups of elements they contain.
            "Sankey":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Sankey',type:'sankey'}}}))},
        },
        /*"Random and test":{
            "Random simple":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Random',type:'random'}}}))},
            "Random with accordion":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Random with accordion',type:'randomAccordion'}}}))},
            "Random with accordion and graph":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Random with accordion and graph',type:'randomAccordionGraph'}}}))},
            "Right accordion with graph":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Right accordion with graph',type:'rightAccordionGraph'}}}))},
        },*/
        
        "Chemistry":{
            //The reader, not a producer: it consumes collections of Formula from
            //any number of parents on ONE input, and shows them.
            "Formula collections":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Formula collections',type:'formulaCollection'}}}))},
            //The producer: it takes ANY number of XY waves on ONE input and
            //renders ONE attribution list per wave. It is a menu entry of its own
            //rather than a mode of the reader above, because it does not read
            //Formula: it MAKES them, from a sieve over isotopic and adduct
            //masses. Folding it into the reader would have meant a node that is
            //one thing or the other depending on which cable arrived.
            "Attribution":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Attribution',type:'attribution'}}}))},
            "Isotopic mask":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Isotopic mask',type:'isotopicMask'}}}))},
            //The future matching referee: multiplexed Formula Collections in, no
            //output yet — it lists the sources and the marriage candidates.
            "Matching center":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Matching center',type:'matchingCenter'}}}))},
            "Stoichiometric Analysis":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Stoichiometric Analysis',type:'stoichiometricAnalysis'}}}))}
        },
        "Flow":{
            Resolve:(e)=>{dispatchEvent(new CustomEvent('resolveFlow',{detail:{msg:""}}))},
            "Force resolve":(e)=>{dispatchEvent(new CustomEvent('forceResolveFlow',{detail:{msg:""}}))},
            //forget every node the user placed by hand and lay the whole flow
            //out again: no overlap, shortest drawing, fewest crossed cables
            "Arrange nodes":(e)=>{dispatchEvent(new CustomEvent('arrangeFlow',{detail:{msg:""}}))},
            hr:{},
            /* La sélection multiple: un clic nu ne garde qu'un nœud, Ctrl/Cmd
               en ajoute un, et un glissement emporte tout le groupe. "Select
               all" est un raccourci pour le cas où la boîte de sélection
               n'existe pas encore — il n'y en a pas. */
            "Select all":(e)=>{dispatchEvent(new CustomEvent('selectAllNodes',{detail:{msg:""}}))},
            "Clear selection":(e)=>{dispatchEvent(new CustomEvent('clearNodeSelection',{detail:{msg:""}}))},
            hr:{},
            /* Le FLUX ENTIER, sans ses données: la forme du graphe et ses
               réglages, à rouvrir avec un autre fichier ou à partager. Le
               fichier complet - données comprises - reste File > "Export
               session". */
            "Export flow (without data)...":(e)=>{dispatchEvent(new CustomEvent('exportFlow',{detail:{msg:""}}))},
            "Import flow...":(e)=>{dispatchEvent(new CustomEvent('importFlow',{detail:{msg:""}}))},
            hr:{},
            /* Un patron, c'est une FORME réutilisable: les nœuds avec leurs
               réglages, sans les données. Le nom est demandé parce qu'un
               patron sans nom ne se retrouve pas — et parce que ce menu ne
               peut pas lister des noms qu'il ne connaît pas encore. */
            "Save selection as pattern...":(e)=>{
                const name=prompt("Name for this pattern:","pattern")
                if(name&&name.trim()){
                    dispatchEvent(new CustomEvent('copySelectionAsPattern',{detail:{msg:{name:name.trim()}}}))
                }
            },
            "Paste pattern...":(e)=>{
                /* La liste est lue sur l'App, qui est la seule chose qui
                   detient les patrons. Un menu bâti depuis config.js est un
                   arbre statique: il ne peut pas faire pousser une entrée par
                   patron sans devenir une seconde liste, qui dérive. */
                const patterns=[...(globalThis.Attributor?.patterns?.keys()??[])]
                if(patterns.length===0){
                    alert("No pattern saved yet. Select some nodes, then \"Save selection as pattern...\".")
                    return
                }
                const name=prompt(`Paste which pattern?\n\n${patterns.join("\n")}`,patterns[0])
                if(name&&name.trim()){
                    dispatchEvent(new CustomEvent('pastePattern',{detail:{msg:{name:name.trim()}}}))
                }
            }
        },
        "Tools":{
            "Chat":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Chat',type:'chat'}}}))},
            "Mass Calculator":()=>{dispatchEvent(new CustomEvent('createNode',{detail:{msg:{title:'Mass Calculator',type:'massCalculator'}}}))}
        },
    }
}

export {defaultMenu}