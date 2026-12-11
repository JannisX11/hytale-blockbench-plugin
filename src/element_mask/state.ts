//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { track } from "../cleanup";
import { isHytaleFormat } from "../formats";

// Cubes with selected pixels, recomputed only after the selection or the scene changed
let cached: {texture: Texture, cube_count: number, cubes: Cube[]} | null = null;

/** Texture-space pixel rectangle [x1, y1, x2, y2) of a face, or null if it isn't drawn on this texture */
export function getFacePixelRect(face: CubeFace, texture: Texture): [number, number, number, number] | null {
	if (face.texture === null || face.getTexture() !== texture) return null;
	const [u1, v1, u2, v2] = face.uv;
	if (u1 == u2 || v1 == v2) return null;
	const factor_x = texture.width / texture.getUVWidth();
	const factor_y = texture.display_height / texture.getUVHeight();
	return [
		Math.max(0, Math.floor(Math.min(u1, u2) * factor_x)),
		Math.max(0, Math.floor(Math.min(v1, v2) * factor_y)),
		Math.min(texture.selection.width, Math.ceil(Math.max(u1, u2) * factor_x)),
		Math.min(texture.selection.height, Math.ceil(Math.max(v1, v2) * factor_y)),
	];
}

function hasSelectedPixels(cube: Cube, texture: Texture): boolean {
	const selection = texture.selection;
	return Object.values(cube.faces).some(face => {
		const rect = getFacePixelRect(face, texture);
		if (!rect) return false;
		for (let y = rect[1]; y < rect[3]; y++) {
			for (let x = rect[0]; x < rect[2]; x++) {
				if (selection.getDirect(x, y)) return true;
			}
		}
		return false;
	});
}

/** Cubes with selected pixels on the texture being painted, in Paint mode of a Hytale format; null without a partial selection */
export function getActiveMaskElements(): Cube[] | null {
	if (!Modes.paint || !isHytaleFormat()) return null;
	const texture: Texture | null = UVEditor.texture;
	if (!texture || !texture.selection.is_custom) return null;
	if (!cached || cached.texture !== texture || cached.cube_count !== Cube.all.length) {
		cached = {texture, cube_count: Cube.all.length, cubes: Cube.all.filter(cube => hasSelectedPixels(cube, texture))};
	}
	return cached.cubes.length ? cached.cubes : null;
}

let selection_version = 0;
/** Changes whenever the texture selection or the scene may have changed */
export function getSelectionVersion(): number {
	return selection_version;
}

// Cubes last selected to match the texture selection, to only touch the element selection when that changes
let synced_cubes: Cube[] = [];
function selectMaskedCubes() {
	if (!Modes.paint || !isHytaleFormat()) return;
	const cubes = getActiveMaskElements() ?? [];
	if (cubes.length == synced_cubes.length && cubes.every(cube => synced_cubes.includes(cube))) return;
	synced_cubes = cubes;
	// Paint mode only keeps one selected element; mark them all so the viewport and outliner show the mask
	unselectAllElements();
	cubes.forEach(cube => cube.markAsSelected());
	updateSelection();
}

/**
 * Blockbench redraws the selection outline after every selection change: recompute the masked cubes then,
 * and select the cubes the selection overlaps
 */
export function setupMaskState() {
	const invalidate = () => {
		cached = null;
		selection_version++;
	};
	const original_update = UVEditor.updateSelectionOutline;
	UVEditor.updateSelectionOutline = function (...args: unknown[]) {
		invalidate();
		selectMaskedCubes();
		return original_update.apply(this, args);
	};
	track(
		Blockbench.on('select_mode', invalidate),
		Blockbench.on('select_project', invalidate),
		{
			delete() {
				UVEditor.updateSelectionOutline = original_update;
				cached = null;
				synced_cubes = [];
			}
		}
	);
}
