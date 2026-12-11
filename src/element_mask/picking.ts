//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { track } from "../cleanup";
import { FORMAT_IDS, isHytaleFormat } from "../formats";
import { getFacePixelRect } from "./state";

/** Blockbench calls it with (texture, x, y, event); blockbench-types declares an outdated signature */
type TextureEditorClick = (this: Tool, texture: Texture | null, x: number, y: number, event: PointerEvent) => boolean | void;
type OperationMode = 'create' | 'add' | 'subtract' | 'intersect';

/**
 * Selection tool in Paint mode: click elements in the viewport or the outliner, box select them with Viewport Area Select,
 * or click their texture with it, to select them and their whole texture area. Shift and Ctrl add and subtract as usual.
 */
export function setupElementPicking() {
	const tool = BarItems.selection_tool;
	const texture_click_tool = tool as unknown as { onTextureEditorClick?: TextureEditorClick };

	const modifier = new KeybindItem('hytale_select_cubes_modifier', {
		name: 'Viewport Area Select (Hold)',
		description: 'Hold with the Selection Tool to select elements in the viewport, and with them their whole texture area',
		keybind: new Keybind({key: 18}),
		category: 'paint',
	});
	track(modifier);

	const cube_mode_toggle = new Toggle('hytale_select_cubes', {
		name: 'Viewport Area Select',
		description: 'Select elements in the viewport, and with them their whole texture area. Clicking the texture selects the elements using that pixel. Hold the shortcut to use it until you let go.',
		icon: 'view_in_ar',
		category: 'paint',
		condition: {formats: FORMAT_IDS, modes: ['paint'], method: () => Toolbox.selected.id == 'selection_tool'},
		default: false,
	});
	track(cube_mode_toggle);
	const brush_toolbar = Toolbars.brush;
	brush_toolbar.add(cube_mode_toggle, brush_toolbar.children.indexOf(BarItems.selection_tool_operation_mode) + 1);
	track({ delete() { brush_toolbar.remove(cube_mode_toggle); } });

	// Clear the pixel selection from anywhere in Paint mode; Blockbench's Escape only does it over the UV editor
	const deselect = new Action('hytale_paint_deselect', {
		name: 'Deselect',
		description: 'Clear the texture selection, so painting is no longer limited to it',
		icon: 'border_clear',
		category: 'paint',
		keybind: new Keybind({key: 'd', ctrl: true, shift: true}),
		condition: {formats: FORMAT_IDS, modes: ['paint']},
		click() {
			const texture: Texture | null = UVEditor.texture;
			if (!texture || texture.selection.override === false) return;
			Undo.initSelection({texture_selection: true});
			texture.selection.setOverride(false);
			UVEditor.updateSelectionOutline();
			Undo.finishSelection('Deselect');
		}
	});
	track(deselect);

	// Tooltip shows the hold key, like Blockbench does for the Color Picker's Alt
	cube_mode_toggle.updateKeybindingLabel = function () {
		const text = modifier.keybind.toString();
		[this.menu_node, ...this.nodes].forEach(node => {
			const label = node.querySelector('.keybinding_label');
			if (label) label.textContent = text;
		});
		return this;
	};
	cube_mode_toggle.updateKeybindingLabel();

	// While the hold key is down the toggle is on, and it turns off on release, also if it was clicked on before
	let enabled_by_key = false;
	function isHoldKey(event: KeyboardEvent): boolean {
		return event.which === modifier.keybind.key;
	}
	function onKeyDown(event: KeyboardEvent) {
		if (!isHoldKey(event) || enabled_by_key) return;
		if (!isHytaleFormat() || !Condition(cube_mode_toggle.condition)) return;
		cube_mode_toggle.updateKeybindingLabel();
		cube_mode_toggle.set(true);
		enabled_by_key = true;
	}
	function releaseHoldKey() {
		if (!enabled_by_key) return;
		enabled_by_key = false;
		cube_mode_toggle.set(false);
	}
	function onKeyUp(event: KeyboardEvent) {
		if (isHoldKey(event)) releaseHoldKey();
	}
	document.addEventListener('keydown', onKeyDown);
	document.addEventListener('keyup', onKeyUp);
	window.addEventListener('blur', releaseHoldKey);
	track({
		delete() {
			document.removeEventListener('keydown', onKeyDown);
			document.removeEventListener('keyup', onKeyUp);
			window.removeEventListener('blur', releaseHoldKey);
		}
	});

	// The toggle, or the modifier held
	function isCubeMode(event: MouseEvent): boolean {
		return !!cube_mode_toggle.value || isModifierHeld(event);
	}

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

	// Box select like Edit mode's area select: live while dragging, with Blockbench's own cube overlap test, in one undo step
	function startBoxSelect(preview: Preview, event: PointerEvent, clicked: Cube | null) {
		const texture: Texture | null = UVEditor.texture;
		if (!texture || !PointerTarget.requestTarget(PointerTarget.types.paint)) return;
		const target: Texture = texture;
		if (!texture.selected) texture.select();
		const selection = texture.selection;
		const box = preview.selection.box;
		const start = {x: event.offsetX, y: event.offsetY, client_x: event.clientX, client_y: event.clientY};
		const before = {override: selection.override, array: selection.array?.slice() ?? null};
		let activated = false;

		Undo.initSelection({texture_selection: true});
		preview.node.append(box);
		Object.assign(box.style, {left: start.x + 'px', top: start.y + 'px', width: '0px', height: '0px'});

		function restoreSelection() {
			selection.override = before.override;
			selection.array = before.array?.slice() ?? null;
		}
		// Same projection as Preview.moveSelRect
		function projectPoint(vector: THREE.Vector3): ArrayVector2 {
			const width_half = 0.5 * preview.canvas.width / window.devicePixelRatio;
			const height_half = 0.5 * preview.canvas.height / window.devicePixelRatio;
			vector.project(preview.camera);
			return [vector.x * width_half + width_half, -vector.y * height_half + height_half];
		}

		function onMove(move: PointerEvent) {
			const x = Math.clamp(start.x + move.clientX - start.client_x, -2, preview.width);
			const y = Math.clamp(start.y + move.clientY - start.client_y, -2, preview.height);
			const rect_start: ArrayVector2 = [Math.min(start.x, x), Math.min(start.y, y)];
			const rect_end: ArrayVector2 = [Math.max(start.x, x), Math.max(start.y, y)];
			Object.assign(box.style, {
				left: rect_start[0] + 'px', top: rect_start[1] + 'px',
				width: (rect_end[0] - rect_start[0]) + 'px', height: (rect_end[1] - rect_start[1]) + 'px',
			});
			// Same threshold as Preview.moveSelRect
			if (rect_end[0] - rect_start[0] + rect_end[1] - rect_start[1] > 40) activated = true;
			if (!activated) return;

			const context = {projectPoint, extend_selection: false, rect_start, rect_end, preview};
			const cubes = Cube.all.filter(cube => cube.visibility && (cube === clicked || Cube.preview_controller.viewportRectangleOverlap(cube, context)));
			restoreSelection();
			applyCubes(cubes, target, getOperation(move));
			UVEditor.updateSelectionOutline();
		}
		function onUp(up: PointerEvent) {
			document.removeEventListener('pointermove', onMove);
			document.removeEventListener('pointerup', onUp);
			box.remove();
			// A click without dragging picks the clicked cube, or clears the selection on empty space
			if (!activated) {
				applyCubes(clicked ? [clicked] : [], target, getOperation(up));
				UVEditor.updateSelectionOutline();
			}
			Undo.finishSelection('Select cubes');
		}
		document.addEventListener('pointermove', onMove);
		document.addEventListener('pointerup', onUp);
	}

	const original_canvas_click = tool.onCanvasClick;
	tool.onCanvasClick = function (data) {
		if (!isHytaleFormat()) return original_canvas_click?.call(this, data);
		const cube = data?.element instanceof Cube ? data.element : null;
		const event = data?.event;
		if (event instanceof PointerEvent && Preview.selected && isCubeMode(event)) {
			startBoxSelect(Preview.selected, event, cube);
			return;
		}
		if (!cube) return original_canvas_click?.call(this, data);
		const texture = cube.faces[data.face]?.getTexture() ?? UVEditor.texture;
		if (texture) selectCubes([cube], texture, event instanceof MouseEvent ? event : undefined);
	};

	const original_texture_click = texture_click_tool.onTextureEditorClick;
	texture_click_tool.onTextureEditorClick = function (texture, x, y, event) {
		if (!texture || !isHytaleFormat() || !isCubeMode(event)) {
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
