//! wasm-bindgen wrapper around Brave's adblock-rust engine.
//!
//! Used by the webOS JS service (Node 16) to match network requests and to
//! produce the scriptlets injected into YouTube, and by the build tools
//! (Node 22) to bake those scriptlets into the app's userscript.

use adblock::lists::ParseOptions;
use adblock::request::Request;
use adblock::resources::{PermissionMask, Resource};
use adblock::{Engine as AdblockEngine, FilterSet};
use serde::Serialize;
use wasm_bindgen::prelude::*;

/// Collects filter lists before compiling them into an [`Engine`].
#[wasm_bindgen]
pub struct FilterSetBuilder {
    set: FilterSet,
    rules: u32,
}

#[wasm_bindgen]
impl FilterSetBuilder {
    #[wasm_bindgen(constructor)]
    pub fn new(debug: bool) -> FilterSetBuilder {
        FilterSetBuilder { set: FilterSet::new(debug), rules: 0 }
    }

    /// Adds a list in ABP/uBO syntax. `permission` grants trusted scriptlets
    /// to the list's rules, as Brave does for its first-party and uBO lists.
    #[wasm_bindgen(js_name = addList)]
    pub fn add_list(&mut self, text: String, permission: u8) {
        self.rules += text.lines().filter(|l| !l.is_empty() && !l.starts_with('!')).count() as u32;
        let opts = ParseOptions {
            permissions: PermissionMask::from_bits(permission),
            ..ParseOptions::default()
        };
        self.set.add_filter_list(text, opts);
    }

    /// Non-comment lines seen so far (an upper bound on parsed rules).
    #[wasm_bindgen(getter)]
    pub fn rules(&self) -> u32 {
        self.rules
    }

    pub fn build(self) -> Engine {
        Engine { inner: AdblockEngine::new_with_filter_set(self.set) }
    }
}

#[wasm_bindgen]
pub struct Engine {
    inner: AdblockEngine,
}

#[derive(Serialize)]
struct CheckResult {
    block: bool,
    important: bool,
    filter: Option<String>,
    exception: Option<String>,
    redirect: Option<String>,
    rewritten_url: Option<String>,
}

fn to_json<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "null".into())
}

#[wasm_bindgen]
impl Engine {
    /// Restores an engine produced by [`Engine::serialize`].
    #[wasm_bindgen(js_name = fromSerialized)]
    pub fn from_serialized(bytes: &[u8]) -> Result<Engine, JsError> {
        let mut inner = AdblockEngine::default();
        inner
            .deserialize(bytes)
            .map_err(|e| JsError::new(&format!("deserialize failed: {e:?}")))?;
        Ok(Engine { inner })
    }

    /// Loads redirect and scriptlet resources, as a JSON array in the
    /// format of brave/adblock-resources `dist/resources.json`.
    #[wasm_bindgen(js_name = useResources)]
    pub fn use_resources(&mut self, json: &str) -> Result<u32, JsError> {
        let resources: Vec<Resource> =
            serde_json::from_str(json).map_err(|e| JsError::new(&e.to_string()))?;
        let count = resources.len() as u32;
        self.inner.use_resources(resources);
        Ok(count)
    }

    /// Matches a network request. Returns JSON:
    /// `{block, important, filter, exception, redirect, rewritten_url}`.
    pub fn check(&self, url: &str, source_url: &str, request_type: &str) -> String {
        let request = match Request::new(url, source_url, request_type, "GET") {
            Ok(r) => r,
            Err(_) => {
                return to_json(&CheckResult {
                    block: false,
                    important: false,
                    filter: None,
                    exception: None,
                    redirect: None,
                    rewritten_url: None,
                })
            }
        };
        let r = self.inner.check_network_request(&request);
        to_json(&CheckResult {
            block: r.should_block(),
            important: r.important,
            filter: r.filter.as_ref().map(|f| format!("{f:?}")),
            exception: r.exception.as_ref().map(|f| format!("{f:?}")),
            redirect: r.redirect,
            rewritten_url: r.rewritten_url,
        })
    }

    /// Cosmetic resources for a page URL. Returns JSON with `hide_selectors`,
    /// `procedural_actions`, `exceptions`, `injected_script` and `generichide`.
    pub fn cosmetic(&self, url: &str) -> String {
        to_json(&self.inner.url_cosmetic_resources(url))
    }

    pub fn serialize(&self) -> Vec<u8> {
        self.inner.serialize()
    }
}
