import { models } from "virtual:places";

/** A spot to jump to: metres as in Blender, angles in degrees (0 looks along Blender's +Y, positive turns left). */
export interface Place { name: string; at: number[]; yaw: number; pitch: number; /** Listed only while this layout is shown. */ layout?: number }
/** What the button says in this room, on the way to the first and to the second layout, and where the room is: x0, y0, x1, y1 as in Blender,
 *  and in a house with several floors the heights z0, z1 between which the feet are. bright: as in ModelEntry, but only in this room. */
export interface LayoutRoom { see: [string, string]; room: number[][]; bright?: number[] }
export const inRoom = (l: LayoutRoom, x: number, y: number, z: number): boolean => l.room.some(([x0, y0, x1, y1, z0 = -Infinity, z1 = Infinity]) => x > x0! && x < x1! && y > y0! && y < y1! && z >= z0 && z <= z1);
export interface ModelEntry { places: { group: string; places: Place[] }[]; id: string; title: string; line: string; url: string; sky: string | null; bytes: number; /** How bright the picture is in each layout, where a mood wants it darker than eyes would get used to; 1 if missing. */ bright?: number[]; /** Where the reflection in everything that shines is taken: x, y, z of the floor as in Blender. Where people start if missing. */ reflect?: number[]; /** Rooms that are there twice, as they are and as they are planned; one button switches all of them. */ layouts?: LayoutRoom[] }

/** The places on offer: every one in models.json of the places folder that has been exported, see export/places.mjs. */
export const MODELS: ModelEntry[] = models;
