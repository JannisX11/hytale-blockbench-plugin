//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { track } from "./cleanup";
import { FORMAT_IDS } from "./formats";
import { cubeIsQuad } from "./util";

const FACE_AXIS: Record<CubeFaceDirection, number> = {
	east: 0, west: 0,
	up: 1, down: 1,
	south: 2, north: 2,
};
const AXIS_FACES: [CubeFaceDirection, CubeFaceDirection][] = [['east', 'west'], ['up', 'down'], ['south', 'north']];
// World axes that each face's U and V run along, as Blockbench maps them
const FACE_UV_AXES: Record<CubeFaceDirection, {u: number, v: number}> = {
	north: {u: 0, v: 1},
	south: {u: 0, v: 1},
	west: {u: 2, v: 1},
	east: {u: 2, v: 1},
	up: {u: 0, v: 2},
	down: {u: 0, v: 2},
};
const DEFAULT_DEPTH = 1;

function isFaceEnabled(cube: Cube, fkey: string): boolean {
	return cube.faces[fkey].texture !== null;
}

// Thinnest axis (ties prefer Z, like Add Quad), textured side first, positive side first
function pickQuadFace(cube: Cube): CubeFaceDirection {
	let size = cube.size().map(Math.abs);
	let axis = 2;
	for (let a of [1, 0]) {
		if (size[a] < size[axis]) axis = a;
	}
	let [pos, neg] = AXIS_FACES[axis];
	if (!isFaceEnabled(cube, pos) && isFaceEnabled(cube, neg)) return neg;
	return pos;
}

// Opposite faces share UVs: back on the front, side pairs as strips along its right and bottom edges
function layoutFacesAroundFront(cube: Cube, front_key: CubeFaceDirection, new_faces: CubeFaceDirection[]) {
	let front = cube.faces[front_key];
	let u = Math.min(front.uv[0], front.uv[2]);
	let v = Math.min(front.uv[1], front.uv[3]);
	let width = Math.abs(front.uv[2] - front.uv[0]);
	let height = Math.abs(front.uv[3] - front.uv[1]);
	let front_axes = FACE_UV_AXES[front_key];
	let front_u = (front.rotation == 90 || front.rotation == 270) ? front_axes.v : front_axes.u;
	let normal_axis = FACE_AXIS[front_key];

	for (let fkey of new_faces) {
		let axis = FACE_AXIS[fkey];
		let start: [number, number];
		let depth_uv_axis: 'u' | 'v' | null = null;
		if (axis == normal_axis) {
			start = [u, v];
		} else if (axis == front_u) {
			start = [u + width, v];
			depth_uv_axis = 'u';
		} else {
			start = [u, v + height];
			depth_uv_axis = 'v';
		}
		// Rotate when the face's own mapping would put the depth along the other UV axis
		let rotation = !depth_uv_axis || FACE_UV_AXES[fkey][depth_uv_axis] == normal_axis ? 0 : 90;
		cube.faces[fkey].extend({uv: [...start, ...start], rotation});
	}
}

function convertCubeToQuad(cube: Cube, fkey: CubeFaceDirection) {
	let axis = FACE_AXIS[fkey];
	// Flatten onto the cube's center
	let plane = (cube.from[axis] + cube.to[axis]) / 2;
	cube.from[axis] = plane;
	cube.to[axis] = plane;

	let kept = cube.faces[fkey];
	if (kept.texture === null) {
		let source = Object.values(cube.faces).find(face => face.texture !== null);
		kept.texture = source ? source.texture : false;
	}
	for (let key in cube.faces) {
		if (key != fkey) cube.faces[key].texture = null;
	}
	cube.mapAutoUV();
	UVEditor.getSelectedFaces(cube, true).replace([fkey]);
}

function convertQuadToCube(cube: Cube, depth: number) {
	let size = cube.size();
	let axis = [2, 1, 0].find(a => size[a] == 0);
	let front_key = AXIS_FACES[axis].find(fkey => isFaceEnabled(cube, fkey))
		?? (Object.keys(cube.faces) as CubeFaceDirection[]).find(fkey => isFaceEnabled(cube, fkey));
	let front = front_key ? cube.faces[front_key] : null;

	// Grow to both sides, keeping the plane at the center
	cube.from[axis] -= depth / 2;
	cube.to[axis] += depth / 2;

	let new_faces = (Object.keys(cube.faces) as CubeFaceDirection[]).filter(fkey => !isFaceEnabled(cube, fkey));
	let texture = front ? front.texture : false;
	for (let fkey of new_faces) {
		cube.faces[fkey].extend({texture, uv: [0, 0, 0, 0], rotation: 0});
	}
	if (front) layoutFacesAroundFront(cube, front_key, new_faces);
	cube.mapAutoUV();
}

export function setupQuadConversion() {
	let convert_to_quad = new Action('hytale_convert_to_quad', {
		name: 'Convert to Quad',
		description: 'Flatten the selected cubes into quads, keeping one face',
		icon: 'highlighter_size_5',
		category: 'edit',
		condition: {formats: FORMAT_IDS, modes: ['edit'], method: () => Cube.selected.some(cube => !cubeIsQuad(cube))},
		click() {
			let targets = Cube.selected.filter(cube => !cubeIsQuad(cube));
			if (!targets.length) return;

			function runEdit(amended: boolean, normal: CubeFaceDirection | 'auto') {
				Undo.initEdit({elements: targets}, amended);
				for (let cube of targets) {
					convertCubeToQuad(cube, normal == 'auto' ? pickQuadFace(cube) : normal);
				}
				Canvas.updateView({elements: targets, element_aspects: {geometry: true, faces: true, uv: true}});
				updateSelection();
				Undo.finishEdit('Convert to quad');
			}
			runEdit(false, 'auto');

			Undo.amendEdit({
				normal: {
					type: 'inline_select', value: 'auto', label: 'Normal',
					options: {
						auto: 'Auto',
						east: '+X',
						west: '-X',
						up: '+Y',
						down: '-Y',
						south: '+Z',
						north: '-Z',
					}
				},
			}, form => {
				runEdit(true, form.normal);
			});
		}
	});

	let convert_to_cube = new Action('hytale_convert_to_cube', {
		name: 'Convert to Cube',
		description: 'Give the selected quads depth and enable all their faces',
		icon: 'fa-cube',
		category: 'edit',
		condition: {formats: FORMAT_IDS, modes: ['edit'], method: () => Cube.selected.some(cube => cubeIsQuad(cube))},
		click() {
			let targets = Cube.selected.filter(cube => cubeIsQuad(cube));
			if (!targets.length) return;

			function runEdit(amended: boolean, depth: number) {
				Undo.initEdit({elements: targets}, amended);
				for (let cube of targets) {
					convertQuadToCube(cube, depth > 0 ? depth : DEFAULT_DEPTH);
				}
				Canvas.updateView({elements: targets, element_aspects: {geometry: true, faces: true, uv: true}});
				updateSelection();
				Undo.finishEdit('Convert to cube');
			}
			runEdit(false, DEFAULT_DEPTH);

			Undo.amendEdit({
				depth: {type: 'number', value: DEFAULT_DEPTH, label: 'Depth', min: 0.01, step: 1},
			}, form => {
				runEdit(true, form.depth);
			});
		}
	});
	track(convert_to_quad, convert_to_cube);

	// Next to Convert to Mesh in the cube context menu, and in the Transform menu
	let cube_menu = Cube.prototype.menu;
	let structure = Array.isArray(cube_menu.structure) ? cube_menu.structure : [];
	let mesh_index = structure.findIndex(item => item === 'convert_to_mesh' || (item instanceof Action && item.id === 'convert_to_mesh'));
	let position = mesh_index >= 0 ? mesh_index + 1 : '#settings';
	cube_menu.addAction(convert_to_cube, position);
	cube_menu.addAction(convert_to_quad, position);
	MenuBar.menus.transform.addAction(convert_to_quad);
	MenuBar.menus.transform.addAction(convert_to_cube);
}
