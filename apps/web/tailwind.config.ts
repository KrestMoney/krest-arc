import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["selector", '[data-theme="dark"]'],
  content: [
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        canvas: "var(--krest-canvas)",
        card: "var(--krest-card)",
        secondary: "var(--krest-secondary)",
        border: "var(--krest-border)",
        ink: "var(--krest-ink)",
        muted: "var(--krest-muted)",
        accent: "var(--krest-accent)",
        "accent-hover": "var(--krest-accent-hover)",
        settled: "var(--krest-settled)",
        caution: "var(--krest-caution)",
        blocked: "var(--krest-blocked)",
      },
      fontFamily: {
        display: ["var(--krest-font-display)"],
        sans: ["var(--krest-font-sans)"],
        mono: ["var(--krest-font-mono)"],
      },
    },
  },
  plugins: [],
};

export default config;
