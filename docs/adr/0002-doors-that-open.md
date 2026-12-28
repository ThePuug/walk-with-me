# ADR 0002: doors, cupboards and drawers that open

Date: 2026-12-25. Status: accepted. Replaces the last part of the first consequence of ADR 0001 ("moving doors are fixed at export").

## Context

Visitors want to open and shut doors, cupboards and drawers by tapping them. ADR 0001 stores all light in the model at export, and a phone cannot draw hundreds of small objects one by one.

## Decision

1. **One property, `open`, is the whole interface.** Anything in the `.blend` that is moved by a property called `open` (0 shut, 1 open) can be opened in the browser. The export finds it through the drivers; there is no list to keep.
2. **The way is stored, not the mechanism.** The export records where each stiff part ("leaf") is at 17 steps and keeps two of them if a straight turn or slide is enough. Hinges, sliding doors, drawers, the folding glass wall and the sectional garage door all work the same way.
3. **All leaves of one material stay one mesh.** Every point carries the number of its leaf, and the leaves are the bones of a skeleton. That costs about one extra draw call per material, whatever the number of doors.
4. **Light on a leaf is the best of four positions** (start, shut, half open, open), the sun only in the first. Doors are left out while the rest of the place is baked: cupboards would be black inside, and an open door would leave its shadow on the wall behind it. Only what keeps the daylight out stays where it is at the start, like the shut garage door (`bake_shut` in `models.json`).
5. **Only shut leaves stand in the way.** Open or moving ones let people pass, so nobody gets trapped.

## Consequences

- A new door in the scripts works in the browser after the next export, without code.
- Light and shadows around a door do not change when it moves. Shutting all doors does not make a room darker.
- Cupboards need an inside in the model, not just a front.
