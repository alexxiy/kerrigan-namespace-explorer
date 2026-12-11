/** @type {import('tailwindcss').Config} */
module.exports = {
  // Most classes exist only in the HTML the views build (js/ui.js, js/views.js), so the scripts
  // must be scanned as well as the page: leaving one out purges the classes only it uses.
  content: ['./index.html', './js/*.js'],
  theme: {
    extend: {
      colors: {
        // Kerrigan's palette in place of Tailwind's purple, as kerrigan-name.space has it: the
        // class names stay purple-*, and every one of them is Kerrigan's.
        // 600 is the logo's purple and 400 the light purple of Kerrigan Core's Qt theme; the other
        // steps are tints and shades of them. Keep in step with css/style.css.
        purple: {
          50: '#f6f1fe',
          100: '#ede3fd',
          200: '#dccafc',
          300: '#cba8fb',
          400: '#bd81fb',
          500: '#a05ff4',
          600: '#8341ed',
          700: '#6c2fd0',
          800: '#5824a8',
          900: '#461d86',
          950: '#2a0f57',
        },
      },
    },
  },
  plugins: [],
};
