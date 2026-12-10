//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { isHytaleFormat } from "./formats";

// Selected faces as they were before a rotation, so every rotation step is applied from this layout
export interface UVGroupRotation {
    faces: { face: CubeFace; uv: [number, number, number, number]; rotation: number; center: [number, number] }[];
    center: [number, number];
    size: [number, number];
    grid: number;
}

function normalizeDegrees(degrees: number): number {
    return ((Math.round(degrees / 90) * 90 % 360) + 360) % 360;
}

/** Captures the selected faces shown in the UV editor; null outside Hytale formats, with no such face, or with a non-cube selected */
export function captureUVGroupRotation(elements: OutlinerElement[] = UVEditor.getMappableElements()): UVGroupRotation | null {
    if (!isHytaleFormat()) return null;
    let shown = UVEditor.texture;
    let faces: UVGroupRotation['faces'] = [];
    let min = [Infinity, Infinity], max = [-Infinity, -Infinity];
    for (let el of elements) {
        if (!(el instanceof Cube)) return null;
        if (el.box_uv) continue;
        for (let fkey of UVEditor.getSelectedFaces(el)) {
            let face = el.faces[fkey as CubeFaceDirection];
            if (!face || face.texture === null) continue;
            // Same filter as the UV editor: faces of another texture aren't drawn, so they don't turn
            if (shown && face.getTexture() !== shown) continue;
            let rect = face.getBoundingRect();
            faces.push({
                face,
                uv: [face.uv[0], face.uv[1], face.uv[2], face.uv[3]],
                rotation: face.rotation || 0,
                center: [rect.ax + rect.w / 2, rect.ay + rect.h / 2],
            });
            min = [Math.min(min[0], rect.ax), Math.min(min[1], rect.ay)];
            max = [Math.max(max[0], rect.bx), Math.max(max[1], rect.by)];
        }
    }
    if (!faces.length) return null;

    let grid = shown ? UVEditor.getUVWidth() / shown.width : 1;
    return {
        faces,
        center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2],
        size: [max[0] - min[0], max[1] - min[1]],
        grid: grid || 1,
    };
}

/** Face keys (`cubeUuid:direction`) of the captured faces */
export function getUVGroupFaceKeys(group: UVGroupRotation): Set<string> {
    return new Set(group.faces.map(({ face }) => `${face.cube.uuid}:${face.direction}`));
}

/**
 * Turns every captured face by `degrees` on top of its own captured rotation.
 * Several faces also move as one rigid group around their combined center; a single face keeps its corner like Blockbench.
 * Always computed from the captured layout, so calling it again with another angle never accumulates errors.
 */
export function applyUVGroupRotation(group: UVGroupRotation, degrees: number) {
    let delta = normalizeDegrees(degrees);
    let quarterTurns = delta / 90;

    for (let { face, uv, rotation } of group.faces) {
        face.uv.splice(0, 4, ...uv);
        face.rotation = normalizeDegrees(rotation + delta);
        if (quarterTurns % 2 === 1) turnFace(face);
    }

    if (group.faces.length > 1) {
        let [cx, cy] = group.center;
        let [w, h] = group.size;

        // A W×H group turned 90° lands half a pixel off-grid when W+H is odd: snap it back,
        // in opposite directions for landscape and portrait results so turning back returns exactly
        let shift = 0;
        let odd = Math.round((w + h) / group.grid) % 2 === 1;
        if (odd && quarterTurns % 2 === 1) {
            shift = (h > w ? 0.5 : -0.5) * group.grid;
        }

        for (let { face, center } of group.faces) {
            let dx = center[0] - cx, dy = center[1] - cy;
            // face.rotation +90 turns the texture counter-clockwise on screen
            for (let i = 0; i < quarterTurns; i++) [dx, dy] = [dy, -dx];
            let rect = face.getBoundingRect();
            moveFace(face, cx + dx + shift - (rect.ax + rect.w / 2), cy + dy + shift - (rect.ay + rect.h / 2));
        }
    }

    if (UVEditor.isUVClamped()) {
        let min = [Infinity, Infinity], max = [-Infinity, -Infinity];
        for (let { face } of group.faces) {
            let rect = face.getBoundingRect();
            min = [Math.min(min[0], rect.ax), Math.min(min[1], rect.ay)];
            max = [Math.max(max[0], rect.bx), Math.max(max[1], rect.by)];
        }
        let ox = Math.max(0, -min[0]) - Math.max(0, max[0] - UVEditor.getUVWidth());
        let oy = Math.max(0, -min[1]) - Math.max(0, max[1] - UVEditor.getUVHeight());
        if (ox || oy) group.faces.forEach(({ face }) => moveFace(face, ox, oy));
    }

    let cubes = new Set(group.faces.map(({ face }) => face.cube));
    for (let cube of cubes) {
        cube.autouv = 0;
        cube.preview_controller.updateUV(cube);
    }

    // Same quarter turn as UVEditor.turnMapping, for one face: swaps width and height, keeping the mapping's corners in order
    function turnFace(face: CubeFace) {
        let [w, h] = [face.uv[2] - face.uv[0], face.uv[3] - face.uv[1]];
        face.uv[2] = face.uv[0] + h;
        face.uv[3] = face.uv[1] + w;
        if (w < 0) {
            face.uv[0] += w;
            face.uv[2] += w;
            face.uv[1] -= w;
            face.uv[3] -= w;
        }
        if (h < 0) {
            face.uv[1] += h;
            face.uv[3] += h;
            face.uv[0] -= h;
            face.uv[2] -= h;
        }
    }

    function moveFace(face: CubeFace, x: number, y: number) {
        face.uv[0] += x;
        face.uv[2] += x;
        face.uv[1] += y;
        face.uv[3] += y;
    }
}
