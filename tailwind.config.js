/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./popup.html",
    "./dashboard.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        dark: {
          bg: "#191817",
          card: "#2a2724",
          cardHover: "#1c273d",
          border: "#403b35",
          subtle: "#1c2536",
        },
        copper: {
          50: "#fff6ef",
          100: "#ffead9",
          200: "#edbe9a",
          300: "#edbe9a",
          400: "#e9aa78",
          500: "#bd794b",
          600: "#87492a",
          700: "#703d25",
          800: "#593425",
          900: "#422c23",
          950: "#2c1f19",
        }
      },
      fontFamily: {
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          "Inter",
          "Segoe UI",
          "Roboto",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};
