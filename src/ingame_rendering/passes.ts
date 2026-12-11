// Plumbing shared by the in-game post effects

// Three.js layer that holds the cubes drawn with in-game materials; Blockbench itself uses 0 to 6
export const IN_GAME_LAYER = 20;

export type RenderTarget = Parameters<THREE.WebGLRenderer['setRenderTarget']>[0];

const QUAD_VERTEX = `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/** Draws full-screen shader passes */
export class FullscreenQuad {
	private scene = new THREE.Scene();
	private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
	private mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
	private materials: THREE.ShaderMaterial[] = [];

	constructor() {
		this.mesh.frustumCulled = false;
		this.scene.add(this.mesh);
	}

	material(fragmentShader: string, uniforms: Record<string, THREE.IUniform>, defines: Record<string, number> = {}): THREE.ShaderMaterial {
		let material = new THREE.ShaderMaterial({
			uniforms,
			defines,
			vertexShader: QUAD_VERTEX,
			fragmentShader,
			depthTest: false,
			depthWrite: false,
		});
		this.materials.push(material);
		return material;
	}

	draw(renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial, target: RenderTarget) {
		this.mesh.material = material;
		renderer.setRenderTarget(target);
		renderer.render(this.scene, this.camera);
	}

	dispose() {
		this.mesh.geometry.dispose();
		this.materials.forEach(material => material.dispose());
	}
}

/** Runs the passes of an effect, then puts back the renderer state Blockbench relies on */
export function withRendererState<T>(renderer: THREE.WebGLRenderer, run: (canvas_target: RenderTarget) => T): T {
	let target = renderer.getRenderTarget();
	let clear_color = renderer.getClearColor(new THREE.Color());
	let clear_alpha = renderer.getClearAlpha();
	let auto_clear = renderer.autoClear;
	try {
		renderer.autoClear = false;
		return run(target);
	} finally {
		renderer.setRenderTarget(target);
		renderer.setClearColor(clear_color, clear_alpha);
		renderer.autoClear = auto_clear;
	}
}

/** Renders only the in-game cubes into a cleared target */
export function renderInGameLayer(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: RenderTarget) {
	let layers = camera.layers.mask;
	let background = scene.background;
	let auto_update = scene.autoUpdate;
	try {
		renderer.setRenderTarget(target);
		renderer.setClearColor(0x000000, 0);
		renderer.clear(true, true, false);
		camera.layers.set(IN_GAME_LAYER);
		scene.background = null;
		// Blockbench's own render updated every matrix this frame
		scene.autoUpdate = false;
		renderer.render(scene, camera);
	} finally {
		camera.layers.mask = layers;
		scene.background = background;
		scene.autoUpdate = auto_update;
	}
}
