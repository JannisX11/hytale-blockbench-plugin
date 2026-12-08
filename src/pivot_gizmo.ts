//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { track } from "./cleanup";
import { isHytaleFormat } from "./formats";

type GizmoAxis = 'X' | 'Y' | 'Z';

const DOT_RADIUS = 0.07;
const ARM_LENGTH = 0.8;
const TIPS: Record<GizmoAxis, [number, number, number]> = {X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1]};

/** Pivot tool shows shorter arms ending in dots instead of arrowheads, so it can't be mistaken for the move tool */
export function setupPivotGizmo() {
	// Only the translate gizmo has exactly X, Y and Z handles
	const translateGizmo: TranslateGizmo | undefined = Transformer.children.find((child: THREE.Object3D) => {
		let handleGizmos = (child as TranslateGizmo).handleGizmos;
		return handleGizmos && Object.keys(handleGizmos).sort().join() === 'X,Y,Z';
	});
	if (!translateGizmo) return;

	let dotGeometry = new THREE.SphereGeometry(DOT_RADIUS, 16, 12);
	let handles: {arrow: THREE.Mesh, line: THREE.Object3D, dot: THREE.Mesh}[] = [];

	for (let axis of ['X', 'Y', 'Z'] as GizmoAxis[]) {
		let arrow = translateGizmo.handleGizmos[axis][0][0];
		let line = translateGizmo.handleGizmos[axis][1]?.[0];
		if (!(arrow instanceof THREE.Mesh) || !line) continue;
		// Shared material keeps theme colors and hover highlight in sync
		let dot = new THREE.Mesh(dotGeometry, arrow.material);
		dot.name = axis;
		dot.position.set(...TIPS[axis]).multiplyScalar(ARM_LENGTH);
		dot.renderOrder = arrow.renderOrder;
		dot.visible = false;
		translateGizmo.handles.add(dot);
		handles.push({arrow, line, dot});
	}

	function update() {
		let pivot = isHytaleFormat() && Toolbox.selected?.id === 'pivot_tool';
		for (let {arrow, line, dot} of handles) {
			arrow.visible = !pivot;
			dot.visible = pivot;
			// Lines run along one axis, so a uniform scale shortens them
			line.scale.setScalar(pivot ? ARM_LENGTH : 1);
		}
	}

	// update_selection also covers tools added after this runs
	let listeners = [
		...Tool.all.map(tool => tool.on('select', update)),
		Blockbench.on('update_selection', update),
		Blockbench.on('select_mode', update),
		Blockbench.on('select_project', update),
	];
	update();

	track(...listeners, {
		delete() {
			for (let {arrow, line, dot} of handles) {
				translateGizmo.handles.remove(dot);
				arrow.visible = true;
				line.scale.setScalar(1);
			}
			dotGeometry.dispose();
		}
	});
}
