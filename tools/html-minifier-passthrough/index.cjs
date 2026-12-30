'use strict';

// html-webpack-plugin is only installed as part of Storybook's webpack builder, which this workspace never runs (Vite
// builds Storybook). Minifying is a size optimisation, so unminified HTML keeps the plugin's contract if it ever runs.
// Why this exists and when to delete it: docs/dependency-notes.md.
module.exports = { minify: async (html) => html };
