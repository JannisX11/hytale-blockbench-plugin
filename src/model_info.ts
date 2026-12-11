//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { getAttachmentOwners } from "./attachments/attach_to";
import { CubeHytale } from "./blockymodel";
import { track } from "./cleanup";
import { isHytaleFormat } from "./formats";
import { cubeIsQuad, qualifiesAsMainShape } from "./util";

/** A node of the exported .blockymodel: a group (bone) and/or the cube used as its shape */
type ModelNode = {
	group?: Group
	shape?: CubeHytale
}
type ModelStats = {
	nodes: number
	bones: number
	triangles: number
}

export const MAX_NODE_COUNT = 255;

/** Collects nodes the way the .blockymodel codec exports them (mirrors compileNode) */
export function getModelNodes(): ModelNode[] {
	let nodes: ModelNode[] = [];
	// Attachment nodes go to their own file
	let owners = getAttachmentOwners();
	function visit(element: OutlinerNode) {
		if (!(element instanceof Group || element instanceof Cube)) return;
		if (!element.export) return;
		if (owners.has(element)) return;

		if (element instanceof Cube) {
			nodes.push({shape: element as CubeHytale});
			return;
		}
		let node: ModelNode = {group: element};
		nodes.push(node);
		for (let child of element.children) {
			if (!child.export) continue;
			if (!node.shape && qualifiesAsMainShape(child)) {
				node.shape = child as CubeHytale;
			} else {
				visit(child);
			}
		}
	}
	for (let node of Outliner.root) visit(node);
	return nodes;
}

function getShapeTriangles(cube: CubeHytale): number {
	let face_count = cubeIsQuad(cube)
		? 1
		: Object.values(cube.faces).filter(face => face.texture != null).length;
	return face_count * 2 * (cube.double_sided ? 2 : 1);
}

function getStats(nodes: ModelNode[]): ModelStats {
	let stats: ModelStats = {nodes: nodes.length, bones: 0, triangles: 0};
	for (let node of nodes) {
		if (node.group) stats.bones++;
		if (node.shape) stats.triangles += getShapeTriangles(node.shape);
	}
	return stats;
}

/** Selected itself or inside a selected group */
function isInSelection(node: OutlinerNode): boolean {
	let current: OutlinerNode | typeof Outliner.ROOT = node;
	while (current instanceof OutlinerNode) {
		if (current.selected) return true;
		current = current.parent;
	}
	return false;
}

export function setupModelInfo() {
	const memory_key = 'hytale_model_info';
	StateMemory.init(memory_key, 'boolean', false);

	let style = Blockbench.addCSS(`
		.preview > .hytale_model_info {
			position: absolute;
			top: 6px;
			left: 8px;
			display: grid;
			grid-template-columns: auto auto;
			column-gap: 12px;
			pointer-events: none;
			font-size: 0.9em;
			line-height: 1.4;
		}
		.hytale_model_info > .hytale_model_info_heading {
			grid-column: span 2;
			color: var(--color-subtle_text);
			text-transform: uppercase;
		}
		.hytale_model_info > .hytale_model_info_heading:not(:first-child) {
			margin-top: 6px;
		}
		.hytale_model_info > .hytale_model_info_value {
			text-align: right;
		}
		.hytale_model_info > .hytale_model_info_value.over_limit {
			color: var(--color-error);
		}
	`);
	track(style);

	let overlays = new Map<Preview, HTMLElement>();
	function getOverlay(preview: Preview): HTMLElement {
		let overlay = overlays.get(preview);
		if (!overlay) {
			overlay = Interface.createElement('div', {class: 'hytale_model_info'});
			preview.node.append(overlay);
			overlays.set(preview, overlay);
		}
		return overlay;
	}
	function hideOverlays() {
		for (let overlay of overlays.values()) overlay.style.display = 'none';
	}

	function updateOverlays() {
		if (!StateMemory.get(memory_key) || !isHytaleFormat() || !Modes.edit) {
			hideOverlays();
			return;
		}
		let nodes = getModelNodes();

		let content: HTMLElement[] = [];
		function addSection(heading: string, stats: ModelStats, node_limit?: number) {
			content.push(Interface.createElement('div', {class: 'hytale_model_info_heading'}, heading));
			let nodes_text = stringifyLargeInt(stats.nodes) + (node_limit ? ' / ' + node_limit : '');
			let rows: [string, string, boolean?][] = [
				['Nodes', nodes_text, node_limit != undefined && stats.nodes > node_limit],
				['Bones', stringifyLargeInt(stats.bones)],
				['Triangles', stringifyLargeInt(stats.triangles)],
			];
			for (let [label, value, over_limit] of rows) {
				content.push(
					Interface.createElement('div', {}, label),
					Interface.createElement('div', {class: 'hytale_model_info_value' + (over_limit ? ' over_limit' : '')}, value)
				);
			}
		}
		addSection('Total', getStats(nodes), MAX_NODE_COUNT);
		if (Outliner.selected.length || Group.first_selected) {
			addSection('Selected', getStats(nodes.filter(node => {
				return (node.group && isInSelection(node.group)) || (node.shape && isInSelection(node.shape));
			})));
		}

		for (let preview of Preview.all) {
			if (preview.offscreen) continue;
			let overlay = getOverlay(preview);
			overlay.replaceChildren(...content.map(node => node.cloneNode(true)));
			overlay.style.display = '';
		}
	}

	// Toggle in the viewport's Preview Options dialog; it has no API for extra rows
	const dialog = ViewOptionsDialog;
	dialog.form_config[memory_key] = {
		label: 'Model Info',
		description: 'Show node, bone and triangle counts of the model and the selection in the viewport',
		type: 'checkbox',
		style: 'toggle_switch',
		value: StateMemory.get(memory_key),
		condition: () => isHytaleFormat() && Modes.edit,
	};
	const original_form_change = dialog.onFormChange;
	dialog.onFormChange = function(result) {
		original_form_change.call(this, result);
		let enabled = result[memory_key];
		// Hidden rows are left out of the result outside Hytale formats
		if (typeof enabled != 'boolean') return;
		if (enabled != StateMemory.get(memory_key)) {
			StateMemory.set(memory_key, enabled);
			updateOverlays();
		}
	};
	// Rebuild so the form picks up the new row
	if (dialog.object) dialog.build();

	let listeners = (['update_selection', 'finished_edit', 'select_mode', 'select_project'] as const).map(event => Blockbench.on(event, updateOverlays));
	let unselect_listener = Blockbench.on('unselect_project', hideOverlays);
	track(...listeners, unselect_listener, {
		delete() {
			delete dialog.form_config[memory_key];
			dialog.onFormChange = original_form_change;
			if (dialog.object) dialog.build();
			for (let overlay of overlays.values()) overlay.remove();
			overlays.clear();
		}
	});
	updateOverlays();
}
