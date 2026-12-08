/* -------------------------------------------------------------------------
   scripts/mzmlParse.js — MODULE PUR (aucun DOM, aucun import).

   Lecture d'un fichier mzML en deux étages, pour qu'il n'y ait qu'UNE seule
   implémentation du décodage numérique (la partie la plus sujette aux écarts
   d'endianness et d'arrondi) :

    1. `parseMzmlRaw(text)` — scan XML minimal + métadonnées + base64. Aucune
       décision de décodage ici : chaque <binary> devient des octets BRUTS
       (comprimés ou non) avec des drapeaux. C'est EXACTEMENT le contrat que
       renvoie le noyau Rust `mzml_parse` (XOP/rust-extension/src/mzml_parse.rs),
       et scripts/mzmlParseParity.test.mjs les compare octet à octet, drapeau à
       drapeau. Les deux fichiers sont les deux implémentations du même SPEC,
       écrites au même ordre d'étapes.

    2. `finishSpectra(raw, ctx)` — inflate zlib si nécessaire puis décode m/z
       et intensité en Float64Array. Cette étape vit UNIQUEMENT ici : un
       décodeur Rust aurait dérivé du JS sans garde-fou. Le worker importe ce
       module (il importe déjà des modules partagés) et le nœud ne reçoit que
       le contrat plat final.

   SPÉC DES ÉTAPES COMMUNES AUX DEUX IMPLÉMENTATIONS (à ne pas changer d'un
   seul côté) :
   - Noms d'éléments : le préfixe d'espace de noms est ignoré (`ns:spectrum`).
   - Un cvParam rencontré N'IMPORTE OÙ sous un <spectrum> alimente la liste du
     spectre (le scan start time vit dans <scanList>/<scan> — c'est un
     descendant, pas un fils direct). Un cvParam dont le parent IMMÉDIAT est un
     <binaryDataArray> alimente aussi la liste de ce tableau.
   - Valeurs : les cinq entités nommées XML (&amp; &lt; &gt; &quot; &apos;)
     sont décodées dans les valeurs d'attributs, jamais dans le texte des
     <binary> (qui n'en contient pas par schéma).
   - Entiers : parse STRICT (signe, chiffres seulement, i64). `index="1x"` ou
     `defaultArrayLength=""` ne donne PAS 1 par préfixe.
   - Flottants : regex stricte (l'hex, `Infinity`, `NaN` sont refusés).
   - base64 : pad requis (longueur%4==0), espacements ASCII ignorés, tout
     caractère hors alphabet -> erreur (bytes=null).
   - msLevel : valeur numérique, mais 0/absent -> 1 (comportement DOM
     d'origine conservé).
   - Le scan est tolérant : un XML mal formé produit un résultat déterministe
     (pile de fermeture aveugle) plutôt qu'une exception. Les deux côtés font
     EXACTEMENT la même chose.
   ------------------------------------------------------------------------- */

/* ---- helpers partagés --------------------------------------------------- */

const ASCII_WS_RE = /[ \t\n\r\f\v]/g

function isAsciiSpace(ch){
    return ch===" "||ch==="\t"||ch==="\n"||ch==="\r"||ch==="\f"||ch==="\v"
}

function trimAscii(text){
    return String(text).replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g,"")
}

function decodeEntities(text){
    return String(text).replace(/&(amp|lt|gt|quot|apos);/g,(match,entity)=>{
        switch(entity){
            case "amp": return "&"
            case "lt": return "<"
            case "gt": return ">"
            case "quot": return "\""
            case "apos": return "'"
            default: return match
        }
    })
}

/* Entier strict : signe puis chiffres seulement, borné i64. JS et Rust
   donnent la même f64 même au-delà de 2^53 (arrondi IEEE754 identique). */
function parseIntStrict(text){
    const s=trimAscii(String(text))
    if(!/^[+-]?\d+$/.test(s)) return NaN
    const big=BigInt(s)
    if(big>9223372036854775807n||big<-9223372036854775808n) return NaN
    return Number(big)
}

/* Flottant strict : refuse hex/Infinity/NaN, accepte 1, 1.5, .5, 1e3, 1.5e-3. */
function parseFloatStrict(text){
    const s=trimAscii(String(text))
    if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return NaN
    const value=Number(s)
    return Number.isFinite(value)?value:NaN
}

/* Base64 strict (RFC4648 avec pad). Étrangetés refusées -> null, jamais un
   paquet-lettre tronqué. Les deux côtés (Rust/JS) font ce refus exact. */
function base64Decode(text){
    const s=String(text).replace(ASCII_WS_RE,"")
    const length=s.length
    if(length===0) return new Uint8Array(0)
    if(length%4!==0) return null
    const eq=s.indexOf("=")
    if(eq!==-1){
        for(let k=eq;k<length;k++) if(s[k]!=="=") return null
        if(length-eq>2) return null
    }
    const value=ch=>{
        const code=ch.charCodeAt(0)
        if(code>=65&&code<=90) return code-65
        if(code>=97&&code<=122) return code-97+26
        if(code>=48&&code<=57) return code-48+52
        if(code===43) return 62
        if(code===47) return 63
        if(code===61) return -1
        return -2
    }
    const out=[]
    for(let i=0;i<length;i+=4){
        const a=value(s[i]),b=value(s[i+1]),c=value(s[i+2]),d=value(s[i+3])
        if(a<0||b<0||c<-1||d<-1) return null
        if(c===-1){
            if(d!==-1||i+4!==length) return null
            const n=(a<<18)|(b<<12)
            out.push((n>>16)&0xff)
        }else if(d===-1){
            if(i+4!==length) return null
            const n=(a<<18)|(b<<12)|(c<<6)
            out.push((n>>16)&0xff,(n>>8)&0xff)
        }else{
            const n=(a<<18)|(b<<12)|(c<<6)|d
            out.push((n>>16)&0xff,(n>>8)&0xff,n&0xff)
        }
    }
    return Uint8Array.from(out)
}

/* ---- scan XML ----------------------------------------------------------- */

/* Le local-name ignore le préfixe d'espace de noms. */
function localName(rawName){
    const colon=rawName.lastIndexOf(":")
    return colon===-1?rawName:rawName.slice(colon+1)
}

function parseAttributesBody(body,nameEnd){
    return nameEnd===-1?"":body.slice(nameEnd+1)
}

function parseAttributes(text,attrs){
    let i=0
    const n=text.length
    while(i<n){
        while(i<n&&isAsciiSpace(text[i])) i++
        if(i>=n) break
        const nameStart=i
        while(i<n&&text[i]!=="="&&!isAsciiSpace(text[i])) i++
        const name=text.slice(nameStart,i)
        while(i<n&&isAsciiSpace(text[i])) i++
        let value=""
        if(i<n&&text[i]==="="){
            i++
            while(i<n&&isAsciiSpace(text[i])) i++
            if(i<n&&(text[i]==="\""||text[i]==="'")){
                const quote=text[i]
                i++
                const valueStart=i
                while(i<n&&text[i]!==quote) i++
                value=text.slice(valueStart,i)
                if(i<n) i++
            }else{
                const valueStart=i
                while(i<n&&!isAsciiSpace(text[i])) i++
                value=text.slice(valueStart,i)
            }
        }
        if(name) attrs[decodeEntities(name)]=decodeEntities(value)
    }
}

function scanNumberFrom(attrs,index){
    const id=String(attrs.id??"")
    const match=/scan=(\d+)/.exec(id)
    if(match){
        const parsed=parseIntStrict(match[1])
        if(Number.isFinite(parsed)) return parsed
    }
    const indexAttr=parseIntStrict(attrs.index??"")
    if(Number.isFinite(indexAttr)) return indexAttr+1
    return index+1
}

function defaultArrayLengthFrom(attrs){
    const parsed=parseIntStrict(attrs.defaultArrayLength??"")
    return Number.isFinite(parsed)&&parsed!==0?parsed:0
}

function firstParam(params,accession){
    return params.find(param=>param.accession===accession)??null
}

function hasParam(params,accession){
    return params.some(param=>param.accession===accession)
}

/* Priorité fixe f32, f64, i32, i64 — la même que l'ancien `arrayLayout` DOM
   (premier `hasParam` gagnant), pour que les deux côtés tranchent pareil même
   sur une déclaration invalide à double précision. */
function firstDataType(params){
    for(const accession of ["MS:1000521","MS:1000523","MS:1000519","MS:1000522"]){
        if(hasParam(params,accession)){
            return accession==="MS:1000521"?"f32"
                :accession==="MS:1000523"?"f64"
                :accession==="MS:1000519"?"i32":"i64"
        }
    }
    return null
}

function closestSpectrum(stack){
    for(let k=stack.length-1;k>=0;k--){
        if(stack[k].spectrum) return stack[k]
    }
    return null
}

export function parseMzmlRaw(text){
    if(typeof text!=="string"){
        throw new Error(`mzML payload must be text (got ${typeof text})`)
    }
    const root={spectra:[],problems:[]}
    const stack=[]
    const n=text.length
    let i=0
    while(i<n){
        const lt=text.indexOf("<",i)
        if(lt===-1) break
        /* Texte : seule la couche <binary> le retient ; la base64 n'a jamais
           de '<', donc cette tranche EST le contenu du <binary>. */
        if(lt>i&&stack.length&&stack[stack.length-1].name==="binary"){
            stack[stack.length-1].text+=text.slice(i,lt)
        }
        if(text.startsWith("<!--",lt)){
            const end=text.indexOf("-->",lt+4)
            i=end===-1?n:end+3
            continue
        }
        if(text.startsWith("<?",lt)){
            const end=text.indexOf("?>",lt+2)
            i=end===-1?n:end+2
            continue
        }
        if(text.startsWith("<![CDATA[",lt)){
            const end=text.indexOf("]]>",lt+9)
            i=end===-1?n:end+3
            continue
        }
        if(text.startsWith("<!",lt)){
            /* DOCTYPE : sauter jusqu'au '>' hors du sous-ensemble interne. */
            let depth=0
            let j=lt+2
            for(;j<n;j++){
                const ch=text[j]
                if(ch==="[") depth++
                else if(ch==="]"&&depth>0) depth--
                else if(ch===">"&&depth===0) break
            }
            i=j===n?n:j+1
            continue
        }
        const gt=text.indexOf(">",lt+1)
        if(gt===-1) break
        let body=text.slice(lt+1,gt)
        i=gt+1
        let isClose=false
        if(body.startsWith("/")){
            isClose=true
            body=body.slice(1)
        }
        let selfClose=false
        if(body.endsWith("/")){
            selfClose=true
            body=body.slice(0,-1)
        }
        body=trimAscii(body)
        const nameEnd=body.search(/[\s]/)
        const name=localName(nameEnd===-1?body:body.slice(0,nameEnd))

        if(isClose){
            const top=stack.pop()
            if(top&&top.name==="binary"&&stack.length>0){
                const entry=stack[stack.length-1]
                if(entry&&entry.name==="binaryDataArray"){
                    entry.array.binaryText=top.text
                }
            }
            continue
        }

        if(name==="spectrum"){
            const attrs={}
            parseAttributes(parseAttributesBody(body,nameEnd),attrs)
            const spectrum={
                index:root.spectra.length,
                scanNumber:scanNumberFrom(attrs,root.spectra.length),
                msLevel:1,
                title:null,
                rt:null,
                polarity:null,
                defaultArrayLength:defaultArrayLengthFrom(attrs),
                cvParams:[],
                binaryArrays:[]
            }
            root.spectra.push(spectrum)
            if(!selfClose) stack.push({name:"spectrum",spectrum})
            continue
        }

        /* Pas de conteneur utile ? On entretient la pile pour la forme. */
        const enclosing=closestSpectrum(stack)
        if(!enclosing){
            if(!selfClose) stack.push({name})
            continue
        }

        if(name==="binaryDataArray"){
            const array={
                kind:"unknown",
                dataType:null,
                compressed:false,
                bytes:null,
                error:null,
                cvParams:[],
                binaryText:null
            }
            enclosing.spectrum.binaryArrays.push(array)
            if(!selfClose) stack.push({name:"binaryDataArray",spectrum:enclosing.spectrum,array})
            continue
        }
        if(name==="cvParam"){
            const attrs={}
            parseAttributes(parseAttributesBody(body,nameEnd),attrs)
            const param={
                accession:String(attrs.accession??""),
                value:attrs.value!=null?String(attrs.value):null,
                unitName:attrs.unitName!=null?String(attrs.unitName):null,
                unitAccession:attrs.unitAccession!=null?String(attrs.unitAccession):null
            }
            enclosing.spectrum.cvParams.push(param)
            const top=stack[stack.length-1]
            if(top&&top.name==="binaryDataArray") top.array.cvParams.push(param)
            if(!selfClose) stack.push({name:"cvParam",spectrum:enclosing.spectrum})
            continue
        }
        if(name==="binary"){
            stack.push({name:"binary",spectrum:enclosing.spectrum,text:""})
            continue
        }
        if(!selfClose) stack.push({name,spectrum:enclosing.spectrum})
    }
    return buildRaw(root)
}

/* ---- interprétation (identique dans mzml_parse.rs) ---------------------- */

function buildRaw(root){
    const spectra=root.spectra.map(spectrum=>{
        const params=spectrum.cvParams
        const msLevelParam=firstParam(params,"MS:1000511")
        const msLevel=parseFloatStrict(msLevelParam?.value??"")
        spectrum.msLevel=Number.isFinite(msLevel)&&msLevel!==0?msLevel:1
        const titleParam=firstParam(params,"MS:1000796")
        spectrum.title=titleParam&&titleParam.value!=null?titleParam.value:null
        const rtParam=firstParam(params,"MS:1000016")
        if(rtParam){
            const rt=parseFloatStrict(rtParam.value??"")
            if(Number.isFinite(rt)){
                const unit=`${String(rtParam.unitName??"")} ${String(rtParam.unitAccession??"")}`.toLowerCase()
                const inSeconds=unit.includes("second")||unit.includes("uo:0000010")
                spectrum.rt=inSeconds?rt/60:rt
            }
        }
        spectrum.polarity=firstParam(params,"MS:1000130")
            ?"+"
            :(firstParam(params,"MS:1000129")?"-":null)
        const binaryArrays=spectrum.binaryArrays.map(array=>{
            let bytes=null
            let error=null
            if(array.binaryText==null){
                error="no <binary> element in binaryDataArray"
            }else{
                const decoded=base64Decode(array.binaryText)
                if(decoded){
                    bytes=decoded
                }else{
                    error="invalid base64 in <binary>"
                }
            }
            return {
                kind:hasParam(array.cvParams,"MS:1000514")
                    ?"mz"
                    :(hasParam(array.cvParams,"MS:1000515")?"intensity":"unknown"),
                dataType:firstDataType(array.cvParams),
                compressed:hasParam(array.cvParams,"MS:1000574"),
                bytes,
                error
            }
        })
        return {
            index:spectrum.index,
            scanNumber:spectrum.scanNumber,
            msLevel:spectrum.msLevel,
            title:spectrum.title,
            rt:spectrum.rt,
            polarity:spectrum.polarity,
            defaultArrayLength:spectrum.defaultArrayLength,
            binaryArrays
        }
    })
    return {spectra,problems:[]}
}

/* ---- décodage numérique (UNIQUEMENT ici, jamais côté Rust) ------------- */

function arrayLayout(bytes,dataType,expectedCount){
    const length=bytes.length
    if(dataType==="f32") return {width:4,kind:"f32"}
    if(dataType==="f64") return {width:8,kind:"f64"}
    if(dataType==="i32") return {width:4,kind:"i32"}
    if(dataType==="i64") return {width:8,kind:"i64"}
    if(expectedCount>0&&length===expectedCount*4) return {width:4,kind:"f32"}
    if(expectedCount>0&&length===expectedCount*8) return {width:8,kind:"f64"}
    return length%8===0?{width:8,kind:"f64"}:{width:4,kind:"f32"}
}

function decodeValues(bytes,{width,kind}){
    const count=Math.floor(bytes.length/width)
    const out=new Float64Array(count)
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
    for(let k=0;k<count;k++){
        const offset=k*width
        if(kind==="f32") out[k]=view.getFloat32(offset,true)
        else if(kind==="f64") out[k]=view.getFloat64(offset,true)
        else if(kind==="i32") out[k]=view.getInt32(offset,true)
        else out[k]=Number(view.getBigInt64(offset,true))
    }
    return out
}

async function inflateZlib(bytes){
    if(typeof globalThis.DecompressionStream!=="function"){
        throw new Error("zlib-compressed mzML needs DecompressionStream (Node 18+ or a recent browser)")
    }
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))
    const buffer=await new Response(stream).arrayBuffer()
    return new Uint8Array(buffer)
}

async function decodeArrayEntry(entry,expectedCount){
    let bytes=entry.bytes
    if(bytes==null){
        throw new Error(entry.error??"undecodable binary array")
    }
    if(entry.compressed) bytes=await inflateZlib(bytes)
    return decodeValues(bytes,arrayLayout(bytes,entry.dataType,expectedCount))
}

/* ---- contrat plat pour le nœud ----------------------------------------- */

export async function finishSpectra(raw,{fileName="",sourceWaveId=""}={}){
    const problems=[...(raw?.problems??[])]
    const spectra=[]
    const skipped=[]
    for(const spec of raw?.spectra??[]){
        let mzEntry=null
        let intEntry=null
        for(const array of spec.binaryArrays??[]){
            if(array.kind==="mz"&&!mzEntry) mzEntry=array
            else if(array.kind==="intensity"&&!intEntry) intEntry=array
        }
        if(!mzEntry||mzEntry.bytes==null){
            skipped.push({scanNumber:spec.scanNumber,reason:mzEntry?.error??"no m/z array"})
            continue
        }
        if(!intEntry||intEntry.bytes==null){
            skipped.push({scanNumber:spec.scanNumber,reason:intEntry?.error??"no intensity array"})
            continue
        }
        let mz=null
        let intensity=null
        try{
            mz=await decodeArrayEntry(mzEntry,spec.defaultArrayLength)
            intensity=await decodeArrayEntry(intEntry,spec.defaultArrayLength)
        }catch(error){
            skipped.push({scanNumber:spec.scanNumber,reason:error?.message??String(error)})
            continue
        }
        if(!mz.length||!intensity.length){
            skipped.push({scanNumber:spec.scanNumber,reason:"empty numeric array"})
            continue
        }
        const count=Math.min(mz.length,intensity.length)
        spectra.push({
            mz:count===mz.length?mz:mz.subarray(0,count),
            intensity:count===intensity.length?intensity:intensity.subarray(0,count),
            scanNumber:spec.scanNumber,
            msLevel:spec.msLevel??1,
            title:spec.title??null,
            rt:Number.isFinite(spec.rt)?spec.rt:null,
            polarity:spec.polarity??null,
            sourceWaveId:spec.scanNumber!=null?`${sourceWaveId}:scan-${spec.scanNumber}`:null
        })
    }
    return {fileName,sourceWaveId,spectra,problems,skipped}
}

