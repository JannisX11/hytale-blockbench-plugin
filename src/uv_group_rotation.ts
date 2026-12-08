//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { isHytaleFormat } from "./formats";

// Several selected cube faces rotating as one rigid group around the center of their combined bounds
export interface UVGroupRotation {
    faces: { face: CubeFace; center: [number, number] }[];
    center: [number, number];
    size: [number, number];
    grid: number;
}

/** Captures the selected faces before a rotation; null unless 2+ faces of a Hytale format are selected */
export function captureUVGroupRotation(elements: OutlinerElement[]): UVGroupRotation | null {
    if (!isHytaleFormat()) return null;
    let faces: UVGroupRotation['faces'] = [];
    let min = [Infinity, Infinity], max = [-Infinity, -Infinity];
    for (let el of elements) {
        if (!(el instanceof Cube) || el.box_uv) continue;
        for (let fkey of UVEditor.getSelectedFaces(el)) {
            let face = el.faces[fkey as CubeFaceDirection];
            if (!face || face.texture === null) continue;
            let rect = face.getBoundingRect();
            faces.push({ face, center: [rect.ax + rect.w / 2, rect.ay + rect.h / 2] });
            min = [Math.min(min[0], rect.ax), Math.min(min[1], rect.ay)];
            max = [Math.max(max[0], rect.bx), Math.max(max[1], rect.by)];
        }
    }
    if (faces.length < 2) return null;

    let texture = UVEditor.texture as Texture | false;
    let grid = texture ? UVEditor.getUVWidth() / texture.width : 1;
    return {
        faces,
        center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2],
        size: [max[0] - min[0], max[1] - min[1]],
        grid,
    };
}

/** Moves each face so the group appears rotated by `degrees` (the face.rotation delta) from its captured layout */
export function applyUVGroupRotation(group: UVGroupRotation, degrees: number) {
    let quarterTurns = (((Math.round(degrees / 90)) % 4) + 4) % 4;
    let [cx, cy] = group.center;
    let [w, h] = group.size;

    // A W×H group turned 90° lands half a pixel off-grid when W+H is odd: snap it back,
    // in opposite directions for landscape and portrait results so turning back returns exactly
    let shift = 0;
    let odd = Math.round((w + h) / group.grid) % 2 === 1;
    if (odd && quarterTurns % 2 === 1) {
        shift = (h > w ? 0.5 : -0.5) * group.grid;
    }

    let targets = group.faces.map(({ face, center }) => {
        let dx = center[0] - cx, dy = center[1] - cy;
        // face.rotation +90 turns the texture counter-clockwise on screen
        for (let i = 0; i < quarterTurns; i++) [dx, dy] = [dy, -dx];
        return { face, x: cx + dx + shift, y: cy + dy + shift };
    });

    let offset = [0, 0];
    if (UVEditor.isUVClamped()) {
        let min = [Infinity, Infinity], max = [-Infinity, -Infinity];
        for (let { face, x, y } of targets) {
            let rect = face.getBoundingRect();
            min = [Math.min(min[0], x - rect.w / 2), Math.min(min[1], y - rect.h / 2)];
            max = [Math.max(max[0], x + rect.w / 2), Math.max(max[1], y + rect.h / 2)];
        }
        offset = [
            Math.max(0, -min[0]) - Math.max(0, max[0] - UVEditor.getUVWidth()),
            Math.max(0, -min[1]) - Math.max(0, max[1] - UVEditor.getUVHeight()),
        ];
    }

    let cubes = new Set<Cube>();
    for (let { face, x, y } of targets) {
        let rect = face.getBoundingRect();
        let mx = x + offset[0] - (rect.ax + rect.w / 2);
        let my = y + offset[1] - (rect.ay + rect.h / 2);
        face.uv[0] += mx;
        face.uv[2] += mx;
        face.uv[1] += my;
        face.uv[3] += my;
        cubes.add(face.cube);
    }
    for (let cube of cubes) cube.preview_controller.updateUV(cube);
}
