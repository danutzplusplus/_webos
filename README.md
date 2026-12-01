# YouTube with Brave Shields for LG webOS TV

A webOS TV app (webOS 24/25) that opens YouTube's TV interface (`youtube.com/tv`) and blocks its ads with
**Brave's own ad-block engine**, [adblock-rust](https://github.com/brave/adblock-rust). It uses an unmodified copy of the crate Brave
vendors at `third_party/rust/chromium_crates_io/vendor/adblock-v0_13`, kept in `rust/vendor/` so `_webos` builds on its
own, loaded with the default filter lists Brave Shields uses.

- [Why not the Brave browser itself?](#why-not-the-brave-browser-itself)
- [Architecture](#architecture)
- [Layout](#layout)
- [Building the .ipk](#building-the-ipk)
- [Running in the simulator](#running-in-the-simulator)
- [Installing on a TV](#installing-on-a-tv)
- [Updating filters](#updating-filters)
- [Status and limitations](#status-and-limitations)

## Why not the Brave browser itself?

Third-party webOS TV apps can only be **web apps** (HTML/JS run by the TV's Chromium-based Web App Manager, WAM) plus
optional **JS services** on Node.js 16. Native binaries aren't allowed, so Chromium/brave-core can't be shipped. Brave's
blocking, however, lives in adblock-rust. That is a plain Rust library, so it compiles to WebAssembly and runs in the
service, in Node on the build machine, or in a page.

## Architecture

```mermaid
flowchart LR
    subgraph TV["LG webOS TV"]
        subgraph APP["Web app com.brave.youtube"]
            IDX["index.html<br/>splash, then youtube.com/tv"]
            US["webOSUserScripts/userScript.js<br/>(injected by WAM at document start)"]
        end
        subgraph SVC["JS service com.brave.youtube.service (Node 16)"]
            API["luna API: getResources, check,<br/>status, updateLists, keepAlive"]
            ENG["adblock-rust (wasm)<br/>Brave default lists + resources"]
        end
    end
    YT[("youtube.com")]
    LISTS[("Brave / uBO / EasyList<br/>list hosts")]

    IDX --> YT
    US -- "runs inside the YouTube page" --> YT
    US -- "PalmServiceBridge<br/>getResources" --> API
    API --> ENG
    ENG -- "refresh every 3 days" --> LISTS
```

YouTube serves ads from its own domains, so blocking network requests alone doesn't stop them. Brave, like uBO, removes
them with **scriptlets**: `json-prune`, `json-prune-fetch-response`, `set-constant` and others, applied to the player and
browse responses. adblock-rust produces those scripts per URL (`url_cosmetic_resources(url).injected_script`).

The userscript runs at document start in every page the app loads. In order, it does this:

1. **Brave scriptlets.** At build time it gets the `injected_script` the engine produces for `youtube.com` (95 KB from
   Brave's default lists) and inlines it as code rather than `eval`, so YouTube's CSP can't block it. If a newer copy
   from the service is cached, that copy is used instead.
2. **TV safety net.** It hooks `JSON.parse` and `Response.json()` to prune `adPlacements`, `playerAds`, `adSlots`,
   masthead and ad-slot renderers. It blocks ad requests (doubleclick, `/pagead/`, `/api/stats/ads` and similar). The
   build fails if any of those patterns isn't blocked by Brave's engine too, or if one matches a URL YouTube needs. It
   also applies Brave's cosmetic CSS. As a last resort it mutes, fast-forwards and skips any ad that still starts.
3. **Service sync.** It asks the service for its filter version. If the service has newer lists, the fresher scriptlets
   are cached in `localStorage` for the next launch.

The YouTube TV client gets its player response over YouTube's "onesie" `initplayback` channel, not from
`/youtubei/v1/player`. That response is decoded in JS and goes through `JSON.parse`, which is where the scriptlets and
the safety net remove the ads.

The **service** owns the live engine. It loads the bundled list snapshot (or a newer download) and caches the
serialized engine in its data dir: about 0.6 s cold, 30 ms warm, around 115 MB RSS. Every 3 days it re-downloads the
lists, and it only switches to the new engine if that engine still produces YouTube ad scriptlets.

## Layout

```
_webos/
  kits/                    portable tools (git-ignored): node 16, node 22 + @webos-tools/cli, Simulator 25
  app/                     web app com.brave.youtube
    appinfo.json, index.html, img/
    webOSUserScripts/userScript.js   GENERATED from app-src/ (do not edit)
  app-src/userScript.template.js     userscript source
  service/                 JS service com.brave.youtube.service
    index.js               luna method registration + keepAlive
    api.js                 getResources / check / status / updateLists, list refresh
    engine.js              wasm engine loading, serialization cache
    lists/                 bundled snapshot: Brave default lists, resources.json, manifest.json
    pkg/                   GENERATED adblock-rust wasm + JS glue
  rust/adblock-wasm/       wasm-bindgen wrapper over the vendored adblock-rust
  rust/vendor/adblock-v0_13/   unmodified copy of Brave's vendored adblock-rust 0.13.6
  tools/
    fetch-lists.js         downloads Brave's default lists (from Brave's list_catalog.json) and assembles resources
    ubo-resources.js       reads uBO scriptlets/redirects statically, as brave-core-crx-packager does (no uBO code runs)
    gen-userscript.js      bakes the engine's YouTube scriptlets + verified block patterns into the userscript
    engine-check.js        engine sanity checks on Node 16
    test-userscript.js     runs the userscript in a sandbox with ad-laden player/browse responses
    test-service.js        service API checks on Node 16 (--update also tests the live list refresh)
    sim.js / simctl.js     simulator harness (see below) and its CLI
    e2e.js                 plays videos in the simulator and fails if an ad runs
    make-icons.js          renders the icons
  scripts/build.ps1        wasm build -> lists -> checks -> userscript -> ares-package -> dist/ [-> e2e]
  runme.ps1                run in Simulator 25 with Shields (or -NoShields)
  dist/                    GENERATED .ipk
```

## Building the .ipk

Requirements: Rust stable and nightly (with `rust-src`), `wasm-bindgen-cli` 0.2.130 (it must match the crate's pin),
Git, and the `kits/` folder.

```powershell
.\scripts\build.ps1                 # -> dist\com.brave.youtube_<version>_all.ipk
.\scripts\build.ps1 -UpdateLists    # refresh Brave's lists + resources first
.\scripts\build.ps1 -E2E            # also verify ad-free playback in the simulator
.\scripts\build.ps1 -SkipWasm       # reuse service\pkg
```

The wasm is built with `-Z build-std` for MVP plus the post-MVP features that V8 9.4 supports, because Node 16 on the TV
rejects Rust's prebuilt wasm std (same approach as lgSmbClient).

## Running in the simulator

```powershell
.\runme.ps1              # Brave Shields on
.\runme.ps1 -NoShields   # control: same app without the userscript
```

The simulator doesn't implement WAM's `webOSUserScripts` injection. `tools/sim.js` therefore starts it with a DevTools
port and injects the userscript into every document through `Page.addScriptToEvaluateOnNewDocument`, which mirrors
what the TV does. It also registers `service/` in the simulator's JS-service list (in
`%APPDATA%\webos-simulator\webos-tv-simulator-25.json`, backup in `*.brave-bak`), so the luna calls work. While it runs,
`tools/simctl.js` can drive the app:

```
node tools/simctl.js state                 # video time/duration, focus, Shields stats
node tools/simctl.js key ArrowDown|Enter|Back
node tools/simctl.js shot out.png
node tools/simctl.js eval "location.hash = '#/watch?v=kJQP7kiw5Fk'"
```

`tools/e2e.js` enters YouTube as a guest, checks the home screen for the "Sponsored" masthead, plays three music videos
that usually carry pre-rolls, and compares the `<video>` duration with each video's real length. These are the results
in Simulator 25 (webOS 25 UA, Chrome 120), two runs per mode:

| Mode | Home masthead ad | Videos with ads | Played to real length |
|---|---|---|---|
| Control (`--no-inject`) | yes, both runs | 1/3 (15–20 s skippable pre-roll), both runs | 3/3 |
| Brave Shields | no | 0/3 | 3/3 |

## Installing on a TV

The app needs **Developer Mode** (or Homebrew Channel). The LG Content Store wouldn't accept it.

```powershell
ares-setup-device                    # add the TV (Developer Mode app shows IP + passphrase)
.\scripts\build.ps1 -Install tv      # installs and launches
```

## Updating filters

- **On the TV:** the service refreshes the lists by itself every 3 days. The next app launch picks up the newer
  scriptlets. `luna://com.brave.youtube.service/updateLists {"force": true}` forces a refresh.
- **In the build:** `.\scripts\build.ps1 -UpdateLists` re-fetches Brave's list catalog, the lists, Brave's
  `resources.json` and uBO's scriptlets, then bakes a new userscript.

## Status and limitations

- **Verified:** wasm engine on Node 16, service API and live list refresh, userscript sandbox tests, `.ipk` packaging,
  and ad-free playback in Simulator 25.
- **Not yet verified on a physical TV.** WAM's `webOSUserScripts` injection and `PalmServiceBridge` access from the
  `youtube.com` origin are the two TV-only behaviours the design relies on. Both are emulated by the simulator harness.
- YouTube changes its ad delivery often. The service's list refresh picks up Brave's and uBO's fixes, and the skip
  fallback covers gaps. Server-side ad insertion, if YouTube rolls it out to TV clients, could not be pruned this way.
- Requires webOS 24/25 (Node 16 services, Chrome 108+/120 WAM).
