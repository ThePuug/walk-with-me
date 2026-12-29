/** Metres to the nearest thing one can bump into, beyond which more room makes no difference. */
export const ROOMY = 1.2;

/**
 * Where the picture begins, in metres before the eye. The depth buffer tells two faces apart the better the further away that is: 0.4 instead of 0.1
 * is four times as fine, and tiles on a wall no longer flicker from the other end of the garden. Close to a wall it has to be near, or one would
 * look through it: the corners of a wide picture are twice as far away as its middle.
 */
export const nearFor = (clearance: number): number => Math.min(0.4, Math.max(0.1, (clearance - 0.2) * 0.4));
