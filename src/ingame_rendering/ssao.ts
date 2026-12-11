// Port of the game's SSAO at its default quality (Shadows: High): SceneRenderer.cs (DrawSSAO, BlurSSAOAndShadow,
// ResetSSAOParameters), SSAOFS.glsl, BlurFS.glsl (edge aware) and the SSAO part of DeferredFS.glsl
import { AO_EXPONENT } from "./shading";
import { FullscreenQuad, withRendererState } from "./passes";
import type { GBuffer } from "./gbuffer";

const SAMPLES_COUNT = 12;
const GOLDEN_ANGLE = 2.4;
const RADIUS = 0.75;
// Calibrated by the game at 1920 pixels wide
const RADIUS_PROJECTED_SCALE = 500 / 1920;
const GAME_FOV = 75;
// Half the width of the ground under the model, in game units; SSAO stops at 90
const GROUND_EXTENT = 128;

// Linear depth packed into two 8-bit channels, as the game stores it next to the AO (Deferred_inc.glsl)
const DEPTH_PACKING = `
vec2 packLinearDepth(float key) {
	float temp = floor(key * 256.0);
	return vec2(temp * (1.0 / 256.0), key * 256.0 - temp);
}
float unpackLinearDepth(vec2 p) {
	return p.x * (256.0 / 257.0) + p.y * (1.0 / 257.0);
}`;

// View-space depth in game units (negative) of the cubes and of the flat ground the model stands on.
// The ground is intersected here rather than drawn, so it leaves the cubes' targets alone
const VIEW_DEPTH = `
#include <packing>

uniform sampler2D tDepth;
uniform vec4 uProjInfo;
uniform bool uOrtho;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uUnitScale;
// The ground plane in view space, and view space to world, both in game units
uniform vec4 uGroundPlane;
uniform mat4 uViewToWorld;

const float FAR_CLIP = 1024.0;
const float GROUND_EXTENT = ${GROUND_EXTENT.toFixed(1)};

vec3 positionFromLinearDepth(vec2 uv, float depth) {
	if (uOrtho) return vec3(uv * uProjInfo.xy + uProjInfo.zw, depth);
	return vec3((uv * uProjInfo.xy + uProjInfo.zw) * depth, depth);
}

// The far plane where no cube was drawn
float cubeDepth(vec2 uv) {
	float depth = texture2D(tDepth, uv).r;
	if (depth >= 1.0) return -FAR_CLIP;
	float viewZ = uOrtho ? orthographicDepthToViewZ(depth, uCameraNear, uCameraFar) : perspectiveDepthToViewZ(depth, uCameraNear, uCameraFar);
	return max(viewZ * uUnitScale, -FAR_CLIP);
}

// Where the ground shows its upper side, within its extent and the near plane; the far plane elsewhere
float groundDepth(vec2 uv) {
	vec3 n = uGroundPlane.xyz;
	vec2 k = uv * uProjInfo.xy + uProjInfo.zw;
	float depth;
	if (uOrtho) {
		if (n.z <= 0.0) return -FAR_CLIP;
		depth = -(uGroundPlane.w + dot(n.xy, k)) / n.z;
	} else {
		float denominator = dot(n.xy, k) + n.z;
		if (uGroundPlane.w <= 0.0 || denominator <= 0.0) return -FAR_CLIP;
		depth = -uGroundPlane.w / denominator;
		if (depth > -uCameraNear * uUnitScale) return -FAR_CLIP;
	}
	vec3 world = (uViewToWorld * vec4(positionFromLinearDepth(uv, depth), 1.0)).xyz;
	if (abs(world.x) > GROUND_EXTENT || abs(world.z) > GROUND_EXTENT) return -FAR_CLIP;
	return max(depth, -FAR_CLIP);
}`;

// The nearest of both, at half precision like the game's LinearZ that its SSAO taps read
const LINEAR_Z_FRAGMENT = `
${VIEW_DEPTH}
varying vec2 vUv;
void main() {
	gl_FragColor = vec4(max(cubeDepth(vUv), groundDepth(vUv)), 0.0, 0.0, 1.0);
}`;

const SSAO_FRAGMENT = `
${VIEW_DEPTH}
${DEPTH_PACKING}

uniform sampler2D tLinearZ;
uniform sampler2D tNormal;
uniform sampler2D tHistory;
uniform vec2 uViewportSize;
uniform mat4 uReproject;
uniform float uTemporalSampleOffset;
uniform vec2 uSamplesData[SAMPLES_COUNT];
uniform float uRadiusProjected;
varying vec2 vUv;

const float BIAS_NEAR = 0.075;
const float BIAS_FAR = 0.25;
const float SSAO_FAR_Z = 90.0;
const float OCCLUSION_MAX = 0.3;
const float OCCLUSION_STRENGTH = 3.0;
const float RADIUS2 = RADIUS * RADIUS;
const float TWO_PI = 2.0 * 3.1415;

float linearDepth(vec2 uv) {
	return texture2D(tLinearZ, uv).r;
}

float interleavedGradientNoise(vec2 position) {
	const vec3 magic = vec3(0.06711056, 4.0 * 0.00583715, 52.9829189);
	return fract(magic.z * fract(dot(position, magic.xy)));
}

float sampleAO(vec3 positionVS, vec3 normalVS, float ssDiskRadius, vec2 sampleData, float noise, float bias) {
	float radiusFactor = sampleData.x;
	float angle = sampleData.y + TWO_PI * noise;
	vec2 unitOffset = vec2(radiusFactor * cos(angle), radiusFactor * sin(angle));
	// Samples taken vertically are slightly more important
	unitOffset.x *= 0.75;
	vec2 screenUV = radiusFactor * ssDiskRadius * unitOffset / uViewportSize + vUv;
	vec3 v = positionFromLinearDepth(screenUV, linearDepth(screenUV)) - positionVS;
	float vv = dot(v, v);
	float vn = dot(v, normalVS);
	return 4.0 * max(1.0 - vv / RADIUS2, 0.0) * max(vn - bias, 0.0);
}

// Blends in last frame's blurred AO where the same surface was, so the result settles over a few frames
float temporalFiltering(float ao, vec3 positionVS, float linear01Depth) {
	vec4 projected = uReproject * vec4(positionVS, 1.0);
	vec2 previousUV = projected.xy / projected.w * 0.5 + 0.5;
	vec4 cached = texture2D(tHistory, previousUV);
	float depthVariation = unpackLinearDepth(cached.gb) / linear01Depth;
	float depthSimilarity = clamp(pow(depthVariation, 4.0) - 0.1, 0.0, 1.0);
	float velocity = length(previousUV - vUv) * 250.0;
	float velocitySimilarity = clamp(1.0 / velocity, 0.0, 1.0);
	return mix(ao, cached.r, 0.95 * depthSimilarity * velocitySimilarity);
}

void main() {
	float ao = 1.0;
	float depth = linearDepth(vUv);
	float linear01Depth = -depth / FAR_CLIP;
	vec3 positionVS = positionFromLinearDepth(vUv, depth);
	float ssaoDistanceScale = length(positionVS) / SSAO_FAR_Z;
	// A cube in front of the ground; elsewhere the ground's AO, which only bloom and the blur see
	bool onCube = texture2D(tNormal, vUv).a > 0.5 && cubeDepth(vUv) > groundDepth(vUv);
	if (ssaoDistanceScale < 1.0) {
		vec3 normalVS = onCube ? normalize(texture2D(tNormal, vUv).rgb) : uGroundPlane.xyz;
		float ssDiskRadius = uOrtho ? uRadiusProjected : uRadiusProjected / max(-positionVS.z, 0.1);
		float bias = mix(BIAS_NEAR, BIAS_FAR, ssaoDistanceScale);
		float noise = interleavedGradientNoise(gl_FragCoord.xy) + uTemporalSampleOffset;
		float occlusion = 0.0;
		for (int i = 0; i < SAMPLES_COUNT; i++) {
			occlusion += sampleAO(positionVS, normalVS, ssDiskRadius, uSamplesData[i], noise, bias);
		}
		occlusion /= float(SAMPLES_COUNT);
		ao = 1.0 - clamp(OCCLUSION_STRENGTH * occlusion, 0.0, OCCLUSION_MAX);
		// Faded out near the camera and with distance
		ao = mix(ao, 1.0, 1.0 - clamp(-0.3 * positionVS.z, 0.0, 1.0));
		ao = mix(ao, 1.0, clamp(ssaoDistanceScale, 0.0, 1.0));
		ao = temporalFiltering(ao, positionVS, linear01Depth);
	}
	// Averages each 2x2 quad, respecting depth edges
	if (abs(dFdx(positionVS.z)) < 0.2) ao -= dFdx(ao) * (mod(floor(gl_FragCoord.x), 2.0) - 0.5);
	if (abs(dFdy(positionVS.z)) < 0.2) ao -= dFdy(ao) * (mod(floor(gl_FragCoord.y), 2.0) - 0.5);
	gl_FragColor = vec4(ao, packLinearDepth(linear01Depth), onCube ? 1.0 : 0.0);
}`;

// 9 tap gaussian, one direction per pass, weighted down across depth edges
const BLUR_FRAGMENT = `
${DEPTH_PACKING}

uniform sampler2D tSource;
uniform vec2 uPixelSize;
uniform vec2 uDirection;
varying vec2 vUv;

void addTaps(float offset, float weight, float linear01Depth, float scale, inout float ao, inout float totalWeight) {
	vec4 a = texture2D(tSource, vUv + uDirection * offset * uPixelSize * scale);
	vec4 b = texture2D(tSource, vUv - uDirection * offset * uPixelSize * scale);
	float weightA = 1.0 / (0.00001 + abs(unpackLinearDepth(a.gb) - linear01Depth));
	float weightB = 1.0 / (0.00001 + abs(unpackLinearDepth(b.gb) - linear01Depth));
	totalWeight += weight * (weightA + weightB);
	ao += (a.r * weightA + b.r * weightB) * weight;
}

void main() {
	vec4 texel = texture2D(tSource, vUv);
	float linear01Depth = unpackLinearDepth(texel.gb);
	if (linear01Depth < 1.0) {
		float scale = clamp(0.01 / linear01Depth, 0.1, 1.0);
		float totalWeight = 923.99;
		float ao = texel.r * 923.99;
		addTaps(1.0, 792.0, linear01Depth, scale, ao, totalWeight);
		addTaps(2.0, 494.99, linear01Depth, scale, ao, totalWeight);
		addTaps(3.0, 220.0, linear01Depth, scale, ao, totalWeight);
		addTaps(4.0, 65.99, linear01Depth, scale, ao, totalWeight);
		texel.r = ao / totalWeight;
	}
	gl_FragColor = texel;
}`;

// Multiplies the frame by the AO, on cubes that take it
const APPLY_FRAGMENT = `
${AO_EXPONENT}
uniform sampler2D tNormal;
uniform sampler2D tAO;
varying vec2 vUv;

void main() {
	vec4 normal = texture2D(tNormal, vUv);
	vec4 ao = texture2D(tAO, vUv);
	float meta = length(normal.rgb);
	float factor = 1.0;
	if (ao.a > 0.5 && meta < 1.75) {
		factor = pow(ao.r, aoExponent(meta - 1.0));
	}
	gl_FragColor = vec4(vec3(factor), 1.0);
}`;

interface SSAOTargets {
	width: number
	height: number
	linear_z: THREE.WebGLRenderTarget
	raw: THREE.WebGLRenderTarget
	blur_tmp: THREE.WebGLRenderTarget
	// Blurred AO, also last frame's for the temporal filter; alpha marks cubes that take it
	blurred: THREE.WebGLRenderTarget
	frame: number
	previous_view_projection: THREE.Matrix4 | null
}

export class GameSSAO {
	private targets = new Map<THREE.WebGLRenderer, SSAOTargets>();
	private quad = new FullscreenQuad();
	// Shared by the passes that read the view depth
	private view_depth = {
		tDepth: {value: null as THREE.Texture | null}, uProjInfo: {value: new THREE.Vector4()}, uOrtho: {value: false},
		uCameraNear: {value: 1}, uCameraFar: {value: 1}, uUnitScale: {value: 1},
		uGroundPlane: {value: new THREE.Vector4()}, uViewToWorld: {value: new THREE.Matrix4()},
	};
	private linear_z = this.quad.material(LINEAR_Z_FRAGMENT, this.view_depth);
	private ssao = this.quad.material(SSAO_FRAGMENT, {
		...this.view_depth,
		tLinearZ: {value: null}, tNormal: {value: null}, tHistory: {value: null},
		uViewportSize: {value: new THREE.Vector2()}, uReproject: {value: new THREE.Matrix4()},
		uTemporalSampleOffset: {value: 0}, uRadiusProjected: {value: 1},
		uSamplesData: {value: Array.from({length: SAMPLES_COUNT}, (_, i) => new THREE.Vector2(
			Math.sqrt(i + 0.5) / Math.sqrt(SAMPLES_COUNT),
			i * GOLDEN_ANGLE
		))},
	}, {SAMPLES_COUNT, RADIUS});
	private blur = this.quad.material(BLUR_FRAGMENT, {
		tSource: {value: null}, uPixelSize: {value: new THREE.Vector2()}, uDirection: {value: new THREE.Vector2()},
	});
	private apply = this.quad.material(APPLY_FRAGMENT, {tNormal: {value: null}, tAO: {value: null}});
	// Stands in for the AO when it is switched off
	readonly no_occlusion = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);

	constructor() {
		this.ssao.extensions.derivatives = true;
		this.no_occlusion.needsUpdate = true;
		// Multiplies what is on the canvas, leaving its alpha as it is
		Object.assign(this.apply, {
			blending: THREE.CustomBlending,
			blendEquation: THREE.AddEquation,
			blendSrc: THREE.DstColorFactor,
			blendDst: THREE.ZeroFactor,
			blendSrcAlpha: THREE.ZeroFactor,
			blendDstAlpha: THREE.OneFactor,
			transparent: true,
		});
	}

	private getTargets(renderer: THREE.WebGLRenderer): SSAOTargets {
		let size = renderer.getDrawingBufferSize(new THREE.Vector2());
		let targets = this.targets.get(renderer);
		if (targets && targets.width == size.x && targets.height == size.y) return targets;
		if (targets) this.disposeTargets(targets);

		// RGBA8 with linear filtering, like the game's SSAO targets
		let create = () => new THREE.WebGLRenderTarget(size.x, size.y, {
			minFilter: THREE.LinearFilter,
			magFilter: THREE.LinearFilter,
			format: THREE.RGBAFormat,
			type: THREE.UnsignedByteType,
			depthBuffer: false,
			stencilBuffer: false,
		});
		targets = {
			width: size.x,
			height: size.y,
			linear_z: new THREE.WebGLRenderTarget(size.x, size.y, {
				minFilter: THREE.NearestFilter,
				magFilter: THREE.NearestFilter,
				format: THREE.RedFormat,
				type: THREE.HalfFloatType,
				depthBuffer: false,
				stencilBuffer: false,
			}),
			raw: create(),
			blur_tmp: create(),
			blurred: create(),
			frame: 0,
			previous_view_projection: null,
		};
		this.targets.set(renderer, targets);
		return targets;
	}

	/** Darkens what the renderer last drew to its canvas by the game's SSAO, and returns the AO for bloom.
	 * unit_scale is game units per Blockbench unit */
	render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, gbuffer: GBuffer, unit_scale: number): THREE.Texture {
		let t = this.getTargets(renderer);
		withRendererState(renderer, canvas_target => {
			let e = camera.projectionMatrix.elements;
			let ortho = camera instanceof THREE.OrthographicCamera;
			let d = this.view_depth;
			d.tDepth.value = gbuffer.depth;
			d.uOrtho.value = ortho;
			d.uCameraNear.value = camera.near;
			d.uCameraFar.value = camera.far;
			d.uUnitScale.value = unit_scale;
			let radius_projected = RADIUS * RADIUS_PROJECTED_SCALE * t.width;
			if (ortho) {
				// Ortho has no depth to divide by: same world radius as the game's view at its default FOV
				let game_e5 = 1 / Math.tan(THREE.MathUtils.degToRad(GAME_FOV / 2));
				d.uProjInfo.value.set(2 / e[0] * unit_scale, 2 / e[5] * unit_scale, (-1 - e[12]) / e[0] * unit_scale, (-1 - e[13]) / e[5] * unit_scale);
				this.ssao.uniforms.uRadiusProjected.value = radius_projected * e[5] / unit_scale / game_e5;
			} else {
				d.uProjInfo.value.set(-2 / e[0], -2 / e[5], (1 - e[8]) / e[0], (1 - e[9]) / e[5]);
				this.ssao.uniforms.uRadiusProjected.value = radius_projected;
			}
			// The ground is the plane y = 0: its normal and distance from the camera in view space
			let view = camera.matrixWorldInverse;
			let normal = new THREE.Vector3(0, 1, 0).transformDirection(view);
			let translation = new THREE.Vector3().setFromMatrixPosition(view);
			d.uGroundPlane.value.set(normal.x, normal.y, normal.z, -normal.dot(translation) * unit_scale);
			d.uViewToWorld.value.makeScale(unit_scale, unit_scale, unit_scale).multiply(camera.matrixWorld)
				.multiply(new THREE.Matrix4().makeScale(1 / unit_scale, 1 / unit_scale, 1 / unit_scale));
			this.quad.draw(renderer, this.linear_z, t.linear_z);

			let u = this.ssao.uniforms;
			u.tLinearZ.value = t.linear_z.texture;
			u.tNormal.value = gbuffer.normal;
			u.tHistory.value = t.blurred.texture;
			u.uViewportSize.value.set(t.width, t.height);
			// From this frame's view space, in game units, to last frame's clip space
			let view_projection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
			let previous = t.previous_view_projection ?? view_projection;
			u.uReproject.value.copy(previous).multiply(camera.matrixWorld).multiply(new THREE.Matrix4().makeScale(1 / unit_scale, 1 / unit_scale, 1 / unit_scale));
			t.previous_view_projection = view_projection;
			// Rotates the sample pattern every frame, so the temporal filter averages more samples
			u.uTemporalSampleOffset.value = (t.frame % SAMPLES_COUNT) * Math.PI * 2 / SAMPLES_COUNT;
			t.frame++;
			this.quad.draw(renderer, this.ssao, t.raw);

			this.blur.uniforms.uPixelSize.value.set(1 / t.width, 1 / t.height);
			this.blur.uniforms.tSource.value = t.raw.texture;
			this.blur.uniforms.uDirection.value.set(0, 1);
			this.quad.draw(renderer, this.blur, t.blur_tmp);
			this.blur.uniforms.tSource.value = t.blur_tmp.texture;
			this.blur.uniforms.uDirection.value.set(1, 0);
			this.quad.draw(renderer, this.blur, t.blurred);

			this.apply.uniforms.tNormal.value = gbuffer.normal;
			this.apply.uniforms.tAO.value = t.blurred.texture;
			this.quad.draw(renderer, this.apply, canvas_target);
		});
		return t.blurred.texture;
	}

	private disposeTargets(targets: SSAOTargets) {
		[targets.linear_z, targets.raw, targets.blur_tmp, targets.blurred].forEach(target => target.dispose());
	}

	dispose() {
		this.no_occlusion.dispose();
		this.targets.forEach(targets => this.disposeTargets(targets));
		this.targets.clear();
		this.quad.dispose();
	}
}
