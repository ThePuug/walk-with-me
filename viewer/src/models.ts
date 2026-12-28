import { models } from "virtual:places";

/** A spot to jump to: metres as in Blender, angles in degrees (0 looks along Blender's +Y, positive turns left). */
export interface Place { name: string; at: number[]; yaw: number; pitch: number; /** Listed only while this layout is shown. */ layout?: number }
export interface ModelEntry { places: { group: string; places: Place[] }[]; id: string; title: string; line: string; url: string; sky: string | null; bytes: number; /** How bright the picture is in each layout, where a mood wants it darker than eyes would get used to; 1 if missing. */ bright?: number[]; /** Rooms that are there twice, as they are and as they are planned; one button switches all of them. What it says in each room, on the way to the first and to the second layout, and where the room is (x0, y0, x1, y1 as in Blender). */ layouts?: { see: [string, string]; room: [number, number, number, number][] }[] }

/** The places on offer: every one in models.json of the places folder that has been exported, see export/places.mjs. */
export const MODELS: ModelEntry[] = models;
