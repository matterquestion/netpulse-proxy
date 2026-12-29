/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        surface: {
          950: '#090d16',
          900: '#0f1624',
          850: '#141d2e',
          800: '#1a253a',
          700: '#24324d'
        }
      }
    }
  },
  plugins: []
};
