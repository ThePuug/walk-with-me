# ADR 0001: a static three.js page with baked light

Date: 2026-12-25. Status: accepted. Point 3 as changed on 2026-12-28.

## Context

The first places use Cycles materials, dozens of lamps and up to 37 million triangles. A mid-range phone can draw a few hundred thousand triangles with one or two simple lights.

## Decision

1. **three.js with three-mesh-bvh**, built by Vite into static files. Everything is bundled, decoders included.
2. **Light is baked in Blender** and stored in the `.glb`: as a light map for walls, floors and other large faces, and per vertex for furniture and plants. The page has no live lights and no shadow maps.
3. **The finished `.glb` is committed**, in `baked/` of the places; the `.blend` is not. Calculating the light takes a graphics card, publishing the page does not, so CI can do that. Each model carries a fingerprint of the files it was made from, and CI refuses one that is older than they are.
4. **Static hosting only.** File names carry a hash of their content, so they can be cached for a year; `index.html` is never cached.

## Consequences

- Rooms look close to the renders and run fast, but the time of day and moving doors are fixed at export.
- A change in Blender needs a new export and a new deployment.
- Any static host works.
