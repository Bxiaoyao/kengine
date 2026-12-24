import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        paper: "#FAF9F5", parchment: "#F3F1EA", surface: "#FFFFFF", ink: "#141311", body: "#2C2A26",
        muted: "#6F6C64", hairline: "#E5E1D6", forest: "#1B5E46", "forest-soft": "#E9F2EE",
        terracotta: "#B54534", "terracotta-soft": "#FDF2F0", highlight: "#F4E9A8", "highlight-line": "#C9B146",
      },
      fontFamily: {
        serif: ["Georgia", "Songti SC", "Noto Serif SC Variable", "Noto Serif SC", "serif"],
        sans: ["-apple-system", "BlinkMacSystemFont", "PingFang SC", "Microsoft YaHei", "sans-serif"],
        mono: ["JetBrains Mono Variable", "Consolas", "monospace"],
      },
    },
  },
} satisfies Config;
