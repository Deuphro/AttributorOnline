/* ===========================================================================
   PARITÉ DU PARSEUR MZML : le noyau Rust contre parseMzmlRaw, entrée par entrée.

   Les deux implémentations sont les JUMEAUX du même spec (scanner XML, entités,
   entiers/flottants stricts, base64 strict). Elles renvoient le même contrat
   BRUT — octets non décodés + drapeaux — que finishSpectra (JS uniquement)
   transforme ensuite en valeurs. Le test nourrit les deux circuits avec LE
   MÊME texte et compare octet à octet, drapeau à drapeau.

   Le décodage numérique f32/f64/i32/i64 et le zlib ne vivent QUE côté JS :
   les tests « décode » vérifient donc finishSpectra contre des valeurs
   connues, pas contre le Rust (il n'y en a pas).

   Trois sources de texte :
     - un fichier de PRODUCTION, ré-encodé par mzml_encode (round-trip réel) ;
     - une main « cuisine » : espaces de noms, DOCTYPE, entités, RT en
       secondes/minutes, scans sans index, doubles déclarations… ;
     - un menu des refus : base64 invalide, <binary> manquant, tableau vide.
   =========================================================================== */
import test from "node:test"
import assert from "node:assert/strict"
import {deflateSync} from "node:zlib"
import {mzml_parse, mzml_encode} from "../XOP/rust-extension/pkg-node/attribrustor.js"
import {Wave} from "./formats.js"
import {buildMzmlRequest} from "./mzmlOntology.js"
import {parseMzmlRaw, finishSpectra} from "./mzmlParse.js"

/* ---- encodages de bytes (little-endian, comme les fichiers réels) -------- */
const f64=v=>Buffer.from(new Float64Array(v).buffer).toString("base64")
const f32=v=>Buffer.from(new Float32Array(v).buffer).toString("base64")
const i32=v=>Buffer.from(new Int32Array(v).buffer).toString("base64")
const i64=v=>Buffer.from(new BigInt64Array(v.map(BigInt)).buffer).toString("base64")
const z64=v=>deflateSync(Buffer.from(new Float64Array(v).buffer)).toString("base64")

const hex=bytes=>Buffer.from(bytes).toString("hex")

/* Le contrat brut normalisé : les Uint8Array deviennent de l'hex, le reste
   reste en miroir. C'est ce que le Rust et le JS doivent renvoyer à l'égal. */
const normalize=raw=>raw.spectra.map(spec=>({
    ...spec,
    binaryArrays: spec.binaryArrays.map(array=>({
        ...array,
        bytes: array.bytes===null?null:hex(array.bytes)
    }))
}))

/* Compare le JS et le Rust sur le même texte, et rend le résultat JS pour que
   le test puisse continuer sur la version décodée. */
const rawParity=(text,label)=>{
    let left,right
    try{ left=parseMzmlRaw(text) }
    catch(e){ left={_throw:String(e)} }
    try{ right=mzml_parse(text) }
    catch(e){ right={_throw:String(e)} }
    try{
        assert.deepEqual(normalize(left),normalize(right),label)
    }catch(error){
        error.message=`${label} — ${error.message}`
        throw error
    }
    return left
}

/* ---- main de cuisine : tout ce qui peut varier dans un vrai fichier ------ */

const kitchenXml=`<?xml version="1.0" encoding="UTF-8"?>
<ns:mzML xmlns:ns="http://psi.hupo.org/ms/mzml" version="1.1.0">
<!DOCTYPE mzML [ <!ENTITY x "y"> ]>
<ns:run id="r">
  <ns:spectrumList count="5">
    <ns:spectrum index="0" id="scan=112" defaultArrayLength="3">
      <ns:cvParam accession="MS:1000511" name="ms level" value="1"/>
      <ns:cvParam accession="MS:1000016" name="scan start time" value="750" unitName="second" unitAccession="UO:0000010"/>
      <ns:cvParam accession="MS:1000130" name="positive scan"/>
      <ns:cvParam accession="MS:1000796" name="spectrum title" value="a &amp; b &lt;tag&gt;"/>
      <ns:binaryDataArrayList count="2">
        <ns:binaryDataArray encodedLength="24">
          <ns:cvParam accession="MS:1000514" name="m/z array"/>
          <ns:cvParam accession="MS:1000523" name="64-bit float"/>
          <ns:cvParam accession="MS:1000576" name="no compression"/>
          <ns:binary>${f64([100.5,200.25,300.125])}</ns:binary>
        </ns:binaryDataArray>
        <ns:binaryDataArray encodedLength="12">
          <ns:cvParam accession="MS:1000515" name="intensity array"/>
          <ns:cvParam accession="MS:1000521" name="32-bit float"/>
          <ns:cvParam accession="MS:1000576" name="no compression"/>
          <ns:binary>${f32([10,20,30])}</ns:binary>
        </ns:binaryDataArray>
      </ns:binaryDataArrayList>
    </ns:spectrum>
    <ns:spectrum index="1" id="scan=">
      <ns:cvParam accession="MS:1000511" name="ms level" value="2"/>
      <ns:cvParam accession="MS:1000016" name="scan start time" value="12.5" unitName="minute"/>
      <ns:cvParam accession="MS:1000129" name="negative scan"/>
      <ns:binaryDataArrayList count="1">
        ${arrayOf("intensity",f64([1,2,3]))}
      </ns:binaryDataArrayList>
    </ns:spectrum>
    <ns:spectrum id="scan=42">
      <ns:cvParam accession="MS:1000511" name="ms level" value="0"/>
      <ns:cvParam accession="MS:1000016" name="scan start time" value="abc"/>
    </ns:spectrum>
    <ns:spectrum index="3" defaultArrayLength="3">
      <ns:cvParam accession="MS:1000511" name="ms level" value="2.5"/>
      <ns:binaryDataArrayList count="2">
        ${arrayOf("mz",z64([1.5,2.5,3.5]))}
        ${arrayOf("intensity",z64([4.5,5.5,6.5]))}
      </ns:binaryDataArrayList>
    </ns:spectrum>
    <ns:spectrum index="4">
      <ns:binaryDataArrayList count="2">
        ${arrayOf("mz",i64([5,-9,3,0]),{zlib:false,dtype:"MS:1000522"})}
        ${arrayOf("intensity",i32([5,-9,3,0]),{zlib:false,dtype:"MS:1000519"})}
      </ns:binaryDataArrayList>
    </ns:spectrum>
  </ns:spectrumList>
</ns:run>
</ns:mzML>`

function arrayOf(kind,binaryText,{zlib=true,dtype="MS:1000523"}={}){
    const param=kind==="mz"
        ?'<cvParam accession="MS:1000514" name="m/z array"/>'
        :'<cvParam accession="MS:1000515" name="intensity array"/>'
    const compression=zlib
        ?'<cvParam accession="MS:1000574" name="zlib compression"/>'
        :'<cvParam accession="MS:1000576" name="no compression"/>'
    return `
        <binaryDataArray>
          ${param}
          <cvParam accession="${dtype}" name="array dtype"/>
          ${compression}
          <binary>${binaryText}</binary>
        </binaryDataArray>`
}

test("cuisine: espaces de noms, DOCTYPE, entités, scans, unités, niveaux",()=>{
    const raw=rawParity(kitchenXml,"cuisine")
    assert.equal(raw.spectra.length,5,"le scan tolérant garde 5 spectres")
    const [a,b,c,d,e]=raw.spectra

    assert.equal(a.scanNumber,112,"id scan= route avant index")
    assert.equal(a.msLevel,1)
    assert.equal(a.rt,750/60,"RT en secondes converti en minutes")
    assert.equal(a.polarity,"+")
    assert.equal(a.title,"a & b <tag>","les entités attributs sont décodées")
    assert.equal(a.binaryArrays.length,2)
    assert.equal(a.binaryArrays[0].kind,"mz")
    assert.equal(a.binaryArrays[0].dataType,"f64")
    assert.equal(a.binaryArrays[1].kind,"intensity")
    assert.equal(a.binaryArrays[1].dataType,"f32")

    assert.equal(b.scanNumber,2,"id \"scan=\" sans chiffres retombe sur index+1")
    assert.equal(b.msLevel,2)
    assert.equal(b.rt,12.5,"RT en minutes inchangé")
    assert.equal(b.polarity,"-")
    assert.equal(b.binaryArrays[0].kind,"intensity","sans param mz, l'array est intensity")

    assert.equal(c.scanNumber,42,"le scan vit dans l'id seul")
    assert.equal(c.msLevel,1,"msLevel 0 retombe sur 1")
    assert.equal(c.rt,null,"RT illisible devient null")

    assert.equal(d.scanNumber,4,"index=3 → scan 4, faute de meilleur id")
    assert.equal(d.msLevel,2.5,"msLevel non entier est conservé")
    assert.equal(d.binaryArrays[0].compressed,true,"le drapeau zlib est vu des deux côtés")
    assert.equal(d.binaryArrays[0].bytes.length,Buffer.from(z64([1.5,2.5,3.5]),"base64").length,
        "les octets COMPRIMÉS sont comparés, pas décompressés")

    assert.equal(e.binaryArrays[0].kind,"mz")
    assert.equal(e.binaryArrays[1].kind,"intensity")
})


/* ---- menu des refus et des cas-limites de décodage ---------------------- */

const refusalsXml=`<mzML xmlns="http://psi.hupo.org/ms/mzml" version="1.1.0">
  <run><spectrumList count="3">
    <spectrum index="0" id="scan=1">
      <binaryDataArrayList count="2">
        <binaryDataArray>
          <cvParam accession="MS:1000514" name="m/z array"/>
          <cvParam accession="MS:1000576" name="no compression"/>
          <binary>not!base64</binary>
        </binaryDataArray>
        <binaryDataArray>
          <cvParam accession="MS:1000515" name="intensity array"/>
          <cvParam accession="MS:1000523" name="64-bit float"/>
          <cvParam accession="MS:1000576" name="no compression"/>
        </binaryDataArray>
      </binaryDataArrayList>
    </spectrum>
    <spectrum index="1" id="scan=2">
      <binaryDataArrayList count="2">
        <binaryDataArray>
          <cvParam accession="MS:1000114" name="other array"/>
          <cvParam accession="MS:1000523" name="64-bit float"/>
          <cvParam accession="MS:1000576" name="no compression"/>
          <binary>${f64([7])}</binary>
        </binaryDataArray>
        <binaryDataArray>
          <cvParam accession="MS:1000515" name="intensity array"/>
          <cvParam accession="MS:1000521" name="32-bit float"/>
          <cvParam accession="MS:1000523" name="64-bit float"/>
          <cvParam accession="MS:1000576" name="no compression"/>
          <binary>${f32([1,2])}</binary>
        </binaryDataArray>
      </binaryDataArrayList>
    </spectrum>
    <spectrum index="2" id="scan=3" defaultArrayLength="4">
      <binaryDataArrayList count="2">
        <binaryDataArray>
          <cvParam accession="MS:1000514" name="m/z array"/>
          <cvParam accession="MS:1000576" name="no compression"/>
          <binary>${f32([1.25,2.5,3.75,5])}</binary>
        </binaryDataArray>
        <binaryDataArray>
          <cvParam accession="MS:1000515" name="intensity array"/>
          <cvParam accession="MS:1000576" name="no compression"/>
          <binary>${f64([10,20,30,40])}</binary>
        </binaryDataArray>
      </binaryDataArrayList>
    </spectrum>
  </spectrumList></run>
</mzML>`

test("refus: base64 invalide, binary manquant, dtype double, inférence de précision",()=>{
    const raw=rawParity(refusalsXml,"refus")
    const [a,b,c]=raw.spectra

    assert.equal(a.binaryArrays[0].bytes,null,"le base64 invalide est refusé")
    assert.equal(a.binaryArrays[0].error,"invalid base64 in <binary>")
    assert.equal(a.binaryArrays[1].bytes,null,"le binary manquant est refusé")
    assert.equal(a.binaryArrays[1].error,"no <binary> element in binaryDataArray")

    assert.equal(b.binaryArrays[0].kind,"unknown","sans param mz/intensity, l'array reste inconnu")
    assert.equal(b.binaryArrays[1].dataType,"f32","la DT double déclarée prend la première (f32)")

    assert.equal(c.binaryArrays[0].dataType,null,"sans param de précision, dataType reste null au brut")
    assert.equal(c.binaryArrays[1].dataType,null)
    assert.equal(c.binaryArrays[0].bytes.length,16)
    assert.equal(c.binaryArrays[1].bytes.length,32)
})

/* ---- décodage : finishSpectra, LA SEULE implémentation numérique -------- */

const closeTo=(expected,actual)=>{
    const e=Array.from(expected),a=Array.from(actual)
    assert.equal(a.length,e.length,`longueur ${a.length} != ${e.length}`)
    for(let k=0;k<e.length;k++){
        assert.ok(Math.abs(a[k]-e[k])<1e-6,`valeur ${k}: ${a[k]} != ${e[k]}`)
    }
}

test("décodage: f64/f32/i64/i32 et zlib donnent les valeurs du fichier",async()=>{
    const flat=await finishSpectra(parseMzmlRaw(kitchenXml),{fileName:"kitchen.mzML",sourceWaveId:"src"})
    /* sur 5 spectres, 3 ont un couple mz/intensité : scan 112 (f64+f32),
       scan 4 (f64 zlib des deux côtés) et scan 5 (i64+i32, non compressés). */
    assert.equal(flat.spectra.length,3,`spectres décodés: ${flat.spectra.map(s=>s.scanNumber).join(",")}`)
    assert.deepEqual(flat.spectra.map(s=>s.scanNumber).sort((a,b)=>a-b),[4,5,112])

    const [scan4,scan5,scan112]=flat.spectra.sort((a,b)=>a.scanNumber-b.scanNumber)
    assert.equal(scan112.scanNumber,112)
    assert.equal(scan112.sourceWaveId,"src:scan-112")
    closeTo([100.5,200.25,300.125],scan112.mz)
    closeTo([10,20,30],scan112.intensity)

    assert.equal(scan4.scanNumber,4)
    closeTo([1.5,2.5,3.5],scan4.mz)
    closeTo([4.5,5.5,6.5],scan4.intensity)

    assert.equal(scan5.scanNumber,5)
    closeTo([5,-9,3,0],scan5.mz)
    closeTo([5,-9,3,0],scan5.intensity)

    const skipped=flat.skipped.map(s=>`${s.scanNumber}:${s.reason}`)
    assert.deepEqual(skipped,[
        "2:no m/z array",
        "42:no m/z array"
    ])
})

test("décodage: l'inférence de précision suit byteLength quand dataType est absent",async()=>{
    const flat=await finishSpectra(parseMzmlRaw(refusalsXml),{fileName:"refus.mzML",sourceWaveId:"src"})
    assert.equal(flat.spectra.length,1,"seul le scan 3 a un couple valide")
    const scan3=flat.spectra[0]
    assert.equal(scan3.scanNumber,3)
    closeTo([1.25,2.5,3.75,5],scan3.mz)
    closeTo([10,20,30,40],scan3.intensity)
    assert.deepEqual(flat.skipped.map(s=>`${s.scanNumber}:${s.reason}`),[
        "1:invalid base64 in <binary>",
        "2:no m/z array"
    ])
})



/* ---- fichier de production : mzml_encode → les deux parseurs ------------- */

test("round-trip: le fichier produit par mzml_encode est lu à l'identique par les deux parseurs",()=>{
    const wave=Wave.fromCoordinates(
        Float64Array.from([100.125,200.25,300.5]),
        Float64Array.from([11,22,33]),
        {scanNumber:7,msLevel:1,rt:0.75,polarity:"+",sourceName:"r",fileName:"r.mzML"})
    const request=buildMzmlRequest({
        software:{name:"AttributorOnline",version:"0.1.0"},
        waves:[wave],
        options:{precision:64}
    })
    const encoded=mzml_encode(request)
    assert.ok(encoded.bytes?.length>100,"mzml_encode doit produire un fichier")
    const text=Buffer.from(encoded.bytes).toString("utf8")
    const raw=rawParity(text,"round-trip mzml_encode")
    assert.equal(raw.spectra.length,1,"le fichier encode contient un spectre")
    const spec=raw.spectra[0]
    assert.equal(spec.scanNumber,7,"le numéro de scan passe par le fichier")
    assert.equal(spec.msLevel,1,"msLevel passe par le fichier")
    assert.equal(spec.rt,0.75,"le RT en minutes passe inchangé")
    assert.equal(spec.polarity,"+","la polarité passe par le fichier")
})
