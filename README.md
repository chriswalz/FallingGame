# Silt

A falling-sand sandbox in the browser. Physics, heat, gas and lighting all run on the GPU through WebGPU. No build step, no dependencies.

## Play

**[Play in your browser](https://chriswalz.github.io/FallingGame/)**. Nothing to install.

It needs WebGPU: a current version of Chrome, Edge or Safari, with hardware acceleration switched on. Pick a material at the bottom and drag to pour it. If it runs slowly, lower **Detail** at the top.

## Run it yourself

With [Node.js](https://nodejs.org) installed:

```
git clone https://github.com/chriswalz/FallingGame.git
cd FallingGame
node serve.mjs
```

Then open http://localhost:5178. Opening `index.html` directly won't work, because browsers block its scripts outside a web server.

## Code

| File | What it does |
| --- | --- |
| `src/materials.js` | Material table: density, stiffness, friction, melting points, colours. Start here to add one. |
| `src/shaders-sim.js` | Physics: MLS-MPM matter, structural support, rigid pieces, water pressure in sand, heat, chemistry, gas flow |
| `src/sim.js` | Buffers, frame order, scene loading, undo |
| `src/shaders-render.js` | Splatting, G-buffer, radiance-cascade lighting, composite, bloom |
| `src/renderer.js` | Render targets and pass order |
| `src/scenes.js` | Starting scenes, including their machines |
| `src/devices.js` | Machines: tap, fan, heater, cooler, drain (artwork and placement) |
| `src/saves.js` | Saved scenes, kept in the browser's IndexedDB |
| `src/sound.js` | Mixer: turns the noise the simulation reports (the `LISTEN` pass) into beds and single hits |
| `src/synth.js` | Builds every sound from small physical models; no audio files |
| `src/main.js` | Input, controls, frame loop, quality levels |
| `test/physics.js` | Dev helper: checks fall, spin, tumbling, floating, water level, slopes and stacks against known answers. In the page: `(await import('/test/physics.js')).check()` |
| `test/run.js` | Dev helper: runs chosen physics tests on the current code next to named variants of it |
| `test/variants.js` | Dev helper: swaps lines in one shader to compare ideas without editing the source |
| `test/listen.js` | Dev helper: records a scene's noise, renders its audio offline, measures it and draws spectrograms |
| `test/sheet.js` | Dev helper: renders several moments of a scenario into one contact sheet |

## Keys

1-0 pick from the open group, T/H/C/G/W/B/E tools, [ ] or wheel brush size, Space pause, `.` step, Z undo, R reset, V next view, M sound, Esc closes a panel.

## Adding materials

For loose brittle solids, `breakStrain` is the impact speed that cracks a piece.

Up to 31 materials fit in the table; every slot is now used, so adding one means replacing one or widening `mats` in the shaders.
