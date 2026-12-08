//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { track } from "./cleanup";
import { isHytaleFormat } from "./formats";

/** Bitmask of mirror axes: bit 0 = X, bit 1 = Y, bit 2 = Z */
type AxisMask = number;
type AxisSelection = Record<string, boolean>;
type EditListener = (arg: {aspects: UndoAspects}) => void;

const AXES = [0, 1, 2];
const NO_AXES: AxisSelection = {x: false, y: false, z: false};
const EPSILON = 0.01;

const axesOf = (mask: AxisMask) => AXES.filter(axis => mask & 1 << axis);
const maskWhere = (mask: AxisMask, test: (axis: number) => boolean) => axesOf(mask).reduce((m, axis) => test(axis) ? m | 1 << axis : m, 0);
/** Every non-empty subset of a mask */
function subMasks(mask: AxisMask): AxisMask[] {
	let list: AxisMask[] = [];
	for (let sub = mask; sub; sub = (sub - 1) & mask) list.push(sub);
	return list;
}
const flipPosition = (vector: ArrayVector3, mask: AxisMask) => vector.map((v, i) => mask & 1 << i ? -v : v) as ArrayVector3;
/** Mirroring across an axis negates the rotation around the two other axes, in any euler order */
const flipRotation = (rotation: ArrayVector3, mask: AxisMask) => rotation.map((v, i) => (axesOf(mask).length - (mask >> i & 1)) % 2 ? -v : v) as ArrayVector3;
const vectorsMatch = (a: ArrayVector3, b: ArrayVector3) => a.every((v, i) => Math.epsilon(v, b[i], EPSILON));

function isParentTreeSymmetrical(node: OutlinerNode, axis: number): boolean {
	let parent = node.parent;
	while (parent instanceof Group) {
		let {origin, rotation} = parent;
		if (!Math.epsilon(origin[axis], 0, EPSILON) || AXES.some(a => a != axis && !Math.epsilon(rotation[a], 0, EPSILON))) return false;
		parent = parent.parent;
	}
	return true;
}
/** Axes of the mask on which the cube is its own mirror image */
const getCenteredMask = (cube: Cube, mask: AxisMask) => maskWhere(mask, axis =>
	AXES.every(a => a == axis || !Math.roundTo(cube.rotation[a], 3)) &&
	Math.epsilon(cube.to[axis], -cube.from[axis], EPSILON) &&
	isParentTreeSymmetrical(cube, axis)
);

function findCounterparts<T>(offCenter: AxisMask, find: (mask: AxisMask) => T | undefined): Map<AxisMask, T> {
	let counterparts = new Map<AxisMask, T>();
	for (let mask of subMasks(offCenter)) {
		let counterpart = find(mask);
		if (counterpart) counterparts.set(mask, counterpart);
	}
	return counterparts;
}
function findCounterpartCube(cube: Cube, mask: AxisMask): Cube | undefined {
	let from = cube.from.map((v, i) => mask & 1 << i ? -cube.to[i] : v) as ArrayVector3;
	let to = cube.to.map((v, i) => mask & 1 << i ? -cube.from[i] : v) as ArrayVector3;
	let rotation = flipRotation(cube.rotation, mask);
	return Cube.all.find(other => other != cube && vectorsMatch(other.from, from) && vectorsMatch(other.to, to) &&
		vectorsMatch(other.rotation, rotation) && other.getDepth() == cube.getDepth());
}
function findCounterpartGroup(group: Group, mask: AxisMask): Group | undefined {
	let origin = flipPosition(group.origin, mask);
	return Group.all.find(other => other != group && vectorsMatch(other.origin, origin) && other.getDepth() == group.getDepth());
}

/** Finds or creates the group that mirrors the child's parent */
function getParentMirror(child: OutlinerNode, mask: AxisMask, aspects: UndoAspects): Group | 'root' {
	let parent = child.parent;
	if (!(parent instanceof Group)) return 'root';
	if (axesOf(mask).every(axis => isParentTreeSymmetrical(child, axis))) return parent;

	let grandparent = getParentMirror(parent, mask, aspects);
	let origin = flipPosition(parent.origin, mask);
	let rotation = flipRotation(parent.rotation, mask);
	let siblings = grandparent instanceof Group ? grandparent.children : Outliner.root;
	let match = siblings.find((node): node is Group => node instanceof Group && vectorsMatch(node.origin, origin) && vectorsMatch(node.rotation, rotation));
	if (match) return match;

	let mirror = new Group(parent);
	for (let axis of axesOf(mask)) flipNameOnAxis(mirror, axis, undefined, undefined);
	mirror.origin.V3_set(origin);
	mirror.rotation.V3_set(rotation);
	mirror.isOpen = parent.isOpen;
	mirror.createUniqueName();
	mirror.addTo(grandparent).init();
	MirrorModeling.insertGroupIntoUndo(mirror, aspects);
	return mirror;
}

/** Keeps the counterpart's parents mirroring the original's parents */
function updateParentChain(child: OutlinerNode, counterpart: OutlinerNode, mask: AxisMask, aspects: UndoAspects) {
	let parent = child.parent;
	let mirrorParent = counterpart.parent;
	if (parent == mirrorParent || !(parent instanceof Group) || !(mirrorParent instanceof Group)) return;

	let before = mirrorParent.getSaveCopy();
	mirrorParent.origin.V3_set(flipPosition(parent.origin, mask));
	mirrorParent.rotation.V3_set(flipRotation(parent.rotation, mask));
	MirrorModeling.insertGroupIntoUndo(mirrorParent, aspects, before);
	updateParentChain(parent, mirrorParent, mask, aspects);
}

/** Creates or updates the copy of the cube mirrored on every axis of the mask */
function updateCounterpart(original: Cube, mask: AxisMask, existing: Cube | undefined, aspects: UndoAspects) {
	let before = existing?.getUndoCopy(aspects);
	let counterpart = existing ?? new Cube(original).addTo(getParentMirror(original, mask, aspects)).init();
	existing?.extend(original);
	for (let axis of axesOf(mask)) counterpart.flip(axis, 0);
	if (existing) {
		// Keep the copy's own name, and its own UV unless UVs are mirrored
		existing.extend({name: before.name});
		if (!BarItems.mirror_modeling.tool_config.options.mirror_uv) MirrorModeling.element_types.cube.maintainUV?.(existing, before);
		updateParentChain(original, existing, mask, aspects);
	}
	MirrorModeling.insertElementIntoUndo(counterpart, aspects, before);
	counterpart.preview_controller.updateAll(counterpart);
}

export function setupMirrorModeling() {
	let toggle = BarItems.mirror_modeling;
	let config = toggle.tool_config;

	// Axis picker in the Mirror Modeling dropdown, like Mirror Painting's. In Hytale formats the
	// selected axes are the on/off state, so they replace the Enabled checkbox.
	let originalForm = config.form_config;
	let originalOnFormChange = config.onFormChange;
	let {enabled: _, ...otherFields} = originalForm;
	config.form_config = {
		enabled: {type: 'checkbox', label: 'menu.mirror_painting.enabled', condition: () => !isHytaleFormat()},
		axis: {
			type: 'inline_multi_select',
			label: 'Axis',
			description: 'Mirror edits across every selected axis. Selecting any axis turns mirror modeling on.',
			options: {x: 'X', y: 'Y', z: 'Z'},
			value: {...NO_AXES},
			condition: () => isHytaleFormat(),
		},
		...otherFields,
	};
	config.options.axis = {...NO_AXES};
	config.delete(); // Rebuilt with the new fields when it next opens

	let lastAxes: AxisSelection = {x: true, y: false, z: false};
	const getAxes = () => config.options.axis as AxisSelection;
	const anyAxis = (axes: AxisSelection) => Object.values(axes).some(Boolean);

	config.onFormChange = (result) => {
		if (isHytaleFormat()) {
			let axes = config.options.axis = result.axis as AxisSelection;
			if (anyAxis(axes)) lastAxes = {...axes};
			result.enabled = anyAxis(axes);
			config.form?.setValues({enabled: result.enabled}, false);
		}
		originalOnFormChange?.call(config, result);
	};
	// Turning the toggle on brings back the last axes, turning it off clears them
	function syncAxes() {
		if (!isHytaleFormat() || toggle.value == anyAxis(getAxes())) return;
		config.changeOptions({axis: toggle.value ? {...lastAxes} : {...NO_AXES}});
	}
	syncAxes();

	/** Selected axes, or the last ones for Apply Mirror Modeling while mirroring is off */
	function getActiveMask(): AxisMask {
		let axes = anyAxis(getAxes()) ? getAxes() : lastAxes;
		return maskWhere(0b111, axis => axes['xyz'[axis]]);
	}

	let cubeCache = new Map<Cube, {rank: number, counterparts: Map<AxisMask, Cube>}>();
	let groupCache = new Map<Group, Map<AxisMask, Group>>();

	function onInitEdit({aspects}: {aspects: UndoAspects}) {
		let mask = getActiveMask();
		let editSide = AXES.map(axis => Math.sign(Transformer.position.getComponent(axis)) || 1);
		cubeCache.clear();
		groupCache.clear();

		if (aspects.elements && aspects.mirror_modeling != false) {
			MirrorModeling.outliner_snapshot = aspects.outliner ? null : Outliner.toJSON();
			for (const cube of aspects.elements) {
				if (!(cube instanceof Cube) || !cube.allow_mirror_modeling) continue;
				let offCenter = mask & ~getCenteredMask(cube, mask);
				let center = cube.getWorldCenter();
				cubeCache.set(cube, {
					// How many of the mirror axes the cube sits on the edited side of
					rank: axesOf(offCenter).filter(axis => Math.sign(center.getComponent(axis)) == editSide[axis]).length,
					counterparts: findCounterparts(offCenter, sub => findCounterpartCube(cube, sub)),
				});
			}
		}
		for (const group of aspects.groups ?? (aspects.group ? [aspects.group] : [])) {
			let offCenter = maskWhere(mask, axis => !Math.epsilon(group.origin[axis], 0, EPSILON));
			groupCache.set(group, findCounterparts(offCenter, sub => findCounterpartGroup(group, sub)));
		}
	}

	function onFinishEdit({aspects}: {aspects: UndoAspects}) {
		let mask = getActiveMask();

		if (aspects.elements && aspects.mirror_modeling != false) {
			aspects.elements = aspects.elements.slice();
			for (const cube of aspects.elements.slice()) {
				if (!(cube instanceof Cube) || !cube.allow_mirror_modeling || cube.locked) continue;
				const cached = cubeCache.get(cube);
				// When several sides were edited, the one furthest on the edited side drives the rest
				if (cached && [...cached.counterparts.values()].some(other => (cubeCache.get(other)?.rank ?? -1) > cached.rank)) continue;

				let offCenter = mask & ~getCenteredMask(cube, mask);
				for (let sub of subMasks(mask)) {
					let existing = cached?.counterparts.get(sub);
					if (existing && !Outliner.elements.includes(existing)) existing = undefined;
					if (!(sub & ~offCenter)) {
						updateCounterpart(cube, sub, existing, aspects);
					} else if (existing) {
						// The cube now sits on this mirror plane, so its copy would overlap it
						MirrorModeling.insertElementIntoUndo(existing, aspects, existing.getUndoCopy());
						Undo.current_save.outliner ??= MirrorModeling.outliner_snapshot;
						aspects.outliner = true;
						existing.remove();
						aspects.elements.remove(existing);
					}
				}
			}
		}
		for (let [group, counterparts] of groupCache) {
			for (let [sub, counterpart] of counterparts) {
				if (!Group.all.includes(counterpart)) continue;
				let before = counterpart.getChildlessCopy();
				before.uuid = counterpart.uuid;
				counterpart.origin.V3_set(flipPosition(group.origin, sub));
				counterpart.rotation.V3_set(flipRotation(group.rotation, sub));
				MirrorModeling.insertGroupIntoUndo(counterpart, aspects, before);
			}
		}
		if (aspects.group || aspects.groups || aspects.outliner) Canvas.updateAllBones();
	}

	// Blockbench's own mirror modeling only knows X: in Hytale formats ours runs first and hides
	// the toggle's value from Blockbench's listener until the event ends
	let events = Blockbench.events as Record<string, EditListener[]>;
	let hidden = false;
	function restoreToggle() {
		if (hidden) toggle.value = true;
		hidden = false;
	}
	function runFirst(name: 'init_edit' | 'finish_edit', listener: EditListener): Deletable {
		let wrapped: EditListener = (arg) => {
			if (!isHytaleFormat() || !toggle.value) return;
			hidden = true;
			toggle.value = false;
			queueMicrotask(restoreToggle); // In case a later listener throws before the restore
			listener(arg);
		};
		(events[name] ??= []).unshift(wrapped);
		let restore = Blockbench.on(name, restoreToggle);
		return {
			delete() {
				events[name].remove(wrapped);
				restore.delete();
			}
		};
	}

	track(
		runFirst('init_edit', onInitEdit),
		runFirst('finish_edit', onFinishEdit),
		toggle.on('change', syncAxes),
		Blockbench.on('select_project', syncAxes),
		{
			delete() {
				restoreToggle();
				config.form_config = originalForm;
				config.onFormChange = originalOnFormChange;
				delete config.options.axis;
				config.delete();
			}
		}
	);
}
