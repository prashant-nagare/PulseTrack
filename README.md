# PulseTrack · Health & Calorie Deficit Tracker

A private, multi-device health, weight, and calorie-deficit tracker powered by a **Dual-Target Rust Backend**:
- **Local Server**: Native Rust + Axum (`crates/server`) storing plain text files (`data/profile.json` and `data/logs.ndjson`) — zero database required.
- **Netlify Production**: Shared Rust engine (`crates/health-core`) compiled to **WebAssembly (`wasm32-unknown-unknown`)**, invoked from a thin Netlify Function (`netlify/functions/api.mts`) with **AES-256-GCM encrypted Netlify Blobs** storage.
- **Adaptive Multi-Device UI**: Responsive layout for laptops, tablets, and mobile phones (with bottom navigation + PWA support) and interactive **Apache ECharts** visualizations.

## Privacy & Git Hygiene
- `.gitignore` excludes `/data`, `*.ndjson`, `.env`, `.env.*`, `.netlify`, and `/target`.
- **Zero personal data or credentials are stored in Git.**
- All user data resides either locally in your gitignored `data/` folder or encrypted at rest in Netlify Blobs behind an authenticated `HttpOnly` session cookie.

---

## 1. Local Quick Start (Rust Only)

1. **Generate your login credentials & encryption keys** (writes a gitignored `.env` with `0600` permissions):
   ```bash
   cargo run -p server -- init-auth --write-env
   ```
   *(Or pass `--username myuser --password "MyStrongPassword"` directly.)*

2. **Start the Rust backend + UI**:
   ```bash
   cargo run -p server
   ```
   Open [http://127.0.0.1:3000](http://127.0.0.1:3000) in your browser.

---

## 2. Deploying Online to Netlify

1. **Rebuild the Rust WASM bundle** (already pre-built at `netlify/functions/wasm/health_core.wasm` — run this whenever you modify `crates/health-core`):
   ```bash
   ./scripts/build-wasm.sh
   ```

2. **Push the repository to Git** (verify `git status` shows no `.env` or `data/` files).

3. **Create a new Netlify site** connected to your Git repository:
   - Publish directory: `public`
   - Build command: `npm install` (already configured in `netlify.toml`)

4. **Set Secret Environment Variables in Netlify**:
   Go to **Site configuration → Environment variables** and add the 4 values printed by `cargo run -p server -- init-auth` (mark them as **Secret** with **Functions** scope):
   - `HEALTH_USER`
   - `HEALTH_PASSWORD_HASH`
   - `SESSION_SECRET`
   - `DATA_ENCRYPTION_KEY`

5. **Trigger a deploy** — your app is live behind encrypted login protection, and your health logs are encrypted with AES-256-GCM inside Netlify Blobs (`health-tracker-prod` for production, isolated per deploy context for previews).

---

## Features
- **First-Time Target Questionnaire**: Captures age, sex, height, current weight, goal weight, start/target dates, activity level, and optional targets (water, steps, sleep, protein, waist) with live Mifflin-St Jeor BMR/TDEE & safety checks.
- **Calorie Deficit Engine**: Computes maintenance TDEE, planned deficit, and **dynamic remaining-days deficit** recalculated from current weight and pending days.
- **Interactive Charts (Apache ECharts)**:
  - Weight Trajectory vs. Remaining Time (Actual weigh-ins, 7-day moving average, Ideal Pace, Projected Path).
  - Goal Progress % vs. Time Elapsed %.
  - Daily Calories & Deficit (30 days).
  - 180-Day Logging Consistency Heatmap & Lifestyle Trends (Water, Sleep, Steps, Waist, Mood/Energy).
- **What-If Deficit Simulator**: Interactive slider to test how different daily calorie deficits shift your projected finish date.
- **Export / Import**: Download or restore full backups in `.ndjson`, `.json`, or `.csv`.
