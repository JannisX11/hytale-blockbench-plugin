// Port of the game's bloom at its default settings: PostEffectRenderer.cs, SceneDownsampleFS.glsl,
// BloomDownsampleBlurFS.glsl and BloomUpsampleBlurFS.glsl (METHOD 2), BloomCompositeFS.glsl
import { AO_EXPONENT } from "./shading";
import { FullscreenQuad, withRendererState } from "./passes";
import type { GBuffer } from "./gbuffer";

const LEVEL_INTENSITIES = [1, 2, 3, 4, 5];
const GLOBAL_INTENSITY = 0.3;
const REFERENCE_HALF_HEIGHT = 540;
const REFERENCE_LEVEL_COUNT = 5;
const MAX_LEVELS = 10;

// What the game selects for bloom (SceneDownsampleFS.glsl), from the frame after SSAO: fullbright pixels,
// plus a little of every bright one. Taken at the 4 pixels under each half resolution one, and averaged
const SELECT_FRAGMENT = `
${AO_EXPONENT}
uniform sampler2D tNormal;
uniform sampler2D tLit;
uniform sampler2D tAO;
uniform vec2 uPixelSize;
varying vec2 vUv;

vec3 select(vec2 uv) {
	vec4 normal = texture2D(tNormal, uv);
	if (normal.a < 0.5) return vec3(0.0);
	vec3 lit = texture2D(tLit, uv).rgb;
	float meta = length(normal.rgb);
	vec3 selected;
	if (meta > 1.75) {
		selected = pow(lit, vec3(8.0)) + pow(lit, vec3(5.0)) * 0.04;
	} else {
		lit *= pow(texture2D(tAO, uv).r, aoExponent(meta - 1.0));
		selected = pow(lit, vec3(5.0)) * 0.04;
	}
	return clamp(selected, 0.0, 1.0);
}

void main() {
	vec3 color = select(vUv + vec2(-0.5, -0.5) * uPixelSize)
		+ select(vUv + vec2(0.5, -0.5) * uPixelSize)
		+ select(vUv + vec2(-0.5, 0.5) * uPixelSize)
		+ select(vUv + vec2(0.5, 0.5) * uPixelSize);
	gl_FragColor = vec4(color * 0.25, 1.0);
}`;

// 2x2 box average
const DOWNSAMPLE_FRAGMENT = `
uniform sampler2D tSource;
uniform vec2 uPixelSize;
varying vec2 vUv;
void main() {
	vec3 color = texture2D(tSource, vUv + vec2(-0.5, -0.5) * uPixelSize).rgb
		+ texture2D(tSource, vUv + vec2(0.5, -0.5) * uPixelSize).rgb
		+ texture2D(tSource, vUv + vec2(-0.5, 0.5) * uPixelSize).rgb
		+ texture2D(tSource, vUv + vec2(0.5, 0.5) * uPixelSize).rgb;
	gl_FragColor = vec4(color * 0.25, 1.0);
}`;

// 3x3 tent on the lower level, added to this level
const UPSAMPLE_FRAGMENT = `
uniform sampler2D tColor;
uniform sampler2D tLowRes;
uniform vec2 uPixelSize;
uniform float uScale;
uniform vec2 uIntensity;
varying vec2 vUv;
void main() {
	vec3 color = vec3(0.0);
	for (int i = -1; i <= 1; i++) {
		for (int j = -1; j <= 1; j++) {
			float weight = (2.0 - abs(float(i))) * (2.0 - abs(float(j))) * 0.0625;
			color += texture2D(tLowRes, vUv + uScale * uPixelSize * vec2(float(i), float(j))).rgb * weight;
		}
	}
	gl_FragColor = vec4(color * uIntensity.x + texture2D(tColor, vUv).rgb * uIntensity.y, 1.0);
}`;

const COMPOSITE_FRAGMENT = `
uniform sampler2D tBloom;
uniform float uIntensity;
varying vec2 vUv;
void main() {
	gl_FragColor = vec4((1.0 - exp(-texture2D(tBloom, vUv).rgb)) * uIntensity, 1.0);
}`;

const ADD_FRAGMENT = `
uniform sampler2D tBloom;
varying vec2 vUv;
void main() {
	gl_FragColor = vec4(texture2D(tBloom, vUv).rgb, 0.0);
}`;

interface BloomTargets {
	width: number
	height: number
	level_count: number
	tent_scale: number
	blur_x: THREE.WebGLRenderTarget[]
	blur_y: THREE.WebGLRenderTarget[]
}

function getLevelWeight(level: number, level_count: number): number {
	let index = level + LEVEL_INTENSITIES.length - level_count;
	if (index < 0) return 0;
	if (level > 0) return LEVEL_INTENSITIES[index];
	let weight = 0;
	for (let i = 0; i <= index; i++) weight += LEVEL_INTENSITIES[i];
	return weight;
}

export class GameBloom {
	private targets = new Map<THREE.WebGLRenderer, BloomTargets>();
	private quad = new FullscreenQuad();
	private select = this.quad.material(SELECT_FRAGMENT, {
		tNormal: {value: null}, tLit: {value: null}, tAO: {value: null}, uPixelSize: {value: new THREE.Vector2()},
	});
	private downsample = this.quad.material(DOWNSAMPLE_FRAGMENT, {tSource: {value: null}, uPixelSize: {value: new THREE.Vector2()}});
	private upsample = this.quad.material(UPSAMPLE_FRAGMENT, {
		tColor: {value: null}, tLowRes: {value: null}, uPixelSize: {value: new THREE.Vector2()},
		uScale: {value: 1}, uIntensity: {value: new THREE.Vector2()},
	});
	private composite = this.quad.material(COMPOSITE_FRAGMENT, {tBloom: {value: null}, uIntensity: {value: GLOBAL_INTENSITY}});
	private add = this.quad.material(ADD_FRAGMENT, {tBloom: {value: null}});

	constructor() {
		// Added on top of the rendered frame, leaving its alpha as it is
		Object.assign(this.add, {
			blending: THREE.CustomBlending,
			blendEquation: THREE.AddEquation,
			blendSrc: THREE.OneFactor,
			blendDst: THREE.OneFactor,
			blendSrcAlpha: THREE.ZeroFactor,
			blendDstAlpha: THREE.OneFactor,
			transparent: true,
		});
	}

	private getTargets(renderer: THREE.WebGLRenderer): BloomTargets {
		let size = renderer.getDrawingBufferSize(new THREE.Vector2());
		let targets = this.targets.get(renderer);
		if (targets && targets.width == size.x && targets.height == size.y) return targets;
		if (targets) this.disposeTargets(targets);

		let type = renderer.capabilities.isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType;
		let create = (width: number, height: number) => new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
			minFilter: THREE.LinearFilter,
			magFilter: THREE.LinearFilter,
			format: THREE.RGBAFormat,
			type,
			depthBuffer: false,
			stencilBuffer: false,
		});
		// Same level count and tent scale as the game for this height, so the glow covers the same share of the view
		let half_height = Math.max(1, size.y >> 1);
		let levels = Math.log2(half_height / REFERENCE_HALF_HEIGHT) + REFERENCE_LEVEL_COUNT + 0.5;
		let level_count = Math.min(Math.max(Math.floor(levels), 2), MAX_LEVELS);
		targets = {
			width: size.x,
			height: size.y,
			level_count,
			tent_scale: 0.5 + levels - Math.floor(levels),
			blur_x: [],
			blur_y: [],
		};
		for (let level = 0; level < level_count; level++) {
			targets.blur_x.push(create(size.x >> (level + 1), size.y >> (level + 1)));
			if (level < level_count - 1) targets.blur_y.push(create(size.x >> (level + 1), size.y >> (level + 1)));
		}
		this.targets.set(renderer, targets);
		return targets;
	}

	/** Adds the game's bloom of the in-game cubes on top of what the renderer last drew to its canvas */
	render(renderer: THREE.WebGLRenderer, gbuffer: GBuffer, ao: THREE.Texture) {
		let t = this.getTargets(renderer);
		withRendererState(renderer, canvas_target => {
			let select = this.select.uniforms;
			select.tNormal.value = gbuffer.normal;
			select.tLit.value = gbuffer.lit;
			select.tAO.value = ao;
			select.uPixelSize.value.set(1 / gbuffer.width, 1 / gbuffer.height);
			this.quad.draw(renderer, this.select, t.blur_x[0]);

			let source = t.blur_x[0];
			for (let level = 1; level < t.level_count; level++) {
				this.downsample.uniforms.tSource.value = source.texture;
				this.downsample.uniforms.uPixelSize.value.set(1 / source.width, 1 / source.height);
				this.quad.draw(renderer, this.downsample, t.blur_x[level]);
				source = t.blur_x[level];
			}

			let low_res = t.blur_x[t.level_count - 1];
			for (let level = t.level_count - 2; level >= 0; level--) {
				let uniforms = this.upsample.uniforms;
				uniforms.tColor.value = t.blur_x[level].texture;
				uniforms.tLowRes.value = low_res.texture;
				uniforms.uPixelSize.value.set(1 / low_res.width, 1 / low_res.height);
				uniforms.uScale.value = t.tent_scale;
				uniforms.uIntensity.value.set(
					level == t.level_count - 2 ? getLevelWeight(level + 1, t.level_count) : 1,
					getLevelWeight(level, t.level_count)
				);
				this.quad.draw(renderer, this.upsample, t.blur_y[level]);
				low_res = t.blur_y[level];
			}

			this.composite.uniforms.tBloom.value = t.blur_y[0].texture;
			this.quad.draw(renderer, this.composite, t.blur_x[0]);

			this.add.uniforms.tBloom.value = t.blur_x[0].texture;
			this.quad.draw(renderer, this.add, canvas_target);
		});
	}

	private disposeTargets(targets: BloomTargets) {
		targets.blur_x.forEach(target => target.dispose());
		targets.blur_y.forEach(target => target.dispose());
	}

	dispose() {
		this.targets.forEach(targets => this.disposeTargets(targets));
		this.targets.clear();
		this.quad.dispose();
	}
}
