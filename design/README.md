# Krest Brand & Design System

**Mark:** Kinetic Fold  
**Palette:** Titanium Orange (100% Solid Flat Colors — Zero Blends/Shading)

---

## 1. Logo Suite (`design/logos/`)

| Asset | Usage |
| :--- | :--- |
| `krest-mark-light.svg` | Primary mark on Silver / White surfaces (`#111317` + `#E85A19`) |
| `krest-mark-dark.svg` | Primary mark on Graphite surfaces (`#F1F3F5` + `#E85A19`) |
| `krest-mark-mono-dark.svg` | Single-color dark mark for print, stamps, or watermarks |
| `krest-mark-mono-light.svg` | Single-color white mark for solid accent or dark surfaces |
| `krest-lockup-light.svg` | Navbar & light document header (`Mark + Krest`) |
| `krest-lockup-dark.svg` | Dark mode header & footer lockup (`Mark + Krest`) |

## 2. App, Browser & UI Icons (`design/icons/`)

### App & Favicon Suite
- `favicon.svg` — Scalable vector browser icon (`64x64` squircle)
- `favicon-32x32.png` — Standard browser tab PNG
- `apple-touch-icon.png` — iOS Home Screen (`180x180`)
- `icon-192.png` / `icon-512.png` — PWA & Android launcher icons (Dark Titanium)
- `app-icon-dark.svg` / `app-icon-orange.svg` — Master vector app tiles (`512x512`)
- `icon-orange-512.png` — High-impact International Orange app tile

### Domain UI Icon Set (`design/icons/ui/`)
10 cohesive `24x24` (`stroke-width: 1.75`) monoline icons inheriting `currentColor`:
`vault`, `oracle`, `agent`, `shield-policy`, `passkey`, `x402`, `freeze`, `explorer`, `yield`, `verified`.

## 3. Solid Color System (`tokens.json` / `tokens.css`)

| Token | Light Mode | Dark Mode | Role |
| :--- | :--- | :--- | :--- |
| `--krest-canvas` | `#F1F3F5` | `#111317` | Page background |
| `--krest-card` | `#FFFFFF` | `#181B21` | Elevated surface |
| `--krest-secondary` | `#E4E7EC` | `#22262F` | Pill / inset background |
| `--krest-border` | `#CFD5DF` | `#2E3440` | Hairline border |
| `--krest-ink` | `#111317` | `#F1F3F5` | Primary typography |
| `--krest-muted` | `#525A66` | `#9BA3B0` | Secondary typography |
| `--krest-accent` | `#E85A19` | `#E85A19` | Primary brand CTA |
| `--krest-settled` | `#0F766E` | `#10B981` | Verified / settled state |
| `--krest-caution` | `#B45309` | `#D97706` | Stale / threshold warning |
| `--krest-blocked` | `#C81E1E` | `#EF4444` | Policy rejected / frozen |

## 4. Responsive & Interaction Standards
- **Typography:** Apple SF Pro / Google Inter system stack with fluid `clamp()` sizing, tight display tracking (`-0.03em`), minimum `12px` caption size, and `tabular-nums` on all balances and rates.
- **Desktop Pointer Enhancements:** Magnetic buttons, solid-ring cursor spotlight, 3D card tilt, and custom cursor activate exclusively under `@media (hover: hover) and (pointer: fine)` and disable cleanly under `prefers-reduced-motion: reduce`.
