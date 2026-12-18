<div align="center">

<img src="docs/banner.svg" alt="PulseTrack — Private Health, Weight Trajectory & Dynamic Calorie Deficit Analytics" width="100%" />

<br /><br />

[![Rust](https://img.shields.io/badge/Backend-Rust%20%2B%20Axum-000000?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![WebAssembly](https://img.shields.io/badge/Edge%20Runtime-WebAssembly-654FF0?style=for-the-badge&logo=webassembly&logoColor=white)](https://webassembly.org/)
[![Apache ECharts](https://img.shields.io/badge/Charts-Apache%20ECharts%205-AA344D?style=for-the-badge&logo=apacheecharts&logoColor=white)](https://echarts.apache.org/)
[![Netlify Blobs](https://img.shields.io/badge/Hosting-Netlify%20Functions%20%2B%20Blobs-00C7B7?style=for-the-badge&logo=netlify&logoColor=white)](https://www.netlify.com/)
[![AES-256-GCM](https://img.shields.io/badge/Storage-AES--256--GCM%20Text%20Files-10B981?style=for-the-badge&logo=letsencrypt&logoColor=white)](#security--zero-personal-data-in-git)

<p>
  <strong>PulseTrack</strong> is a private, self-hosted health, weight, and calorie-deficit analytics platform powered by a <strong>Dual-Target Rust Engine</strong> — running natively on your laptop with plain text files, and compiling to <strong>WebAssembly</strong> on Netlify with <strong>AES-256-GCM encrypted Blobs</strong>.
  <br />
  <em>Zero databases. Zero third-party trackers. Zero personal data in Git.</em>
</p>

<a href="https://app.netlify.com/start/deploy?repository=https://github.com/prashant-nagare/PulseTrack">
  <img src="https://www.netlify.com/img/deploy/button.svg" alt="Deploy to Netlify" />
</a>

</div>

---

## Visual Tour

### Interactive Analytics & Weight Trajectory (Dark Mode)
Track actual weigh-ins alongside a smoothed **7-Day Moving Average**, your **Ideal Linear Pace**, and an **OLS Regression Projected Finish Path** extending across your remaining days — plus real-time **Goal Progress % vs. Time Elapsed %** and **30-Day Calorie Deficit** charts.

<p align="center">
  <img src="docs/screenshots/charts-showcase.png" alt="PulseTrack Interactive ECharts Dashboard" width="100%" />
</p>

### Dynamic Calorie Deficit Engine & Goal Timeline
Automatically calculates **Mifflin-St Jeor BMR**, **TDEE**, **BMI**, **Days Elapsed vs. Days Pending**, and dynamically recalculates the **exact daily calorie deficit** needed from your current weight and remaining days.

<p align="center">
  <img src="docs/screenshots/dashboard-dark.png" alt="PulseTrack Goal Timeline and Calorie Deficit Engine" width="100%" />
</p>

### 180-Day Consistency Heatmap & What-If Deficit Simulator
Explore 30-day lifestyle trends (Water, Sleep, Steps, Waist, Mood/Energy), a GitHub-style 180-day logging consistency heatmap, and an interactive **What-If Deficit Simulator** slider to see how changing your daily deficit shifts your projected finish date.

<p align="center">
  <img src="docs/screenshots/trends-simulator.png" alt="PulseTrack Trends, Heatmap and What-If Deficit Simulator" width="100%" />
</p>

### Adaptive Multi-Device Experience (Light Theme & Mobile PWA)
Built with fluid CSS Grid, container-safe layouts, Dark & Light theme switching, Metric/Imperial toggles, and a native-feeling mobile bottom tab bar + floating `+` Quick-Log action.

<table>
  <tr>
    <td width="70%" valign="top">
      <p align="center"><strong>Desktop &amp; Tablet (Light Theme)</strong></p>
      <img src="docs/screenshots/dashboard-light.png" alt="PulseTrack Light Theme Desktop Dashboard" width="100%" />
    </td>
    <td width="30%" valign="top">
      <p align="center"><strong>Mobile Viewport (390px PWA)</strong></p>
      <img src="docs/screenshots/mobile-view.png" alt="PulseTrack Mobile Bottom Navigation View" width="100%" />
    </td>
  </tr>
</table>

---

## Key Features

- **3-Step Target Questionnaire (with Live Preview)**: Set age, biological sex, height, current weight, goal weight, start/target dates, activity level, and optional lifestyle targets (water, steps, sleep, protein, waist) with instant BMR, TDEE, BMI, calorie deficit, and **safety guardrail** checks.
- **Dynamic Calorie Deficit Engine**: Computes original planned deficit *and* dynamically adjusts your daily calorie budget as your weight changes and days count down (`7,700 kcal/kg`).
- **8 Log Categories + Quick-Log Drawer (`L` shortcut)**: Log Weight (with body fat % & time of day), Nutrition/Calories & Macros, Exercise & Steps, Water (`+250ml` 1-click button), Sleep duration/quality, Body Measurements, Mood/Energy, and Notes.
- **Rich Apache ECharts 5 Suite**:
  - Weight Trajectory vs. Remaining Time (`14D`, `30D`, `Full Goal` zoom)
  - Goal Achieved % vs. Time Elapsed %
  - Daily Calories & Deficit vs. Target Budget & TDEE
  - 180-Day Logging Consistency Calendar Heatmap
  - Switchable 30-Day Lifestyle Trends
- **What-If Deficit Simulator & Milestones**: Test any daily deficit from `100` to `1,200 kcal/day` and unlock milestone badges (`First Weigh-In`, `7-Day Streak`, `25%`, `50%`, `30-Day Consistency`, `Goal Achieved`).
- **Zero-Database Text Storage & Backups**: Uses human-readable `profile.json` + append-friendly `logs.ndjson`, with one-click **Export / Import** in `.ndjson`, `.json`, and `.csv`.

---

## Dual-Target Rust Architecture

The exact same Rust crate ([`crates/health-core`](crates/health-core)) powers both local native execution and Netlify serverless production:

```mermaid
flowchart LR
    UI["Adaptive Web UI (HTML5 + CSS + Apache ECharts + PWA)"] -->|HTTPS / Cookie Auth| Router{"Deployment Target"}

    Router -->|"Local: cargo run -p server"| Axum["Rust Axum Server (crates/server)"]
    Router -->|"Online: Netlify CDN + Functions"| Fn["Netlify Function (api.mts)"]

    Axum -->|"Native rlib"| Core["Shared Rust Core (crates/health-core)\nBMR/TDEE • Deficit Math • OLS Trends\nPBKDF2-SHA256 • HMAC • AES-256-GCM"]
    Fn -->|"401 KB WebAssembly"| Core

    Axum -->|"Plain / Encrypted Text"| LocalFiles[("data/profile.json\ndata/logs.ndjson")]
    Fn -->|"AES-256-GCM Ciphertext"| Blobs[("Netlify Blobs\n(Strong Consistency)")]
```

---

## Security & Zero Personal Data in Git

- **Encrypted Login Gate**: Passwords are verified using **PBKDF2-SHA256** (`600,000` iterations, constant-time `subtle` comparison), protected by sliding-window IP rate limiting (`5` failures / `15 min`), and backed by **HMAC-SHA256 signed `HttpOnly; SameSite=Strict` cookies**.
- **Encryption at Rest**: On Netlify (and optionally locally via `ENCRYPT_LOCAL_DATA=true`), `profile.json` and `logs.ndjson` are sealed in `v1:<nonce>:<ciphertext>` **AES-256-GCM** envelopes using `DATA_ENCRYPTION_KEY`.
- **Git Hygiene**: [`.gitignore`](.gitignore) strictly excludes `/data`, `*.ndjson`, `.env`, `.env.*`, `/target`, `.netlify`, and `node_modules`. *All screenshots in this repository use temporary fictional demo data.*

---

## 1. Local Quick Start (Rust Only)

```bash
git clone https://github.com/prashant-nagare/PulseTrack.git
cd PulseTrack

# 1. Generate login credentials & encryption keys into a gitignored .env
cargo run -p server --release -- init-auth --write-env

# 2. Start the Rust Axum backend + web UI
cargo run -p server --release
```

Open **[http://127.0.0.1:3000](http://127.0.0.1:3000)** and sign in.

---

## 2. Deploy Online to Netlify

Click **Deploy to Netlify** above (or connect your forked/cloned repo in the Netlify dashboard — [`netlify.toml`](netlify.toml) pre-configures everything):

1. **Build Settings** (auto-detected from `netlify.toml`):
   - **Build command:** `npm install`
   - **Publish directory:** `public`
   - **Functions directory:** `netlify/functions`
2. **Environment Variables** (add under **Site configuration → Environment variables**, Functions scope, marked **Secret**):
   Run `cargo run -p server -- init-auth` locally (without `--write-env`) and paste the 4 printed values:
   - `HEALTH_USER`
   - `HEALTH_PASSWORD_HASH`
   - `SESSION_SECRET`
   - `DATA_ENCRYPTION_KEY`
3. **Deploy!** Whenever you modify Rust domain logic in `crates/health-core`, rebuild the pre-bundled WASM module with:
   ```bash
   ./scripts/build-wasm.sh
   ```

---

## 3. Native Linux & Android Apps (Tauri v2)

PulseTrack ships with a **Tauri v2** native wrapper (`src-tauri/`) offering two storage modes right from the welcome screen (switchable anytime under **Goals & Data**):

- **Cloud Sync Mode**: Syncs encrypted logs across Linux, Android, and Web via your Netlify backend (`https://mypulsetrack.netlify.app` by default), with an offline queue and `POST /api/sync` merge.
- **Local Only (On-Device) Mode**: Runs the embedded Rust `health_core.wasm` engine directly on-device and saves `profile.json` + `logs.ndjson` into your local app data folder — **zero server, login, or internet required**.

### Option A: Build Automatically on GitHub Actions (Zero Local SDKs)
Trigger the **`Build Native Apps (Linux & Android)`** workflow in the GitHub **Actions** tab (or push a tag like `v0.1.0`) to download ready-to-install:
- Linux `.AppImage`, `.deb`, and `.rpm` packages
- Android `.apk`

### Option B: Build Locally (Fedora Linux & Android)
```bash
# Linux (Fedora) — installs WebKitGTK/GTK3 devel headers + Tauri CLI and builds AppImage/RPM/DEB
./scripts/setup-linux-fedora.sh
./scripts/build-linux.sh

# Android — installs Android SDK/NDK into ~/Android/Sdk + Rust targets and builds APK
./scripts/setup-android-sdk.sh
./scripts/build-android.sh
```

---

## Project Structure

```text
PulseTrack/
├── crates/
│   ├── health-core/        # Shared Rust domain, BMR/TDEE/deficit math, crypto, NDJSON & WASM ABI
│   └── server/             # Native Rust Axum server + `init-auth` CLI helper
├── public/                 # Responsive UI, CSS themes, vendored Apache ECharts & PWA manifest
├── src-tauri/              # Tauri v2 native Linux & Android project
├── netlify/functions/
│   ├── api.mts             # Serverless TypeScript bridge calling health_core.wasm + Netlify Blobs
│   └── wasm/               # Pre-compiled 401 KB release health_core.wasm
├── docs/                   # Banner SVG & showcase screenshots
├── scripts/                # WASM, Linux & Android setup/build scripts
└── netlify.toml            # Netlify build, headers, WASM bundling & SPA redirects
```
