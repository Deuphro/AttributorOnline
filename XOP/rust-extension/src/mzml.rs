/* mzML export — the encoder that turns the spectra the graph already holds into
   a complete, schema-shaped mzML 1.1.0 file.

   WHY THIS IS IN RUST AND NOT IN JS. The front is plain ES modules with no XML
   library and no npm dependency beyond what the backend already has. Writing a
   file means escaping every text node, packing little-endian IEEE754 doubles and
   base64-ing the lot — three byte-level jobs that belong off the main thread and
   in the one place the project already compiles for speed. So the worker gets
   the spectra as Float64Arrays, this builds the XML, and the shell only turns
   the returned bytes into a Blob.

   WHAT IT DOES NOT DECIDE. The controlled-vocabulary accessions (which format, which
   processing step, which polarity) are chosen in scripts/mzmlOntology.js, where
   the node→CV mapping is testable without a WASM build. This file RECEIVES those
   decisions already made (sourceFiles, dataProcessing, polarity, scanTime unit)
   and only serialises them. That keeps the "don't invent an accession" rule in
   one readable JS module, verified against psi-ms.obo, instead of split between a
   JS table and a Rust table that could drift.

   WHAT IT REFUSES. A spectrum whose x is not strictly increasing, that is empty,
   or whose x/y lengths disagree would produce a file that looks fine and parses
   into nonsense. Those are DROPPED and named in `diagnostics`, never written as
   invalid markup. The run still exports the spectra that are sound. */

use wasm_bindgen::prelude::*;

/// The result of an encode: the file bytes and the names of any spectra that were
/// refused. Returned as a plain JS object so the worker can postMessage it
/// without a wasm-bindgen class (which would not survive structuredClone).
#[wasm_bindgen]
pub fn mzml_encode(input: JsValue) -> Result<JsValue, JsValue> {
    let software = read_software(&input);
    let sources = read_source_files(&input);
    let data_processing = read_data_processing(&input);
    let spectra_val = get(&input, "spectra")
        .and_then(|v| v.dyn_into::<js_sys::Array>().ok())
        .ok_or_else(|| JsValue::from_str("mzml_encode: input.spectra is missing or not an array"))?;

    /* The spectra are VALIDATED first, so the header can count what actually
       makes it into the file rather than what was offered. */
    let mut spectra: Vec<Spectrum> = Vec::new();
    let mut diagnostics: Vec<String> = Vec::new();
    for index in 0..spectra_val.length() {
        let raw = spectra_val.get(index);
        match Spectrum::read(&raw, index as usize) {
            Ok(spec) => spectra.push(spec),
            Err(reason) => {
                let name = get(&raw, "title")
                    .and_then(|v| v.as_string())
                    .or_else(|| get(&raw, "id").and_then(|v| v.as_string()))
                    .unwrap_or_else(|| format!("spectrum {}", index));
                diagnostics.push(format!("{}: {}", name, reason));
            }
        }
    }

    let xml = build_document(&software, &sources, &data_processing, &spectra);
    let bytes = xml.into_bytes();

    let result = js_sys::Object::new();
    let _ = js_sys::Reflect::set(
        &result,
        &JsValue::from_str("bytes"),
        &js_sys::Uint8Array::from(bytes.as_slice()),
    );
    let diag = js_sys::Array::new();
    for message in &diagnostics {
        diag.push(&JsValue::from_str(message));
    }
    let _ = js_sys::Reflect::set(&result, &JsValue::from_str("diagnostics"), &diag);
    let _ = js_sys::Reflect::set(
        &result,
        &JsValue::from_str("spectrumCount"),
        &JsValue::from_f64(spectra.len() as f64),
    );
    Ok(result.into())
}

/* ---- payload shapes ----------------------------------------------------- */

struct Software {
    name: String,
    version: String,
}

struct SourceCvParam {
    accession: String,
    name: String,
}

struct SourceFile {
    id: String,
    name: String,
    cv_params: Vec<SourceCvParam>,
}

struct Spectrum {
    id: String,
    title: Option<String>,
    ms_level: i64,
    centroid: bool,
    scan_time: Option<ScanTime>,
    polarity: Option<CvParam>,
    x: Vec<f64>,
    y: Vec<f64>,
    precision: u8,
}

struct ScanTime {
    value: f64,
    unit_cv_ref: String,
    unit_accession: String,
    unit_name: String,
}

struct CvParam {
    accession: String,
    name: String,
}

fn read_software(input: &JsValue) -> Software {
    let software = get(input, "software");
    let name = software
        .as_ref()
        .and_then(|s| get(s, "name"))
        .and_then(|v| v.as_string())
        .unwrap_or_else(|| "AttributorOnline".to_string());
    let version = software
        .as_ref()
        .and_then(|s| get(s, "version"))
        .and_then(|v| v.as_string())
        .unwrap_or_else(|| "0.1.0".to_string());
    Software { name, version }
}

fn read_source_files(input: &JsValue) -> Vec<SourceFile> {
    let mut files = Vec::new();
    let Some(array) = get(input, "sourceFiles").and_then(|v| v.dyn_into::<js_sys::Array>().ok())
    else {
        return files;
    };
    for index in 0..array.length() {
        let entry = array.get(index);
        let id = get(&entry, "id")
            .and_then(|v| v.as_string())
            .unwrap_or_else(|| format!("SF{}", index));
        let name = get(&entry, "name")
            .and_then(|v| v.as_string())
            .unwrap_or_else(|| "source".to_string());
        let cv_params = read_cv_params(&entry);
        files.push(SourceFile {
            id,
            name,
            cv_params,
        });
    }
    files
}

fn read_data_processing(input: &JsValue) -> Vec<CvParam> {
    read_cv_params_with_key(input, "dataProcessing")
}

fn read_cv_params_with_key(entry: &JsValue, key: &str) -> Vec<CvParam> {
    let Some(array) = get(entry, key).and_then(|v| v.dyn_into::<js_sys::Array>().ok()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for index in 0..array.length() {
        let item = array.get(index);
        let accession = get(&item, "accession").and_then(|v| v.as_string());
        let name = get(&item, "name").and_then(|v| v.as_string());
        if let (Some(accession), Some(name)) = (accession, name) {
            out.push(CvParam { accession, name });
        }
    }
    out
}

fn read_cv_params(entry: &JsValue) -> Vec<SourceCvParam> {
    let Some(array) = get(entry, "cvParams").and_then(|v| v.dyn_into::<js_sys::Array>().ok())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for index in 0..array.length() {
        let item = array.get(index);
        let accession = get(&item, "accession").and_then(|v| v.as_string());
        let name = get(&item, "name").and_then(|v| v.as_string());
        if let (Some(accession), Some(name)) = (accession, name) {
            out.push(SourceCvParam { accession, name });
        }
    }
    out
}

fn read_cv_param(entry: &JsValue, key: &str) -> Option<CvParam> {
    let nested = get(entry, key)?;
    let accession = get(&nested, "accession").and_then(|v| v.as_string())?;
    let name = get(&nested, "name").and_then(|v| v.as_string())?;
    Some(CvParam { accession, name })
}

impl Spectrum {
    fn read(raw: &JsValue, index: usize) -> Result<Spectrum, String> {
        let x: Vec<f64> = get(raw, "x")
            .and_then(|v| v.dyn_into::<js_sys::Float64Array>().ok())
            .map(|a| a.to_vec())
            .unwrap_or_default();
        let y: Vec<f64> = get(raw, "y")
            .and_then(|v| v.dyn_into::<js_sys::Float64Array>().ok())
            .map(|a| a.to_vec())
            .unwrap_or_default();

        if x.is_empty() {
            return Err("empty spectrum (no points)".to_string());
        }
        if x.len() != y.len() {
            return Err(format!(
                "x/y length mismatch ({}/{})",
                x.len(),
                y.len()
            ));
        }
        /* Strictly increasing m/z is what makes an m/z array an m/z array. A
           plateau or a reversal would still parse, and would still be wrong. */
        for i in 1..x.len() {
            if !(x[i] > x[i - 1]) {
                return Err(format!(
                    "m/z is not strictly increasing at point {}",
                    i
                ));
            }
        }

        let id = get(raw, "id")
            .and_then(|v| v.as_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("scan={}", index + 1));
        let title = get(raw, "title").and_then(|v| v.as_string());
        let ms_level = get(raw, "msLevel")
            .and_then(|v| v.as_f64())
            .map(|v| v as i64)
            .unwrap_or(1);
        let centroid = get(raw, "centroid").and_then(|v| v.as_bool()).unwrap_or(true);
        let precision = match get(raw, "precision").and_then(|v| v.as_f64()) {
            Some(value) if (value as u8) == 32 => 32u8,
            _ => 64u8,
        };

        let scan_time = get(raw, "scanTime").and_then(|scan| {
            let value = get(&scan, "value").and_then(|v| v.as_f64())?;
            if !value.is_finite() {
                return None;
            }
            Some(ScanTime {
                value,
                unit_cv_ref: get(&scan, "unitCvRef")
                    .and_then(|v| v.as_string())
                    .unwrap_or_else(|| "UO".to_string()),
                unit_accession: get(&scan, "unitAccession")
                    .and_then(|v| v.as_string())
                    .unwrap_or_else(|| "UO:0000031".to_string()),
                unit_name: get(&scan, "unitName")
                    .and_then(|v| v.as_string())
                    .unwrap_or_else(|| "minute".to_string()),
            })
        });

        let polarity = read_cv_param(raw, "polarity");

        Ok(Spectrum {
            id,
            title,
            ms_level,
            centroid,
            scan_time,
            polarity,
            x,
            y,
            precision,
        })
    }
}

/* ---- XML assembly ------------------------------------------------------- */

fn build_document(
    software: &Software,
    sources: &[SourceFile],
    data_processing: &[CvParam],
    spectra: &[Spectrum],
) -> String {
    let needs_uo = spectra.iter().any(|s| s.scan_time.is_some());
    let mut xml = String::with_capacity(4096);

    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<mzML xmlns=\"http://psi.hupo.org/ms/mzml\" version=\"1.1.0\">\n");

    /* cvList: MS always; UO only when some spectrum carries a unit-bearing
       value (a scan time). A cvList entry nobody references is harmless but
       noisy, and the count attribute has to match the entries exactly. */
    let cv_count = if needs_uo { 2 } else { 1 };
    xml.push_str(&format!("  <cvList count=\"{}\">\n", cv_count));
    xml.push_str(
        "    <cv id=\"MS\" fullName=\"Proteomics Standards Initiative Mass Spectrometry Ontology\" \
         version=\"4.1.0\" \
         URI=\"https://raw.githubusercontent.com/HUPO-PSI/psi-ms-CV/master/psi-ms.obo\"/>\n",
    );
    if needs_uo {
        xml.push_str(
            "    <cv id=\"UO\" fullName=\"Unit Ontology\" \
             URI=\"https://raw.githubusercontent.com/bio-ontology-research-group/unit-ontology/master/unit.obo\"/>\n",
        );
    }
    xml.push_str("  </cvList>\n");

    /* fileDescription — fileContent is mandatory and must carry at least one
       cvParam. "mzML format" (MS:1000584) is the one every mzML carries. */
    xml.push_str("  <fileDescription>\n");
    xml.push_str("    <fileContent>\n");
    xml.push_str("      <cvParam cvRef=\"MS\" accession=\"MS:1000584\" name=\"mzML format\"/>\n");
    xml.push_str("    </fileContent>\n");
    if !sources.is_empty() {
        xml.push_str(&format!("    <sourceFileList count=\"{}\">\n", sources.len()));
        for source in sources {
            xml.push_str(&format!(
                "      <sourceFile id=\"{}\" name=\"{}\" location=\"\">\n",
                escape(&source.id),
                escape(&source.name)
            ));
            for param in &source.cv_params {
                xml.push_str(&format!(
                    "        <cvParam cvRef=\"MS\" accession=\"{}\" name=\"{}\"/>\n",
                    escape(&param.accession),
                    escape(&param.name)
                ));
            }
            xml.push_str("      </sourceFile>\n");
        }
        xml.push_str("    </sourceFileList>\n");
    }
    xml.push_str("  </fileDescription>\n");

    /* softwareList — "custom unreleased software tool" (MS:1000799) is a child
       of "software" (MS:1000531), which is what the schema accepts here. */
    xml.push_str("  <softwareList count=\"1\">\n");
    xml.push_str(&format!(
        "    <software id=\"attributor\" version=\"{}\">\n",
        escape(&software.version)
    ));
    xml.push_str(
        "      <cvParam cvRef=\"MS\" accession=\"MS:1000799\" name=\"custom unreleased software tool\"/>\n",
    );
    xml.push_str("    </software>\n");
    xml.push_str("  </softwareList>\n");

    /* instrumentConfigurationList — the schema wants at least one. We name no
       model we do not know; "instrument model" (MS:1000031) is the is-a root the
       validator accepts when the source instrument is unknown. */
    xml.push_str("  <instrumentConfigurationList count=\"1\">\n");
    xml.push_str("    <instrumentConfiguration id=\"IC0\">\n");
    xml.push_str(
        "      <cvParam cvRef=\"MS\" accession=\"MS:1000031\" name=\"instrument model\"/>\n",
    );
    xml.push_str("    </instrumentConfiguration>\n");
    xml.push_str("  </instrumentConfigurationList>\n");

    /* dataProcessingList — one method, referencing the software. When the graph
       told us which producing nodes touched the data, their mapped cvParams are
       listed here; otherwise the generic "Conversion to mzML" alone. */
    xml.push_str("  <dataProcessingList count=\"1\">\n");
    xml.push_str("    <dataProcessing id=\"DP0\">\n");
    xml.push_str("      <processingMethod order=\"0\" softwareRef=\"attributor\">\n");
    xml.push_str(
        "        <cvParam cvRef=\"MS\" accession=\"MS:1000544\" name=\"Conversion to mzML\"/>\n",
    );
    for param in data_processing {
        xml.push_str(&format!(
            "        <cvParam cvRef=\"MS\" accession=\"{}\" name=\"{}\"/>\n",
            escape(&param.accession),
            escape(&param.name)
        ));
    }
    xml.push_str("      </processingMethod>\n");
    xml.push_str("    </dataProcessing>\n");
    xml.push_str("  </dataProcessingList>\n");

    /* run / spectrumList */
    xml.push_str("  <run id=\"run1\" defaultInstrumentConfigurationRef=\"IC0\">\n");
    xml.push_str(&format!("    <spectrumList count=\"{}\">\n", spectra.len()));
    for (index, spec) in spectra.iter().enumerate() {
        write_spectrum(&mut xml, index, spec);
    }
    xml.push_str("    </spectrumList>\n");
    xml.push_str("  </run>\n");

    xml.push_str("</mzML>\n");
    xml
}

fn write_spectrum(xml: &mut String, index: usize, spec: &Spectrum) {
    let count = spec.x.len();
    xml.push_str(&format!(
        "      <spectrum index=\"{}\" id=\"{}\" defaultArrayLength=\"{}\">\n",
        index,
        escape(&spec.id),
        count
    ));

    /* Spectrum type is mandatory: centroid or profile. */
    xml.push_str(&format!(
        "        <cvParam cvRef=\"MS\" accession=\"MS:1000511\" name=\"ms level\" value=\"{}\"/>\n",
        spec.ms_level
    ));
    if let Some(polarity) = &spec.polarity {
        xml.push_str(&format!(
            "        <cvParam cvRef=\"MS\" accession=\"{}\" name=\"{}\"/>\n",
            escape(&polarity.accession),
            escape(&polarity.name)
        ));
    }
    let (type_acc, type_name) = if spec.centroid {
        ("MS:1000127", "centroid spectrum")
    } else {
        ("MS:1000128", "profile spectrum")
    };
    xml.push_str(&format!(
        "        <cvParam cvRef=\"MS\" accession=\"{}\" name=\"{}\"/>\n",
        type_acc, type_name
    ));
    if let Some(title) = &spec.title {
        if !title.is_empty() {
            xml.push_str(&format!(
                "        <cvParam cvRef=\"MS\" accession=\"MS:1000796\" name=\"spectrum title\" value=\"{}\"/>\n",
                escape(title)
            ));
        }
    }

    if let Some(scan) = &spec.scan_time {
        xml.push_str("        <scanList count=\"1\">\n");
        xml.push_str("          <scan>\n");
        xml.push_str(&format!(
            "            <cvParam cvRef=\"MS\" accession=\"MS:1000016\" name=\"scan start time\" \
             unitCvRef=\"{}\" unitAccession=\"{}\" unitName=\"{}\" value=\"{}\"/>\n",
            escape(&scan.unit_cv_ref),
            escape(&scan.unit_accession),
            escape(&scan.unit_name),
            format_number(scan.value)
        ));
        xml.push_str("          </scan>\n");
        xml.push_str("        </scanList>\n");
    }

    write_binary_arrays(xml, spec);
    xml.push_str("      </spectrum>\n");
}

fn write_binary_arrays(xml: &mut String, spec: &Spectrum) {
    xml.push_str("        <binaryDataArrayList count=\"2\">\n");
    write_binary_array(
        xml,
        "MS:1000514",
        "m/z array",
        spec.precision,
        &spec.x,
    );
    write_binary_array(
        xml,
        "MS:1000515",
        "intensity array",
        spec.precision,
        &spec.y,
    );
    xml.push_str("        </binaryDataArrayList>\n");
}

fn write_binary_array(
    xml: &mut String,
    array_accession: &str,
    array_name: &str,
    precision: u8,
    values: &[f64],
) {
    let raw = encode_values_le(values, precision);
    let encoded = base64_encode(&raw);
    xml.push_str(&format!(
        "          <binaryDataArray encodedLength=\"{}\">\n",
        encoded.len()
    ));
    xml.push_str(&format!(
        "            <cvParam cvRef=\"MS\" accession=\"{}\" name=\"{}\"/>\n",
        array_accession, array_name
    ));
    let (precision_acc, precision_name) = if precision == 32 {
        ("MS:1000521", "32-bit float")
    } else {
        ("MS:1000523", "64-bit float")
    };
    xml.push_str(&format!(
        "            <cvParam cvRef=\"MS\" accession=\"{}\" name=\"{}\"/>\n",
        precision_acc, precision_name
    ));
    /* No compression. zlib is a deliberate extension point, not a silent lie:
       writing the zlib accession over uncompressed bytes would produce a file
       that decodes to noise. */
    xml.push_str(
        "            <cvParam cvRef=\"MS\" accession=\"MS:1000576\" name=\"no compression\"/>\n",
    );
    xml.push_str(&format!("            <binary>{}</binary>\n", encoded));
    xml.push_str("          </binaryDataArray>\n");
}

/* ---- byte-level helpers ------------------------------------------------- */

fn encode_values_le(values: &[f64], precision: u8) -> Vec<u8> {
    if precision == 32 {
        let mut out = Vec::with_capacity(values.len() * 4);
        for value in values {
            out.extend_from_slice(&(*value as f32).to_le_bytes());
        }
        out
    } else {
        let mut out = Vec::with_capacity(values.len() * 8);
        for value in values {
            out.extend_from_slice(&value.to_le_bytes());
        }
        out
    }
}

/// Standard base64 with padding, by hand: the crate carries no base64 dependency
/// and adding one for forty lines of table lookup is not worth a network fetch
/// at build time.
fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    let mut i = 0;
    while i + 3 <= data.len() {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8) | (data[i + 2] as u32);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push(TABLE[(n & 0x3f) as usize] as char);
        i += 3;
    }
    match data.len() - i {
        1 => {
            let n = (data[i] as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

/// XML escaping for the five characters that end a text node or an attribute.
/// No library: an XML escaper is a lookup table, and the dependency would be the
/// heavier of the two.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Numbers go into attributes; integer-valued doubles should not print ".0".
fn format_number(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        format!("{}", value)
    }
}

/* ---- reading a JS object ------------------------------------------------ */

/// A property that is present and neither undefined nor null. `Reflect::get`
/// returns a JsValue even for a missing key, so "absent" has to be spelled out.
fn get(obj: &JsValue, key: &str) -> Option<JsValue> {
    js_sys::Reflect::get(obj, &JsValue::from_str(key))
        .ok()
        .filter(|value| !value.is_undefined() && !value.is_null())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_known_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn escape_covers_the_five_characters() {
        assert_eq!(escape("a&b<c>d\"e'f"), "a&amp;b&lt;c&gt;d&quot;e&apos;f");
    }

    #[test]
    fn little_endian_doubles_roundtrip_length() {
        let bytes = encode_values_le(&[1.0, 2.0, 3.0], 64);
        assert_eq!(bytes.len(), 24);
        let bytes32 = encode_values_le(&[1.0, 2.0, 3.0], 32);
        assert_eq!(bytes32.len(), 12);
    }
}
