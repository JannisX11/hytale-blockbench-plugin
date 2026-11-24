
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


/** Blockbench's rotate gizmo internals; mirrors THREE.TransformGizmoRotate in transform_gizmo.js */
interface RotateGizmo extends THREE.Object3D {
	handles: THREE.Object3D
	activePlane: THREE.Object3D
	handleGizmos: Record<string, unknown>
}
