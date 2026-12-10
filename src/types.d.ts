// UVEditor.vue members the plugin uses; blockbench-types leaves UVEditor untyped
interface UVEditorVue {
	texture: Texture | 0 | null;
	layer: Texture['selected_layer'];
	updateTexture(): void;
	updateTextureCanvas(): void;
}

declare module "*.png" {
	const value: string;
	export default value;
}
declare namespace Painter {
	let startPaintTool: (texture: Texture, x: number, y: number, uvTag: any, event: PointerEvent, data?: any) => void
	let movePaintTool: (texture: Texture, x: number, y: number, event: PointerEvent, new_face?: boolean, uv?: any) => void
}
declare module "*.json" {
	const val: any;
	export default val;
}

/** Returns 0/1 (global/bone root), 2 (local), 3 (normal), or the parent node for bone space */
declare function getEditTransformSpace(): number | OutlinerNode | undefined

// Outdated or incomplete signatures in blockbench-types
interface UndoSystem {
	cancelEdit(revert_changes?: boolean): void
}
interface NumSlider {
	onBefore?(): void
	onAfter?(difference?: number): void
}
interface Tool {
	id: string
	transformerMode?: 'translate' | 'scale' | 'rotate' | 'stretch' | 'hidden' | ''
	brush?: import('blockbench-types/generated/interface/actions').BrushOptions
}
interface BarItemRegistry {
	add_group: Action
	move_texture_with_uv: Toggle
}

/** Blockbench's rotate gizmo internals; mirrors THREE.TransformGizmoRotate in transform_gizmo.js */
interface RotateGizmo extends THREE.Object3D {
	handles: THREE.Object3D
	activePlane: THREE.Object3D
	handleGizmos: Record<string, unknown>
}

/** Blockbench's translate gizmo internals; mirrors THREE.TransformGizmoTranslate in transform_gizmo.js */
interface TranslateGizmo extends THREE.Object3D {
	handles: THREE.Object3D
	handleGizmos: Record<'X' | 'Y' | 'Z', [THREE.Object3D, ...unknown[]][]>
}
// Blockbench's listener helpers, read from window so a call can swap them
interface Window {
	addEventListeners: typeof addEventListeners;
	removeEventListeners: typeof removeEventListeners;
}
