//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { track } from "../cleanup";
import { isHytaleFormat } from "../formats";
import { getFacePixelRect } from "./state";

/** Blockbench calls it with (texture, x, y, event); blockbench-types declares an outdated signature */
type TextureEditorClick = (this: Tool, texture: Texture | null, x: number, y: number, event: PointerEvent) => boolean | void;
type OperationMode = 'create' | 'add' | 'subtract' | 'intersect';

/**
 * Selection tool in Paint mode: click elements in the viewport or the outliner, or hold the modifier and click their texture,
 * to select them and their whole texture area. Shift and Ctrl add and subtract as usual.
 */
export function setupElementPicking() {
	const tool = BarItems.selection_tool;
	const texture_click_tool = tool as unknown as { onTextureEditorClick?: TextureEditorClick };

	const modifier = new KeybindItem('hytale_select_cubes_modifier', {
		name: 'Select Elements on Texture (Hold)',
		description: 'Hold with the Selection Tool and click the texture to select the elements using that pixel, and their whole texture area',
		keybind: new Keybind({key: 18}),
		category: 'paint',
	});
	track(modifier);

	function isModifierHeld(event: MouseEvent): boolean {
		const kb = modifier.keybind;
		if (kb.key === 18 || kb.alt) return event.altKey || !!Pressing.overrides.alt;
		if (kb.key === 17 || kb.ctrl) return event.ctrlKey || !!Pressing.overrides.ctrl;
		if (kb.key === 16 || kb.shift) return event.shiftKey || !!Pressing.overrides.shift;
		if (kb.key === 91 || kb.meta) return event.metaKey;
		return false;
	}

	function getCubesAtPixel(texture: Texture, x: number, y: number): Cube[] {
		return Cube.all.filter(cube => cube.visibility && Object.values(cube.faces).some(face => {
			const rect = getFacePixelRect(face, texture);
			return rect && x >= rect[0] && x < rect[2] && y >= rect[1] && y < rect[3];
		}));
	}

	// Shift/Ctrl on the pointer event itself, as the Selection tool's keybind defines them, else the toolbar's mode
	function getOperation(event?: MouseEvent): OperationMode {
		const variation = event && tool.keybind.additionalModifierTriggered(event);
		return (variation || BarItems.selection_tool_operation_mode.value) as OperationMode;
	}

	// Apply the cubes' texture area to the selection with an operation mode
	function applyCubes(picked: Cube[], texture: Texture, op: OperationMode) {
		const selection = texture.selection;
		if (op == 'create') selection.setOverride(false);
		// set() expands a full selection into an array of ones by itself; an empty one needs a fresh array
		if (selection.override === false) selection.setOverride(null);

		const value = op == 'subtract' ? 0 : (op == 'intersect' ? 2 : 1);
		for (const cube of picked) {
			for (const face of Object.values(cube.faces)) {
				const rect = getFacePixelRect(face, texture);
				if (!rect) continue;
				for (let x = rect[0]; x < rect[2]; x++) {
					for (let y = rect[1]; y < rect[3]; y++) {
						if (op == 'intersect' && !selection.get(x, y)) continue;
						selection.set(x, y, value);
					}
				}
			}
		}
		if (op == 'intersect') {
			selection.forEachPixel((_x, _y, value, i) => {
				selection.array[i] = value == 2 ? 1 : 0;
			});
		}
		// Like Blockbench's own selection tools, an empty selection means nothing is selected
		if (!selection.hasSelection()) selection.clear();
	}

	// Select the cubes' texture area in one undo step; redrawing the outline also selects the cubes it covers (state.ts)
	function selectCubes(picked: Cube[], texture: Texture, event?: MouseEvent) {
		// As Blockbench's own selection tool does, so the selection belongs to the texture being painted
		if (!texture.selected) texture.select();
		Undo.initSelection({texture_selection: true});
		applyCubes(picked, texture, getOperation(event));
		UVEditor.updateSelectionOutline();
		Undo.finishSelection('Select cube texture area');
	}

	const original_canvas_click = tool.onCanvasClick;
	tool.onCanvasClick = function (data) {
		if (!isHytaleFormat()) return original_canvas_click?.call(this, data);
		const cube = data?.element instanceof Cube ? data.element : null;
		const event = data?.event;
		if (!cube) return original_canvas_click?.call(this, data);
		const texture = cube.faces[data.face]?.getTexture() ?? UVEditor.texture;
		if (texture) selectCubes([cube], texture, event instanceof MouseEvent ? event : undefined);
	};

	const original_texture_click = texture_click_tool.onTextureEditorClick;
	texture_click_tool.onTextureEditorClick = function (texture, x, y, event) {
		if (!texture || !isHytaleFormat() || !isModifierHeld(event)) {
			return original_texture_click?.call(this, texture, x, y, event);
		}
		const cubes = getCubesAtPixel(texture, Math.floor(x), Math.floor(y));
		if (cubes.length) selectCubes(cubes, texture, event);
		return false;
	};

	// Outliner: a click on a cube or group with the Selection tool masks its cubes, after Blockbench selected it
	function onOutlinerClick(event: MouseEvent) {
		if (!Modes.paint || !isHytaleFormat() || Toolbox.selected.id != 'selection_tool') return;
		const texture: Texture | null = UVEditor.texture;
		const row = event.target instanceof HTMLElement && event.target.closest('.outliner_node');
		const node = row ? OutlinerNode.uuids[row.id] : null;
		if (!texture || !node) return;
		const cubes: Cube[] = [];
		if (node instanceof Cube) cubes.push(node);
		if (node instanceof Group) node.forEachChild(child => { if (child instanceof Cube) cubes.push(child); }, Cube);
		const visible = cubes.filter(cube => cube.visibility);
		if (visible.length) selectCubes(visible, texture, event);
	}
	const outliner_node = Panels.outliner.node;
	outliner_node.addEventListener('click', onOutlinerClick);

	track({
		delete() {
			outliner_node.removeEventListener('click', onOutlinerClick);
			tool.onCanvasClick = original_canvas_click;
			texture_click_tool.onTextureEditorClick = original_texture_click;
		}
	});
}
