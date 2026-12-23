# Standalone sing game

The sing game (`SingGame.svelte`) on a page of its own, with the bundled
Lacrymosa and a small built-in synth: no Backend, no accounts, no soundfont.
For trying the game on a phone without deploying the app.

    npx vite build --config standalone/vite.config.ts

writes one self-contained file, `standalone/dist/index.html` (not committed).
The page needs HTTPS or `localhost` for the microphone. `#demo` swaps the
microphone for a made-up voice.
