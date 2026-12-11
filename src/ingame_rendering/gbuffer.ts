// The in-game cubes drawn once more for the post effects, into two targets at once:
// view-space normals for SSAO and the lit colour that bloom selects from
import { PASS_COLOR, PASS_GBUFFER } from "./shading";
import { renderInGameLayer, withRendererState } from "./passes";

// three r129 attaches a depth texture to multiple render targets like to any other; its types leave it out
declare module "three" {
	interface WebGLMultipleRenderTargets {
		depthTexture: THREE.DepthTexture
	}
}

export interface GBuffer {
	width: number
	height: number
	target: THREE.WebGLMultipleRenderTargets
	// View-space normal, its length 1 + AO brightness, or 2 where there is no SSAO (fullbright); alpha 1 on cubes
	normal: THREE.Texture
	lit: THREE.Texture
	depth: THREE.DepthTexture
}

export class GameGBuffer {
	private buffers = new Map<THREE.WebGLRenderer, GBuffer>();

	constructor(private pass: {value: number}) {}

	private getBuffer(renderer: THREE.WebGLRenderer): GBuffer {
		let size = renderer.getDrawingBufferSize(new THREE.Vector2());
		let buffer = this.buffers.get(renderer);
		if (buffer && buffer.width == size.x && buffer.height == size.y) return buffer;
		if (buffer) this.disposeBuffer(buffer);

		let target = new THREE.WebGLMultipleRenderTargets(size.x, size.y, 2);
		for (let texture of target.texture) {
			texture.type = THREE.HalfFloatType;
			texture.format = THREE.RGBAFormat;
			texture.minFilter = THREE.NearestFilter;
			texture.magFilter = THREE.NearestFilter;
			texture.generateMipmaps = false;
		}
		// three r129 reads the target's encoding off its texture array: without one, every switch between
		// the canvas and this target picks a new program for each cube
		Object.assign(target.texture, {encoding: renderer.outputEncoding});
		let depth = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType);
		target.depthTexture = depth;
		buffer = {width: size.x, height: size.y, target, normal: target.texture[0], lit: target.texture[1], depth};
		this.buffers.set(renderer, buffer);
		return buffer;
	}

	render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): GBuffer {
		let buffer = this.getBuffer(renderer);
		withRendererState(renderer, () => {
			this.pass.value = PASS_GBUFFER;
			try {
				renderInGameLayer(renderer, scene, camera, buffer.target);
			} finally {
				this.pass.value = PASS_COLOR;
			}
		});
		return buffer;
	}

	private disposeBuffer(buffer: GBuffer) {
		buffer.depth.dispose();
		buffer.target.texture.forEach(texture => texture.dispose());
		buffer.target.dispose();
	}

	dispose() {
		this.buffers.forEach(buffer => this.disposeBuffer(buffer));
		this.buffers.clear();
	}
}
