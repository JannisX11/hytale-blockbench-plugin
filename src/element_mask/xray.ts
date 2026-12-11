//! Copyright (C) 2025 Hypixel Studios Canada inc.
//! Licensed under the GNU General Public License, see LICENSE.MD

import { track } from "../cleanup";
import { getActiveMaskElements, getSelectionVersion } from "./state";

/** A cube under x-ray: its ghost passes, and for masked cubes the copy that draws their selected texels */
interface Ghost {
	mesh: THREE.Mesh
	masked: boolean
	depth: THREE.Mesh
	colour: THREE.Mesh
	selected: THREE.Mesh | null
}
/** Both passes of a ghost for one element material */
interface GhostMaterials {
	depth: THREE.MeshBasicMaterial
	colour: THREE.MeshBasicMaterial
}
type BeforeRender = THREE.Object3D['onBeforeRender'];

const TEXTURE_OPACITY = 0.3;
const TINT_OPACITY = 0.12;
// Fully transparent texels leave no ghost depth
const ALPHA_TEST = 0.05;
// After the elements: ghost depth goes over masked cubes, then only the front-most ghost surface gets colour
const DEPTH_RENDER_ORDER = 20;
const COLOUR_RENDER_ORDER = 21;
// Start of main() in Blockbench's texture shader, where selected texels are kept
const SHADER_MAIN = /void\s+main\s*\(\s*(void)?\s*\)\s*\{/;

/**
 * While a paint tool paints a selection, everything but the selected texels turns into one faint ghost layer;
 * the brush passes through cubes without selected texels, so the ones behind them can be painted
 */
export function setupMaskXray() {
	const ghosts = new Map<Cube, Ghost>();
	const ghost_materials = new Map<THREE.Material, GhostMaterials>();
	const selected_materials = new Map<THREE.Material, THREE.Material>();
	// For faces off the selected texture: they have no selected texels
	const no_material = new THREE.MeshBasicMaterial({visible: false});
	// Selection as a texture, shared by every selected-texel material
	const selection_mask: THREE.IUniform<THREE.DataTexture | null> = {value: null};
	let mask_key: {texture: Texture, version: number} | null = null;
	let masked: Set<Cube> | null = null;
	const scene = Canvas.scene;

	// One gizmo holds all copies, so screenshots leave them out
	const container = new THREE.Object3D();
	container.name = 'hytale_mask_xray';
	scene.add(container);
	Canvas.gizmos.push(container);

	function getXrayMask(): Cube[] | null {
		// The Selection tool keeps the normal view, to click more cubes into the mask
		if (!Toolbox.selected.paintTool || Toolbox.selected.id == 'selection_tool') return null;
		return getActiveMaskElements();
	}

	// Rebuild the mask texture after the selection changed
	function updateSelectionMask(texture: Texture) {
		const version = getSelectionVersion();
		if (mask_key && mask_key.texture === texture && mask_key.version === version) return;
		mask_key = {texture, version};
		const {width, height, array} = texture.selection;
		const data = new Uint8Array(width * height);
		// Selection rows start at the top, texture rows at the bottom
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				data[(height - 1 - y) * width + x] = array[y * width + x] ? 255 : 0;
			}
		}
		const mask = new THREE.DataTexture(data, width, height, THREE.LuminanceFormat);
		mask.magFilter = mask.minFilter = THREE.NearestFilter;
		mask.unpackAlignment = 1;
		mask.needsUpdate = true;
		selection_mask.value?.dispose();
		selection_mask.value = mask;
	}

	// Element material that only draws selected texels, with Blockbench's own texture shader and shading
	function getSelectedMaterial(source: THREE.Material): THREE.Material {
		if (!(source instanceof THREE.ShaderMaterial) || source !== UVEditor.texture?.getMaterial()) return no_material;
		if (!SHADER_MAIN.test(source.fragmentShader)) return no_material;
		let material = selected_materials.get(source);
		if (!material) {
			material = new THREE.ShaderMaterial({
				// Same uniform objects, so texture, lighting and highlight updates carry over
				uniforms: {...source.uniforms, selection_mask},
				vertexShader: source.vertexShader,
				fragmentShader: source.fragmentShader.replace(SHADER_MAIN,
					'uniform sampler2D selection_mask;\n$&\n\tif (texture2D(selection_mask, vUv).r < 0.5) discard;'),
				transparent: true,
				blending: source.blending,
				side: source.side,
				clipping: source.clipping,
			});
			selected_materials.set(source, material);
		}
		return material;
	}

	// Faint version of an element material: its texture if it has one, else a flat tint
	function getGhostMaterials(source: THREE.Material): GhostMaterials {
		let materials = ghost_materials.get(source);
		if (!materials) {
			// Transparent too, so it sorts after the textured elements, which are transparent.
			// Pushed back, so a cube's own selected texels stay in front of its ghost.
			const offset = {polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1};
			const depth = new THREE.MeshBasicMaterial({...offset, transparent: true, colorWrite: false, alphaTest: ALPHA_TEST});
			const colour = new THREE.MeshBasicMaterial({...offset, transparent: true, depthWrite: false, depthFunc: THREE.LessEqualDepth});
			materials = {depth, colour};
			ghost_materials.set(source, materials);
		}
		const map = source instanceof THREE.ShaderMaterial ? source.uniforms.map?.value : null;
		const texture = map instanceof THREE.Texture ? map : null;
		for (const material of [materials.depth, materials.colour]) {
			if (!texture != !material.map) material.needsUpdate = true;
			material.map = texture;
			material.side = source.side;
		}
		materials.colour.opacity = texture ? TEXTURE_OPACITY : TINT_OPACITY;
		return materials;
	}

	// The brush's screen-space snapshot renders the scene off screen: copies must not draw colour or depth into it
	const skipOffscreenDepth: BeforeRender = (renderer, _scene, _camera, _geometry, material) => {
		material.depthWrite = renderer.getRenderTarget() === null;
	};
	const skipOffscreenColour: BeforeRender = (renderer, _scene, _camera, _geometry, material) => {
		material.colorWrite = renderer.getRenderTarget() === null;
	};
	const skipOffscreen: BeforeRender = (renderer, _scene, _camera, _geometry, material) => {
		material.colorWrite = material.depthWrite = renderer.getRenderTarget() === null;
	};

	// Masked cubes stay visible for the brush, but on screen their selected-texel copy draws them.
	// The material is shared with other cubes, so it's only muted for this draw call.
	let muted: {material: THREE.Material, colorWrite: boolean, depthWrite: boolean} | null = null;
	const muteOnScreen: BeforeRender = (renderer, _scene, _camera, _geometry, material) => {
		if (renderer.getRenderTarget() !== null || !container.visible) return;
		muted = {material, colorWrite: material.colorWrite, depthWrite: material.depthWrite};
		material.colorWrite = material.depthWrite = false;
	};
	const unmute: BeforeRender = () => {
		if (!muted) return;
		muted.material.colorWrite = muted.colorWrite;
		muted.material.depthWrite = muted.depthWrite;
		muted = null;
	};

	function createCopy(render_order: number, onBeforeRender: BeforeRender): THREE.Mesh {
		const copy = new THREE.Mesh();
		copy.matrixAutoUpdate = false;
		copy.renderOrder = render_order;
		copy.onBeforeRender = onBeforeRender;
		container.add(copy);
		return copy;
	}

	function syncCopy(copy: THREE.Mesh, mesh: THREE.Mesh, visible: boolean, getMaterial: (source: THREE.Material) => THREE.Material) {
		copy.visible = visible;
		copy.geometry = mesh.geometry;
		copy.material = Array.isArray(mesh.material) ? mesh.material.map(getMaterial) : getMaterial(mesh.material);
		copy.matrix.copy(mesh.matrixWorld);
		copy.matrixWorldNeedsUpdate = true;
	}

	// Whether all parents are visible up to the scene, so the mesh would render if visible itself
	function hasVisibleParents(object: THREE.Object3D): boolean {
		for (let parent = object.parent; parent; parent = parent.parent) {
			if (!parent.visible) return false;
			if (parent === scene) return true;
		}
		return false;
	}

	// Ghost the cube with the mesh's current state; cubes without selected texels are hidden from render and raycasts
	function ghostCube(cube: Cube, is_masked: boolean) {
		const mesh = cube.mesh;
		let ghost = ghosts.get(cube);
		if (ghost && (ghost.mesh !== mesh || ghost.masked !== is_masked)) {
			unghostCube(cube);
			ghost = undefined;
		}
		if (!mesh) return;
		if (!ghost) {
			ghost = {
				mesh,
				masked: is_masked,
				depth: createCopy(DEPTH_RENDER_ORDER, skipOffscreenDepth),
				colour: createCopy(COLOUR_RENDER_ORDER, skipOffscreenColour),
				selected: is_masked ? createCopy(0, skipOffscreen) : null,
			};
			if (is_masked) {
				mesh.onBeforeRender = muteOnScreen;
				mesh.onAfterRender = unmute;
			}
			ghosts.set(cube, ghost);
		}
		if (!is_masked) mesh.visible = false;
		const visible = cube.visibility && hasVisibleParents(mesh);
		syncCopy(ghost.depth, mesh, visible, material => getGhostMaterials(material).depth);
		syncCopy(ghost.colour, mesh, visible, material => getGhostMaterials(material).colour);
		if (ghost.selected) syncCopy(ghost.selected, mesh, visible, getSelectedMaterial);
	}

	function unghostCube(cube: Cube) {
		const ghost = ghosts.get(cube);
		if (!ghost) return;
		container.remove(ghost.depth, ghost.colour);
		if (ghost.selected) container.remove(ghost.selected);
		if (ghost.masked) {
			ghost.mesh.onBeforeRender = THREE.Object3D.prototype.onBeforeRender;
			ghost.mesh.onAfterRender = THREE.Object3D.prototype.onAfterRender;
		} else {
			// Rule of NodePreviewController.updateVisibility, on the stored mesh so it also works after a project switch
			ghost.mesh.visible = cube.visibility;
		}
		ghosts.delete(cube);
	}

	function disposeMaterials() {
		ghost_materials.forEach(({depth, colour}) => {
			depth.dispose();
			colour.dispose();
		});
		ghost_materials.clear();
		selected_materials.forEach(material => material.dispose());
		selected_materials.clear();
		selection_mask.value?.dispose();
		selection_mask.value = null;
		mask_key = null;
	}

	// Polled per frame: the selection, tool, mode and project change in too many ways for one event
	function update() {
		const elements = getXrayMask();
		masked = elements && new Set(elements);
		for (const [cube, ghost] of ghosts) {
			if (!masked || cube.mesh !== ghost.mesh) unghostCube(cube);
		}
		if (!masked) {
			if (ghost_materials.size) disposeMaterials();
			return;
		}
		updateSelectionMask(UVEditor.texture);
		for (const cube of Cube.all) {
			ghostCube(cube, masked.has(cube));
		}
	}
	const frame_listener = Blockbench.on('render_frame', update);

	// Blockbench shows a cube again when it updates its visibility: hide it now rather than a frame later
	function onUpdateVisibility({element}: {element: OutlinerNode}) {
		if (masked && element instanceof Cube && !masked.has(element)) ghostCube(element, false);
	}
	Cube.preview_controller.on('update_visibility', onUpdateVisibility);

	// Screenshots render with gizmos hidden: show the hidden cubes instead of their ghosts for that render only
	const { onBeforeRender, onAfterRender } = scene;
	function showCubesWithoutGizmos(show: boolean) {
		if (container.visible) return;
		ghosts.forEach((ghost, cube) => {
			if (!ghost.masked) ghost.mesh.visible = show && cube.visibility;
		});
	}
	scene.onBeforeRender = (...args) => {
		showCubesWithoutGizmos(true);
		onBeforeRender.apply(scene, args);
	};
	scene.onAfterRender = (...args) => {
		showCubesWithoutGizmos(false);
		onAfterRender.apply(scene, args);
	};

	track(frame_listener, {
		delete() {
			Cube.preview_controller.removeListener('update_visibility', onUpdateVisibility);
			scene.onBeforeRender = onBeforeRender;
			scene.onAfterRender = onAfterRender;
			for (const cube of ghosts.keys()) unghostCube(cube);
			disposeMaterials();
			no_material.dispose();
			scene.remove(container);
			Canvas.gizmos.remove(container);
		}
	});
}
