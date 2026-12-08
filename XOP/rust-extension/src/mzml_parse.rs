/* mzML parse — the reader that turns an mzML 1.1.0 XML document into the same
   flat, byte-level contract scripts/mzmlParse.js produces.

   WHY IN RUST AND NOT JUST JS. The front parses .mzML files on import, and a
   large file is megabytes of base64 that the main thread should not chew. This
   file is the exact twin of `parseMzmlRaw` in scripts/mzmlParse.js: the same
   scanner steps, the same entity decoding, the same strict integer/float rules,
   the same strict base64. scripts/mzmlParseParity.test.mjs feeds the SAME text
   to both and compares byte for byte, flag for flag — so neither side may drift.

   WHAT IT DOES NOT DECIDE. The numeric DECODING (f32/f64/i32/i64 → Float64Array,
   zlib inflate) is deliberately NOT here. It lives only in `finishSpectra`, JS,
   one implementation, so the endianness/rounding traps exist once. This reader
   returns raw bytes plus flags; the worker passes them to finishSpectra. */

use wasm_bindgen::prelude::*;
use js_sys::{Array, Object, Reflect, Uint8Array};

/* ---- accesions (kept in step with scripts/mzmlParse.js) ------------------ */
const MS_LEVEL: &str = "MS:1000511";
const SPECTRUM_TITLE: &str = "MS:1000796";
const SCAN_START_TIME: &str = "MS:1000016";
const POSITIVE_SCAN: &str = "MS:1000130";
const NEGATIVE_SCAN: &str = "MS:1000129";
const MZ_ARRAY: &str = "MS:1000514";
const INTENSITY_ARRAY: &str = "MS:1000515";
const FLOAT32: &str = "MS:1000521";
const FLOAT64: &str = "MS:1000523";
const INT32: &str = "MS:1000519";
const INT64: &str = "MS:1000522";
const ZLIB: &str = "MS:1000574";

/* ---- helpers ------------------------------------------------------------ */

fn is_ascii_space(b: u8) -> bool {
    b == b' ' || b == b'\t' || b == b'\n' || b == b'\r' || b == 0x0C || b == 0x0B
}

fn trim_ascii(s: &str) -> &str {
    let bytes = s.as_bytes();
    let mut start = 0;
    let mut end = bytes.len();
    while start < end && is_ascii_space(bytes[start]) {
        start += 1;
    }
    while end > start && is_ascii_space(bytes[end - 1]) {
        end -= 1;
    }
    &s[start..end]
}

/* The XML parser only ever slices at ASCII boundaries ('<', '>', '=', '"', ...)
   so byte offsets are also UTF-8 char boundaries. */

fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            let rest = &s[i..];
            if let Some(name) = ["amp", "lt", "gt", "quot", "apos"]
                .iter()
                .find(|&&n| rest.starts_with(&format!("&{};", n)))
            {
                let ch = match *name {
                    "amp" => '&',
                    "lt" => '<',
                    "gt" => '>',
                    "quot" => '"',
                    _ => '\'',
                };
                out.push(ch);
                i += name.len() + 2;
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap_or('\u{FFFD}');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn local_name(raw: &str) -> &str {
    match raw.rfind(':') {
        Some(colon) => &raw[colon + 1..],
        None => raw,
    }
}

/* Strict i64: sign then digits only, within i64 bounds. Both sides return the
   same f64 beyond 2^53 because IEEE754 rounding is identical. */
fn parse_int_strict(s: &str) -> Option<f64> {
    let t = trim_ascii(s);
    if t.is_empty() {
        return None;
    }
    let bytes = t.as_bytes();
    let mut value: i128 = 0;
    let mut i = 0;
    let mut negative = false;
    if bytes[i] == b'+' || bytes[i] == b'-' {
        negative = bytes[i] == b'-';
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            return None;
        }
        value = value * 10 + (bytes[i] - b'0') as i128;
        i += 1;
    }
    if negative {
        value = -value;
    }
    if value < i64::MIN as i128 || value > i64::MAX as i128 {
        return None;
    }
    Some(value as i64 as f64)
}

/* Strict float syntax: ^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:[eE][+-]?\d+)?$,
   then a finite value. Hex, Infinity and NaN are refused (their owners lose the
   parameter, they never become a number). */
fn is_float_syntax(t: &str) -> bool {
    let b = t.as_bytes();
    if b.is_empty() {
        return false;
    }
    let mut i = 0;
    if b[0] == b'+' || b[0] == b'-' {
        i += 1;
    }
    let mut digits = 0usize;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
        digits += 1;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
            digits += 1;
        }
    }
    if digits == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return false;
        }
    }
    i == b.len()
}

fn parse_float_strict(s: &str) -> Option<f64> {
    let t = trim_ascii(s);
    if !is_float_syntax(t) {
        return None;
    }
    match t.parse::<f64>() {
        Ok(value) if value.is_finite() => Some(value),
        _ => None,
    }
}

/* Strict RFC4648 base64 with padding, whitespace [ \t\n\r\f\v] ignored. Any
   foreign character is refused (bytes = None), never decoded as a truncated
   letter-bundle. This is the EXACT same decision tree as the JS twin, including
   the refusal of a padding-with-garbage tail. */
fn base64_decode(input: &str) -> Option<Vec<u8>> {
    let mut s = String::with_capacity(input.len());
    for b in input.bytes() {
        if !is_ascii_space(b) {
            s.push(b as char);
        }
    }
    let length = s.len();
    if length == 0 {
        return Some(Vec::new());
    }
    if length % 4 != 0 {
        return None;
    }
    if let Some(eq) = s.as_bytes().iter().position(|&b| b == b'=') {
        for &b in &s.as_bytes()[eq..] {
            if b != b'=' {
                return None;
            }
        }
        if length - eq > 2 {
            return None;
        }
    }
    let value = |ch: u8| -> i32 {
        match ch {
            b'A'..=b'Z' => (ch - b'A') as i32,
            b'a'..=b'z' => (ch - b'a') as i32 + 26,
            b'0'..=b'9' => (ch - b'0') as i32 + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => -1,
            _ => -2,
        }
    };
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(length / 4 * 3);
    let mut i = 0;
    while i < length {
        let a = value(bytes[i]);
        let b = value(bytes[i + 1]);
        let c = value(bytes[i + 2]);
        let d = value(bytes[i + 3]);
        if a < 0 || b < 0 || c < -1 || d < -1 {
            return None;
        }
        let n = ((a << 18) | (b << 12)
            | (if c == -1 { 0 } else { c << 6 })
            | if d == -1 { 0 } else { d }) as u32;
        if c == -1 {
            if d != -1 || i + 4 != length {
                return None;
            }
            out.push(((n >> 16) & 0xff) as u8);
        } else if d == -1 {
            if i + 4 != length {
                return None;
            }
            out.push(((n >> 16) & 0xff) as u8);
            out.push(((n >> 8) & 0xff) as u8);
        } else {
            out.push(((n >> 16) & 0xff) as u8);
            out.push(((n >> 8) & 0xff) as u8);
            out.push((n & 0xff) as u8);
        }
        i += 4;
    }
    Some(out)
}

/* ---- data model (mirror of the JS scanner) ------------------------------ */

#[derive(Default, Clone)]
struct CvParam {
    accession: String,
    value: Option<String>,
    unit_name: Option<String>,
    unit_accession: Option<String>,
}

struct BinaryArray {
    kind: String,
    data_type: Option<String>,
    compressed: bool,
    binary_text: Option<String>,
    cv_params: Vec<CvParam>,
    bytes: Option<Vec<u8>>,
    error: Option<String>,
}

struct SpectrumData {
    index: usize,
    scan_number: f64,
    ms_level: f64,
    title: Option<String>,
    rt: Option<f64>,
    polarity: Option<String>,
    default_array_length: f64,
    cv_params: Vec<CvParam>,
    binary_arrays: Vec<BinaryArray>,
}

struct RootData {
    spectra: Vec<SpectrumData>,
    problems: Vec<String>,
}

/* ---- attribute parsing --------------------------------------------------- */

fn parse_attributes(text: &str, out: &mut Vec<(String, String)>) {
    let mut rest = text;
    loop {
        rest = trim_ascii(rest);
        if rest.is_empty() {
            break;
        }
        let name_end = rest
            .bytes()
            .position(|b| b == b'=' || is_ascii_space(b))
            .unwrap_or(rest.len());
        let name = decode_entities(&rest[..name_end]);
        let mut after = &rest[name_end..];
        after = trim_ascii(after);
        let mut value = String::new();
        if let Some(stripped) = after.strip_prefix('=') {
            after = trim_ascii(stripped);
            if let Some(quote) = after.as_bytes().first() {
                if *quote == b'"' || *quote == b'\'' {
                    let inner = &after[1..];
                    let close = inner.bytes().position(|b| b == *quote);
                    value = match close {
                        Some(cq) => {
                            let v = decode_entities(&inner[..cq]);
                            after = &inner[cq + 1..];
                            v
                        }
                        None => {
                            let v = decode_entities(inner);
                            after = "";
                            v
                        }
                    };
                } else {
                    let ve = after.bytes().position(is_ascii_space).unwrap_or(after.len());
                    value = decode_entities(&after[..ve]);
                    after = &after[ve..];
                }
            }
        }
        if !name.is_empty() {
            out.push((name, value));
        }
        rest = after;
    }
}

fn attr<'a>(attrs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}

fn has_param(params: &[CvParam], accession: &str) -> bool {
    params.iter().any(|p| p.accession == accession)
}

/* First match of the fixed order f32, f64, i32, i64 — the same as the old DOM
   `arrayLayout` first-hasParam-wins, so both sides decide identically even on a
   doubly-declared invalid array. */
fn first_data_type(params: &[CvParam]) -> Option<String> {
    for accession in [FLOAT32, FLOAT64, INT32, INT64] {
        if has_param(params, accession) {
            let kind = match accession {
                FLOAT32 => "f32",
                FLOAT64 => "f64",
                INT32 => "i32",
                _ => "i64",
            };
            return Some(kind.to_string());
        }
    }
    None
}

fn scan_number_from(attrs: &[(String, String)], index: usize) -> f64 {
    let id = attr(attrs, "id").unwrap_or("");
    if let Some(cap_start) = id.find("scan=") {
        let digits: String = id[cap_start + 5..]
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if !digits.is_empty() {
            if let Some(parsed) = parse_int_strict(&digits) {
                return parsed;
            }
        }
    }
    if let Some(parsed) = attr(attrs, "index").and_then(parse_int_strict) {
        return parsed + 1.0;
    }
    index as f64 + 1.0
}

fn default_array_length_from(attrs: &[(String, String)]) -> f64 {
    let parsed = attr(attrs, "defaultArrayLength").and_then(parse_int_strict);
    match parsed {
        Some(value) if value != 0.0 => value,
        _ => 0.0,
    }
}

struct Frame {
    name: String,
    spectrum: Option<usize>,
    array: Option<usize>,
    is_binary: bool,
    text: String,
}

fn closest_spectrum(stack: &[Frame]) -> Option<usize> {
    stack.iter().rev().find_map(|f| f.spectrum)
}

/* ---- scanner (mirror of parseMzmlRaw, same steps, same order) ----------- */

fn parse_mzml(text: &str) -> RootData {
    let n = text.len();
    let mut spectra: Vec<SpectrumData> = Vec::new();
    let mut problems: Vec<String> = Vec::new();
    let mut stack: Vec<Frame> = Vec::new();
    let mut i = 0usize;
    while i < n {
        let lt = match text[i..].find('<') {
            Some(p) => i + p,
            None => break,
        };
        /* Text is only kept under a <binary>; base64 never contains '<', so this
           slice IS the binary content. */
        if lt > i && stack.last().map_or(false, |f| f.is_binary) {
            stack.last_mut().unwrap().text.push_str(&text[i..lt]);
        }
        if text[lt..].starts_with("<!--") {
            match text[lt..].find("-->") {
                Some(p) => i = lt + p + 3,
                None => i = n,
            }
            continue;
        }
        if text[lt..].starts_with("<?") {
            match text[lt..].find("?>") {
                Some(p) => i = lt + p + 2,
                None => i = n,
            }
            continue;
        }
        if text[lt..].starts_with("<![CDATA[") {
            match text[lt..].find("]]>") {
                Some(p) => i = lt + p + 3,
                None => i = n,
            }
            continue;
        }
        if text[lt..].starts_with("<!") {
            /* DOCTYPE: skip to the '>' outside the internal subset. */
            let mut depth = 0i32;
            let mut j = lt + 2;
            let mut end = n;
            while j < n {
                let b = text.as_bytes()[j];
                if b == b'[' {
                    depth += 1;
                } else if b == b']' && depth > 0 {
                    depth -= 1;
                } else if b == b'>' && depth == 0 {
                    end = j;
                    break;
                }
                j += 1;
            }
            i = if j >= n { n } else { end + 1 };
            continue;
        }
        let gt = match text[lt + 1..].find('>') {
            Some(p) => lt + 1 + p,
            None => break,
        };
        let mut body = &text[lt + 1..gt];
        i = gt + 1;
        let mut is_close = false;
        if let Some(stripped) = body.strip_prefix('/') {
            is_close = true;
            body = stripped;
        }
        let mut self_close = false;
        if let Some(stripped) = body.strip_suffix('/') {
            self_close = true;
            body = stripped;
        }
        let body = trim_ascii(body);
        let name_end = body.bytes().position(|b| is_ascii_space(b));
        let raw_name = match name_end {
            Some(p) => &body[..p],
            None => body,
        };
        let name = local_name(raw_name).to_string();
        let attrs_text = match name_end {
            Some(p) => &body[p..],
            None => "",
        };

        if is_close {
            if let Some(top) = stack.pop() {
                if top.is_binary && !stack.is_empty() {
                    if let Some(entry) = stack.last_mut() {
                        if entry.name == "binaryDataArray" {
                            if let (Some(spec_idx), Some(arr_idx)) = (entry.spectrum, entry.array) {
                                spectra[spec_idx].binary_arrays[arr_idx].binary_text = Some(top.text);
                            }
                        }
                    }
                }
            }
            continue;
        }

        if name == "spectrum" {
            let mut attrs = Vec::new();
            parse_attributes(attrs_text, &mut attrs);
            let index = spectra.len();
            spectra.push(SpectrumData {
                index,
                scan_number: scan_number_from(&attrs, index),
                ms_level: 1.0,
                title: None,
                rt: None,
                polarity: None,
                default_array_length: default_array_length_from(&attrs),
                cv_params: Vec::new(),
                binary_arrays: Vec::new(),
            });
            if !self_close {
                stack.push(Frame {
                    name,
                    spectrum: Some(index),
                    array: None,
                    is_binary: false,
                    text: String::new(),
                });
            }
            continue;
        }

        let enclosing = match closest_spectrum(&stack) {
            Some(idx) => idx,
            None => {
                if !self_close {
                    stack.push(Frame {
                        name,
                        spectrum: None,
                        array: None,
                        is_binary: false,
                        text: String::new(),
                    });
                }
                continue;
            }
        };

        if name == "binaryDataArray" {
            let arr_idx = spectra[enclosing].binary_arrays.len();
            spectra[enclosing].binary_arrays.push(BinaryArray {
                kind: "unknown".to_string(),
                data_type: None,
                compressed: false,
                binary_text: None,
                cv_params: Vec::new(),
                bytes: None,
                error: None,
            });
            if !self_close {
                stack.push(Frame {
                    name,
                    spectrum: Some(enclosing),
                    array: Some(arr_idx),
                    is_binary: false,
                    text: String::new(),
                });
            }
            continue;
        }
        if name == "cvParam" {
            let mut attrs = Vec::new();
            parse_attributes(attrs_text, &mut attrs);
            let param = CvParam {
                accession: attr(&attrs, "accession").unwrap_or("").to_string(),
                value: attr(&attrs, "value").map(|s| s.to_string()),
                unit_name: attr(&attrs, "unitName").map(|s| s.to_string()),
                unit_accession: attr(&attrs, "unitAccession").map(|s| s.to_string()),
            };
            spectra[enclosing].cv_params.push(param.clone());
            if let Some(top) = stack.last() {
                if top.name == "binaryDataArray" {
                    if let (Some(spec_idx), Some(arr_idx)) = (top.spectrum, top.array) {
                        spectra[spec_idx].binary_arrays[arr_idx].cv_params.push(param);
                    }
                }
            }
            if !self_close {
                stack.push(Frame {
                    name,
                    spectrum: Some(enclosing),
                    array: None,
                    is_binary: false,
                    text: String::new(),
                });
            }
            continue;
        }
        if name == "binary" {
            stack.push(Frame {
                name,
                spectrum: Some(enclosing),
                array: None,
                is_binary: true,
                text: String::new(),
            });
            continue;
        }
        if !self_close {
            stack.push(Frame {
                name,
                spectrum: Some(enclosing),
                array: None,
                is_binary: false,
                text: String::new(),
            });
        }
    }
    RootData { spectra, problems }
}

/* ---- interpretation (mirror of buildRaw) -------------------------------- */

fn first_param<'a>(params: &'a [CvParam], accession: &str) -> Option<&'a CvParam> {
    params.iter().find(|p| p.accession == accession)
}

fn finalize(mut root: RootData) -> RootData {
    for spec in &mut root.spectra {
        let ms = first_param(&spec.cv_params, MS_LEVEL)
            .and_then(|p| p.value.as_deref())
            .and_then(parse_float_strict);
        spec.ms_level = match ms {
            Some(value) if value != 0.0 => value,
            _ => 1.0,
        };
        if let Some(title_param) = first_param(&spec.cv_params, SPECTRUM_TITLE) {
            if let Some(value) = &title_param.value {
                spec.title = Some(value.clone());
            }
        }
        if let Some(rt_param) = first_param(&spec.cv_params, SCAN_START_TIME) {
            if let Some(value) = rt_param.value.as_deref() {
                if let Some(rt) = parse_float_strict(value) {
                    let unit = format!(
                        "{} {}",
                        rt_param.unit_name.as_deref().unwrap_or(""),
                        rt_param.unit_accession.as_deref().unwrap_or("")
                    )
                    .to_lowercase();
                    let in_seconds = unit.contains("second") || unit.contains("uo:0000010");
                    spec.rt = Some(if in_seconds { rt / 60.0 } else { rt });
                }
            }
        }
        spec.polarity = if has_param(&spec.cv_params, POSITIVE_SCAN) {
            Some("+".to_string())
        } else if has_param(&spec.cv_params, NEGATIVE_SCAN) {
            Some("-".to_string())
        } else {
            None
        };
        for array in &mut spec.binary_arrays {
            array.kind = if has_param(&array.cv_params, MZ_ARRAY) {
                "mz".to_string()
            } else if has_param(&array.cv_params, INTENSITY_ARRAY) {
                "intensity".to_string()
            } else {
                "unknown".to_string()
            };
            array.data_type = first_data_type(&array.cv_params);
            array.compressed = has_param(&array.cv_params, ZLIB);
            match &array.binary_text {
                None => array.error = Some("no <binary> element in binaryDataArray".to_string()),
                Some(text) => match base64_decode(text) {
                    Some(bytes) => array.bytes = Some(bytes),
                    None => array.error = Some("invalid base64 in <binary>".to_string()),
                },
            }
        }
    }
    root
}

/* ---- JS value construction ---------------------------------------------- */

fn set(obj: &Object, key: &str, value: &JsValue) {
    let _ = Reflect::set(obj, &JsValue::from_str(key), value);
}

fn build_result(root: &RootData) -> Result<JsValue, JsValue> {
    let object = Object::new();
    let spectra = Array::new();
    for spec in &root.spectra {
        let entry = Object::new();
        set(&entry, "index", &JsValue::from_f64(spec.index as f64));
        set(&entry, "scanNumber", &JsValue::from_f64(spec.scan_number));
        set(&entry, "msLevel", &JsValue::from_f64(spec.ms_level));
        match &spec.title {
            Some(title) => set(&entry, "title", &JsValue::from_str(title)),
            None => set(&entry, "title", &JsValue::NULL),
        }
        match &spec.rt {
            Some(rt) => set(&entry, "rt", &JsValue::from_f64(*rt)),
            None => set(&entry, "rt", &JsValue::NULL),
        }
        match &spec.polarity {
            Some(polarity) => set(&entry, "polarity", &JsValue::from_str(polarity)),
            None => set(&entry, "polarity", &JsValue::NULL),
        }
        set(
            &entry,
            "defaultArrayLength",
            &JsValue::from_f64(spec.default_array_length),
        );
        let arrays = Array::new();
        for array in &spec.binary_arrays {
            let item = Object::new();
            set(&item, "kind", &JsValue::from_str(&array.kind));
            match &array.data_type {
                Some(data_type) => set(&item, "dataType", &JsValue::from_str(data_type)),
                None => set(&item, "dataType", &JsValue::NULL),
            }
            set(&item, "compressed", &JsValue::from_bool(array.compressed));
            match &array.bytes {
                Some(bytes) => {
                    /* copy, not view: view() would borrow WASM linear memory that
                       the Vec's drop would later hand back to the allocator. */
                    let view = Uint8Array::from(bytes.as_slice());
                    set(&item, "bytes", &view.into());
                }
                None => set(&item, "bytes", &JsValue::NULL),
            }
            match &array.error {
                Some(error) => set(&item, "error", &JsValue::from_str(error)),
                None => set(&item, "error", &JsValue::NULL),
            }
            arrays.push(&item);
        }
        set(&entry, "binaryArrays", &arrays);
        spectra.push(&entry);
    }
    set(&object, "spectra", &spectra);
    let problems = Array::new();
    for problem in &root.problems {
        problems.push(&JsValue::from_str(problem));
    }
    set(&object, "problems", &problems);
    Ok(object.into())
}

/* The same input → the same flat contract as scripts/mzmlParse.js
   `parseMzmlRaw`. The numeric decoding stays in finishSpectra (JS only). */
#[wasm_bindgen]
pub fn mzml_parse(input: &str) -> Result<JsValue, JsValue> {
    let root = parse_mzml(input);
    let root = finalize(root);
    build_result(&root)
}

